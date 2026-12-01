package hub

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

func (s *Server) handleBridgeWS(w http.ResponseWriter, r *http.Request) {
	upgrader := websocket.Upgrader{CheckOrigin: s.checkOrigin}
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(1 << 20)

	token := r.URL.Query().Get("token")
	_ = ws.SetReadDeadline(time.Now().Add(10 * time.Second))
	ws.SetPongHandler(func(string) error {
		return ws.SetReadDeadline(time.Now().Add(s.bridgeReadTimeout()))
	})
	var first protocol.Envelope
	if err := ws.ReadJSON(&first); err != nil {
		slog.Warn("[hub] bridge register read failed", "error", err)
		return
	}
	_ = ws.SetReadDeadline(time.Time{})
	if first.Type != protocol.TypeRegister {
		_ = ws.WriteJSON(protocol.MustEnvelope(protocol.TypeError, "", protocol.ErrorPayload{Message: "first bridge frame must be register"}))
		return
	}
	reg, err := protocol.Decode[protocol.RegisterPayload](first)
	if err != nil || reg.MachineID == "" {
		_ = ws.WriteJSON(protocol.MustEnvelope(protocol.TypeError, "", protocol.ErrorPayload{Message: "invalid register payload"}))
		return
	}
	agent, conn, err := s.enrollBridge(r.Context(), ws, reg, token)
	if errors.Is(err, store.ErrUnauthorized) || errors.Is(err, store.ErrTokenConsumed) || errors.Is(err, store.ErrTokenExpired) {
		slog.Warn("[hub] bridge enroll rejected", "machine_id", reg.MachineID, "error", err)
		_ = ws.WriteJSON(protocol.MustEnvelope(protocol.TypeError, "", protocol.ErrorPayload{Message: "invalid enroll token"}))
		return
	}
	if err != nil {
		slog.Error("[hub] bridge agent upsert failed", "error", err)
		_ = ws.WriteJSON(protocol.MustEnvelope(protocol.TypeError, "", protocol.ErrorPayload{Message: "failed to register agent"}))
		return
	}
	disconnectReason := "bridge reverse WebSocket closed"
	defer func() {
		s.unregisterBridge(conn, s.bridgeReconnectGrace(), disconnectReason)
	}()
	go conn.WriteLoop(s.websocketPingInterval())
	defer conn.Close()

	if !conn.unowned && !reg.ManagedStartup {
		s.syncRuntimeAssetsForRegisteredAgent(r.Context(), agent, false)
		s.dispatchReadyTaskGraphsForAgent(r.Context(), agent.ID)
		s.scheduleHistoricalUsageBackfill(agent.ID)
	}
	slog.Info("[hub] bridge connected", "agent_id", agent.ID, "machine_id", agent.MachineID, "name", agent.Name)

	ticker := time.NewTicker(s.websocketPingInterval())
	defer ticker.Stop()
	readErr := make(chan error, 1)
	go func() {
		_ = ws.SetReadDeadline(time.Now().Add(s.bridgeReadTimeout()))
		for {
			var env protocol.Envelope
			if err := ws.ReadJSON(&env); err != nil {
				readErr <- err
				return
			}
			if !s.pool.CurrentAgent(agent.ID, conn) {
				readErr <- errors.New("superseded bridge connection")
				return
			}
			_ = ws.SetReadDeadline(time.Now().Add(s.bridgeReadTimeout()))
			if env.Type == protocol.TypeReleaseHandoff {
				s.handleReleaseHandoff(r.Context(), conn, env)
				continue
			}
			if env.Type == protocol.TypeHeartbeat {
				s.handleBridgeHeartbeat(r.Context(), conn, env)
				continue
			}
			if !conn.unowned {
				if env.Type == protocol.TypeProjectHandoffProbeResult {
					s.receiveHandoffProbe(conn, env)
					continue
				}
				s.handleBridgeEnvelope(r.Context(), agent.ID, env)
			}
		}
	}()

	for {
		select {
		case <-r.Context().Done():
			disconnectReason = "bridge request context ended: " + boundedTransportReason(r.Context().Err())
			return
		case err := <-readErr:
			disconnectReason = "bridge reverse WebSocket ended: " + boundedTransportReason(err)
			return
		case <-ticker.C:
			_ = s.store.TouchAgent(r.Context(), agent.ID)
			if conn.acceptingWork() {
				s.syncRuntimeAssetsForRegisteredAgent(r.Context(), agent, true)
			}
			heartbeat := protocol.MustEnvelope(protocol.TypeHeartbeat, "", map[string]any{"ts": time.Now().Unix()})
			if conn.unowned {
				_ = conn.wsSender.Send(heartbeat)
			} else {
				_ = conn.Send(heartbeat)
			}
		}
	}
}

