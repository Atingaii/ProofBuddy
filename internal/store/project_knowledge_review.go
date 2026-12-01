package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

const (
	MinKnowledgeReviewInterval = 24 * 60 * 60
	MaxKnowledgeReviewInterval = 30 * MinKnowledgeReviewInterval
	knowledgeReviewPageSize    = 32
	KnowledgeReviewTickLimit   = 8
)

type KnowledgeReviewPolicy struct {
	Enabled         bool  `json:"enabled"`
	Revision        int64 `json:"revision"`
	IntervalSeconds int64 `json:"intervalSeconds"`
	NextAt          int64 `json:"nextAt"`
}

type KnowledgeReviewSweep struct {
	ID             string `json:"id"`
	PolicyRevision int64  `json:"policyRevision"`
	ScheduledAt    int64  `json:"scheduledAt"`
	StartedAt      int64  `json:"startedAt"`
	FinishedAt     int64  `json:"finishedAt"`
	Scanned        int    `json:"scanned"`
	Created        int    `json:"created"`
	State          string `json:"state"`
}

type KnowledgeReviewTarget struct {
	KnowledgeReviewCursor
	UserID   string
	Username string
}

type KnowledgeReviewCursor struct {
	NextAt    int64
	ProjectID string
}

var ErrKnowledgeReviewInterval = errors.New("knowledge review interval is out of range")

