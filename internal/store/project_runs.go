package store

import (
	"context"
	"database/sql"
	"errors"
)

// ProjectTaskExecution supplies the workspace and immutable requirement for a
// task prompt. LastPromptSeq and RunRequirementVersion identify the most recent
// accepted instruction on the task's existing run.
type ProjectTaskExecution struct {
	ProjectID             string
	ProjectName           string
	TaskID                string
	TaskTitle             string
	Goal                  string
	AgentID               string
	CWD                   string
	RequirementID         string
	RequirementVersion    int
	Specification         string
	RunID                 string
	RunRequirementVersion int
	LastPromptSeq         int64
	Archived              bool
	AssistantRouteID      string
	RequestID             string
	RequestDigest         string
	ReservedRunMaxTurns   int
}

type ProjectTaskPromptReceipt struct {
	RunID     string `json:"runId"`
	PromptSeq int64  `json:"promptSeq"`
	Digest    string `json:"-"`
}

type ProjectTaskDetail struct {
	Execution         ProjectTaskExecution
	RunStatus         string
	DeliveryCandidate *ProjectDeliveryCandidate
}

const projectTaskExecutionSelect = `SELECT p.id, p.name, t.id, t.title, t.goal, p.agent_id, p.cwd,
	COALESCE(t.requirement_id,''), COALESCE(t.requirement_version,0), COALESCE(v.specification,''),
	COALESCE(b.run_id,''), COALESCE(b.requirement_version,0), COALESCE(b.last_prompt_seq,0), p.archived_at != 0
	FROM project_tasks t JOIN projects p ON p.id = t.project_id
	LEFT JOIN requirement_revisions v ON v.requirement_id = t.requirement_id AND v.version = t.requirement_version
	LEFT JOIN project_task_runs b ON b.task_id = t.id`

func scanProjectTaskExecution(row *sql.Row) (ProjectTaskExecution, error) {
	var scope ProjectTaskExecution
	err := row.Scan(&scope.ProjectID, &scope.ProjectName, &scope.TaskID, &scope.TaskTitle, &scope.Goal, &scope.AgentID, &scope.CWD,
		&scope.RequirementID, &scope.RequirementVersion, &scope.Specification, &scope.RunID, &scope.RunRequirementVersion, &scope.LastPromptSeq, &scope.Archived)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return scope, err
}

func (s *Store) ProjectTaskExecution(ctx context.Context, userID, projectID, taskID string) (ProjectTaskExecution, error) {
	return scanProjectTaskExecution(s.db.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, userID, projectID, taskID))
}

