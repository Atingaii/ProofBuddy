package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"time"
)

type ProjectSchedule struct {
	ID                 string `json:"id"`
	ProjectID          string `json:"projectId"`
	TaskID             string `json:"taskId"`
	RequirementVersion int    `json:"requirementVersion"`
	Prompt             string `json:"prompt"`
	MaxTurns           int    `json:"maxTurns"`
	IntervalSeconds    int64  `json:"intervalSeconds"`
	Revision           int64  `json:"revision"`
	Enabled            bool   `json:"enabled"`
	NextAt             int64  `json:"nextAt,omitempty"`
	CreatedAt          int64  `json:"createdAt"`
}

type ProjectScheduleOccurrence struct {
	ID                 string `json:"id"`
	ScheduleID         string `json:"scheduleId"`
	ScheduleRevision   int64  `json:"scheduleRevision"`
	ScheduledAt        int64  `json:"scheduledAt,omitempty"`
	RequirementVersion int    `json:"requirementVersion"`
	Prompt             string `json:"prompt"`
	MaxTurns           int    `json:"maxTurns"`
	State              string `json:"state"`
	RunID              string `json:"runId,omitempty"`
	PromptSeq          int64  `json:"promptSeq,omitempty"`
	Reason             string `json:"reason,omitempty"`
	CreatedAt          int64  `json:"createdAt"`
	NextAttemptAt      int64  `json:"nextAttemptAt,omitempty"`
	Attempts           int    `json:"attempts"`
}

type ProjectScheduleUpdate struct {
	ExpectedRevision   int64   `json:"expectedRevision"`
	RequirementVersion *int    `json:"requirementVersion"`
	Prompt             *string `json:"prompt"`
	MaxTurns           *int    `json:"maxTurns"`
	IntervalSeconds    *int64  `json:"intervalSeconds"`
	Enabled            *bool   `json:"enabled"`
}

const projectScheduleColumns = `id, project_id, task_id, requirement_version, prompt, max_turns, interval_seconds, revision, enabled, next_at, created_at`
const projectScheduleOccurrenceColumns = `id, schedule_id, schedule_revision, COALESCE(scheduled_at,0), requirement_version, prompt, max_turns, state, run_id, prompt_seq, reason, created_at, next_attempt_at, attempts`

var ErrProjectScheduleInvalid = errors.New("invalid project schedule interval or run limits")
var ErrProjectScheduleRevision = errors.New("the schedule has changed")
var ErrProjectScheduleDisabled = errors.New("the schedule is paused")
var ErrProjectScheduleClosed = errors.New("the occurrence is no longer waiting for dispatch")
var ErrProjectScheduleRequestConflict = errors.New("the request id belongs to a different schedule")
var ErrProjectScheduleUnbounded = errors.New("the existing run does not have a bounded execution policy")

