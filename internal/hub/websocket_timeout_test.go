package hub

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestResilientWebSocketReadTimeout(t *testing.T) {
	tests := []struct {
		configured time.Duration
		heartbeat  time.Duration
		want       time.Duration
	}{
		{0, 15 * time.Second, 90 * time.Second},
		{45 * time.Second, 15 * time.Second, 90 * time.Second},
		{2 * time.Minute, 15 * time.Second, 2 * time.Minute},
		{0, 30 * time.Second, 3 * time.Minute},
	}
	for _, tc := range tests {
		if got := resilientWebSocketReadTimeout(tc.configured, tc.heartbeat); got != tc.want {
			t.Fatalf("resilientWebSocketReadTimeout(%s, %s) = %s, want %s", tc.configured, tc.heartbeat, got, tc.want)
		}
	}
}

func TestBridgeReconnectGraceUsesEffectiveBridgeBackoff(t *testing.T) {
	tests := []struct {
		min  time.Duration
		max  time.Duration
		want time.Duration
	}{
		{0, 0, 23*time.Second + 500*time.Millisecond},
		{5 * time.Second, 30 * time.Second, 61 * time.Second},
		{10 * time.Second, 5 * time.Second, 31 * time.Second},
	}
	for _, tc := range tests {
		cfg := config.Default()
		cfg.Bridge.ReconnectMin = config.Duration{Duration: tc.min}
		cfg.Bridge.ReconnectMax = config.Duration{Duration: tc.max}
		s := &Server{cfg: &cfg}
		if got := s.bridgeReconnectGrace(); got != tc.want {
			t.Fatalf("bridgeReconnectGrace(%s, %s) = %s, want %s", tc.min, tc.max, got, tc.want)
		}
	}
}

func TestBridgeDisconnectSettlesOnlyAfterTheCurrentReconnectGrace(t *testing.T) {
	s, st, userID, agentID := newOrchestrationTestServer(t)
	ctx := t.Context()
	agent, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	enroll := store.EnrollToken{UserID: userID}
	reg := protocol.RegisterPayload{MachineID: agent.MachineID, Name: agent.Name, Instance: "same-process"}
	register := func() *BridgeConn {
		t.Helper()
		_, conn, err := s.registerBridge(ctx, nil, reg, enroll)
		if err != nil {
			t.Fatal(err)
		}
		return conn
	}
	disconnect := func(conn *BridgeConn) *time.Timer {
		t.Helper()
		s.unregisterBridge(conn, time.Hour, "transport closed")
		timer := s.bridgeRecoveryTimers[agentID]
		if timer == nil {
			t.Fatal("current disconnect did not schedule recovery")
		}
		t.Cleanup(func() { timer.Stop() })
		return timer
	}
	expire := func(timer *time.Timer, reason string) {
		t.Helper()
		s.bridgeRecoveryMu.Lock()
		defer s.bridgeRecoveryMu.Unlock()
		if err := s.settleBridgeAfterDisconnect(ctx, agentID, timer, reason); err != nil {
			t.Fatal(err)
		}
	}

	first := register()
	firstTimer := disconnect(first)
	second := register()
	if firstTimer.Stop() {
		t.Fatal("reconnect left the first timer armed")
	}
	s.unregisterBridge(first, time.Hour, "superseded connection closed again")
	if s.bridgeRecoveryTimers[agentID] != nil || !s.pool.agentConnected(agentID) {
		t.Fatal("a stale close scheduled recovery or removed the current Bridge")
	}

	run := createOrchestrationRun(t, st, userID, agentID)
	if err := st.UpdateOrchestrationRunStatus(ctx, run.ID, store.OrchestrationRunning, ""); err != nil {
		t.Fatal(err)
	}
	graph := createHubTaskGraph(t, st, run)
	_, attempt, claimed, err := st.ClaimReadyTask(ctx, graph.Tasks[0].ID, "")
	if err != nil || !claimed {
		t.Fatalf("claim graph task: claimed=%v err=%v", claimed, err)
	}
	secondTimer := disconnect(second)
	expire(firstTimer, "previous outage expired")
	s.recoverInterruptedRuns(ctx)

	current, err := st.TaskGraphByRun(ctx, run.ID)
	if err != nil || current.Tasks[0].Status != store.TaskDispatching || current.Tasks[0].CurrentAttemptID != attempt.ID {
		t.Fatalf("the current attempt lost its reconnect grace: %+v, %v", current, err)
	}
	expire(secondTimer, "current outage expired")
	expire(secondTimer, "duplicate expiry")
	current, err = st.TaskGraphByRun(ctx, run.ID)
	if err != nil || current.Status != store.TaskGraphUnknown || current.Tasks[0].Status != store.TaskUnknown ||
		current.Tasks[0].CurrentAttemptID != attempt.ID || !strings.Contains(current.Tasks[0].Error, "current outage expired") {
		t.Fatalf("recovery did not fence the same attempt once: %+v, %v", current, err)
	}
}