func (s *Store) ProjectTaskExecutionByRun(ctx context.Context, userID, runID string) (ProjectTaskExecution, error) {
	return scanProjectTaskExecution(s.db.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND b.run_id = ?`, userID, runID))
}

func (s *Store) ProjectTaskPromptReceipt(ctx context.Context, userID, projectID, taskID, requestID string) (ProjectTaskPromptReceipt, error) {
	var receipt ProjectTaskPromptReceipt
	err := s.db.QueryRowContext(ctx, `SELECT r.run_id, r.prompt_seq, r.request_digest
		FROM project_task_prompt_requests r JOIN project_task_runs b ON b.run_id = r.run_id
		JOIN project_tasks t ON t.id = b.task_id JOIN projects p ON p.id = t.project_id
		WHERE p.user_id = ? AND p.id = ? AND t.id = ? AND r.request_id = ?`, userID, projectID, taskID, requestID).
		Scan(&receipt.RunID, &receipt.PromptSeq, &receipt.Digest)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return receipt, err
}

func (s *Store) ProjectTaskDetail(ctx context.Context, userID, projectID, taskID string) (ProjectTaskDetail, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ProjectTaskDetail{}, err
	}
	defer tx.Rollback()
	scope, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, userID, projectID, taskID))
	if err != nil {
		return ProjectTaskDetail{}, err
	}
	detail := ProjectTaskDetail{Execution: scope}
	if scope.RunID == "" {
		return detail, nil
	}
	err = tx.QueryRowContext(ctx, `SELECT status FROM orchestration_runs WHERE id = ? AND user_id = ? AND delete_requested = 0`, scope.RunID, userID).Scan(&detail.RunStatus)
	if errors.Is(err, sql.ErrNoRows) {
		detail.RunStatus = "missing"
		return detail, nil
	}
	if err != nil {
		return ProjectTaskDetail{}, err
	}
	if detail.RunStatus != OrchestrationCompleted || scope.Archived || scope.RunRequirementVersion != scope.RequirementVersion {
		return detail, nil
	}
	delivery, err := projectDeliveryEvidence(ctx, tx, scope)
	if errors.Is(err, ErrProjectDeliveryUnavailable) {
		return detail, nil
	}
	if err != nil {
		return ProjectTaskDetail{}, err
	}
	detail.DeliveryCandidate = &ProjectDeliveryCandidate{
		GitHead: delivery.GitHead, PromptSeq: delivery.PromptSeq, RequirementVersion: delivery.RequirementVersion, EvidenceSeq: delivery.EvidenceSeq,
	}
	return detail, nil
}

func bindNewProjectTaskRun(ctx context.Context, tx *sql.Tx, run OrchestrationRun, expected ProjectTaskExecution) error {
	actual, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, run.UserID, expected.ProjectID, expected.TaskID))
	if err != nil {
		return err
	}
	if actual.Archived {
		return ErrProjectArchived
	}
	if actual.RunID != "" || actual.RequirementVersion != expected.RequirementVersion || run.AgentID != actual.AgentID || run.CWD != actual.CWD {
		return ErrConflict
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO project_task_runs (task_id, run_id, requirement_version) VALUES (?, ?, ?)`, actual.TaskID, run.ID, actual.RequirementVersion)
	return err
}

func bindProjectTaskPrompt(ctx context.Context, tx *sql.Tx, event OrchestrationEvent, expected ProjectTaskExecution) error {
	if event.Kind != "user.message" {
		return errors.New("project task prompt must reference a user message")
	}
	actual, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+
		` JOIN orchestration_runs o ON o.id = b.run_id AND o.user_id = p.user_id
		WHERE p.id = ? AND t.id = ? AND b.run_id = ?`, expected.ProjectID, expected.TaskID, event.RunID))
	if err != nil {
		return err
	}
	if actual.Archived {
		return ErrProjectArchived
	}
	if actual.RequirementVersion != expected.RequirementVersion || actual.LastPromptSeq != expected.LastPromptSeq {
		return ErrConflict
	}
	if expected.ReservedRunMaxTurns > 0 && actual.LastPromptSeq == 0 {
		if _, err := tx.ExecContext(ctx, `UPDATE orchestration_runs SET max_turns = ? WHERE id = ?`, expected.ReservedRunMaxTurns, event.RunID); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_task_run_prompts (run_id, prompt_seq, requirement_version) VALUES (?, ?, ?)`, event.RunID, event.Seq, actual.RequirementVersion); err != nil {
		return err
	}
	if expected.RequestID != "" {
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_task_prompt_requests (run_id, request_id, request_digest, prompt_seq) VALUES (?, ?, ?, ?)`,
			event.RunID, expected.RequestID, expected.RequestDigest, event.Seq); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `UPDATE project_task_runs SET last_prompt_seq = ?, requirement_version = ? WHERE run_id = ?`, event.Seq, actual.RequirementVersion, event.RunID)
	if err == nil {
		_, err = tx.ExecContext(ctx, `UPDATE project_tasks SET status = 'needs_review', updated_at = ? WHERE id = ? AND status = 'accepted'`, event.CreatedAt, actual.TaskID)
	}
	if err == nil {
		err = bindAssistantRoutePrompt(ctx, tx, event, expected)
	}
	if err != nil {
		return err
	}
	return saveProjectContextSnapshot(ctx, tx, event, actual)
}
