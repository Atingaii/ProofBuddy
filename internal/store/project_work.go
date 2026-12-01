package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"
)

type Project struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	AgentID     string `json:"agentId"`
	CWD         string `json:"cwd"`
	CreatedAt   int64  `json:"createdAt"`
	ArchivedAt  int64  `json:"archivedAt,omitempty"`
}

type Requirement struct {
	ID             string `json:"id"`
	ProjectID      string `json:"projectId"`
	Title          string `json:"title"`
	CurrentVersion int    `json:"currentVersion"`
	CreatedAt      int64  `json:"createdAt"`
}

type RequirementRevision struct {
	RequirementID   string   `json:"requirementId"`
	Version         int      `json:"version"`
	Specification   string   `json:"specification"`
	Reason          string   `json:"reason"`
	AffectedTaskIDs []string `json:"affectedTaskIds"`
	CreatedAt       int64    `json:"createdAt"`
}

type ProjectTask struct {
	ID                 string `json:"id"`
	ProjectID          string `json:"projectId"`
	RequirementID      string `json:"requirementId,omitempty"`
	RequirementVersion int    `json:"requirementVersion,omitempty"`
	Title              string `json:"title"`
	Goal               string `json:"goal"`
	Status             string `json:"status"`
	CreatedAt          int64  `json:"createdAt"`
	UpdatedAt          int64  `json:"updatedAt"`
}

const (
	ProjectPageSize    = 50
	projectColumns     = "id, name, description, agent_id, cwd, created_at, archived_at"
	projectTaskColumns = "id, project_id, COALESCE(requirement_id,''), COALESCE(requirement_version,0), title, goal, status, created_at, updated_at"
)

var ErrProjectArchived = errors.New("project is archived")
var ErrProjectDirectoryNotAdvertised = errors.New("directory was not reported by the selected machine")

func (s *Store) migrateProjectWork(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, statement := range []string{
		`CREATE TABLE IF NOT EXISTS projects (
			id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			name TEXT NOT NULL, description TEXT NOT NULL, agent_id TEXT NOT NULL, cwd TEXT NOT NULL,
			created_at INTEGER NOT NULL, archived_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id)`,
		`CREATE TABLE IF NOT EXISTS project_requirements (
			id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
			title TEXT NOT NULL, current_version INTEGER NOT NULL CHECK(current_version >= 1), created_at INTEGER NOT NULL,
			UNIQUE (project_id, id)
		)`,
		`CREATE TABLE IF NOT EXISTS requirement_revisions (
			requirement_id TEXT NOT NULL REFERENCES project_requirements(id) ON DELETE CASCADE,
			version INTEGER NOT NULL CHECK(version >= 1), specification TEXT NOT NULL, reason TEXT NOT NULL,
			affected_tasks_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, PRIMARY KEY (requirement_id, version)
		)`,
		`CREATE TABLE IF NOT EXISTS project_tasks (
			id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
			requirement_id TEXT, requirement_version INTEGER, title TEXT NOT NULL, goal TEXT NOT NULL,
			status TEXT NOT NULL CHECK(status IN ('ready','needs_review','accepted')),
			created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
			CHECK ((requirement_id IS NULL AND requirement_version IS NULL) OR (requirement_id IS NOT NULL AND requirement_version IS NOT NULL)),
			FOREIGN KEY (project_id, requirement_id) REFERENCES project_requirements(project_id, id) ON DELETE CASCADE,
			FOREIGN KEY (requirement_id, requirement_version) REFERENCES requirement_revisions(requirement_id, version)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_project_tasks_project ON project_tasks(project_id)`,
		`CREATE TABLE IF NOT EXISTS project_task_runs (
			task_id TEXT PRIMARY KEY REFERENCES project_tasks(id) ON DELETE CASCADE,
			run_id TEXT NOT NULL UNIQUE, requirement_version INTEGER NOT NULL,
			last_prompt_seq INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS project_task_run_prompts (
			run_id TEXT NOT NULL REFERENCES project_task_runs(run_id) ON DELETE CASCADE,
			prompt_seq INTEGER NOT NULL, requirement_version INTEGER NOT NULL,
			PRIMARY KEY(run_id, prompt_seq)
		)`,
		`CREATE TABLE IF NOT EXISTS project_task_prompt_requests (
			run_id TEXT NOT NULL, request_id TEXT NOT NULL, request_digest TEXT NOT NULL, prompt_seq INTEGER NOT NULL,
			PRIMARY KEY(run_id, request_id),
			FOREIGN KEY(run_id, prompt_seq) REFERENCES project_task_run_prompts(run_id, prompt_seq) ON DELETE CASCADE
		)`,
		`CREATE TABLE IF NOT EXISTS project_task_deliveries (
			id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
			run_id TEXT NOT NULL, prompt_seq INTEGER NOT NULL, requirement_version INTEGER NOT NULL,
			evidence_seq INTEGER NOT NULL, git_head TEXT NOT NULL, source_digest TEXT NOT NULL,
			commands_json TEXT NOT NULL, created_at INTEGER NOT NULL, accepted_at INTEGER NOT NULL DEFAULT 0,
			UNIQUE(task_id, run_id, prompt_seq, evidence_seq)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_project_deliveries_task ON project_task_deliveries(task_id)`,
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate project work: %w", err)
		}
	}
	return tx.Commit()
}

