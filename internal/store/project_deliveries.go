package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"time"
)

type ProjectDeliveryCommand struct {
	EventSeq int64  `json:"eventSeq"`
	Command  string `json:"command"`
	ExitCode int    `json:"exitCode"`
}

type ProjectDelivery struct {
	ID                 string                   `json:"id"`
	TaskID             string                   `json:"taskId"`
	RunID              string                   `json:"runId"`
	PromptSeq          int64                    `json:"promptSeq"`
	RequirementVersion int                      `json:"requirementVersion"`
	EvidenceSeq        int64                    `json:"evidenceSeq"`
	GitHead            string                   `json:"gitHead"`
	SourceDigest       string                   `json:"sourceDigest"`
	Commands           []ProjectDeliveryCommand `json:"commands"`
	CreatedAt          int64                    `json:"createdAt"`
	AcceptedAt         int64                    `json:"acceptedAt,omitempty"`
}

type ProjectDeliveryCandidate struct {
	GitHead            string `json:"gitHead"`
	PromptSeq          int64  `json:"promptSeq"`
	RequirementVersion int    `json:"requirementVersion"`
	EvidenceSeq        int64  `json:"evidenceSeq"`
}

var ErrProjectDeliveryUnavailable = errors.New("the current task has no verified delivery evidence for the selected commit")
var ErrProjectDeliveryStale = errors.New("this delivery belongs to an earlier task instruction or requirement version")

var projectDeliveryHead = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

func ValidProjectDeliveryHead(head string) bool {
	return projectDeliveryHead.MatchString(head)
}

const projectDeliveryColumns = `id, task_id, run_id, prompt_seq, requirement_version, evidence_seq, git_head, source_digest, commands_json, created_at, accepted_at`
const projectEvidenceEventColumns = `id, run_id, seq, kind, COALESCE(source,''), COALESCE(severity,''), COALESCE(role,''), COALESCE(cli,''), COALESCE(turn_id,''),
	COALESCE(content,''), COALESCE(status,''), COALESCE(error,''), COALESCE(data_json,''), created_at`

