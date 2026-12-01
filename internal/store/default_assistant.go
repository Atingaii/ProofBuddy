package store

import (
	"context"
	"errors"
	"time"
)

const selectDefaultAssistant = `SELECT se.id, se.agent_id, se.user_id, COALESCE(se.title,''), COALESCE(se.remote_thread_id,''),
	se.runtime, se.created_at, se.updated_at FROM default_assistants a JOIN sessions se ON se.id = a.session_id AND se.user_id = a.user_id WHERE a.user_id = ?`

func (s *Store) migrateDefaultAssistant(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS default_assistants (
		user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE
	)`)
	return err
}

func (s *Store) DefaultAssistant(ctx context.Context, uid string) (Session, error) {
	return scanSession(s.db.QueryRowContext(ctx, selectDefaultAssistant, uid))
}

func (s *Store) CreateDefaultAssistant(ctx context.Context, uid, agentID, runtime string) (Session, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Session{}, false, err
	}
	defer tx.Rollback()
	existing, err := scanSession(tx.QueryRowContext(ctx, selectDefaultAssistant, uid))
	if err == nil {
		if existing.AgentID != agentID || existing.Runtime != runtime {
			return Session{}, false, ErrConflict
		}
		return existing, false, tx.Commit()
	}
	if !errors.Is(err, ErrNotFound) {
		return Session{}, false, err
	}
	var owned bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM agents WHERE id = ? AND user_id = ? AND deleted_at IS NULL)`, agentID, uid).Scan(&owned); err != nil {
		return Session{}, false, err
	}
	if !owned {
		return Session{}, false, ErrNotFound
	}
	now := time.Now().Unix()
	session := Session{ID: NewID("ses"), AgentID: agentID, UserID: uid, Title: "Assistant", Runtime: runtime, CreatedAt: now, UpdatedAt: now}
	if _, err := tx.ExecContext(ctx, `INSERT INTO sessions (id, agent_id, user_id, title, runtime, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		session.ID, session.AgentID, session.UserID, session.Title, session.Runtime, session.CreatedAt, session.UpdatedAt); err != nil {
		return Session{}, false, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO default_assistants (user_id, session_id) VALUES (?, ?)`, uid, session.ID); err != nil {
		return Session{}, false, err
	}
	return session, true, tx.Commit()
}
