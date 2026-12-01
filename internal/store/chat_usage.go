package store

import (
	"context"
	"time"
)

type ChatRunCompletion struct {
	Content        string
	UsageJSON      string
	RemoteThreadID string
}

// CompleteActiveChatRun persists a reply only if the matching run is still active
// in the session. A delayed completion cannot change the transcript or native thread.
func (s *Store) CompleteActiveChatRun(ctx context.Context, sessionID, runID string, completion ChatRunCompletion) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()

	now := time.Now().Unix()
	result, err := tx.ExecContext(ctx, `
		UPDATE runs SET status = ?, error = NULL, usage_json = ?, finished_at = ?, updated_at = ?
		WHERE id = ? AND session_id = ? AND status IN ('queued','running')
	`, RunSucceeded, nullString(completion.UsageJSON), now, now, runID, sessionID)
	if err != nil {
		return false, err
	}
	updated, err := result.RowsAffected()
	if err != nil || updated == 0 {
		return false, err
	}
	if _, err := insertMessage(ctx, tx, sessionID, "assistant", completion.Content, completion.UsageJSON, now); err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE sessions SET remote_thread_id = COALESCE(NULLIF(?, ''), remote_thread_id), updated_at = ? WHERE id = ?
	`, completion.RemoteThreadID, now, sessionID); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

// FailActiveChatRun records native usage only for the chat that owned the
// attempt. Duplicate errors cannot replace a terminal result.
func (s *Store) FailActiveChatRun(ctx context.Context, sessionID, runID, status, reason, usageJSON string) (bool, error) {
	now := time.Now().Unix()
	result, err := s.db.ExecContext(ctx, `
		UPDATE runs SET status = ?, error = ?, usage_json = ?, finished_at = ?, updated_at = ?
		WHERE id = ? AND session_id = ? AND status IN ('queued','running')
	`, status, nullString(reason), nullString(usageJSON), now, now, runID, sessionID)
	if err != nil {
		return false, err
	}
	updated, err := result.RowsAffected()
	return updated > 0, err
}

type ChatRunCancellation struct {
	PromptID       string
	Reason         string
	UsageJSON      string
	ObservedThread string
}

func (s *Store) CancelActiveChatRun(ctx context.Context, sessionID, runID string, receipt ChatRunCancellation) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()

	now := time.Now().Unix()
	result, err := tx.ExecContext(ctx, `
		UPDATE runs SET status = ?, error = ?, usage_json = ?, finished_at = ?, updated_at = ?
		WHERE id = ? AND session_id = ? AND prompt_id = ? AND status IN ('queued','running')
	`, RunCanceled, nullString(receipt.Reason), nullString(receipt.UsageJSON), now, now, runID, sessionID, receipt.PromptID)
	if err != nil {
		return false, err
	}
	updated, err := result.RowsAffected()
	if err != nil || updated == 0 {
		return false, err
	}
	if receipt.ObservedThread != "" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE sessions SET remote_thread_id = ?, updated_at = ?
			WHERE id = ? AND COALESCE(runtime, '') = '' AND COALESCE(remote_thread_id, '') = ''
		`, receipt.ObservedThread, now, sessionID); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

// ListChatUsageRuns reads only the terminal run snapshots. Assistant message
// copies of the same usage are intentionally excluded.
func (s *Store) ListChatUsageRuns(ctx context.Context, sessionID string, beforeCreatedAt int64, beforeID string, limit int) ([]Run, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, prompt_id, status, created_at, COALESCE(finished_at, 0),
		       CASE WHEN length(usage_json) <= 16384 THEN usage_json ELSE '' END
		FROM runs
		WHERE session_id = ? AND status IN ('succeeded', 'failed', 'canceled')
		  AND (created_at, id) < (?, ?)
		ORDER BY created_at DESC, id DESC
		LIMIT ?
	`, sessionID, beforeCreatedAt, beforeID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var runs []Run
	for rows.Next() {
		var run Run
		if err := rows.Scan(&run.ID, &run.PromptID, &run.Status, &run.CreatedAt, &run.FinishedAt, &run.UsageJSON); err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	return runs, rows.Err()
}
