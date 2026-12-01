package store

import (
	"context"
	"database/sql"
	"errors"
)

type ProjectDispatchPolicy struct {
	Paused   bool  `json:"paused"`
	Revision int64 `json:"revision"`
}

var ErrProjectDispatchPaused = errors.New("workspace project dispatch is paused")

func readProjectDispatchPolicy(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, uid string) (ProjectDispatchPolicy, error) {
	var policy ProjectDispatchPolicy
	err := q.QueryRowContext(ctx, `SELECT paused, revision FROM project_dispatch_policies WHERE user_id = ?`, uid).
		Scan(&policy.Paused, &policy.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		return ProjectDispatchPolicy{Revision: 1}, nil
	}
	return policy, err
}

func (s *Store) ProjectDispatchPolicy(ctx context.Context, uid string) (ProjectDispatchPolicy, error) {
	return readProjectDispatchPolicy(ctx, s.db, uid)
}

func (s *Store) SetProjectDispatchPolicy(ctx context.Context, uid string, expectedRevision int64, paused bool) (ProjectDispatchPolicy, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectDispatchPolicy{}, err
	}
	defer tx.Rollback()
	policy, err := readProjectDispatchPolicy(ctx, tx, uid)
	if err != nil {
		return ProjectDispatchPolicy{}, err
	}
	if policy.Revision != expectedRevision {
		return ProjectDispatchPolicy{}, ErrConflict
	}
	if policy.Paused == paused {
		return policy, tx.Commit()
	}
	policy.Paused = paused
	policy.Revision++
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_dispatch_policies (user_id, paused, revision) VALUES (?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET paused = excluded.paused, revision = excluded.revision`, uid, policy.Paused, policy.Revision); err != nil {
		return ProjectDispatchPolicy{}, err
	}
	return policy, tx.Commit()
}
