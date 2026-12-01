package hub

import (
	"context"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

type inboxRunSnapshot struct {
	store.InboxRun
	Approvals []protocol.ApprovalRequestPayload  `json:"approvals"`
	Questions []protocol.UserInputRequestPayload `json:"questions"`
	Available bool                               `json:"-"`
}

func (s *Server) handleInbox(w http.ResponseWriter, r *http.Request, uid string) {
	ctx := r.Context()
	runs, err := s.store.ActiveInboxRuns(ctx, uid)
	if err != nil {
		serverutil.WriteError(w, http.StatusInternalServerError, "STORE_ERROR", "pending runs could not be listed")
		return
	}
	deliveries, err := s.store.PendingInboxDeliveries(ctx, uid)
	if err != nil {
		serverutil.WriteError(w, http.StatusInternalServerError, "STORE_ERROR", "pending deliveries could not be listed")
		return
	}
	scheduleIssues, scheduleErr := s.store.PendingInboxScheduleIssues(ctx, uid)
	if scheduleErr != nil {
		if ctx.Err() == nil {
			slog.WarnContext(ctx, "[hub] inbox schedule issues unavailable", "error", scheduleErr)
		}
		scheduleIssues = []store.InboxScheduleIssue{}
	}
	moreScheduleIssues := len(scheduleIssues) > store.ProjectPageSize
	if moreScheduleIssues {
		scheduleIssues = scheduleIssues[:store.ProjectPageSize]
	}
	moreRuns := len(runs) > store.InboxRunLimit
	if moreRuns {
		runs = runs[:store.InboxRunLimit]
	}
	moreDeliveries := len(deliveries) > store.ProjectPageSize
	if moreDeliveries {
		deliveries = deliveries[:store.ProjectPageSize]
	}
	interactions := make([]inboxRunSnapshot, 0, len(runs))
	unavailable := []string{}
	for _, item := range s.inboxSnapshots(ctx, uid, runs) {
		if !item.Available {
			unavailable = append(unavailable, item.ID)
		}
		if len(item.Approvals) > 0 || len(item.Questions) > 0 {
			interactions = append(interactions, item)
		}
	}
	response := map[string]any{
		"interactions": interactions, "deliveries": deliveries, "unavailableRunIds": unavailable,
		"hasMoreRuns": moreRuns, "hasMoreDeliveries": moreDeliveries, "scheduleIssues": scheduleIssues,
		"hasMoreScheduleIssues": moreScheduleIssues, "scheduleIssuesUnavailable": scheduleErr != nil,
	}
	s.addInboxKnowledgeReviews(ctx, uid, response)
	serverutil.WriteJSON(w, http.StatusOK, response)
}

func (s *Server) addInboxKnowledgeReviews(ctx context.Context, uid string, response map[string]any) {
	if !s.rollouts.HasRollout(rollout.FeatureScheduledKnowledgeReview) {
		return
	}
	user, err := s.store.UserByID(ctx, uid)
	if err != nil {
		response["knowledgeReviewsUnavailable"] = true
		return
	}
	if !s.featureEnabled(rollout.FeatureScheduledKnowledgeReview, user) {
		return
	}
	items, err := s.store.PendingInboxKnowledgeReviews(ctx, uid)
	if err != nil {
		if ctx.Err() == nil {
			slog.WarnContext(ctx, "[hub] inbox knowledge reviews unavailable", "error", err)
		}
		items = []store.KnowledgeReviewProposal{}
	}
	items, cursor := projectWorkPage(items, func(item store.KnowledgeReviewProposal) string { return item.ID })
	response["knowledgeReviews"] = items
	response["hasMoreKnowledgeReviews"] = cursor != ""
	response["knowledgeReviewsUnavailable"] = err != nil
}

func (s *Server) inboxSnapshots(parent context.Context, uid string, runs []store.InboxRun) []inboxRunSnapshot {
	ctx, cancel := context.WithTimeout(parent, 4*time.Second)
	defer cancel()
	user, userErr := s.store.UserByID(ctx, uid)
	questionsEnabled := userErr == nil && s.featureEnabled(rollout.FeatureNativeUserInput, user)
	results := make([]inboxRunSnapshot, len(runs))
	concurrency := make(chan struct{}, 6)
	var pending sync.WaitGroup
	for i, run := range runs {
		results[i] = inboxRunSnapshot{InboxRun: run, Approvals: []protocol.ApprovalRequestPayload{}, Questions: []protocol.UserInputRequestPayload{}}
		pending.Go(func() {
			select {
			case concurrency <- struct{}{}:
				defer func() { <-concurrency }()
			case <-ctx.Done():
				return
			}
			response, err := s.automationGetInteractions(ctx, uid, run.ID)
			snapshot, ok := response.(automationInteractionResult)
			if err != nil || !ok {
				return
			}
			// Recheck status even after the Bridge polling budget expires.
			statusCtx, cancel := context.WithTimeout(parent, time.Second)
			defer cancel()
			current, err := s.store.OrchestrationRunByID(statusCtx, run.ID, uid)
			if err != nil {
				return
			}
			if current.Status != store.OrchestrationRunning && current.Status != store.OrchestrationQueued {
				results[i].Available = true
				return
			}
			questionsExpected := questionsEnabled && snapshot.questionsExpected
			results[i].Available = (!snapshot.approvalsExpected || snapshot.ApprovalsAvailable) &&
				(!questionsExpected || snapshot.QuestionsAvailable)
			if snapshot.Approvals != nil && len(snapshot.Approvals.Requests) > 0 {
				results[i].Approvals = snapshot.Approvals.Requests
			}
			if snapshot.Questions != nil && len(snapshot.Questions.Requests) > 0 {
				results[i].Questions = snapshot.Questions.Requests
			}
		})
	}
	pending.Wait()
	return results
}
