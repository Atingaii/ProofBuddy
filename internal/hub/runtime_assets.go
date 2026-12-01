package hub

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

func (s *Server) handleGetRuntimeAssets(w http.ResponseWriter, r *http.Request, uid string) {
	agentID := r.PathValue("agentID")
	if _, err := s.visibleAgentByID(r.Context(), uid, agentID); err != nil {
		s.writeRuntimeAssetsError(w, err)
		return
	}
	state, err := s.store.RuntimeAssetsForAgent(r.Context(), uid, agentID)
	if err != nil {
		s.writeRuntimeAssetsError(w, err)
		return
	}
	serverutil.WriteJSON(w, http.StatusOK, state)
}

func (s *Server) handlePutRuntimeAssets(w http.ResponseWriter, r *http.Request, uid string) {
	agentID := r.PathValue("agentID")
	var input struct {
		BaseRevision *int64                  `json:"baseRevision"`
		Assets       *protocol.RuntimeAssets `json:"assets"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 384*1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || decoder.Decode(new(json.RawMessage)) != io.EOF || input.BaseRevision == nil || *input.BaseRevision < 0 || input.Assets == nil {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_RUNTIME_ASSETS", "a base revision and complete runtime asset manifest are required")
		return
	}
	if err := input.Assets.Validate(); err != nil {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_RUNTIME_ASSETS", err.Error())
		return
	}
	state, err := s.store.SaveRuntimeAssets(r.Context(), uid, agentID, *input.BaseRevision, *input.Assets)
	if err != nil {
		s.writeRuntimeAssetsError(w, err)
		return
	}
	s.dispatchRuntimeAssets(agentID, state)
	serverutil.WriteJSON(w, http.StatusOK, state)
}

func (s *Server) dispatchRuntimeAssets(agentID string, state store.RuntimeAssetState) {
	if state.Revision <= 0 {
		return
	}
	requiresBinding := slices.ContainsFunc(state.Assets.MCPServers, func(server protocol.RuntimeMCPServer) bool {
		return server.BearerEnv != ""
	})
	conn := s.pool.runtimeAssetConnection(agentID, requiresBinding)
	if conn == nil {
		return
	}
	if err := conn.Send(protocol.MustEnvelope(protocol.TypeRuntimeAssetsSync, "", state.RuntimeAssetsSyncPayload)); err != nil && !errors.Is(err, ErrAgentOffline) {
		slog.Warn("[hub] runtime assets dispatch deferred", "agent_id", agentID, "revision", state.Revision, "error", err)
	}
}

func (s *Server) syncRuntimeAssetsForRegisteredAgent(ctx context.Context, agent store.Agent, pendingOnly bool) {
	if agent.UserID == "" {
		return
	}
	state, err := s.store.RuntimeAssetsForAgent(ctx, agent.UserID, agent.ID)
	if err != nil {
		slog.Warn("[hub] runtime assets could not be read", "agent_id", agent.ID, "error", err)
		return
	}
	if !pendingOnly || state.Status == "pending" {
		s.dispatchRuntimeAssets(agent.ID, state)
	}
}

func (s *Server) handleRuntimeAssetsAck(ctx context.Context, agentID string, env protocol.Envelope) {
	ack, err := protocol.Decode[protocol.RuntimeAssetsAckPayload](env)
	if err != nil || env.Sid != "" || ack.Revision < 1 || len(ack.Digest) != 64 || len(ack.Error) > 256 {
		return
	}
	if err := s.store.RecordRuntimeAssetsAck(ctx, agentID, ack); err != nil {
		slog.Warn("[hub] runtime assets receipt could not be saved", "agent_id", agentID, "error", err)
	}
}

func (s *Server) writeRuntimeAssetsError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		serverutil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "machine was not found")
	case errors.Is(err, store.ErrConflict):
		serverutil.WriteError(w, http.StatusConflict, "RUNTIME_ASSETS_REVISION_CONFLICT", "the machine has a newer runtime asset revision")
	default:
		slog.Error("[hub] runtime asset operation failed", "error", err)
		serverutil.WriteError(w, http.StatusInternalServerError, "STORE_ERROR", "runtime assets could not be saved or read")
	}
}