func (s *Store) migrateProjectSchedules(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, statement := range []string{
		`CREATE TABLE IF NOT EXISTS project_schedules (
			id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
			task_id TEXT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
			requirement_version INTEGER NOT NULL, prompt TEXT NOT NULL, max_turns INTEGER NOT NULL CHECK(max_turns > 0),
			interval_seconds INTEGER NOT NULL CHECK(interval_seconds > 0), revision INTEGER NOT NULL DEFAULT 1,
			enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)), next_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
			create_request_id TEXT NOT NULL, create_request_digest TEXT NOT NULL, UNIQUE(project_id, create_request_id)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_project_schedules_due ON project_schedules(next_at, id) WHERE enabled = 1`,
		`CREATE INDEX IF NOT EXISTS idx_project_schedules_project ON project_schedules(project_id)`,
		`CREATE TABLE IF NOT EXISTS project_schedule_occurrences (
			id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL REFERENCES project_schedules(id) ON DELETE CASCADE,
			schedule_revision INTEGER NOT NULL, scheduled_at INTEGER, manual_request_id TEXT,
			requirement_version INTEGER NOT NULL, prompt TEXT NOT NULL, max_turns INTEGER NOT NULL,
			state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','deferred','accepted','blocked','canceled')),
			created_at INTEGER NOT NULL, next_attempt_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
			run_id TEXT NOT NULL DEFAULT '', prompt_seq INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '',
			CHECK((scheduled_at IS NULL) != (manual_request_id IS NULL)),
			UNIQUE(schedule_id, scheduled_at), UNIQUE(schedule_id, manual_request_id)
		)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_project_schedule_pending_slot ON project_schedule_occurrences(schedule_id)
			WHERE scheduled_at IS NOT NULL AND state IN ('pending','deferred')`,
		`CREATE INDEX IF NOT EXISTS idx_project_schedule_next_attempt ON project_schedule_occurrences(next_attempt_at, id)
			WHERE state IN ('pending','deferred')`,
		`CREATE INDEX IF NOT EXISTS idx_project_schedule_inbox_offline ON project_schedule_occurrences(schedule_id, schedule_revision)
			WHERE state = 'deferred' AND reason = 'AGENT_OFFLINE'`,
		`CREATE TABLE IF NOT EXISTS project_dispatch_policies (
			user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
			paused INTEGER NOT NULL CHECK (paused IN (0, 1)), revision INTEGER NOT NULL CHECK (revision >= 1)
		)`,
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate project schedules: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE project_schedules ADD COLUMN auto_paused_occurrence_id TEXT`); err != nil && !isDuplicateColumn(err) {
		return fmt.Errorf("migrate project schedule pause provenance: %w", err)
	}
	return tx.Commit()
}

func scanProjectSchedule(row interface{ Scan(...any) error }) (ProjectSchedule, error) {
	var item ProjectSchedule
	err := row.Scan(&item.ID, &item.ProjectID, &item.TaskID, &item.RequirementVersion, &item.Prompt,
		&item.MaxTurns, &item.IntervalSeconds, &item.Revision, &item.Enabled, &item.NextAt, &item.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return item, err
}

func scanProjectScheduleOccurrence(row interface{ Scan(...any) error }) (ProjectScheduleOccurrence, error) {
	var item ProjectScheduleOccurrence
	err := row.Scan(&item.ID, &item.ScheduleID, &item.ScheduleRevision, &item.ScheduledAt, &item.RequirementVersion,
		&item.Prompt, &item.MaxTurns, &item.State, &item.RunID, &item.PromptSeq, &item.Reason, &item.CreatedAt, &item.NextAttemptAt, &item.Attempts)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return item, err
}

func validProjectSchedule(input ProjectSchedule, now time.Time) bool {
	return input.IntervalSeconds > 0 && input.MaxTurns > 0 && input.RequirementVersion >= 0 && now.Unix() <= math.MaxInt64-input.IntervalSeconds
}

func (s *Store) CreateProjectSchedule(ctx context.Context, uid string, input ProjectSchedule, requestID, digest string, now time.Time) (ProjectSchedule, bool, error) {
	if requestID == "" || digest == "" || !validProjectSchedule(input, now) {
		return ProjectSchedule{}, false, ErrProjectScheduleInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectSchedule{}, false, err
	}
	defer tx.Rollback()
	scope, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, uid, input.ProjectID, input.TaskID))
	if err != nil {
		return ProjectSchedule{}, false, err
	}
	var existingID, existingDigest string
	err = tx.QueryRowContext(ctx, `SELECT id, create_request_digest FROM project_schedules WHERE project_id = ? AND create_request_id = ?`, input.ProjectID, requestID).
		Scan(&existingID, &existingDigest)
	if err == nil {
		if existingDigest != digest {
			return ProjectSchedule{}, false, ErrProjectScheduleRequestConflict
		}
		existing, err := ownedProjectSchedule(ctx, tx, uid, input.ProjectID, existingID)
		return existing, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return ProjectSchedule{}, false, err
	}
	if err := authorizeProjectSchedule(ctx, tx, scope, input.RequirementVersion); err != nil {
		return ProjectSchedule{}, false, err
	}
	input.ID, input.Revision, input.CreatedAt, input.NextAt = NewID("psc"), 1, now.Unix(), 0
	if input.Enabled {
		input.NextAt = input.CreatedAt + input.IntervalSeconds
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO project_schedules (`+projectScheduleColumns+`, create_request_id, create_request_digest)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		input.ID, input.ProjectID, input.TaskID, input.RequirementVersion, input.Prompt, input.MaxTurns,
		input.IntervalSeconds, input.Revision, input.Enabled, input.NextAt, input.CreatedAt, requestID, digest)
	if err != nil {
		return ProjectSchedule{}, false, err
	}
	return input, true, tx.Commit()
}

func authorizeProjectSchedule(ctx context.Context, tx *sql.Tx, scope ProjectTaskExecution, requirementVersion int) error {
	if scope.Archived {
		return ErrProjectArchived
	}
	if scope.RequirementVersion != requirementVersion {
		return ErrConflict
	}
	if scope.RunID == "" {
		return nil
	}
	var mode string
	if err := tx.QueryRowContext(ctx, `SELECT execution_mode FROM orchestration_runs WHERE id = ? AND delete_requested = 0`, scope.RunID).Scan(&mode); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if mode != "bounded" {
		return ErrProjectScheduleUnbounded
	}
	return nil
}

// QueueDueProjectSchedule persists the latest due slot and advances its clock
// atomically. A pending slot keeps its original identity for prompt recovery.
// Reconcile a slot from an earlier revision before advancing the new schedule.
func (s *Store) QueueDueProjectSchedule(ctx context.Context, now time.Time) (ProjectScheduleOccurrence, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectScheduleOccurrence{}, err
	}
	defer tx.Rollback()
	due, err := scanProjectSchedule(tx.QueryRowContext(ctx, `SELECT `+projectScheduleColumns+` FROM project_schedules
		WHERE enabled = 1 AND next_at <= ? AND EXISTS (
			SELECT 1 FROM projects p LEFT JOIN project_dispatch_policies policy ON policy.user_id = p.user_id
			WHERE p.id = project_schedules.project_id AND p.archived_at = 0 AND COALESCE(policy.paused, 0) = 0)
		AND NOT EXISTS (SELECT 1 FROM project_schedule_occurrences pending
			WHERE pending.schedule_id = project_schedules.id AND pending.scheduled_at IS NOT NULL
			AND pending.state IN ('pending','deferred') AND pending.schedule_revision != project_schedules.revision)
		ORDER BY next_at, id LIMIT 1`, now.Unix()))
	if err != nil {
		return ProjectScheduleOccurrence{}, err
	}
	scheduledAt := due.NextAt + (now.Unix()-due.NextAt)/due.IntervalSeconds*due.IntervalSeconds
	if scheduledAt > math.MaxInt64-due.IntervalSeconds {
		return ProjectScheduleOccurrence{}, ErrProjectScheduleInvalid
	}
	if _, err := tx.ExecContext(ctx, `UPDATE project_schedules SET next_at = ? WHERE id = ?`, scheduledAt+due.IntervalSeconds, due.ID); err != nil {
		return ProjectScheduleOccurrence{}, err
	}
	item, err := scanProjectScheduleOccurrence(tx.QueryRowContext(ctx, `SELECT `+projectScheduleOccurrenceColumns+` FROM project_schedule_occurrences
		WHERE schedule_id = ? AND scheduled_at IS NOT NULL AND state IN ('pending','deferred')`, due.ID))
	if err == nil {
		return item, tx.Commit()
	}
	if !errors.Is(err, ErrNotFound) {
		return ProjectScheduleOccurrence{}, err
	}
	item, err = insertProjectScheduleOccurrence(ctx, tx, due, scheduledAt, "", now)
	if err != nil {
		return ProjectScheduleOccurrence{}, err
	}
	return item, tx.Commit()
}

func insertProjectScheduleOccurrence(ctx context.Context, tx *sql.Tx, schedule ProjectSchedule, scheduledAt int64, manualID string, now time.Time) (ProjectScheduleOccurrence, error) {
	item := ProjectScheduleOccurrence{
		ID: NewID("pso"), ScheduleID: schedule.ID, ScheduleRevision: schedule.Revision, ScheduledAt: scheduledAt,
		RequirementVersion: schedule.RequirementVersion, Prompt: schedule.Prompt, MaxTurns: schedule.MaxTurns,
		State: "pending", CreatedAt: now.Unix(), NextAttemptAt: now.Unix(),
	}
	slot := sql.NullInt64{Int64: scheduledAt, Valid: manualID == ""}
	manual := sql.NullString{String: manualID, Valid: manualID != ""}
	_, err := tx.ExecContext(ctx, `INSERT INTO project_schedule_occurrences
		(id, schedule_id, schedule_revision, scheduled_at, manual_request_id, requirement_version, prompt, max_turns, created_at, next_attempt_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, item.ID, item.ScheduleID, item.ScheduleRevision, slot, manual,
		item.RequirementVersion, item.Prompt, item.MaxTurns, item.CreatedAt, item.NextAttemptAt)
	return item, err
}

func ownedProjectSchedule(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, uid, projectID, scheduleID string) (ProjectSchedule, error) {
	return scanProjectSchedule(q.QueryRowContext(ctx, `SELECT `+projectScheduleColumns+` FROM project_schedules
		WHERE id = ? AND project_id = ? AND EXISTS (SELECT 1 FROM projects WHERE id = project_schedules.project_id AND user_id = ?)`, scheduleID, projectID, uid))
}

func (s *Store) ProjectSchedule(ctx context.Context, uid, projectID, scheduleID string) (ProjectSchedule, error) {
	return ownedProjectSchedule(ctx, s.db, uid, projectID, scheduleID)
}

func (s *Store) ListProjectSchedules(ctx context.Context, uid, projectID, before string) ([]ProjectSchedule, error) {
	if _, err := s.ProjectByID(ctx, uid, projectID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+projectScheduleColumns+` FROM project_schedules WHERE project_id = ?
		AND (? = '' OR rowid < (SELECT rowid FROM project_schedules WHERE project_id = ? AND id = ?))
		ORDER BY rowid DESC LIMIT ?`, projectID, before, projectID, before, ProjectPageSize+1)
	return readProjectRows(rows, err, scanProjectSchedule)
}

func (s *Store) UpdateProjectSchedule(ctx context.Context, uid, projectID, scheduleID string, change ProjectScheduleUpdate, now time.Time) (ProjectSchedule, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectSchedule{}, err
	}
	defer tx.Rollback()
	current, err := ownedProjectSchedule(ctx, tx, uid, projectID, scheduleID)
	if err != nil {
		return ProjectSchedule{}, err
	}
	if err := activeProject(ctx, tx, uid, projectID); err != nil {
		return ProjectSchedule{}, err
	}
	if change.ExpectedRevision != current.Revision {
		return ProjectSchedule{}, ErrProjectScheduleRevision
	}
	next := current
	if change.RequirementVersion != nil {
		next.RequirementVersion = *change.RequirementVersion
	}
	if change.Prompt != nil {
		next.Prompt = *change.Prompt
	}
	if change.MaxTurns != nil {
		next.MaxTurns = *change.MaxTurns
	}
	if change.IntervalSeconds != nil {
		next.IntervalSeconds = *change.IntervalSeconds
	}
	if change.Enabled != nil {
		next.Enabled = *change.Enabled
	}
	if !validProjectSchedule(next, now) {
		return ProjectSchedule{}, ErrProjectScheduleInvalid
	}
	if next.Enabled || next.RequirementVersion != current.RequirementVersion {
		scope, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, uid, projectID, current.TaskID))
		if err != nil {
			return ProjectSchedule{}, err
		}
		if err := authorizeProjectSchedule(ctx, tx, scope, next.RequirementVersion); err != nil {
			return ProjectSchedule{}, err
		}
	}
	if next == current {
		return current, nil
	}
	next.Revision++
	if !next.Enabled {
		next.NextAt = 0
	} else if !current.Enabled || next.IntervalSeconds != current.IntervalSeconds {
		next.NextAt = now.Unix() + next.IntervalSeconds
	}
	_, err = tx.ExecContext(ctx, `UPDATE project_schedules
		SET requirement_version = ?, prompt = ?, max_turns = ?, interval_seconds = ?, revision = ?, enabled = ?, next_at = ?, auto_paused_occurrence_id = NULL
		WHERE id = ?`, next.RequirementVersion, next.Prompt, next.MaxTurns, next.IntervalSeconds, next.Revision, next.Enabled, next.NextAt, scheduleID)
	if err != nil {
		return ProjectSchedule{}, err
	}
	if err := expediteProjectScheduleOccurrences(ctx, tx, scheduleID, now); err != nil {
		return ProjectSchedule{}, err
	}
	return next, tx.Commit()
}

