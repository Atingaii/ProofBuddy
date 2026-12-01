package hub

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

func (s *Server) withKnowledgeReview(next func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return s.withAuth(func(w http.ResponseWriter, r *http.Request, uid string) {
		user, err := s.store.UserByID(r.Context(), uid)
		if err != nil {
			writeAuthUserReadError(w, r, err)
			return
		}
		if !s.featureEnabled(rollout.FeatureScheduledKnowledgeReview, user) {
			writeProjectWorkError(w, store.ErrNotFound)
			return
		}
		next(w, r, uid)
	})
}

func (s *Server) handleGetKnowledgeReviewPolicy(w http.ResponseWriter, r *http.Request, uid string) {
	policy, err := s.store.KnowledgeReviewPolicy(r.Context(), uid, r.PathValue("projectID"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"policy": policy})
}

func (s *Server) handleSetKnowledgeReviewPolicy(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		Enabled          *bool `json:"enabled"`
		ExpectedRevision int64 `json:"expectedRevision"`
		IntervalSeconds  int64 `json:"intervalSeconds"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	if input.Enabled == nil || input.ExpectedRevision < 1 {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_KNOWLEDGE_REVIEW_POLICY", "supply enabled and the current policy revision")
		return
	}
	policy, err := s.store.SetKnowledgeReviewPolicy(r.Context(), uid, r.PathValue("projectID"), store.KnowledgeReviewPolicy{
		Enabled: *input.Enabled, Revision: input.ExpectedRevision, IntervalSeconds: input.IntervalSeconds,
	}, time.Now())
	switch {
	case errors.Is(err, store.ErrKnowledgeReviewInterval):
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_KNOWLEDGE_REVIEW_POLICY", err.Error())
	case errors.Is(err, store.ErrConflict):
		serverutil.WriteError(w, http.StatusConflict, "KNOWLEDGE_REVIEW_POLICY_CHANGED", "reload the current policy before saving")
	case err != nil:
		writeProjectWorkError(w, err)
	default:
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"policy": policy})
	}
}

func (s *Server) handleListKnowledgeReviewSweeps(w http.ResponseWriter, r *http.Request, uid string) {
	items, err := s.store.ListKnowledgeReviewSweeps(r.Context(), uid, r.PathValue("projectID"), r.URL.Query().Get("beforeId"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	items, cursor := projectWorkPage(items, func(item store.KnowledgeReviewSweep) string { return item.ID })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"sweeps": items, "nextBeforeId": cursor})
}

func (s *Server) handleListKnowledgeReviewProposals(w http.ResponseWriter, r *http.Request, uid string) {
	items, err := s.store.ListKnowledgeReviewProposals(r.Context(), uid, r.PathValue("projectID"), r.URL.Query().Get("beforeId"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	items, cursor := projectWorkPage(items, func(item store.KnowledgeReviewProposal) string { return item.ID })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"proposals": items, "nextBeforeId": cursor})
}

func (s *Server) handleKnowledgeReviewDetails(w http.ResponseWriter, r *http.Request, uid string) {
	details, err := s.store.KnowledgeReviewDetails(r.Context(), uid, r.PathValue("projectID"), r.PathValue("proposalID"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, details)
}

func (s *Server) handleApproveKnowledgeReview(w http.ResponseWriter, r *http.Request, uid string) {
	var approval store.ProjectKnowledgeContent
	if !readProjectWorkRequest(w, r, &approval) {
		return
	}
	approval.Title, approval.Body = strings.TrimSpace(approval.Title), strings.TrimSpace(approval.Body)
	if !projectTitleValid(approval.Title) || approval.Body == "" || len(approval.Body) > projectTextLimit {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_KNOWLEDGE", "supply the title and content to approve")
		return
	}
	s.decideKnowledgeReview(w, r, uid, &approval)
}

func (s *Server) handleRejectKnowledgeReview(w http.ResponseWriter, r *http.Request, uid string) {
	var input *struct{}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	if input == nil {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_REQUEST", "supply an empty object")
		return
	}
	s.decideKnowledgeReview(w, r, uid, nil)
}

func (s *Server) decideKnowledgeReview(w http.ResponseWriter, r *http.Request, uid string, approval *store.ProjectKnowledgeContent) {
	item, err := s.store.DecideKnowledgeReviewProposal(r.Context(), uid, r.PathValue("projectID"), r.PathValue("proposalID"), approval, time.Now())
	switch {
	case errors.Is(err, store.ErrKnowledgeReviewStale):
		serverutil.WriteError(w, http.StatusConflict, "KNOWLEDGE_REVIEW_STALE", err.Error())
	case errors.Is(err, store.ErrKnowledgeReviewDecided):
		serverutil.WriteError(w, http.StatusConflict, "KNOWLEDGE_REVIEW_DECIDED", err.Error())
	case err != nil:
		writeProjectWorkError(w, err)
	default:
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"proposal": item})
	}
}

func (s *Server) runKnowledgeReviews(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	var cursor store.KnowledgeReviewCursor
	for {
		tickCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		cursor = s.advanceKnowledgeReviews(tickCtx, cursor, time.Now())
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Server) advanceKnowledgeReviews(ctx context.Context, cursor store.KnowledgeReviewCursor, now time.Time) store.KnowledgeReviewCursor {
	targets, more, err := s.store.DueKnowledgeReviews(ctx, cursor, now)
	if err != nil {
		if ctx.Err() == nil {
			slog.WarnContext(ctx, "[hub] could not load due knowledge reviews", "error", err)
		}
		return cursor
	}
	processed := 0
	for _, target := range targets {
		if ctx.Err() != nil {
			return cursor
		}
		if !s.featureEnabled(rollout.FeatureScheduledKnowledgeReview, store.User{ID: target.UserID, Username: target.Username}) {
			cursor = target.KnowledgeReviewCursor
			continue
		}
		if processed == store.KnowledgeReviewTickLimit {
			return cursor
		}
		err := s.store.AdvanceKnowledgeReview(ctx, target.UserID, target.ProjectID, now)
		if ctx.Err() != nil {
			return cursor
		}
		if err != nil && !errors.Is(err, store.ErrNotFound) && !errors.Is(err, store.ErrProjectArchived) {
			slog.WarnContext(ctx, "[hub] could not advance knowledge review", "project_id", target.ProjectID, "error", err)
		}
		cursor = target.KnowledgeReviewCursor
		processed++
	}
	if more {
		return cursor
	}
	return store.KnowledgeReviewCursor{}
}
