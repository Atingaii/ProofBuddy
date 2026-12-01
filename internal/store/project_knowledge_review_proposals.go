package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type KnowledgeReviewProposal struct {
	ID             string `json:"id"`
	ProjectID      string `json:"projectId"`
	ProjectName    string `json:"projectName"`
	EntryID        string `json:"entryId"`
	EntryTitle     string `json:"entryTitle"`
	BaseVersion    int    `json:"baseVersion"`
	RequirementID  string `json:"requirementId"`
	SourceVersion  int    `json:"sourceVersion"`
	TargetVersion  int    `json:"targetVersion"`
	SweepID        string `json:"sweepId"`
	CreatedAt      int64  `json:"createdAt"`
	Current        bool   `json:"current"`
	State          string `json:"state"`
	DecidedAt      int64  `json:"decidedAt"`
	AppliedVersion int    `json:"appliedVersion"`
}

type KnowledgeReviewDetails struct {
	Proposal            KnowledgeReviewProposal `json:"proposal"`
	Knowledge           ProjectKnowledgeVersion `json:"knowledge"`
	SourceSpecification string                  `json:"sourceSpecification"`
	TargetSpecification string                  `json:"targetSpecification"`
}

var (
	ErrKnowledgeReviewStale   = errors.New("knowledge review baseline is no longer current")
	ErrKnowledgeReviewDecided = errors.New("knowledge review already has a different decision")
)

const knowledgeReviewCurrent = `(p.archived_at = 0 AND k.approved_version = a.base_version
	AND k.latest_version = a.base_version AND v.withdrawn = 0 AND r.current_version = a.target_version)`

const knowledgeReviewProposalColumns = `a.id, a.project_id, p.name, a.entry_id, v.title, a.base_version,
	a.requirement_id, a.source_version, a.target_version, a.sweep_id, a.created_at,
	` + knowledgeReviewCurrent + `, a.state, a.decided_at, COALESCE(a.applied_version, 0)`

const knowledgeReviewProposalFrom = ` FROM project_knowledge_review_proposals a
	JOIN projects p ON p.id = a.project_id
	JOIN project_knowledge k ON k.id = a.entry_id AND k.project_id = a.project_id
	JOIN project_knowledge_versions v ON v.entry_id = a.entry_id AND v.version = a.base_version
	JOIN project_requirements r ON r.id = a.requirement_id AND r.project_id = a.project_id`

func (a *KnowledgeReviewProposal) fields() []any {
	return []any{&a.ID, &a.ProjectID, &a.ProjectName, &a.EntryID, &a.EntryTitle, &a.BaseVersion, &a.RequirementID,
		&a.SourceVersion, &a.TargetVersion, &a.SweepID, &a.CreatedAt, &a.Current, &a.State,
		&a.DecidedAt, &a.AppliedVersion}
}

func scanKnowledgeReviewProposal(row interface{ Scan(...any) error }) (KnowledgeReviewProposal, error) {
	var a KnowledgeReviewProposal
	err := row.Scan(a.fields()...)
	if errors.Is(err, sql.ErrNoRows) {
		return KnowledgeReviewProposal{}, ErrNotFound
	}
	return a, err
}

func (s *Store) ListKnowledgeReviewProposals(ctx context.Context, uid, projectID, beforeID string) ([]KnowledgeReviewProposal, error) {
	if _, err := s.ProjectByID(ctx, uid, projectID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+knowledgeReviewProposalColumns+knowledgeReviewProposalFrom+`
		WHERE p.user_id = ? AND a.project_id = ? AND (? = '' OR (a.created_at, a.id) < (
			SELECT created_at, id FROM project_knowledge_review_proposals WHERE project_id = ? AND id = ?
		)) ORDER BY a.created_at DESC, a.id DESC LIMIT ?`, uid, projectID, beforeID, projectID, beforeID, ProjectPageSize+1)
	return readProjectRows(rows, err, scanKnowledgeReviewProposal)
}

const pendingInboxKnowledgeReviewsQuery = `SELECT ` + knowledgeReviewProposalColumns + knowledgeReviewProposalFrom + `
		WHERE p.user_id = ? AND a.state = 'pending' AND ` + knowledgeReviewCurrent + `
		ORDER BY a.created_at DESC, a.id DESC LIMIT ?`

