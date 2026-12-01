package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"unicode/utf8"
)

const (
	maxContextKnowledgeItems = 8
	maxContextKnowledgeBytes = 1024
)

type ProjectContextSnapshot struct {
	RunID     string                `json:"runId"`
	PromptSeq int64                 `json:"promptSeq"`
	Digest    string                `json:"digest"`
	Content   ProjectContextContent `json:"content"`
}

type ProjectContextContent struct {
	ProjectID          string                 `json:"projectId"`
	ProjectName        string                 `json:"projectName"`
	TaskID             string                 `json:"taskId"`
	TaskTitle          string                 `json:"taskTitle"`
	Goal               string                 `json:"goal"`
	RequirementID      string                 `json:"requirementId,omitempty"`
	RequirementVersion int                    `json:"requirementVersion,omitempty"`
	Specification      string                 `json:"specification,omitempty"`
	Knowledge          []ProjectContextSource `json:"knowledge"`
	OmittedKnowledge   int                    `json:"omittedKnowledge"`
}

type ProjectContextSource struct {
	ProjectKnowledgeVersion
	Truncated bool `json:"truncated"`
}

func saveProjectContextSnapshot(ctx context.Context, tx *sql.Tx, event OrchestrationEvent, scope ProjectTaskExecution) error {
	snapshot := ProjectContextContent{
		ProjectID: scope.ProjectID, ProjectName: scope.ProjectName, TaskID: scope.TaskID, TaskTitle: scope.TaskTitle,
		Goal: scope.Goal, RequirementID: scope.RequirementID, RequirementVersion: scope.RequirementVersion, Specification: scope.Specification,
		Knowledge: []ProjectContextSource{},
	}
	rows, err := tx.QueryContext(ctx, `SELECT `+knowledgeColumns+`, COUNT(*) OVER ()
		FROM project_knowledge k JOIN project_knowledge_versions v ON v.entry_id = k.id AND v.version = k.approved_version`+knowledgeSourceJoin+`
		WHERE k.project_id = ? AND v.withdrawn = 0 ORDER BY v.approved_at DESC, k.id DESC LIMIT ?`, scope.ProjectID, maxContextKnowledgeItems)
	if err != nil {
		return err
	}
	defer rows.Close()
	var total int
	for rows.Next() {
		var entry ProjectContextSource
		if err := rows.Scan(append(entry.fields(), &total)...); err != nil {
			return err
		}
		if len(entry.Body) > maxContextKnowledgeBytes {
			end := maxContextKnowledgeBytes
			for end > 0 && !utf8.RuneStart(entry.Body[end]) {
				end--
			}
			entry.Body, entry.Truncated = entry.Body[:end], true
		}
		snapshot.Knowledge = append(snapshot.Knowledge, entry)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	snapshot.OmittedKnowledge = total - len(snapshot.Knowledge)
	body, err := json.Marshal(snapshot)
	if err != nil {
		return err
	}
	digest := sha256.Sum256(body)
	_, err = tx.ExecContext(ctx, `INSERT INTO project_context_snapshots (run_id, prompt_seq, digest, content_json)
		VALUES (?, ?, ?, ?)`, event.RunID, event.Seq, hex.EncodeToString(digest[:]), string(body))
	return err
}

// ProjectContextSnapshot resolves the frozen input. Callers verify ownership of
// the project task or derive its IDs from a server-owned execution graph.
func (s *Store) ProjectContextSnapshot(ctx context.Context, runID string, promptSeq int64) (ProjectContextSnapshot, error) {
	item := ProjectContextSnapshot{RunID: runID, PromptSeq: promptSeq}
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT digest, content_json FROM project_context_snapshots WHERE run_id = ? AND prompt_seq = ?`,
		runID, promptSeq).Scan(&item.Digest, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return ProjectContextSnapshot{}, ErrNotFound
	}
	if err != nil {
		return ProjectContextSnapshot{}, err
	}
	return item, json.Unmarshal([]byte(raw), &item.Content)
}
