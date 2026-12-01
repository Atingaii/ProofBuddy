package hub

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

type assistantRouteRequest struct {
	RequestID          string `json:"requestId"`
	ProjectID          string `json:"projectId"`
	TaskID             string `json:"taskId"`
	RequirementVersion int    `json:"requirementVersion"`
	Prompt             string `json:"prompt"`
}

func (s *Server) handleListAssistantRoutes(w http.ResponseWriter, r *http.Request, uid string) {
	items, err := s.store.ListAssistantRoutes(r.Context(), uid, r.URL.Query().Get("beforeId"))
	if err != nil {
		writeProjectExecutionError(w, err)
		return
	}
	items, next := projectWorkPage(items, func(item store.AssistantRoute) string { return item.ID })
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"routes": items, "nextBeforeId": next})
}

func (s *Server) handleProposeAssistantRoute(w http.ResponseWriter, r *http.Request, uid string) {
	var input assistantRouteRequest
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	route, created, err := s.proposeAssistantRoute(r.Context(), uid, input)
	if err != nil {
		writeProjectExecutionError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	serverutil.WriteJSON(w, status, map[string]any{"route": route})
}

func (s *Server) proposeAssistantRoute(ctx context.Context, uid string, input assistantRouteRequest) (store.AssistantRoute, bool, error) {
	input.RequestID, input.Prompt = strings.TrimSpace(input.RequestID), strings.TrimSpace(input.Prompt)
	if input.RequestID == "" || len(input.RequestID) > 240 || input.ProjectID == "" || input.TaskID == "" || input.RequirementVersion < 0 || input.Prompt == "" || len(input.Prompt) > projectTextLimit {
		return store.AssistantRoute{}, false, &operationError{http.StatusBadRequest, "BAD_ASSISTANT_ROUTE", "a request id, owned project task, requirement version and instruction are required"}
	}
	item, created, err := s.store.ProposeAssistantRoute(ctx, uid, store.AssistantRoute{RequestID: input.RequestID, ProjectID: input.ProjectID, TaskID: input.TaskID, RequirementVersion: input.RequirementVersion, Prompt: input.Prompt})
	if errors.Is(err, store.ErrConflict) {
		err = &operationError{http.StatusConflict, "ASSISTANT_ROUTE_CONFLICT", "this request id already belongs to a different route"}
	} else if errors.Is(err, store.ErrProjectDeliveryStale) {
		err = &operationError{http.StatusConflict, "PROJECT_TASK_REVISION_CHANGED", "the proposed route must use the current task requirement version"}
	}
	return item, created, err
}

func (s *Server) handleAcceptAssistantRoute(w http.ResponseWriter, r *http.Request, uid string) {
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	ctx := r.Context()
	id := r.PathValue("routeID")
	route, err := s.store.AssistantRoute(ctx, uid, id)
	if err != nil {
		writeProjectExecutionError(w, err)
		return
	}
	if route.State == "applied" {
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"route": route})
		return
	}
	if route.State != "pending" {
		serverutil.WriteError(w, http.StatusConflict, "ASSISTANT_ROUTE_CLOSED", "this suggestion has been closed")
		return
	}
	_, _, runErr := s.runProjectTask(ctx, uid, route.ProjectID, route.TaskID, projectTaskRunRequest{RequirementVersion: route.RequirementVersion, Prompt: route.Prompt, AssistantRouteID: id})
	route, err = s.store.AssistantRoute(ctx, uid, id)
	if err == nil && route.State == "applied" {
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"route": route})
		return
	}
	if runErr != nil {
		writeProjectExecutionError(w, runErr)
		return
	}
	serverutil.WriteError(w, http.StatusConflict, "ASSISTANT_ROUTE_UNCONFIRMED", "no accepted task prompt was recorded for this suggestion")
}

func (s *Server) handleRejectAssistantRoute(w http.ResponseWriter, r *http.Request, uid string) {
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	item, err := s.store.RejectAssistantRoute(r.Context(), uid, r.PathValue("routeID"))
	if errors.Is(err, store.ErrConflict) {
		serverutil.WriteError(w, http.StatusConflict, "ASSISTANT_ROUTE_CLOSED", "this suggestion has already been applied")
		return
	}
	if err != nil {
		writeProjectExecutionError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"route": item})
}