func expediteProjectScheduleOccurrences(ctx context.Context, tx *sql.Tx, scheduleID string, now time.Time) error {
	_, err := tx.ExecContext(ctx, `UPDATE project_schedule_occurrences SET next_attempt_at = ?
		WHERE schedule_id = ? AND state IN ('pending','deferred') AND next_attempt_at > ?`, now.Unix(), scheduleID, now.Unix())
	return err
}

func (s *Store) QueueManualProjectSchedule(ctx context.Context, uid, projectID, scheduleID, requestID string, revision int64, now time.Time) (ProjectScheduleOccurrence, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectScheduleOccurrence{}, false, err
	}
	defer tx.Rollback()
	schedule, err := ownedProjectSchedule(ctx, tx, uid, projectID, scheduleID)
	if err != nil {
		return ProjectScheduleOccurrence{}, false, err
	}
	item, err := scanProjectScheduleOccurrence(tx.QueryRowContext(ctx, `SELECT `+projectScheduleOccurrenceColumns+` FROM project_schedule_occurrences
		WHERE schedule_id = ? AND manual_request_id = ?`, scheduleID, requestID))
	if err == nil {
		if item.ScheduleRevision != revision {
			return ProjectScheduleOccurrence{}, false, ErrProjectScheduleRevision
		}
		return item, false, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return ProjectScheduleOccurrence{}, false, err
	}
	if schedule.Revision != revision {
		return ProjectScheduleOccurrence{}, false, ErrProjectScheduleRevision
	}
	if !schedule.Enabled {
		return ProjectScheduleOccurrence{}, false, ErrProjectScheduleDisabled
	}
	scope, err := scanProjectTaskExecution(tx.QueryRowContext(ctx, projectTaskExecutionSelect+` WHERE p.user_id = ? AND p.id = ? AND t.id = ?`, uid, projectID, schedule.TaskID))
	if err != nil {
		return ProjectScheduleOccurrence{}, false, err
	}
	if scope.Archived {
		return ProjectScheduleOccurrence{}, false, ErrProjectArchived
	}
	policy, err := readProjectDispatchPolicy(ctx, tx, uid)
	if err != nil {
		return ProjectScheduleOccurrence{}, false, err
	}
	if policy.Paused {
		return ProjectScheduleOccurrence{}, false, ErrProjectDispatchPaused
	}
	item, err = insertProjectScheduleOccurrence(ctx, tx, schedule, 0, requestID, now)
	if err != nil {
		return ProjectScheduleOccurrence{}, false, err
	}
	return item, true, tx.Commit()
}

