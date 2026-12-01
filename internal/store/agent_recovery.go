package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// SettleInterruptedAgentWork persists terminal observations together. Ready
// work keeps its place during transport recovery, and claimed work is never replayed.
func (s *Store) SettleInterruptedAgentWork(ctx context.Context, agentID, reason string) ([]OrchestrationEvent, error) {
	if agentID == "" {
		return nil, errors.New("agent id is required")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	events, err := settleInterruptedAgentWorkTx(ctx, tx, agentID, reason, time.Now().Unix(), false)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return events, nil
}

func settleInterruptedAgentWorkTx(ctx context.Context, tx *sql.Tx, agentID, reason string, now int64, deleted bool) ([]OrchestrationEvent, error) {
	if _, err := recoverTaskGraphsTx(ctx, tx, agentID, reason, now); err != nil {
		return nil, err
	}
	if err := failOrchestrationMessagesForAgentTx(ctx, tx, agentID, reason+"; instruction delivery uncertain, automatic retry disabled"); err != nil {
		return nil, err
	}
	if _, err := failActiveChatRunsForAgent(ctx, tx, agentID, reason, now); err != nil {
		return nil, err
	}
	events, err := settleCancelingOrchestrationRunsTx(ctx, tx, agentID, reason, now)
	if err != nil {
		return nil, err
	}
	if deleted {
		if err := blockRemainingDeletedAgentTasksTx(ctx, tx, agentID, reason, now); err != nil {
			return nil, err
		}
	}
	failed, err := failActiveOrchestrationRunsTx(ctx, tx, agentID, reason, now)
	if err != nil {
		return nil, err
	}
	for _, run := range failed {
		events = append(events, run.event)
	}
	return events, nil
}
