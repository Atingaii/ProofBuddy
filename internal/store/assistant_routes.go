package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type AssistantRoute struct {
	ID                 string `json:"id"`
	RequestID          string `json:"requestId"`
	SessionID          string `json:"sessionId"`
	ProjectID          string `json:"projectId"`
	TaskID             string `json:"taskId"`
	RequirementVersion int    `json:"requirementVersion"`
	Prompt             string `json:"prompt"`
	State              string `json:"state"`
	RunID              string `json:"runId,omitempty"`
	PromptSeq          int64  `json:"promptSeq,omitempty"`
	CreatedAt          int64  `json:"createdAt"`
	UpdatedAt          int64  `json:"updatedAt"`
}

const assistantRouteColumns = `id, request_id, session_id, project_id, task_id, requirement_version, prompt, state, run_id, prompt_seq, created_at, updated_at`

func (s *Store) migrateAssistantRoutes(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS assistant_routes (
		id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		request_id TEXT NOT NULL, session_id TEXT NOT NULL, project_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
		requirement_version INTEGER NOT NULL, prompt TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','applied','rejected')),
		run_id TEXT NOT NULL DEFAULT '', prompt_seq INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
		UNIQUE(user_id, request_id)
	)`)
	return err
}

func scanAssistantRoute(row interface{ Scan(...any) error }) (AssistantRoute, error) {
	var route AssistantRoute
	err := row.Scan(&route.ID, &route.RequestID, &route.SessionID, &route.ProjectID, &route.TaskID, &route.RequirementVersion, &route.Prompt, &route.State, &route.RunID, &route.PromptSeq, &route.CreatedAt, &route.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return route, err
}

func (s *Store) ListAssistantRoutes(ctx context.Context, uid, beforeID string) ([]AssistantRoute, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+assistantRouteColumns+` FROM assistant_routes WHERE user_id = ?
		AND (? = '' OR rowid < (SELECT rowid FROM assistant_routes WHERE id = ? AND user_id = ?)) ORDER BY rowid DESC LIMIT ?`,
		uid, beforeID, beforeID, uid, ProjectPageSize+1)
	return readProjectRows(rows, err, scanAssistantRoute)
}

func (s *Store) AssistantRoute(ctx context.Context, uid, id string) (AssistantRoute, error) {
	return scanAssistantRoute(s.db.QueryRowContext(ctx, `SELECT `+assistantRouteColumns+` FROM assistant_routes WHERE user_id = ? AND id = ?`, uid, id))
}

func (s *Store) ProposeAssistantRoute(ctx context.Context, uid string, route AssistantRoute) (AssistantRoute, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return AssistantRoute{}, false, err
	}
	defer tx.Rollback()
	previous, err := scanAssistantRoute(tx.QueryRowContext(ctx, `SELECT `+assistantRouteColumns+` FROM assistant_routes WHERE user_id = ? AND request_id = ?`, uid, route.RequestID))
	if err == nil {
		if previous.ProjectID != route.ProjectID || previous.TaskID != route.TaskID || previous.RequirementVersion != route.RequirementVersion || previous.Prompt != route.Prompt {
			return AssistantRoute{}, false, ErrConflict
		}
		return previous, false, tx.Commit()
	}
	if !errors.Is(err, ErrNotFound) {
		return AssistantRoute{}, false, err
	}
	assistant, err := scanSession(tx.QueryRowContext(ctx, selectDefaultAssistant, uid))
	if err != nil {
		return AssistantRoute{}, false, err
	}
	scope, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, uid, route.ProjectID, route.TaskID))
	if err != nil {
		return AssistantRoute{}, false, err
	}
	if scope.Archived {
		return AssistantRoute{}, false, ErrProjectArchived
	}
	if scope.RequirementVersion != route.RequirementVersion {
		return AssistantRoute{}, false, ErrProjectDeliveryStale
	}
	route.ID = NewID("art")
	route.SessionID = assistant.ID
	route.State = "pending"
	route.CreatedAt = time.Now().Unix()
	route.UpdatedAt = route.CreatedAt
	if _, err := tx.ExecContext(ctx, `INSERT INTO assistant_routes (id, user_id, request_id, session_id, project_id, task_id, requirement_version, prompt, state, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, route.ID, uid, route.RequestID, route.SessionID, route.ProjectID, route.TaskID, route.RequirementVersion, route.Prompt, route.State, route.CreatedAt, route.UpdatedAt); err != nil {
		return AssistantRoute{}, false, err
	}
	return route, true, tx.Commit()
}

func (s *Store) RejectAssistantRoute(ctx context.Context, uid, id string) (AssistantRoute, error) {
	_, err := s.db.ExecContext(ctx, `UPDATE assistant_routes SET state = 'rejected', updated_at = ? WHERE user_id = ? AND id = ? AND state = 'pending'`, time.Now().Unix(), uid, id)
	if err != nil {
		return AssistantRoute{}, err
	}
	item, err := s.AssistantRoute(ctx, uid, id)
	if err == nil && item.State != "rejected" {
		return AssistantRoute{}, ErrConflict
	}
	return item, err
}

func bindAssistantRoutePrompt(ctx context.Context, tx *sql.Tx, event OrchestrationEvent, expected ProjectTaskExecution) error {
	if expected.AssistantRouteID == "" {
		return nil
	}
	res, err := tx.ExecContext(ctx, `UPDATE assistant_routes SET state = 'applied', run_id = ?, prompt_seq = ?, updated_at = ?
		WHERE id = ? AND project_id = ? AND task_id = ? AND requirement_version = ? AND prompt = ? AND state = 'pending'
		AND user_id = (SELECT user_id FROM orchestration_runs WHERE id = ?)`, event.RunID, event.Seq, event.CreatedAt, expected.AssistantRouteID,
		expected.ProjectID, expected.TaskID, expected.RequirementVersion, event.Content, event.RunID)
	if err != nil {
		return err
	}
	changed, err := res.RowsAffected()
	if err == nil && changed != 1 {
		return ErrConflict
	}
	return err
}