func (s *Store) ProjectScheduleOccurrence(ctx context.Context, uid, projectID, scheduleID, occurrenceID string) (ProjectScheduleOccurrence, error) {
	if _, err := s.ProjectSchedule(ctx, uid, projectID, scheduleID); err != nil {
		return ProjectScheduleOccurrence{}, err
	}
	return scanProjectScheduleOccurrence(s.db.QueryRowContext(ctx, `SELECT `+projectScheduleOccurrenceColumns+` FROM project_schedule_occurrences
		WHERE schedule_id = ? AND id = ?`, scheduleID, occurrenceID))
}

func (s *Store) ListProjectScheduleOccurrences(ctx context.Context, uid, projectID, scheduleID, before string) ([]ProjectScheduleOccurrence, error) {
	if _, err := s.ProjectSchedule(ctx, uid, projectID, scheduleID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+projectScheduleOccurrenceColumns+` FROM project_schedule_occurrences WHERE schedule_id = ?
		AND (? = '' OR rowid < (SELECT rowid FROM project_schedule_occurrences WHERE schedule_id = ? AND id = ?))
		ORDER BY rowid DESC LIMIT ?`, scheduleID, before, scheduleID, before, ProjectPageSize+1)
	return readProjectRows(rows, err, scanProjectScheduleOccurrence)
}