func (s *Server) enrollBridge(ctx context.Context, ws *websocket.Conn, reg protocol.RegisterPayload, token string) (store.Agent, *BridgeConn, error) {
	s.bridgeRecoveryMu.Lock()
	defer s.bridgeRecoveryMu.Unlock()
	enroll, err := s.store.ConsumeEnrollTokenInfoWithMode(ctx, token, reg.MachineID, reg.ConnectionMode)
	if err != nil {
		return store.Agent{}, nil, err
	}
	return s.registerBridge(ctx, ws, reg, enroll)
}

// The production caller holds bridgeRecoveryMu across enrollment and registration.
func (s *Server) registerBridge(ctx context.Context, ws *websocket.Conn, reg protocol.RegisterPayload, enroll store.EnrollToken) (store.Agent, *BridgeConn, error) {
	previous, err := s.store.AgentByMachineID(ctx, reg.MachineID)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return store.Agent{}, nil, err
	}
	if err == nil {
		if previous.ConnectionMode != enroll.ConnectionMode || previous.UserID != enroll.UserID {
			return store.Agent{}, nil, store.ErrConflict
		}
		if previous.UserID != "" && reg.Instance != "" && previous.Instance != "" && previous.Instance != reg.Instance {
			// Retire the old admission before classifying any attempts. A
			// replacement process cannot report the old in-memory outcome.
			s.pool.DisconnectAgent(previous.ID)
			if err := s.settleBridgeInterruptedWork(ctx, previous.ID, "bridge process restarted while run was active"); err != nil {
				return store.Agent{}, nil, err
			}
		}
	}
	name := reg.Name
	if strings.TrimSpace(name) == "" && strings.TrimSpace(enroll.Label) != "" {
		name = enroll.Label
	}
	agent, err := s.store.UpsertAgentForUserWithMode(ctx, enroll.UserID, name, reg.MachineID, reg.Hostname, reg.Instance, reg.WorkingDirs, enroll.ConnectionMode)
	if err != nil {
		return store.Agent{}, nil, err
	}
	conn := NewBridgeConn(agent.ID, ws, s.cfg.Hub.MaxBridgeSendQueue, reg.Capabilities, strings.TrimSpace(reg.Version))
	conn.unowned = agent.UserID == ""
	if reg.ManagedStartup {
		conn.releasePhase = "starting"
	}
	// The client expects the acknowledgement before any work arrives.
	if err := conn.wsSender.Send(protocol.MustEnvelope(protocol.TypeRegistered, "", protocol.RegisteredPayload{AgentID: agent.ID, ManagedHandoff: reg.ManagedStartup})); err != nil {
		return store.Agent{}, nil, err
	}
	s.pool.RegisterAgent(conn)
	if timer := s.bridgeRecoveryTimers[agent.ID]; timer != nil {
		timer.Stop()
		delete(s.bridgeRecoveryTimers, agent.ID)
	}
	return agent, conn, nil
}

func (s *Server) scheduleHistoricalUsageBackfill(agentID string) {
	if !s.pool.AgentSupportsUsageLedger(agentID) {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		runs, err := s.store.ListTerminalOrchestrationRunsByAgent(ctx, agentID, 50)
		if err != nil {
			slog.Warn("[hub] historical usage run lookup failed", "agent_id", agentID, "error", err)
			return
		}
		for _, run := range runs {
			syncs, err := s.store.ListOrchestrationUsageSyncs(ctx, run.ID)
			if err != nil {
				continue
			}
			events, err := s.store.ListOrchestrationUsageTimeline(ctx, run.ID)
			if err != nil {
				continue
			}
			due := historicalUsageSyncDue(syncs, time.Now().Unix())
			if !due && s.supportsModelRecovery(agentID) {
				graphs, err := s.store.ListTaskGraphMetadataByRun(ctx, run.ID)
				if err != nil {
					continue
				}
				ledger, err := s.store.ListOrchestrationUsageEvents(ctx, run.ID)
				if err != nil {
					continue
				}
				events = enrichSnapshotModelsFromLedger(enrichOrchestrationUsageTimeline(events, graphs), ledger)
				due = modelRecoveryDue(planningUsageRecoveryHints(events, graphs), syncs, time.Now().Unix())
			}
			if !due {
				continue
			}
			if err := s.requestOrchestrationUsageSync(ctx, run, events); err != nil {
				slog.Debug("[hub] historical usage backfill unavailable", "run_id", run.ID, "error", err)
			}
		}
	}()
}