func TestInterruptedTaskRejectsBufferedEvents(t *testing.T) {
	s, st, userID, agentID := newOrchestrationTestServer(t)
	ctx := t.Context()
	run := createOrchestrationRun(t, st, userID, agentID)
	graph := createHubTaskGraph(t, st, run)
	task, attempt, claimed, err := st.ClaimReadyTask(ctx, graph.Tasks[0].ID, "")
	if err != nil || !claimed {
		t.Fatalf("claim graph task: claimed=%v err=%v", claimed, err)
	}
	ref := &protocol.TaskAttemptRef{GraphID: graph.ID, TaskID: task.ID, AttemptID: attempt.ID, PayloadDigest: attempt.PayloadDigest}
	emit := func(kind, output string) {
		s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{
			RunID: run.ID, Kind: kind, Task: ref, Content: output,
		}))
	}
	emit("run.start", "Task started")
	if err := s.settleOfflineBridge(ctx, agentID, "transport grace expired"); err != nil {
		t.Fatal(err)
	}
	readEvents := func() []store.OrchestrationEvent {
		t.Helper()
		events, err := st.ListOrchestrationEvents(ctx, run.ID, 100)
		if err != nil {
			t.Fatal(err)
		}
		return events
	}
	before := readEvents()
	if len(before) != 2 || before[0].Kind != "run.start" || before[1].Kind != "run.error" {
		t.Fatalf("unexpected event history before buffered events: %+v", before)
	}
	emit("run.start", "Buffered start")
	emit("turn.delta", "Buffered output")
	emit("run.end", "Buffered completion")
	if after := readEvents(); len(after) != len(before) {
		t.Fatalf("the interrupted task appended buffered events: %+v", after)
	}
	latest, err := st.TaskGraphByRun(ctx, run.ID)
	if err != nil || latest.Status != store.TaskGraphUnknown || latest.Tasks[0].Status != store.TaskUnknown || latest.Tasks[0].CurrentAttemptID != attempt.ID {
		t.Fatalf("buffered events changed the interrupted graph: %+v, %v", latest, err)
	}
}

func TestFailedTaskDoesNotDiscardItsSiblingReceipt(t *testing.T) {
	s, st, userID, agentID := newOrchestrationTestServer(t)
	ctx := t.Context()
	run := createOrchestrationRun(t, st, userID, agentID)
	graph, err := st.CreateOrchestrationTaskGraph(ctx, run.ID, "{}", "parallel", []store.CreateTaskSpec{
		{Name: "first", Role: store.TaskRoleWorker, PayloadJSON: "{}", PayloadDigest: "first"},
		{Name: "sibling", Role: store.TaskRoleWorker, PayloadJSON: "{}", PayloadDigest: "sibling"},
	})
	if err != nil {
		t.Fatal(err)
	}
	claim := func(index int) *protocol.TaskAttemptRef {
		t.Helper()
		task, attempt, claimed, err := st.ClaimReadyTask(ctx, graph.Tasks[index].ID, "")
		if err != nil || !claimed {
			t.Fatalf("claim graph task %d: claimed=%v err=%v", index, claimed, err)
		}
		return &protocol.TaskAttemptRef{GraphID: graph.ID, TaskID: task.ID, AttemptID: attempt.ID, PayloadDigest: attempt.PayloadDigest}
	}
	first, sibling := claim(0), claim(1)
	send := func(ref *protocol.TaskAttemptRef, kind string) {
		s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{
			RunID: run.ID, Kind: kind, Task: ref,
		}))
	}
	send(first, "run.error")
	send(sibling, "run.end")
	latest, err := st.TaskGraphByRun(ctx, run.ID)
	if err != nil || latest.Status != store.TaskGraphFailed || latest.Tasks[1].Status != store.TaskSucceeded {
		t.Fatalf("sibling receipt changed the failed graph or was dropped: %+v, %v", latest, err)
	}
	closed, err := st.OrchestrationRunByID(ctx, run.ID, userID)
	if err != nil || closed.Status != store.OrchestrationFailed {
		t.Fatalf("sibling receipt reopened the failed run: %+v, %v", closed, err)
	}
}

func TestBoundedTransportReason(t *testing.T) {
	if got := boundedTransportReason(nil); got != "unknown transport closure" {
		t.Fatalf("nil reason = %q", got)
	}
	if got := boundedTransportReason(fmt.Errorf("websocket: close 1006 (abnormal closure)")); got != "websocket: close 1006 (abnormal closure)" {
		t.Fatalf("reason = %q", got)
	}
}
