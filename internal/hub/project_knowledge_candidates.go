package hub

import (
	"errors"
	"net/http"
	"strings"

	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

func (s *Server) handleListProjectKnowledgeCandidates(w http.ResponseWriter, r *http.Request, uid string) {
	items, err := s.store.ListProjectKnowledgeCandidates(r.Context(), uid, r.PathValue("projectID"), r.URL.Query().Get("beforeId"))
	if err != nil {
		writeProjectWorkError(w, err)
		return
	}
	items, cursor := projectWorkPage(items, func(item store.ProjectKnowledgeCandidate) string { return item.DeliveryID })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"candidates": items, "nextBeforeId": cursor})
}

func (s *Server) handleApproveProjectKnowledgeCandidate(w http.ResponseWriter, r *http.Request, uid string) {
	var approval store.ProjectKnowledgeCandidateApproval
	if !readProjectWorkRequest(w, r, &approval) {
		return
	}
	approval.Title = strings.TrimSpace(approval.Title)
	approval.Body = strings.TrimSpace(approval.Body)
	if !projectTitleValid(approval.Title) || approval.Body == "" || len(approval.Body) > projectTextLimit {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_KNOWLEDGE", "supply a valid title and knowledge body")
		return
	}
	s.decideProjectKnowledgeCandidate(w, r, uid, &approval)
}

func (s *Server) handleRejectProjectKnowledgeCandidate(w http.ResponseWriter, r *http.Request, uid string) {
	var input *struct{}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	if input == nil {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_REQUEST", "send an empty JSON object")
		return
	}
	s.decideProjectKnowledgeCandidate(w, r, uid, nil)
}

func (s *Server) decideProjectKnowledgeCandidate(w http.ResponseWriter, r *http.Request, uid string, approval *store.ProjectKnowledgeCandidateApproval) {
	item, err := s.store.DecideProjectKnowledgeCandidate(r.Context(), uid, r.PathValue("projectID"), r.PathValue("deliveryID"), approval)
	switch {
	case errors.Is(err, store.ErrProjectKnowledgeCandidateStale):
		serverutil.WriteJSON(w, http.StatusConflict, map[string]any{"code": "KNOWLEDGE_CANDIDATE_STALE", "message": err.Error(), "candidate": item})
	case errors.Is(err, store.ErrProjectKnowledgeCandidateDecided):
		serverutil.WriteJSON(w, http.StatusConflict, map[string]any{"code": "KNOWLEDGE_CANDIDATE_DECIDED", "message": err.Error(), "candidate": item})
	case err != nil:
		writeProjectWorkError(w, err)
	default:
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"candidate": item})
	}
}
