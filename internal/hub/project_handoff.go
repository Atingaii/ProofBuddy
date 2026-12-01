package hub

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

const maxPendingHandoffProbes = 32

type pendingHandoffProbe struct {
	id     string
	commit string
	result chan protocol.ProjectHandoffProbeResult
}

type projectHandoffScope struct {
	source store.Project
	target store.Project
	commit string
}

type projectHandoffCheck struct {
	Status     protocol.ProjectHandoffStatus `json:"status"`
	Side       string                        `json:"side,omitempty"`
	Commit     string                        `json:"commit,omitempty"`
	Tree       string                        `json:"tree,omitempty"`
	Repository string                        `json:"repository,omitempty"`
}

var errHandoffSameMachine = errors.New("the target project must be on a different machine")

func (s *Server) handleProjectHandoffCheck(w http.ResponseWriter, r *http.Request, uid string) {
	var input struct {
		TargetProjectID string `json:"targetProjectId"`
	}
	if !readProjectWorkRequest(w, r, &input) {
		return
	}
	if input.TargetProjectID == "" || len(input.TargetProjectID) > 128 || strings.TrimSpace(input.TargetProjectID) != input.TargetProjectID {
		serverutil.WriteError(w, http.StatusBadRequest, "BAD_TARGET_PROJECT", "select a target project")
		return
	}
	requestCtx := r.Context()
	loadScope := func() (projectHandoffScope, error) {
		return s.projectHandoffScope(requestCtx, uid, r.PathValue("projectID"), r.PathValue("taskID"), r.PathValue("deliveryID"), input.TargetProjectID)
	}
	scope, err := loadScope()
	if requestCtx.Err() != nil {
		return
	}
	if err != nil {
		writeProjectHandoffError(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(requestCtx, 12*time.Second)
	defer cancel()
	source, sourceStatus := s.pool.handoffConnection(scope.source.AgentID)
	target, targetStatus := s.pool.handoffConnection(scope.target.AgentID)
	result := s.checkProjectHandoff(ctx, scope, source, target, sourceStatus, targetStatus)
	if requestCtx.Err() != nil {
		return
	}
	currentScope, err := loadScope()
	if requestCtx.Err() != nil {
		return
	}
	if err != nil {
		writeProjectHandoffError(w, err)
		return
	}
	if currentScope != scope {
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_HANDOFF_SCOPE_CHANGED", "the project handoff changed during the check")
		return
	}
	for _, side := range []struct {
		name string
		conn *BridgeConn
	}{{"source", source}, {"target", target}} {
		if side.conn == nil || (result.Side != "" && result.Side != side.name) {
			continue
		}
		current, status := s.pool.handoffConnection(side.conn.agentID)
		if current == side.conn {
			continue
		}
		if status == protocol.HandoffReady {
			// A compatible replacement has yet to answer this probe.
			status = protocol.HandoffOffline
		}
		result = projectHandoffCheck{Status: status, Side: side.name}
		break
	}
	serverutil.WriteJSON(w, http.StatusOK, result)
}

func writeProjectHandoffError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errHandoffSameMachine):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_HANDOFF_SAME_MACHINE", err.Error())
	case errors.Is(err, store.ErrProjectDirectoryNotAdvertised):
		serverutil.WriteError(w, http.StatusConflict, "PROJECT_DIRECTORY_UNAVAILABLE", err.Error())
	default:
		writeProjectWorkError(w, err)
	}
}

func (s *Server) projectHandoffScope(ctx context.Context, uid, projectID, taskID, deliveryID, targetProjectID string) (projectHandoffScope, error) {
	source, err := s.store.ProjectByID(ctx, uid, projectID)
	if err != nil {
		return projectHandoffScope{}, err
	}
	target, err := s.store.ProjectByID(ctx, uid, targetProjectID)
	if err != nil {
		return projectHandoffScope{}, err
	}
	delivery, err := s.store.ProjectDeliveryByID(ctx, uid, projectID, taskID, deliveryID)
	if err != nil {
		return projectHandoffScope{}, err
	}
	sourceMachine, err := s.store.AgentByIDForUser(ctx, source.AgentID, uid, false)
	if err != nil {
		return projectHandoffScope{}, err
	}
	targetMachine, err := s.store.AgentByIDForUser(ctx, target.AgentID, uid, false)
	if err != nil {
		return projectHandoffScope{}, err
	}
	switch {
	case source.ArchivedAt != 0 || target.ArchivedAt != 0:
		return projectHandoffScope{}, store.ErrProjectArchived
	case targetMachine.MachineID == sourceMachine.MachineID:
		return projectHandoffScope{}, errHandoffSameMachine
	case !slices.Contains(sourceMachine.WorkingDirs, source.CWD) || !slices.Contains(targetMachine.WorkingDirs, target.CWD):
		return projectHandoffScope{}, store.ErrProjectDirectoryNotAdvertised
	case delivery.AcceptedAt <= 0 || !store.ValidProjectDeliveryHead(delivery.GitHead):
		return projectHandoffScope{}, store.ErrProjectDeliveryUnavailable
	}
	return projectHandoffScope{source: source, target: target, commit: delivery.GitHead}, nil
}