func scanProjectDelivery(row interface{ Scan(...any) error }) (ProjectDelivery, error) {
	var d ProjectDelivery
	var commands string
	err := row.Scan(&d.ID, &d.TaskID, &d.RunID, &d.PromptSeq, &d.RequirementVersion, &d.EvidenceSeq, &d.GitHead, &d.SourceDigest, &commands, &d.CreatedAt, &d.AcceptedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	if err == nil {
		err = json.Unmarshal([]byte(commands), &d.Commands)
	}
	return d, err
}

func (s *Store) ListProjectDeliveries(ctx context.Context, uid, projectID, taskID, before string) ([]ProjectDelivery, error) {
	if _, err := s.ProjectTaskExecution(ctx, uid, projectID, taskID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+projectDeliveryColumns+` FROM project_task_deliveries WHERE task_id = ?
		AND (? = '' OR rowid < (SELECT rowid FROM project_task_deliveries WHERE task_id = ? AND id = ?)) ORDER BY rowid DESC LIMIT ?`,
		taskID, before, taskID, before, ProjectPageSize+1)
	return readProjectRows(rows, err, scanProjectDelivery)
}

func (s *Store) ProjectDeliveryByID(ctx context.Context, uid, projectID, taskID, deliveryID string) (ProjectDelivery, error) {
	return scanProjectDelivery(s.db.QueryRowContext(ctx, `SELECT `+projectDeliveryColumns+` FROM project_task_deliveries
		WHERE id = ? AND task_id = ? AND EXISTS (SELECT 1 FROM project_tasks t JOIN projects p ON p.id = t.project_id
		WHERE t.id = project_task_deliveries.task_id AND p.id = ? AND p.user_id = ?)`, deliveryID, taskID, projectID, uid))
}

func (s *Store) SubmitProjectDelivery(ctx context.Context, uid, projectID, taskID, head string, expectedVersion int) (ProjectDelivery, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectDelivery{}, err
	}
	defer tx.Rollback()
	scope, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, uid, projectID, taskID))
	if err != nil {
		return ProjectDelivery{}, err
	}
	if scope.Archived {
		return ProjectDelivery{}, ErrProjectArchived
	}
	if scope.RequirementVersion != expectedVersion || scope.RunRequirementVersion != scope.RequirementVersion {
		return ProjectDelivery{}, ErrProjectDeliveryStale
	}
	delivery, err := projectDeliveryEvidence(ctx, tx, scope)
	if err != nil {
		return ProjectDelivery{}, err
	}
	if delivery.GitHead != head {
		return ProjectDelivery{}, ErrProjectDeliveryUnavailable
	}
	existing, err := scanProjectDelivery(tx.QueryRowContext(ctx, `SELECT `+projectDeliveryColumns+` FROM project_task_deliveries WHERE task_id = ? AND run_id = ? AND prompt_seq = ? AND evidence_seq = ?`, taskID, delivery.RunID, delivery.PromptSeq, delivery.EvidenceSeq))
	if err == nil {
		return existing, tx.Commit()
	}
	if !errors.Is(err, ErrNotFound) {
		return ProjectDelivery{}, err
	}
	delivery.ID = NewID("pdl")
	delivery.CreatedAt = time.Now().Unix()
	commands, err := json.Marshal(delivery.Commands)
	if err != nil {
		return ProjectDelivery{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_task_deliveries (id, task_id, run_id, prompt_seq, requirement_version, evidence_seq, git_head, source_digest, commands_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, delivery.ID, taskID, delivery.RunID, delivery.PromptSeq, delivery.RequirementVersion, delivery.EvidenceSeq, delivery.GitHead, delivery.SourceDigest, string(commands), delivery.CreatedAt); err != nil {
		return ProjectDelivery{}, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE project_tasks SET status = 'needs_review', updated_at = ? WHERE id = ?`, delivery.CreatedAt, taskID); err != nil {
		return ProjectDelivery{}, err
	}
	return delivery, tx.Commit()
}

func projectDeliveryEvidence(ctx context.Context, tx *sql.Tx, scope ProjectTaskExecution) (ProjectDelivery, error) {
	if scope.RunID == "" || scope.LastPromptSeq <= 0 {
		return ProjectDelivery{}, ErrProjectDeliveryUnavailable
	}
	var status string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM orchestration_runs WHERE id = ? AND delete_requested = 0`, scope.RunID).Scan(&status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			err = ErrProjectDeliveryUnavailable
		}
		return ProjectDelivery{}, err
	}
	if status != OrchestrationCompleted {
		return ProjectDelivery{}, ErrProjectDeliveryUnavailable
	}
	review, err := scanOrchestrationEvent(tx.QueryRowContext(ctx, `SELECT `+projectEvidenceEventColumns+` FROM orchestration_events
		WHERE run_id = ? AND kind = 'run.end' AND seq > ? AND json_extract(data_json, '$.task.role') = 'reviewer'
		AND json_extract(data_json, '$.runEndData.projectVerification') IS NOT NULL ORDER BY seq DESC LIMIT 1`, scope.RunID, scope.LastPromptSeq))
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, ErrNotFound) {
		return ProjectDelivery{}, ErrProjectDeliveryUnavailable
	}
	if err != nil {
		return ProjectDelivery{}, err
	}
	if review.Task == nil || review.Task.Role != TaskRoleReviewer || review.RunEndData == nil || review.RunEndData.VerifierVerdict == nil || review.RunEndData.VerifierVerdict.Status != "pass" {
		return ProjectDelivery{}, ErrProjectDeliveryUnavailable
	}
	var receiptValid bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM orchestration_task_attempts a
		JOIN orchestration_tasks t ON t.id = a.task_id AND t.current_attempt_id = a.id
		JOIN orchestration_task_graphs g ON g.id = t.graph_id
		WHERE g.run_id = ? AND g.id = ? AND a.id = ? AND a.task_id = ? AND a.payload_digest = ? AND a.status = 'succeeded' AND t.role = 'reviewer')`,
		scope.RunID, review.Task.GraphID, review.Task.AttemptID, review.Task.TaskID, review.Task.PayloadDigest).Scan(&receiptValid); err != nil {
		return ProjectDelivery{}, err
	}
	if !receiptValid {
		return ProjectDelivery{}, ErrProjectDeliveryUnavailable
	}
	snapshot := review.RunEndData.ProjectVerification
	if snapshot == nil || snapshot.Task.TaskID != scope.TaskID || snapshot.Task.RequirementVersion != scope.RequirementVersion || snapshot.PromptSeq != scope.LastPromptSeq || !ValidProjectDeliveryHead(snapshot.GitHead) || snapshot.SourceDigest == "" || len(snapshot.ReviewerCommandIDs) == 0 || len(snapshot.ReviewerCommandIDs) > 16 {
		return ProjectDelivery{}, ErrProjectDeliveryUnavailable
	}
	delivery := ProjectDelivery{TaskID: scope.TaskID, RunID: scope.RunID, PromptSeq: scope.LastPromptSeq, RequirementVersion: scope.RequirementVersion,
		EvidenceSeq: review.Seq, GitHead: snapshot.GitHead, SourceDigest: snapshot.SourceDigest}
	for _, commandID := range snapshot.ReviewerCommandIDs {
		command, err := scanOrchestrationEvent(tx.QueryRowContext(ctx, `SELECT `+projectEvidenceEventColumns+` FROM orchestration_events WHERE run_id = ?
			AND kind = 'command.end' AND seq > ? AND seq < ? AND json_extract(data_json, '$.task.attemptId') = ?
			AND json_extract(data_json, '$.commandData.id') = ? ORDER BY seq DESC LIMIT 1`, scope.RunID, scope.LastPromptSeq, review.Seq, review.Task.AttemptID, commandID))
		if errors.Is(err, sql.ErrNoRows) || errors.Is(err, ErrNotFound) {
			return ProjectDelivery{}, ErrProjectDeliveryUnavailable
		}
		if err != nil {
			return ProjectDelivery{}, err
		}
		if command.CommandData == nil || command.CommandData.Command == "" || command.CommandData.ExitCode == nil || *command.CommandData.ExitCode != 0 {
			return ProjectDelivery{}, ErrProjectDeliveryUnavailable
		}
		delivery.Commands = append(delivery.Commands, ProjectDeliveryCommand{EventSeq: command.Seq, Command: command.CommandData.Command, ExitCode: *command.CommandData.ExitCode})
	}
	return delivery, nil
}

func (s *Store) AcceptProjectDelivery(ctx context.Context, uid, projectID, taskID, deliveryID string) (ProjectDelivery, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectDelivery{}, err
	}
	defer tx.Rollback()
	scope, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, uid, projectID, taskID))
	if err != nil {
		return ProjectDelivery{}, err
	}
	if scope.Archived {
		return ProjectDelivery{}, ErrProjectArchived
	}
	delivery, err := scanProjectDelivery(tx.QueryRowContext(ctx, `SELECT `+projectDeliveryColumns+` FROM project_task_deliveries WHERE id = ? AND task_id = ?`, deliveryID, taskID))
	if err != nil {
		return ProjectDelivery{}, err
	}
	if scope.RequirementVersion != delivery.RequirementVersion || scope.RunRequirementVersion != delivery.RequirementVersion || scope.RunID != delivery.RunID || scope.LastPromptSeq != delivery.PromptSeq {
		return ProjectDelivery{}, ErrProjectDeliveryStale
	}
	if delivery.AcceptedAt != 0 {
		return delivery, tx.Commit()
	}
	delivery.AcceptedAt = time.Now().Unix()
	if _, err := tx.ExecContext(ctx, `UPDATE project_task_deliveries SET accepted_at = ? WHERE id = ?`, delivery.AcceptedAt, deliveryID); err != nil {
		return ProjectDelivery{}, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE project_tasks SET status = 'accepted', updated_at = ? WHERE id = ?`, delivery.AcceptedAt, taskID); err != nil {
		return ProjectDelivery{}, err
	}
	return delivery, tx.Commit()
}