func (s *Store) migrateProjectKnowledgeReview(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, ddl := range []string{
		`CREATE TABLE IF NOT EXISTS project_knowledge_review_policies (
			project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
			enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
			revision INTEGER NOT NULL CHECK (revision >= 1),
			interval_seconds INTEGER NOT NULL CHECK (interval_seconds > 0),
			next_at INTEGER NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_project_knowledge_review_due
			ON project_knowledge_review_policies(next_at, project_id) WHERE enabled = 1`,
		`CREATE TABLE IF NOT EXISTS project_knowledge_review_sweeps (
			id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
			policy_revision INTEGER NOT NULL, scheduled_at INTEGER NOT NULL,
			started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL DEFAULT 0,
			last_entry_id TEXT NOT NULL DEFAULT '', scanned INTEGER NOT NULL DEFAULT 0,
			created INTEGER NOT NULL DEFAULT 0,
			state TEXT NOT NULL CHECK (state IN ('scanning','completed','canceled')),
			UNIQUE(project_id, policy_revision, scheduled_at)
		)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_project_knowledge_review_active
			ON project_knowledge_review_sweeps(project_id) WHERE state = 'scanning'`,
		`CREATE INDEX IF NOT EXISTS idx_project_knowledge_review_sweeps
			ON project_knowledge_review_sweeps(project_id, scheduled_at DESC, id DESC)`,
		`CREATE TABLE IF NOT EXISTS project_knowledge_review_proposals (
			id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
			entry_id TEXT NOT NULL, base_version INTEGER NOT NULL,
			requirement_id TEXT NOT NULL, source_version INTEGER NOT NULL, target_version INTEGER NOT NULL,
			sweep_id TEXT NOT NULL REFERENCES project_knowledge_review_sweeps(id) ON DELETE CASCADE,
			created_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
			applied_version INTEGER, decided_at INTEGER NOT NULL DEFAULT 0,
			UNIQUE(entry_id, base_version, target_version),
			FOREIGN KEY (entry_id, base_version) REFERENCES project_knowledge_versions(entry_id, version) ON DELETE CASCADE,
			FOREIGN KEY (entry_id, applied_version) REFERENCES project_knowledge_versions(entry_id, version),
			FOREIGN KEY (requirement_id, source_version) REFERENCES requirement_revisions(requirement_id, version),
			FOREIGN KEY (requirement_id, target_version) REFERENCES requirement_revisions(requirement_id, version),
			CHECK ((state = 'approved' AND applied_version IS NOT NULL)
				OR (state IN ('pending','rejected') AND applied_version IS NULL))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_project_knowledge_review_proposals
			ON project_knowledge_review_proposals(project_id, created_at DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_project_knowledge_review_pending
			ON project_knowledge_review_proposals(project_id, created_at DESC, id DESC) WHERE state = 'pending'`,
	} {
		if _, err := tx.ExecContext(ctx, ddl); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func scanKnowledgeReviewPolicy(row *sql.Row) (KnowledgeReviewPolicy, error) {
	var p KnowledgeReviewPolicy
	err := row.Scan(&p.Enabled, &p.Revision, &p.IntervalSeconds, &p.NextAt)
	if errors.Is(err, sql.ErrNoRows) {
		return KnowledgeReviewPolicy{Revision: 1, IntervalSeconds: 7 * MinKnowledgeReviewInterval}, nil
	}
	return p, err
}

const knowledgeReviewPolicySelect = `SELECT enabled, revision, interval_seconds, next_at
	FROM project_knowledge_review_policies WHERE project_id = ?`

func (s *Store) KnowledgeReviewPolicy(ctx context.Context, uid, projectID string) (KnowledgeReviewPolicy, error) {
	if _, err := s.ProjectByID(ctx, uid, projectID); err != nil {
		return KnowledgeReviewPolicy{}, err
	}
	return scanKnowledgeReviewPolicy(s.db.QueryRowContext(ctx, knowledgeReviewPolicySelect, projectID))
}

func (s *Store) SetKnowledgeReviewPolicy(ctx context.Context, uid, projectID string, change KnowledgeReviewPolicy, now time.Time) (KnowledgeReviewPolicy, error) {
	if change.IntervalSeconds < MinKnowledgeReviewInterval || change.IntervalSeconds > MaxKnowledgeReviewInterval {
		return KnowledgeReviewPolicy{}, ErrKnowledgeReviewInterval
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return KnowledgeReviewPolicy{}, err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, uid, projectID); err != nil {
		return KnowledgeReviewPolicy{}, err
	}
	current, err := scanKnowledgeReviewPolicy(tx.QueryRowContext(ctx, knowledgeReviewPolicySelect, projectID))
	if err != nil {
		return KnowledgeReviewPolicy{}, err
	}
	if current.Revision != change.Revision {
		return current, ErrConflict
	}
	if current.Enabled == change.Enabled && current.IntervalSeconds == change.IntervalSeconds {
		return current, tx.Commit()
	}

	change.Revision++
	change.NextAt = 0
	if change.Enabled {
		change.NextAt = now.Unix() + change.IntervalSeconds
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_knowledge_review_policies
		(project_id, enabled, revision, interval_seconds, next_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(project_id) DO UPDATE SET enabled = excluded.enabled, revision = excluded.revision,
		interval_seconds = excluded.interval_seconds, next_at = excluded.next_at`,
		projectID, change.Enabled, change.Revision, change.IntervalSeconds, change.NextAt); err != nil {
		return KnowledgeReviewPolicy{}, err
	}
	if err := cancelKnowledgeReviewSweep(ctx, tx, projectID, now.Unix()); err != nil {
		return KnowledgeReviewPolicy{}, err
	}
	return change, tx.Commit()
}

func cancelKnowledgeReviewSweep(ctx context.Context, tx *sql.Tx, projectID string, finishedAt int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE project_knowledge_review_sweeps
		SET state = 'canceled', finished_at = MAX(?, started_at) WHERE project_id = ? AND state = 'scanning'`, finishedAt, projectID)
	return err
}

func (s *Store) ListKnowledgeReviewSweeps(ctx context.Context, uid, projectID, beforeID string) ([]KnowledgeReviewSweep, error) {
	if _, err := s.ProjectByID(ctx, uid, projectID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, policy_revision, scheduled_at, started_at,
		finished_at, scanned, created, state FROM project_knowledge_review_sweeps
		WHERE project_id = ? AND (? = '' OR (scheduled_at, id) < (
			SELECT scheduled_at, id FROM project_knowledge_review_sweeps WHERE project_id = ? AND id = ?
		)) ORDER BY scheduled_at DESC, id DESC LIMIT ?`, projectID, beforeID, projectID, beforeID, ProjectPageSize+1)
	return readProjectRows(rows, err, func(row interface{ Scan(...any) error }) (KnowledgeReviewSweep, error) {
		var sweep KnowledgeReviewSweep
		err := row.Scan(&sweep.ID, &sweep.PolicyRevision, &sweep.ScheduledAt, &sweep.StartedAt,
			&sweep.FinishedAt, &sweep.Scanned, &sweep.Created, &sweep.State)
		return sweep, err
	})
}

const dueKnowledgeReviewsQuery = `SELECT plan.next_at, p.id, p.user_id, u.username
		FROM project_knowledge_review_policies plan
		JOIN projects p ON p.id = plan.project_id JOIN users u ON u.id = p.user_id
		LEFT JOIN project_dispatch_policies dispatch ON dispatch.user_id = p.user_id
		WHERE (plan.next_at, plan.project_id) > (?, ?) AND plan.enabled = 1 AND plan.next_at <= ?
		AND p.archived_at = 0 AND COALESCE(dispatch.paused, 0) = 0
		ORDER BY plan.next_at, plan.project_id LIMIT ?`

// DueKnowledgeReviews reads beyond the execution limit so owners outside the
// rollout do not consume an eligible project's execution slot.
func (s *Store) DueKnowledgeReviews(ctx context.Context, after KnowledgeReviewCursor, now time.Time) ([]KnowledgeReviewTarget, bool, error) {
	const candidatesPerTick = 4 * KnowledgeReviewTickLimit
	rows, err := s.db.QueryContext(ctx, dueKnowledgeReviewsQuery, after.NextAt, after.ProjectID, now.Unix(), candidatesPerTick+1)
	targets, err := readProjectRows(rows, err, func(row interface{ Scan(...any) error }) (KnowledgeReviewTarget, error) {
		var target KnowledgeReviewTarget
		err := row.Scan(&target.NextAt, &target.ProjectID, &target.UserID, &target.Username)
		return target, err
	})
	if len(targets) > candidatesPerTick {
		return targets[:candidatesPerTick], true, err
	}
	return targets, false, err
}

// AdvanceKnowledgeReview inspects one page. The sweep, cursor and proposals
// commit together, so a failed or interrupted transaction can be retried.
func (s *Store) AdvanceKnowledgeReview(ctx context.Context, uid, projectID string, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, uid, projectID); err != nil {
		return err
	}
	policy, err := scanKnowledgeReviewPolicy(tx.QueryRowContext(ctx, knowledgeReviewPolicySelect, projectID))
	if err != nil {
		return err
	}
	if !policy.Enabled || policy.NextAt > now.Unix() {
		return nil
	}
	if policy.IntervalSeconds <= 0 {
		return ErrKnowledgeReviewInterval
	}
	dispatch, err := readProjectDispatchPolicy(ctx, tx, uid)
	if err != nil || dispatch.Paused {
		return err
	}
	var sweep KnowledgeReviewSweep
	var cursor string
	err = tx.QueryRowContext(ctx, `SELECT id, scheduled_at, last_entry_id
		FROM project_knowledge_review_sweeps WHERE project_id = ? AND state = 'scanning'`, projectID).
		Scan(&sweep.ID, &sweep.ScheduledAt, &cursor)
	if errors.Is(err, sql.ErrNoRows) {
		sweep.ID = NewID("krs")
		sweep.ScheduledAt = policy.NextAt + (now.Unix()-policy.NextAt)/policy.IntervalSeconds*policy.IntervalSeconds
		_, err = tx.ExecContext(ctx, `INSERT INTO project_knowledge_review_sweeps
			(id, project_id, policy_revision, scheduled_at, started_at, state) VALUES (?, ?, ?, ?, ?, 'scanning')`,
			sweep.ID, projectID, policy.Revision, sweep.ScheduledAt, now.Unix())
	}
	if err != nil {
		return err
	}
	scanned, created, cursor, err := scanKnowledgeReviewPage(ctx, tx, projectID, sweep.ID, cursor, now.Unix())
	if err != nil {
		return err
	}
	sweep.State = "scanning"
	if scanned < knowledgeReviewPageSize {
		sweep.State, sweep.FinishedAt = "completed", now.Unix()
		if _, err := tx.ExecContext(ctx, `UPDATE project_knowledge_review_policies
			SET next_at = ? WHERE project_id = ?`, sweep.ScheduledAt+policy.IntervalSeconds, projectID); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE project_knowledge_review_sweeps
		SET state = ?, finished_at = ?, last_entry_id = ?, scanned = scanned + ?, created = created + ?
		WHERE id = ?`, sweep.State, sweep.FinishedAt, cursor, scanned, created, sweep.ID); err != nil {
		return err
	}
	return tx.Commit()
}

func scanKnowledgeReviewPage(ctx context.Context, tx *sql.Tx, projectID, sweepID, cursor string, now int64) (int, int, string, error) {
	type entry struct {
		id, requirementID                         string
		baseVersion, sourceVersion, targetVersion int
	}
	rows, err := tx.QueryContext(ctx, `SELECT k.id, k.approved_version, COALESCE(r.id, ''),
		COALESCE(v.source_version, 0), COALESCE(r.current_version, 0)
		FROM (SELECT id, latest_version, approved_version FROM project_knowledge
			WHERE project_id = ? AND id > ? ORDER BY id LIMIT ?) k
		LEFT JOIN project_knowledge_versions v ON v.entry_id = k.id AND v.version = k.approved_version
			AND k.latest_version = k.approved_version AND v.withdrawn = 0
		LEFT JOIN project_requirements r ON r.id = v.source_requirement_id AND r.project_id = ?
		ORDER BY k.id`, projectID, cursor, knowledgeReviewPageSize, projectID)
	entries, err := readProjectRows(rows, err, func(row interface{ Scan(...any) error }) (entry, error) {
		var item entry
		err := row.Scan(&item.id, &item.baseVersion, &item.requirementID, &item.sourceVersion, &item.targetVersion)
		return item, err
	})
	if err != nil {
		return 0, 0, "", err
	}
	created := 0
	for _, item := range entries {
		cursor = item.id
		if item.targetVersion <= item.sourceVersion {
			continue
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO project_knowledge_review_proposals
			(id, project_id, entry_id, base_version, requirement_id, source_version, target_version, sweep_id, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(entry_id, base_version, target_version) DO NOTHING`,
			NewID("krp"), projectID, item.id, item.baseVersion, item.requirementID,
			item.sourceVersion, item.targetVersion, sweepID, now)
		if err != nil {
			return 0, 0, "", err
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return 0, 0, "", err
		}
		created += int(affected)
	}
	return len(entries), created, cursor, nil
}