func (s *Store) CreateProject(ctx context.Context, userID string, project Project) (Project, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Project{}, err
	}
	defer tx.Rollback()
	var rawDirs string
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(working_dirs_json,'[]') FROM agents WHERE id = ? AND user_id = ? AND deleted_at IS NULL`, project.AgentID, userID).Scan(&rawDirs); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Project{}, ErrNotFound
		}
		return Project{}, err
	}
	var directories []string
	if err := json.Unmarshal([]byte(rawDirs), &directories); err != nil {
		return Project{}, err
	}
	if !slices.Contains(directories, project.CWD) {
		return Project{}, ErrProjectDirectoryNotAdvertised
	}
	project.ID = NewID("prj")
	project.CreatedAt = time.Now().Unix()
	project.ArchivedAt = 0
	if _, err := tx.ExecContext(ctx, `INSERT INTO projects (id, user_id, name, description, agent_id, cwd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, project.ID, userID, project.Name, project.Description, project.AgentID, project.CWD, project.CreatedAt); err != nil {
		return Project{}, err
	}
	return project, tx.Commit()
}

func scanProject(row interface{ Scan(...any) error }) (Project, error) {
	var p Project
	err := row.Scan(&p.ID, &p.Name, &p.Description, &p.AgentID, &p.CWD, &p.CreatedAt, &p.ArchivedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return p, err
}

func (s *Store) ProjectByID(ctx context.Context, userID, id string) (Project, error) {
	return scanProject(s.db.QueryRowContext(ctx, `SELECT `+projectColumns+` FROM projects WHERE id = ? AND user_id = ?`, id, userID))
}

func (s *Store) ListProjects(ctx context.Context, userID, before string) ([]Project, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+projectColumns+` FROM projects WHERE user_id = ?
		AND (? = '' OR rowid < (SELECT rowid FROM projects WHERE id = ? AND user_id = ?)) ORDER BY rowid DESC LIMIT ?`,
		userID, before, before, userID, ProjectPageSize+1)
	return readProjectRows(rows, err, scanProject)
}