func (s *Store) PendingInboxKnowledgeReviews(ctx context.Context, uid string) ([]KnowledgeReviewProposal, error) {
	rows, err := s.db.QueryContext(ctx, pendingInboxKnowledgeReviewsQuery, uid, ProjectPageSize+1)
	return readProjectRows(rows, err, scanKnowledgeReviewProposal)
}

func (s *Store) KnowledgeReviewDetails(ctx context.Context, uid, projectID, proposalID string) (KnowledgeReviewDetails, error) {
	var details KnowledgeReviewDetails
	fields := append(details.Proposal.fields(), details.Knowledge.fields()...)
	fields = append(fields, &details.SourceSpecification, &details.TargetSpecification)
	err := s.db.QueryRowContext(ctx, `SELECT `+knowledgeReviewProposalColumns+`,
		v.entry_id, v.version, v.title, v.body, v.source_requirement_id, v.source_version,
		r.current_version > v.source_version, v.withdrawn, v.created_at, v.approved_at,
		source.specification, target.specification`+knowledgeReviewProposalFrom+`
		JOIN requirement_revisions source ON source.requirement_id = a.requirement_id AND source.version = a.source_version
		JOIN requirement_revisions target ON target.requirement_id = a.requirement_id AND target.version = a.target_version
		WHERE p.user_id = ? AND a.project_id = ? AND a.id = ?`, uid, projectID, proposalID).Scan(fields...)
	if errors.Is(err, sql.ErrNoRows) {
		return KnowledgeReviewDetails{}, ErrNotFound
	}
	return details, err
}

func (s *Store) DecideKnowledgeReviewProposal(ctx context.Context, uid, projectID, proposalID string,
	approval *ProjectKnowledgeContent, now time.Time) (KnowledgeReviewProposal, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return KnowledgeReviewProposal{}, err
	}
	defer tx.Rollback()
	if err := activeProject(ctx, tx, uid, projectID); err != nil {
		return KnowledgeReviewProposal{}, err
	}
	item, err := scanKnowledgeReviewProposal(tx.QueryRowContext(ctx, `SELECT `+knowledgeReviewProposalColumns+
		knowledgeReviewProposalFrom+` WHERE p.user_id = ? AND a.project_id = ? AND a.id = ?`, uid, projectID, proposalID))
	if err != nil {
		return KnowledgeReviewProposal{}, err
	}
	want := "rejected"
	if approval != nil {
		want = "approved"
	}
	if item.State != "pending" {
		if item.State != want {
			return item, ErrKnowledgeReviewDecided
		}
		if approval != nil {
			var applied ProjectKnowledgeContent
			if err := tx.QueryRowContext(ctx, `SELECT title, body FROM project_knowledge_versions
				WHERE entry_id = ? AND version = ?`, item.EntryID, item.AppliedVersion).
				Scan(&applied.Title, &applied.Body); err != nil {
				return item, err
			}
			if applied != *approval {
				return item, ErrKnowledgeReviewDecided
			}
		}
		return item, tx.Commit()
	}
	if approval != nil {
		if !item.Current {
			return item, ErrKnowledgeReviewStale
		}
		version := ProjectKnowledgeVersion{
			EntryID: item.EntryID, Version: item.BaseVersion + 1,
			Title: approval.Title, Body: approval.Body,
			SourceRequirementID: item.RequirementID, SourceVersion: item.TargetVersion,
			CreatedAt: now.Unix(), ApprovedAt: now.Unix(),
		}
		if err := insertProjectKnowledgeVersion(ctx, tx, version); err != nil {
			return item, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE project_knowledge SET latest_version = ?, approved_version = ?
			WHERE project_id = ? AND id = ?`, version.Version, version.Version, projectID, item.EntryID); err != nil {
			return item, err
		}
		item.AppliedVersion = version.Version
		item.Current = false
	}
	item.State, item.DecidedAt = want, now.Unix()
	if _, err := tx.ExecContext(ctx, `UPDATE project_knowledge_review_proposals
		SET state = ?, decided_at = ?, applied_version = NULLIF(?, 0) WHERE id = ?`,
		item.State, item.DecidedAt, item.AppliedVersion, item.ID); err != nil {
		return item, err
	}
	return item, tx.Commit()
}