type ProjectScheduleDispatch struct {
	Occurrence      ProjectScheduleOccurrence
	UserID          string
	ProjectID       string
	TaskID          string
	AgentID         string
	Enabled         bool
	CurrentRevision int64
	Archived        bool
	DispatchPaused  bool
}

func (s *Store) NextProjectScheduleDispatch(ctx context.Context, now time.Time) (ProjectScheduleDispatch, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ProjectScheduleDispatch{}, err
	}
	defer tx.Rollback()
	item, err := scanProjectScheduleOccurrence(tx.QueryRowContext(ctx, `SELECT `+projectScheduleOccurrenceColumns+` FROM project_schedule_occurrences o
		WHERE state IN ('pending','deferred') AND next_attempt_at <= ? AND EXISTS (
			SELECT 1 FROM project_schedules s JOIN projects p ON p.id = s.project_id
			LEFT JOIN project_dispatch_policies policy ON policy.user_id = p.user_id
			WHERE s.id = o.schedule_id AND (COALESCE(policy.paused, 0) = 0 OR EXISTS (
				SELECT 1 FROM project_task_runs b JOIN project_task_prompt_requests r ON r.run_id = b.run_id
				WHERE b.task_id = s.task_id AND r.request_id = o.id)))
		ORDER BY next_attempt_at, id LIMIT 1`, now.Unix()))
	if err != nil {
		return ProjectScheduleDispatch{}, err
	}
	out := ProjectScheduleDispatch{Occurrence: item}
	err = tx.QueryRowContext(ctx, `SELECT p.user_id, p.id, s.task_id, p.agent_id, s.enabled, s.revision, p.archived_at != 0, COALESCE(policy.paused, 0)
		FROM project_schedules s JOIN projects p ON p.id = s.project_id
		LEFT JOIN project_dispatch_policies policy ON policy.user_id = p.user_id WHERE s.id = ?`, item.ScheduleID).
		Scan(&out.UserID, &out.ProjectID, &out.TaskID, &out.AgentID, &out.Enabled, &out.CurrentRevision, &out.Archived, &out.DispatchPaused)
	return out, err
}

// ResolveProjectScheduleOccurrence updates an occurrence that still needs a
// dispatch decision. An accepted receipt wins over later schedule changes.
func (s *Store) ResolveProjectScheduleOccurrence(ctx context.Context, item ProjectScheduleOccurrence, pause bool, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `UPDATE project_schedule_occurrences
		SET state = ?, run_id = ?, prompt_seq = ?, next_attempt_at = ?, attempts = ?, reason = ?
		WHERE schedule_id = ? AND id = ? AND state IN ('pending','deferred')`,
		item.State, item.RunID, item.PromptSeq, item.NextAttemptAt, item.Attempts, item.Reason, item.ScheduleID, item.ID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrProjectScheduleClosed
	}
	if pause {
		res, err := tx.ExecContext(ctx, `UPDATE project_schedules
			SET enabled = 0, revision = revision + 1, next_at = 0, auto_paused_occurrence_id = ?
			WHERE id = ? AND revision = ? AND enabled = 1`, item.ID, item.ScheduleID, item.ScheduleRevision)
		if err != nil {
			return err
		}
		changed, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if changed == 1 {
			if err := expediteProjectScheduleOccurrences(ctx, tx, item.ScheduleID, now); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}
