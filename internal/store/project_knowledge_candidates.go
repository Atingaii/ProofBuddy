package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type ProjectKnowledgeCandidate struct {
	DeliveryID         string `json:"deliveryId"`
	TaskID             string `json:"taskId"`
	TaskTitle          string `json:"taskTitle"`
	RunID              string `json:"runId"`
	PromptSeq          int64  `json:"promptSeq"`
	RequirementID      string `json:"requirementId,omitempty"`
	RequirementVersion int    `json:"requirementVersion"`
	GitHead            string `json:"gitHead"`
	EvidenceSeq        int64  `json:"evidenceSeq"`
	SourceDigest       string `json:"sourceDigest"`
	AcceptedAt         int64  `json:"acceptedAt"`
	Current            bool   `json:"current"`
	State              string `json:"state"`
	EntryID            string `json:"entryId,omitempty"`
	DecidedAt          int64  `json:"decidedAt,omitempty"`
}

type ProjectKnowledgeCandidateApproval struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

var ErrProjectKnowledgeCandidateStale = errors.New("this delivery belongs to an earlier task requirement version")
var ErrProjectKnowledgeCandidateDecided = errors.New("this knowledge candidate already has a different decision")

const projectKnowledgeCandidateSelect = `SELECT d.id, t.id, t.title, d.run_id, d.prompt_seq,
	COALESCE(t.requirement_id, ''), d.requirement_version, d.git_head, d.evidence_seq, d.source_digest,
	d.accepted_at, COALESCE(t.requirement_version, 0) = d.requirement_version,
	COALESCE(k.state, 'pending'), COALESCE(k.entry_id, ''), COALESCE(k.decided_at, 0)
	FROM project_tasks t JOIN project_task_deliveries d ON d.task_id = t.id
	LEFT JOIN project_delivery_knowledge_decisions k ON k.delivery_id = d.id
	WHERE t.project_id = ? AND d.accepted_at > 0`

func scanProjectKnowledgeCandidate(row interface{ Scan(...any) error }) (ProjectKnowledgeCandidate, error) {
	var item ProjectKnowledgeCandidate
	err := row.Scan(&item.DeliveryID, &item.TaskID, &item.TaskTitle, &item.RunID, &item.PromptSeq,
		&item.RequirementID, &item.RequirementVersion, &item.GitHead, &item.EvidenceSeq, &item.SourceDigest,
		&item.AcceptedAt, &item.Current, &item.State, &item.EntryID, &item.DecidedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ProjectKnowledgeCandidate{}, ErrNotFound
	}
	return item, err
}

func (s *Store) ListProjectKnowledgeCandidates(ctx context.Context, uid, projectID, beforeID string) ([]ProjectKnowledgeCandidate, error) {
	if _, err := s.ProjectByID(ctx, uid, projectID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, projectKnowledgeCandidateSelect+`
		AND (? = '' OR (d.accepted_at, d.id) < (SELECT p.accepted_at, p.id FROM project_task_deliveries p
			JOIN project_tasks pt ON pt.id = p.task_id WHERE pt.project_id = ? AND p.id = ? AND p.accepted_at > 0))
		ORDER BY d.accepted_at DESC, d.id DESC LIMIT ?`, projectID, beforeID, projectID, beforeID, ProjectPageSize+1)
	return readProjectRows(rows, err, scanProjectKnowledgeCandidate)
}

func (s *Store) DecideProjectKnowledgeCandidate(ctx context.Context, uid, projectID, deliveryID string, approval *ProjectKnowledgeCandidateApproval) (ProjectKnowledgeCandidate, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectKnowledgeCandidate{}, err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, uid, projectID); err != nil {
		return ProjectKnowledgeCandidate{}, err
	}
	item, err := scanProjectKnowledgeCandidate(tx.QueryRowContext(ctx, projectKnowledgeCandidateSelect+` AND d.id = ?`, projectID, deliveryID))
	if err != nil {
		return ProjectKnowledgeCandidate{}, err
	}
	want := "rejected"
	if approval != nil {
		want = "approved"
	}
	if item.State != "pending" {
		if item.State != want {
			return item, ErrProjectKnowledgeCandidateDecided
		}
		if approval != nil {
			var original ProjectKnowledgeCandidateApproval
			if err := tx.QueryRowContext(ctx, `SELECT title, body FROM project_knowledge_versions WHERE entry_id = ? AND version = 1`, item.EntryID).
				Scan(&original.Title, &original.Body); err != nil {
				return ProjectKnowledgeCandidate{}, err
			}
			if original != *approval {
				return item, ErrProjectKnowledgeCandidateDecided
			}
		}
		return item, tx.Commit()
	}
	if approval != nil && !item.Current {
		return item, ErrProjectKnowledgeCandidateStale
	}
	item.State, item.DecidedAt = want, time.Now().Unix()
	if approval != nil {
		entry, err := createProjectKnowledge(ctx, tx, projectID, ProjectKnowledgeVersion{
			Title: approval.Title, Body: approval.Body, SourceRequirementID: item.RequirementID,
			SourceVersion: item.RequirementVersion, CreatedAt: item.DecidedAt, ApprovedAt: item.DecidedAt,
		})
		if err != nil {
			return ProjectKnowledgeCandidate{}, err
		}
		item.EntryID = entry.ID
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_delivery_knowledge_decisions (delivery_id, state, entry_id, decided_at)
		VALUES (?, ?, NULLIF(?, ''), ?)`, item.DeliveryID, item.State, item.EntryID, item.DecidedAt); err != nil {
		return ProjectKnowledgeCandidate{}, err
	}
	return item, tx.Commit()
}