func (s *Store) ArchiveProject(ctx context.Context, userID, id string) (Project, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Project{}, err
	}
	defer tx.Rollback()
	project, err := scanProject(tx.QueryRowContext(ctx, `UPDATE projects SET archived_at = CASE WHEN archived_at = 0 THEN ? ELSE archived_at END
		WHERE id = ? AND user_id = ? RETURNING `+projectColumns, time.Now().Unix(), id, userID))
	if err != nil {
		return Project{}, err
	}
	if err := cancelKnowledgeReviewSweep(ctx, tx, project.ID, project.ArchivedAt); err != nil {
		return Project{}, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE project_knowledge_review_policies
		SET enabled = 0, next_at = 0, revision = revision + 1 WHERE project_id = ? AND enabled = 1`, project.ID); err != nil {
		return Project{}, err
	}
	return project, tx.Commit()
}

func activeProject(ctx context.Context, tx *sql.Tx, userID, id string) error {
	var archived int64
	err := tx.QueryRowContext(ctx, `SELECT archived_at FROM projects WHERE id = ? AND user_id = ?`, id, userID).Scan(&archived)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err == nil && archived != 0 {
		return ErrProjectArchived
	}
	return err
}

func (s *Store) CreateRequirement(ctx context.Context, userID, projectID, title, specification string) (Requirement, RequirementRevision, error) {
	req := Requirement{ID: NewID("req"), ProjectID: projectID, Title: title, CurrentVersion: 1, CreatedAt: time.Now().Unix()}
	revision := RequirementRevision{RequirementID: req.ID, Specification: specification, Version: 1, AffectedTaskIDs: []string{}, CreatedAt: req.CreatedAt}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return req, revision, err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, userID, projectID); err != nil {
		return req, revision, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_requirements (id, project_id, title, current_version, created_at) VALUES (?, ?, ?, 1, ?)`, req.ID, projectID, title, req.CreatedAt); err != nil {
		return req, revision, err
	}
	if err := insertRequirementRevision(ctx, tx, revision); err != nil {
		return req, revision, err
	}
	return req, revision, tx.Commit()
}

func insertRequirementRevision(ctx context.Context, tx *sql.Tx, revision RequirementRevision) error {
	affected, err := json.Marshal(revision.AffectedTaskIDs)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO requirement_revisions (requirement_id, version, specification, reason, affected_tasks_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, revision.RequirementID, revision.Version, revision.Specification, revision.Reason, string(affected), revision.CreatedAt)
	return err
}

func scanRequirement(row interface{ Scan(...any) error }) (Requirement, error) {
	var req Requirement
	err := row.Scan(&req.ID, &req.ProjectID, &req.Title, &req.CurrentVersion, &req.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return req, err
}

func (s *Store) RequirementHistory(ctx context.Context, userID, projectID, requirementID string, before int) (Requirement, []RequirementRevision, error) {
	// Acquire the owner-scoped requirement and its history from one snapshot.
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Requirement{}, nil, err
	}
	defer tx.Rollback()
	req, err := scanRequirement(tx.QueryRowContext(ctx, `SELECT r.id, r.project_id, r.title, r.current_version, r.created_at
		FROM project_requirements r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND p.id = ? AND p.user_id = ?`, requirementID, projectID, userID))
	if err != nil {
		return Requirement{}, nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT requirement_id, version, specification, reason, affected_tasks_json, created_at FROM requirement_revisions
		WHERE requirement_id = ? AND (? = 0 OR version < ?) ORDER BY version DESC LIMIT ?`, req.ID, before, before, ProjectPageSize+1)
	items, err := readProjectRows(rows, err, func(row interface{ Scan(...any) error }) (RequirementRevision, error) {
		var revision RequirementRevision
		var affected string
		if err := row.Scan(&revision.RequirementID, &revision.Version, &revision.Specification, &revision.Reason, &affected, &revision.CreatedAt); err != nil {
			return revision, err
		}
		return revision, json.Unmarshal([]byte(affected), &revision.AffectedTaskIDs)
	})
	if err != nil {
		return Requirement{}, nil, err
	}
	return req, items, tx.Commit()
}

func (s *Store) ReviseRequirement(ctx context.Context, userID, projectID string, baseVersion int, revision RequirementRevision) (RequirementRevision, error) {
	revision.Version = baseVersion + 1
	revision.CreatedAt = time.Now().Unix()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return RequirementRevision{}, err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, userID, projectID); err != nil {
		return RequirementRevision{}, err
	}
	var current int
	if err := tx.QueryRowContext(ctx, `SELECT current_version FROM project_requirements WHERE id = ? AND project_id = ?`, revision.RequirementID, projectID).Scan(&current); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			err = ErrNotFound
		}
		return RequirementRevision{}, err
	}
	if current != baseVersion {
		return RequirementRevision{}, ErrConflict
	}
	if err := insertRequirementRevision(ctx, tx, revision); err != nil {
		return RequirementRevision{}, err
	}
	for _, id := range revision.AffectedTaskIDs {
		r, err := tx.ExecContext(ctx, `UPDATE project_tasks SET requirement_version = ?, status = 'needs_review', updated_at = ?
			WHERE id = ? AND project_id = ? AND requirement_id = ?`, revision.Version, revision.CreatedAt, id, projectID, revision.RequirementID)
		if err != nil {
			return RequirementRevision{}, err
		}
		if n, err := r.RowsAffected(); err != nil || n != 1 {
			if err == nil {
				err = ErrNotFound
			}
			return RequirementRevision{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE project_requirements SET current_version = ? WHERE id = ?`, revision.Version, revision.RequirementID); err != nil {
		return RequirementRevision{}, err
	}
	return revision, tx.Commit()
}

