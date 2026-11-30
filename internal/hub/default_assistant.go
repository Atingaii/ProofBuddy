package hub

import (
	"errors"
	"net/http"
	"strings"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

func (s *Server) handleGetDefaultAssistant(w http.ResponseWriter, r *http.Request, uid string) {
	session, err := s.store.DefaultAssistant(r.Context(), uid)
	if errors.Is(err, store.ErrNotFound) {
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"assistant": nil})
		return
	}
	if err != nil {
		serverutil.WriteError(w, http.StatusInternalServerError, "STORE_ERROR", "the default assistant could not be read")
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, map[string]any{"assistant": session})
}

func (s *Server) handleCreateDefaultAssistant(w http.ResponseWriter, r *http.Request, uid string) {
	var req struct {
		AgentID string `json:"agentId"`
		Runtime string `json:"runtime"`
	}
	if !readProjectWorkRequest(w, r, &req) {
		return
	}
	req.AgentID = strings.TrimSpace(req.AgentID)
	if req.AgentID == "" || !supportedChatRuntime(req.Runtime) {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_ASSISTANT_BINDING", "select a machine and supported runtime")
		return
	}
	existing, err := s.store.DefaultAssistant(r.Context(), uid)
	if err == nil {
		if existing.AgentID != req.AgentID || existing.Runtime != req.Runtime {
			serverutil.WriteError(w, http.StatusConflict, "ASSISTANT_ALREADY_BOUND", "the default assistant keeps its existing machine and native conversation")
			return
		}
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"assistant": existing})
		return
	}
	if !errors.Is(err, store.ErrNotFound) {
		serverutil.WriteError(w, http.StatusInternalServerError, "STORE_ERROR", "the default assistant could not be read")
		return
	}
	if _, err := s.visibleAgentByID(r.Context(), uid, req.AgentID); err != nil {
		serverutil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "machine was not found")
		return
	}
	if req.Runtime != "" {
		caps, _ := s.pool.AgentCapabilities(req.AgentID)
		if !chatRuntimeAvailable(caps, req.Runtime) {
			serverutil.WriteError(w, http.StatusConflict, "CHAT_RUNTIME_UNAVAILABLE", errChatRuntimeUnavailable.Error())
			return
		}
	}
	session, created, err := s.store.CreateDefaultAssistant(r.Context(), uid, req.AgentID, req.Runtime)
	switch {
	case errors.Is(err, store.ErrNotFound):
		serverutil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "machine was not found")
	case errors.Is(err, store.ErrConflict):
		serverutil.WriteError(w, http.StatusConflict, "ASSISTANT_ALREADY_BOUND", "the default assistant keeps its existing machine and native conversation")
	case err != nil:
		serverutil.WriteError(w, http.StatusInternalServerError, "STORE_ERROR", "the default assistant could not be saved")
	case created:
		serverutil.WriteJSON(w, http.StatusCreated, map[string]any{"assistant": session})
	default:
		serverutil.WriteJSON(w, http.StatusOK, map[string]any{"assistant": session})
	}
}

func supportedChatRuntime(runtime string) bool {
	switch runtime {
	case "", protocol.ChatRuntimeAntigravity, protocol.ChatRuntimeOpenCode:
		return true
	default:
		return false
	}
}