func boundedTransportReason(err error) string {
	if err == nil {
		return "unknown transport closure"
	}
	message := strings.TrimSpace(err.Error())
	if message == "" {
		return "unknown transport closure"
	}
	const maxLength = 240
	if len(message) > maxLength {
		message = message[:maxLength] + "..."
	}
	return fmt.Sprintf("%s", message)
}

func (s *Server) bridgeReadTimeout() time.Duration {
	return resilientWebSocketReadTimeout(s.cfg.Hub.BridgeReadTimeout.Duration, s.cfg.Hub.HeartbeatInterval.Duration)
}

func (s *Server) websocketPingInterval() time.Duration {
	interval := s.cfg.Hub.HeartbeatInterval.Duration
	if interval <= 0 {
		interval = 15 * time.Second
	}
	return interval
}

func (s *Server) bridgeReconnectGrace() time.Duration {
	minDelay := s.cfg.Bridge.ReconnectMin.Duration
	if minDelay <= 0 {
		minDelay = 5 * time.Second
	}
	maxDelay := s.cfg.Bridge.ReconnectMax.Duration
	if maxDelay < minDelay {
		maxDelay = minDelay
	}
	// Client reconnects use exponential backoff with up to 50% jitter. Keep
	// active runs alive long enough for one full max-delay attempt plus the
	// websocket heartbeat/read-deadline detection window. A short transport
	// flap must not be persisted as a failed orchestration before the Bridge
	// has a chance to reconnect and flush its buffered events.
	heartbeat := s.cfg.Hub.HeartbeatInterval.Duration
	if heartbeat <= 0 {
		heartbeat = 15 * time.Second
	}
	return maxDelay + maxDelay/2 + heartbeat + time.Second
}

func resilientWebSocketReadTimeout(configured, heartbeat time.Duration) time.Duration {
	if heartbeat <= 0 {
		heartbeat = 15 * time.Second
	}
	timeout := configured
	if heartbeatWindow := 6 * heartbeat; timeout < heartbeatWindow {
		timeout = heartbeatWindow
	}
	if timeout < 90*time.Second {
		timeout = 90 * time.Second
	}
	return timeout
}

func (s *Server) unregisterBridge(conn *BridgeConn, delay time.Duration, disconnectReason string) {
	s.bridgeRecoveryMu.Lock()
	defer s.bridgeRecoveryMu.Unlock()
	agentID := conn.agentID
	if !s.pool.UnregisterAgent(agentID, conn) || conn.unowned {
		return
	}
	reason := strings.TrimSpace(disconnectReason)
	if reason == "" {
		reason = "bridge disconnected while run was active"
	}
	reason = fmt.Sprintf("Bridge did not reconnect within %s after transport loss: %s", delay, reason)
	var timer *time.Timer
	timer = time.AfterFunc(delay, func() {
		// Read the timer only after taking the same lock that installs it.
		s.bridgeRecoveryMu.Lock()
		defer s.bridgeRecoveryMu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := s.settleBridgeAfterDisconnect(ctx, agentID, timer, reason); err != nil {
			slog.Error("[hub] settle disconnected Bridge work", "agent_id", agentID, "error", err)
		}
	})
	s.bridgeRecoveryTimers[agentID] = timer
}

// settleBridgeAfterDisconnect requires bridgeRecoveryMu. Timer.Stop alone
// cannot cancel a callback that is already waiting on this lock.
func (s *Server) settleBridgeAfterDisconnect(ctx context.Context, agentID string, timer *time.Timer, reason string) error {
	if timer == nil || s.bridgeRecoveryTimers[agentID] != timer {
		return nil
	}
	delete(s.bridgeRecoveryTimers, agentID)
	return s.settleBridgeInterruptedWork(ctx, agentID, reason)
}