func (s *Store) CreateProjectTask(ctx context.Context, userID string, task ProjectTask) (ProjectTask, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectTask{}, err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, userID, task.ProjectID); err != nil {
		return ProjectTask{}, err
	}
	var version *int
	task.RequirementVersion = 0
	if task.RequirementID != "" {
		if err := tx.QueryRowContext(ctx, `SELECT current_version FROM project_requirements WHERE id = ? AND project_id = ?`, task.RequirementID, task.ProjectID).Scan(&task.RequirementVersion); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				err = ErrNotFound
			}
			return ProjectTask{}, err
		}
		version = &task.RequirementVersion
	}
	task.ID = NewID("ptk")
	task.Status = "ready"
	task.CreatedAt = time.Now().Unix()
	task.UpdatedAt = task.CreatedAt
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_tasks (id, project_id, requirement_id, requirement_version, title, goal, status, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, task.ID, task.ProjectID, nullString(task.RequirementID), version, task.Title, task.Goal, task.Status, task.CreatedAt, task.UpdatedAt); err != nil {
		return ProjectTask{}, err
	}
	return task, tx.Commit()
}

func (s *Store) ProjectWork(ctx context.Context, userID, id, requirementBefore, taskBefore string) (Project, []Requirement, []ProjectTask, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Project{}, nil, nil, err
	}
	defer tx.Rollback()
	project, err := scanProject(tx.QueryRowContext(ctx, `SELECT `+projectColumns+` FROM projects WHERE id = ? AND user_id = ?`, id, userID))
	if err != nil {
		return Project{}, nil, nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, project_id, title, current_version, created_at FROM project_requirements WHERE project_id = ?
		AND (? = '' OR rowid < (SELECT rowid FROM project_requirements WHERE id = ? AND project_id = ?)) ORDER BY rowid DESC LIMIT ?`,
		id, requirementBefore, requirementBefore, id, ProjectPageSize+1)
	requirements, err := readProjectRows(rows, err, scanRequirement)
	if err != nil {
		return Project{}, nil, nil, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT `+projectTaskColumns+` FROM project_tasks WHERE project_id = ?
		AND (? = '' OR rowid < (SELECT rowid FROM project_tasks WHERE id = ? AND project_id = ?)) ORDER BY rowid DESC LIMIT ?`,
		id, taskBefore, taskBefore, id, ProjectPageSize+1)
	tasks, err := readProjectRows(rows, err, scanProjectTask)
	if err != nil {
		return Project{}, nil, nil, err
	}
	return project, requirements, tasks, tx.Commit()
}

func scanProjectTask(row interface{ Scan(...any) error }) (ProjectTask, error) {
	var task ProjectTask
	err := row.Scan(&task.ID, &task.ProjectID, &task.RequirementID, &task.RequirementVersion, &task.Title, &task.Goal, &task.Status, &task.CreatedAt, &task.UpdatedAt)
	return task, err
}

func readProjectRows[T any](rows *sql.Rows, queryErr error, scan func(interface{ Scan(...any) error }) (T, error)) ([]T, error) {
	if queryErr != nil {
		return nil, queryErr
	}
	defer rows.Close()
	items := []T{}
	for rows.Next() {
		item, err := scan(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