func (p *Pool) handoffConnection(agentID string) (*BridgeConn, protocol.ProjectHandoffStatus) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	conn := p.agents[agentID]
	if conn == nil || !conn.acceptingWork() {
		return nil, protocol.HandoffOffline
	}
	select {
	case <-conn.done:
		return nil, protocol.HandoffOffline
	default:
	}
	if conn.capabilities == nil || conn.capabilities.ProjectHandoffCheck != protocol.ProjectHandoffCheckVersion {
		return nil, protocol.HandoffUnsupported
	}
	return conn, protocol.HandoffReady
}

func (s *Server) checkProjectHandoff(ctx context.Context, scope projectHandoffScope, source, target *BridgeConn, sourceStatus, targetStatus protocol.ProjectHandoffStatus) projectHandoffCheck {
	if sourceStatus != protocol.HandoffReady {
		return projectHandoffCheck{Status: sourceStatus, Side: "source"}
	}
	if targetStatus != protocol.HandoffReady {
		return projectHandoffCheck{Status: targetStatus, Side: "target"}
	}
	from := s.probeProjectHandoff(ctx, source, scope.source.CWD, scope.commit)
	if from.Status != protocol.HandoffReady {
		return projectHandoffCheck{Status: from.Status, Side: "source"}
	}
	to := s.probeProjectHandoff(ctx, target, scope.target.CWD, scope.commit)
	if to.Status != protocol.HandoffReady {
		return projectHandoffCheck{Status: to.Status, Side: "target"}
	}
	if from.Repository != to.Repository {
		return projectHandoffCheck{Status: protocol.HandoffRepositoryMismatch}
	}
	if from.Tree != to.Tree {
		return projectHandoffCheck{Status: protocol.HandoffTreeMismatch}
	}
	return projectHandoffCheck{Status: protocol.HandoffReady, Commit: scope.commit, Tree: to.Tree, Repository: to.Repository}
}

func (s *Server) probeProjectHandoff(ctx context.Context, conn *BridgeConn, directory, commit string) protocol.ProjectHandoffProbeResult {
	if ctx.Err() != nil {
		return protocol.ProjectHandoffProbeResult{Status: protocol.HandoffTimedOut}
	}
	pending := pendingHandoffProbe{id: store.NewID("pho"), commit: commit, result: make(chan protocol.ProjectHandoffProbeResult, 1)}
	s.handoffProbeMu.Lock()
	if _, busy := s.handoffProbes[conn]; busy || len(s.handoffProbes) >= maxPendingHandoffProbes {
		s.handoffProbeMu.Unlock()
		return protocol.ProjectHandoffProbeResult{Status: protocol.HandoffBusy}
	}
	s.handoffProbes[conn] = pending
	s.handoffProbeMu.Unlock()
	defer func() {
		s.handoffProbeMu.Lock()
		delete(s.handoffProbes, conn)
		s.handoffProbeMu.Unlock()
	}()
	if !s.pool.CurrentAgent(conn.agentID, conn) {
		return protocol.ProjectHandoffProbeResult{Status: protocol.HandoffOffline}
	}
	probe := protocol.ProjectHandoffProbe{RequestID: pending.id, Commit: commit, Directory: directory}
	if err := conn.Send(protocol.MustEnvelope(protocol.TypeProjectHandoffProbe, "", probe)); err != nil {
		if errors.Is(err, ErrAgentOffline) || errors.Is(err, websocket.ErrCloseSent) {
			return protocol.ProjectHandoffProbeResult{Status: protocol.HandoffOffline}
		}
		return protocol.ProjectHandoffProbeResult{Status: protocol.HandoffBusy}
	}
	select {
	case <-ctx.Done():
		return protocol.ProjectHandoffProbeResult{Status: protocol.HandoffTimedOut}
	case <-conn.done:
		return protocol.ProjectHandoffProbeResult{Status: protocol.HandoffOffline}
	case result := <-pending.result:
		return result
	}
}

func (s *Server) receiveHandoffProbe(conn *BridgeConn, env protocol.Envelope) {
	result, err := protocol.Decode[protocol.ProjectHandoffProbeResult](env)
	if err != nil || env.Sid != "" || !s.pool.CurrentAgent(conn.agentID, conn) {
		return
	}
	s.handoffProbeMu.Lock()
	defer s.handoffProbeMu.Unlock()
	pending, exists := s.handoffProbes[conn]
	if !exists || pending.id != result.RequestID {
		return
	}
	switch result.Status {
	case protocol.HandoffReady:
		if result.Commit != pending.commit || len(result.Tree) != len(pending.commit) || !store.ValidProjectDeliveryHead(result.Tree) || !protocol.ValidHandoffRepository(result.Repository) {
			return
		}
	case protocol.HandoffWorkspaceUnavailable, protocol.HandoffRepositoryUnavailable, protocol.HandoffCommitUnavailable, protocol.HandoffBusy, protocol.HandoffTimedOut:
		result = protocol.ProjectHandoffProbeResult{Status: result.Status}
	default:
		return
	}
	select {
	case pending.result <- result:
	default:
	}
}