func (s *Server) settleOfflineBridge(ctx context.Context, agentID, reason string) error {
	s.bridgeRecoveryMu.Lock()
	defer s.bridgeRecoveryMu.Unlock()
	if s.pool.agentConnected(agentID) || s.bridgeRecoveryTimers[agentID] != nil {
		return nil
	}
	return s.settleBridgeInterruptedWork(ctx, agentID, reason)
}

// settleBridgeInterruptedWork runs with bridgeRecoveryMu held and before the
// new connection can receive work. Never replay a claimed or running attempt.
func (s *Server) settleBridgeInterruptedWork(ctx context.Context, agentID, reason string) error {
	s.orchestrationInputMu.Lock()
	defer s.orchestrationInputMu.Unlock()
	if _, err := s.store.RecoverTaskGraphsForAgent(ctx, agentID, reason); err != nil {
		return err
	}
	if err := s.store.FailOrchestrationMessagesForAgent(ctx, agentID, reason+"; instruction delivery uncertain, automatic retry disabled"); err != nil {
		return err
	}
	if _, err := s.store.MarkActiveRunsForAgentFailed(ctx, agentID, reason); err != nil {
		return err
	}
	// Close chat runs in storage before draining their buffers so a late
	// update cannot find an active run and recreate a drained buffer.
	s.clearAssistantBuffersForAgent(agentID)
	if err := s.store.SettleCancelingOrchestrationRunsForAgent(ctx, agentID, reason); err != nil {
		return err
	}
	runs, err := s.store.MarkActiveOrchestrationRunsForAgentFailed(ctx, agentID, reason)
	if err != nil {
		return err
	}
	for _, run := range runs {
		events, err := s.store.ListOrchestrationEvents(ctx, run.ID, 10000)
		if err != nil {
			slog.Error("[hub] list failed orchestration events failed", "run_id", run.ID, "error", err)
			continue
		}
		for i := len(events) - 1; i >= 0; i-- {
			if events[i].Kind == "run.error" {
				s.pool.BroadcastToOrchestrationBrowsers(run.ID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", eventToPayload(events[i])))
				break
			}
		}
	}
	return nil
}

func (s *Server) handleBridgeHeartbeat(ctx context.Context, conn *BridgeConn, env protocol.Envelope) {
	payload, err := protocol.Decode[protocol.HeartbeatPayload](env)
	if err == nil {
		s.pool.updateRuntimeDiscovery(conn, payload.RuntimeDiscovery)
		if payload.WorkingDirs != nil {
			_ = s.store.TouchAgentWorkingDirs(ctx, conn.agentID, payload.WorkingDirs)
			return
		}
	}
	_ = s.store.TouchAgent(ctx, conn.agentID)
}

func (s *Server) handleBridgeEnvelope(ctx context.Context, agentID string, env protocol.Envelope) {
	if s.handleAutomationInteractionFrame(ctx, agentID, env) {
		return
	}
	if bridgeChatFrame(env) && !s.bridgeOwnsSession(ctx, agentID, env.Sid) {
		return
	}
	switch env.Type {
	case protocol.TypeRuntimeAssetsAck:
		s.handleRuntimeAssetsAck(ctx, agentID, env)
	case protocol.TypeSessionOpened:
		payload, err := protocol.Decode[protocol.SessionOpenedPayload](env)
		if err == nil && payload.RemoteThreadID != "" {
			_ = s.updateSessionRemoteThreadBySID(ctx, env.Sid, payload.RemoteThreadID)
		}
		s.pool.BroadcastToBrowsers(env.Sid, env)
	case protocol.TypeSessionUpdate:
		payload, err := protocol.Decode[protocol.SessionUpdatePayload](env)
		if err == nil && s.acceptAssistantUpdate(ctx, agentID, env.Sid, payload) {
			s.pool.BroadcastToBrowsers(env.Sid, env)
		}
	case protocol.TypePromptComplete:
		s.handlePromptComplete(ctx, env)
	case protocol.TypeApprovalRequest:
		payload, err := protocol.Decode[protocol.ApprovalRequestPayload](env)
		if err != nil {
			return
		}
		// Chat approvals also carry a run id. The envelope sid is the unambiguous
		// routing boundary: only sid-less requests belong to orchestration.
		if env.Sid == "" {
			run, err := s.store.OrchestrationRunByIDAnyUser(ctx, payload.RunID)
			if err != nil || run.AgentID != agentID || !orchestrationActiveStatus(run.Status) {
				return
			}
			s.queueAutomationAttention(ctx, run.ID, "approval:"+payload.InstanceID+":"+payload.ExecutionID+":"+payload.RequestID)
			s.pool.BroadcastToOrchestrationBrowsers(run.ID, env)
			return
		}
		s.pool.BroadcastToBrowsers(env.Sid, env)
	case protocol.TypeUserInputRequest, protocol.TypeUserInputStatus, protocol.TypeUserInputSnapshot:
		s.handleUserInputFromBridge(ctx, agentID, env)
	case protocol.TypeOrchestrationInputStatus:
		s.handleOrchestrationInputStatus(ctx, agentID, env)
	case protocol.TypeOrchestrationEvent:
		s.handleOrchestrationEventFromAgent(ctx, agentID, env)
	case protocol.TypeOrchestrationUsageSyncResult:
		s.handleOrchestrationUsageSyncResult(ctx, agentID, env)
	case protocol.TypeCLIConfigResult:
		s.handleCLIConfigResult(agentID, env)
	case protocol.TypeError:
		if s.handleBridgeError(ctx, env) {
			s.pool.BroadcastToBrowsers(env.Sid, env)
		}
	case protocol.TypeStatus:
		if env.Sid != "" {
			s.pool.BroadcastToBrowsers(env.Sid, env)
		}
	}
}

func bridgeChatFrame(env protocol.Envelope) bool {
	if env.Sid == "" {
		return false
	}
	switch env.Type {
	case protocol.TypeSessionOpened,
		protocol.TypeSessionUpdate,
		protocol.TypePromptComplete,
		protocol.TypeApprovalRequest,
		protocol.TypeStatus,
		protocol.TypeError:
		return true
	default:
		return false
	}
}

func (s *Server) bridgeOwnsSession(ctx context.Context, agentID, sid string) bool {
	s.ownersMu.RLock()
	owner, cached := s.owners[sid]
	s.ownersMu.RUnlock()
	if cached {
		return owner == agentID
	}
	session, err := s.store.SessionByIDAnyUser(ctx, sid)
	if err != nil {
		if !errors.Is(err, store.ErrNotFound) {
			slog.Error("[hub] validate bridge session failed", "agent_id", agentID, "sid", sid, "error", err)
		}
		return false
	}
	if session.AgentID != agentID {
		slog.Warn("[hub] rejected bridge frame for foreign session", "agent_id", agentID, "session_agent_id", session.AgentID, "sid", sid)
		return false
	}
	s.ownersMu.Lock()
	s.owners[sid] = session.AgentID
	s.ownersMu.Unlock()
	return true
}

func (s *Server) forgetSessionOwner(sid string) {
	s.ownersMu.Lock()
	delete(s.owners, sid)
	s.ownersMu.Unlock()
}

func (s *Server) blockSessionOwner(sid string) {
	s.ownersMu.Lock()
	s.owners[sid] = ""
	s.ownersMu.Unlock()
}

func (s *Server) handlePromptComplete(ctx context.Context, env protocol.Envelope) {
	payload, err := protocol.Decode[protocol.PromptCompletePayload](env)
	if err != nil {
		s.pool.BroadcastToBrowsers(env.Sid, protocol.MustEnvelope(protocol.TypeError, env.Sid, protocol.ErrorPayload{Message: "invalid prompt_complete payload"}))
		return
	}
	active, err := s.store.ActiveRunBySession(ctx, env.Sid)
	if err != nil {
		if !errors.Is(err, store.ErrNotFound) {
			slog.Error("[hub] load active chat run failed", "sid", env.Sid, "error", err)
		}
		return
	}
	if payload.RunID != active.ID || (payload.PromptID != "" && payload.PromptID != active.PromptID) {
		return
	}
	defer s.clearAssistantBuffer(env.Sid, active.ID)
	content := payload.Content
	truncated := payload.ContentTruncated
	if content == "" {
		var bufferTruncated bool
		content, bufferTruncated = s.consumeAssistantBuffer(env.Sid, active.ID)
		truncated = truncated || bufferTruncated
	}
	if strings.TrimSpace(content) == "" {
		const message = "runner completed without an assistant response"
		failed, err := s.store.FailActiveChatRun(ctx, env.Sid, active.ID, store.RunFailed, message, string(payload.Usage))
		if err != nil {
			slog.Error("[hub] update empty run failed", "run_id", active.ID, "error", err)
		}
		if !failed {
			return
		}
		s.pool.BroadcastToBrowsers(env.Sid, protocol.MustEnvelope(protocol.TypeError, env.Sid, protocol.ErrorPayload{
			Code:     "EMPTY_RESPONSE",
			Message:  message,
			RunID:    payload.RunID,
			PromptID: payload.PromptID,
		}))
		return
	}
	if limit := s.assistantMessageLimit(); int64(len(content)) > limit {
		content, truncated = protocol.ClipUTF8(content, int(limit)), true
	}
	if truncated {
		content += assistantTruncationNotice
	}
	completed, err := s.store.CompleteActiveChatRun(ctx, env.Sid, active.ID, store.ChatRunCompletion{
		Content:        content,
		UsageJSON:      string(payload.Usage),
		RemoteThreadID: payload.RemoteThreadID,
	})
	if err != nil {
		slog.Error("[hub] persist assistant message failed", "sid", env.Sid, "error", err)
		_, _ = s.store.FailActiveChatRun(ctx, env.Sid, active.ID, store.RunFailed, "failed to persist assistant message", string(payload.Usage))
		s.pool.BroadcastToBrowsers(env.Sid, protocol.MustEnvelope(protocol.TypeError, env.Sid, protocol.ErrorPayload{
			Code:     "STORE_ERROR",
			Message:  "failed to persist assistant message",
			RunID:    active.ID,
			PromptID: active.PromptID,
		}))
		return
	}
	if completed {
		payload.Content = content
		payload.ContentTruncated = truncated
		s.pool.BroadcastToBrowsers(env.Sid, protocol.MustEnvelope(protocol.TypePromptComplete, env.Sid, payload))
	}
}

func (s *Server) handleBridgeError(ctx context.Context, env protocol.Envelope) bool {
	payload, err := protocol.Decode[protocol.ErrorPayload](env)
	if err != nil {
		return false
	}
	if payload.RunID == "" {
		return true
	}
	status := store.RunFailed
	if payload.Code == "CANCELED" {
		status = store.RunCanceled
	}
	failed, err := s.store.FailActiveChatRun(ctx, env.Sid, payload.RunID, status, payload.Message, string(payload.Usage))
	if err != nil {
		slog.Error("[hub] update run error failed", "run_id", payload.RunID, "error", err)
	}
	if failed {
		s.clearAssistantBuffer(env.Sid, payload.RunID)
	}
	return failed
}

func (s *Server) updateSessionRemoteThreadBySID(ctx context.Context, sid, remoteThreadID string) error {
	if sid == "" || remoteThreadID == "" {
		return nil
	}
	return s.store.UpdateSessionRemoteThreadByID(ctx, sid, remoteThreadID)
}

func (s *Server) checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	originURL, err := url.Parse(origin)
	if err != nil || originURL.Scheme == "" || originURL.Host == "" {
		return false
	}
	if strings.EqualFold(originURL.Host, r.Host) && (originURL.Scheme == "https" || originURL.Scheme == "http") {
		return true
	}
	for _, allowed := range s.cfg.Hub.AllowedOrigins {
		if allowed == "*" {
			return true
		}
		allowedURL, err := url.Parse(allowed)
		if err != nil || allowedURL.Scheme == "" || allowedURL.Host == "" {
			continue
		}
		if strings.EqualFold(allowedURL.Scheme, originURL.Scheme) && strings.EqualFold(allowedURL.Host, originURL.Host) {
			return true
		}
	}
	return false
}

func (s *Server) bridgeErrorToBrowser(sid string, err error) protocol.Envelope {
	code := "BRIDGE_ERROR"
	status := http.StatusInternalServerError
	if errors.Is(err, ErrAgentOffline) {
		code = "AGENT_OFFLINE"
		status = http.StatusConflict
	} else if errors.Is(err, errChatRuntimeUnavailable) {
		code = "CHAT_RUNTIME_UNAVAILABLE"
	}
	_ = status
	return protocol.MustEnvelope(protocol.TypeError, sid, protocol.ErrorPayload{Code: code, Message: err.Error()})
}

func writeWSError(ws *websocket.Conn, message string) {
	_ = ws.WriteJSON(protocol.MustEnvelope(protocol.TypeError, "", protocol.ErrorPayload{Message: message}))
}
