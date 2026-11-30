package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type ProjectKnowledge struct {
	ID              string                  `json:"id"`
	ProjectID       string                  `json:"projectId"`
	LatestVersion   int                     `json:"latestVersion"`
	ApprovedVersion int                     `json:"approvedVersion"`
	Revision        ProjectKnowledgeVersion `json:"revision"`
}

type ProjectKnowledgeVersion struct {
	EntryID             string `json:"entryId"`
	Version             int    `json:"version"`
	Title               string `json:"title"`
	Body                string `json:"body"`
	SourceRequirementID string `json:"sourceRequirementId,omitempty"`
	SourceVersion       int    `json:"sourceVersion,omitempty"`
	Withdrawn           bool   `json:"withdrawn"`
	CreatedAt           int64  `json:"createdAt"`
	ApprovedAt          int64  `json:"approvedAt,omitempty"`
}

const knowledgeColumns = `v.entry_id, v.version, v.title, v.body, COALESCE(v.source_requirement_id,''),
	COALESCE(v.source_version,0), v.withdrawn, v.created_at, v.approved_at`

func (s *Store) migrateProjectKnowledge(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, ddl := range []string{
		`CREATE TABLE IF NOT EXISTS project_knowledge (
			id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
			latest_version INTEGER NOT NULL, approved_version INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_project_knowledge_project ON project_knowledge(project_id, id)`,
		`CREATE TABLE IF NOT EXISTS project_knowledge_versions (
			entry_id TEXT NOT NULL REFERENCES project_knowledge(id) ON DELETE CASCADE, version INTEGER NOT NULL,
			title TEXT NOT NULL, body TEXT NOT NULL, source_requirement_id TEXT, source_version INTEGER,
			withdrawn INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, approved_at INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (entry_id, version),
			FOREIGN KEY (source_requirement_id, source_version) REFERENCES requirement_revisions(requirement_id, version)
		)`,
		`CREATE TABLE IF NOT EXISTS project_context_snapshots (
			run_id TEXT NOT NULL, prompt_seq INTEGER NOT NULL, digest TEXT NOT NULL, content_json TEXT NOT NULL,
			PRIMARY KEY (run_id, prompt_seq),
			FOREIGN KEY (run_id, prompt_seq) REFERENCES project_task_run_prompts(run_id, prompt_seq) ON DELETE CASCADE
		)`,
	} {
		if _, err := tx.ExecContext(ctx, ddl); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (v *ProjectKnowledgeVersion) fields() []any {
	return []any{&v.EntryID, &v.Version, &v.Title, &v.Body, &v.SourceRequirementID, &v.SourceVersion,
		&v.Withdrawn, &v.CreatedAt, &v.ApprovedAt}
}

func scanProjectKnowledge(row interface{ Scan(...any) error }) (ProjectKnowledge, error) {
	var item ProjectKnowledge
	err := row.Scan(append([]any{&item.ID, &item.ProjectID, &item.LatestVersion, &item.ApprovedVersion}, item.Revision.fields()...)...)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return item, err
}

func scanKnowledgeVersion(row interface{ Scan(...any) error }) (ProjectKnowledgeVersion, error) {
	var item ProjectKnowledgeVersion
	err := row.Scan(item.fields()...)
	return item, err
}

func (s *Store) ListProjectKnowledge(ctx context.Context, uid, projectID, beforeID, query string) ([]ProjectKnowledge, error) {
	if _, err := s.ProjectByID(ctx, uid, projectID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT k.id, k.project_id, k.latest_version, k.approved_version, `+knowledgeColumns+`
		FROM project_knowledge k JOIN projects p ON p.id = k.project_id
		JOIN project_knowledge_versions v ON v.entry_id = k.id AND v.version =
			CASE WHEN ? = '' THEN k.latest_version ELSE k.approved_version END
		WHERE p.user_id = ? AND k.project_id = ? AND (? = '' OR k.id < ?)
		AND (? = '' OR (v.withdrawn = 0 AND (instr(lower(v.title), lower(?)) > 0 OR instr(lower(v.body), lower(?)) > 0)))
		ORDER BY k.id DESC LIMIT ?`, query, uid, projectID, beforeID, beforeID, query, query, query, ProjectPageSize+1)
	return readProjectRows(rows, err, scanProjectKnowledge)
}

func (s *Store) ListProjectKnowledgeVersions(ctx context.Context, uid, projectID, entryID string, beforeVersion int) ([]ProjectKnowledgeVersion, error) {
	var exists int
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM project_knowledge k JOIN projects p ON p.id = k.project_id
		WHERE p.user_id = ? AND k.project_id = ? AND k.id = ?`, uid, projectID, entryID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+knowledgeColumns+` FROM project_knowledge_versions v
		WHERE v.entry_id = ? AND (? = 0 OR v.version < ?) ORDER BY v.version DESC LIMIT ?`, entryID, beforeVersion, beforeVersion, ProjectPageSize+1)
	return readProjectRows(rows, err, scanKnowledgeVersion)
}

func (s *Store) SaveProjectKnowledge(ctx context.Context, uid, projectID, entryID string, expectedVersion int, version ProjectKnowledgeVersion) (ProjectKnowledge, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectKnowledge{}, err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, uid, projectID); err != nil {
		return ProjectKnowledge{}, err
	}
	if version.SourceRequirementID != "" {
		var found int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM requirement_revisions v JOIN project_requirements r ON r.id = v.requirement_id
			WHERE r.project_id = ? AND v.requirement_id = ? AND v.version = ?`, projectID, version.SourceRequirementID, version.SourceVersion).Scan(&found)
		if errors.Is(err, sql.ErrNoRows) {
			return ProjectKnowledge{}, ErrNotFound
		}
		if err != nil {
			return ProjectKnowledge{}, err
		}
	}
	item := ProjectKnowledge{ID: entryID, ProjectID: projectID}
	if entryID == "" {
		if expectedVersion != 0 || version.Withdrawn {
			return ProjectKnowledge{}, ErrConflict
		}
		item.ID, item.LatestVersion = NewID("know"), 1
		_, err = tx.ExecContext(ctx, `INSERT INTO project_knowledge (id, project_id, latest_version) VALUES (?, ?, 1)`, item.ID, projectID)
	} else {
		err = tx.QueryRowContext(ctx, `SELECT latest_version, approved_version FROM project_knowledge WHERE id = ? AND project_id = ?`, entryID, projectID).
			Scan(&item.LatestVersion, &item.ApprovedVersion)
		if errors.Is(err, sql.ErrNoRows) {
			return ProjectKnowledge{}, ErrNotFound
		}
		if err != nil {
			return ProjectKnowledge{}, err
		}
		if expectedVersion != item.LatestVersion || (version.Withdrawn && item.ApprovedVersion == 0) {
			return ProjectKnowledge{}, ErrConflict
		}
		item.LatestVersion++
		_, err = tx.ExecContext(ctx, `UPDATE project_knowledge SET latest_version = ? WHERE id = ?`, item.LatestVersion, item.ID)
	}
	if err != nil {
		return ProjectKnowledge{}, err
	}
	version.EntryID, version.Version, version.CreatedAt, version.ApprovedAt = item.ID, item.LatestVersion, time.Now().Unix(), 0
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_knowledge_versions
		(entry_id, version, title, body, source_requirement_id, source_version, withdrawn, created_at)
		VALUES (?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, 0), ?, ?)`, version.EntryID, version.Version, version.Title, version.Body,
		version.SourceRequirementID, version.SourceVersion, version.Withdrawn, version.CreatedAt); err != nil {
		return ProjectKnowledge{}, err
	}
	item.Revision = version
	return item, tx.Commit()
}

func (s *Store) ApproveProjectKnowledge(ctx context.Context, uid, projectID, entryID string, version int) (ProjectKnowledge, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ProjectKnowledge{}, err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, uid, projectID); err != nil {
		return ProjectKnowledge{}, err
	}
	item, err := scanProjectKnowledge(tx.QueryRowContext(ctx, `SELECT k.id, k.project_id, k.latest_version, k.approved_version, `+knowledgeColumns+`
		FROM project_knowledge k JOIN project_knowledge_versions v ON v.entry_id = k.id AND v.version = k.latest_version
		WHERE k.id = ? AND k.project_id = ?`, entryID, projectID))
	if err != nil {
		return ProjectKnowledge{}, err
	}
	if item.LatestVersion != version {
		return ProjectKnowledge{}, ErrConflict
	}
	if item.ApprovedVersion != version {
		item.ApprovedVersion = version
		item.Revision.ApprovedAt = time.Now().Unix()
		if _, err := tx.ExecContext(ctx, `UPDATE project_knowledge_versions SET approved_at = ? WHERE entry_id = ? AND version = ?`, item.Revision.ApprovedAt, entryID, version); err != nil {
			return ProjectKnowledge{}, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE project_knowledge SET approved_version = ? WHERE id = ?`, version, entryID); err != nil {
			return ProjectKnowledge{}, err
		}
	}
	return item, tx.Commit()
}
