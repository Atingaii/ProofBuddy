package hub

import (
	"context"
	"net/http"
	"slices"
	"testing"

	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestInboxProjectsOnlyOwnedLiveNativeInteractions(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	approvalRun := createOrchestrationRun(t, st, uid, agentID)
	questionRun := createOrchestrationRun(t, st, uid, agentID)
	partialRun := createOrchestrationRun(t, st, uid, agentID)
	timeoutRun := createOrchestrationRun(t, st, uid, agentID)
	disconnecting, err := st.UpsertAgentForUser(ctx, uid, "Disconnecting", "disconnecting-inbox", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	disconnectingRun := createOrchestrationRun(t, st, uid, disconnecting.ID)
	offline, err := st.UpsertAgentForUser(ctx, uid, "Offline", "offline-inbox", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	offlineRun := createOrchestrationRun(t, st, uid, offline.ID)
	other, err := st.UpsertUser(ctx, "foreign-inbox", "secret")
	if err != nil {
		t.Fatal(err)
	}
	createOrchestrationRun(t, st, other.ID, agentID)
	bridge := nativeUserInputTestAgent(agentID, 3)
	bridge.capabilities.AutomationInteractions = 1
	s.pool.RegisterAgent(bridge)
	defer s.pool.UnregisterAgent(agentID, bridge)
	disconnectingBridge := nativeUserInputTestAgent(disconnecting.ID, 3)
	disconnectingBridge.capabilities.AutomationInteractions = 1
	s.pool.RegisterAgent(disconnectingBridge)
	defer s.pool.UnregisterAgent(disconnecting.ID, disconnectingBridge)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case frame := <-disconnectingBridge.send:
				if frame.Type != protocol.TypeApprovalSync {
					continue
				}
				p, _ := protocol.Decode[protocol.ApprovalSyncPayload](frame)
				reply := protocol.ApprovalSnapshotPayload{RunID: p.RunID, SyncID: p.SyncID, InstanceID: "disconnecting-instance",
					Requests: []protocol.ApprovalRequestPayload{{RunID: p.RunID, InstanceID: "disconnecting-instance", ExecutionID: "approval-attempt", RequestID: "approval-one"}}}
				s.handleBridgeEnvelope(ctx, disconnecting.ID, protocol.MustEnvelope(protocol.TypeApprovalSnapshot, "", reply))
				s.pool.UnregisterAgent(disconnecting.ID, disconnectingBridge)
			case frame := <-bridge.send:
				const instance = "verified-bridge-instance"
				switch frame.Type {
				case protocol.TypeApprovalSync:
					p, _ := protocol.Decode[protocol.ApprovalSyncPayload](frame)
					reply := protocol.ApprovalSnapshotPayload{RunID: p.RunID, SyncID: p.SyncID, InstanceID: instance}
					if p.RunID == approvalRun.ID || p.RunID == partialRun.ID || p.RunID == timeoutRun.ID {
						reply.Requests = []protocol.ApprovalRequestPayload{{RunID: p.RunID, InstanceID: instance, ExecutionID: "approval-attempt", RequestID: "approval-one", Command: "go test ./..."}}
					}
					if p.RunID == questionRun.ID {
						reply.Error = "native approval snapshot unavailable"
					}
					s.handleBridgeEnvelope(ctx, agentID, protocol.MustEnvelope(protocol.TypeApprovalSnapshot, "", reply))
				case protocol.TypeUserInputSync:
					p, _ := protocol.Decode[protocol.UserInputSyncPayload](frame)
					if p.RunID == timeoutRun.ID {
						continue
					}
					reply := protocol.UserInputSnapshotPayload{RunID: p.RunID, SyncID: p.SyncID, InstanceID: instance}
					if p.RunID == questionRun.ID {
						reply.Requests = []protocol.UserInputRequestPayload{{RunID: p.RunID, InstanceID: instance, ExecutionID: "question-attempt", RequestID: "question-one", CLI: "codex",
							Questions: []protocol.UserInputQuestion{{ID: "pkg", Question: "Which module should be checked?"}}}}
					}
					if p.RunID == partialRun.ID {
						reply.ReconcileError = "native question snapshot unavailable"
					}
					s.handleBridgeEnvelope(ctx, agentID, protocol.MustEnvelope(protocol.TypeUserInputSnapshot, "", reply))
				}
			}
		}
	}()
	view := getJSON(t, s, uid, "/api/inbox", http.StatusOK)
	runs := view["interactions"].([]any)
	if len(runs) != 5 {
		t.Fatalf("expected five owned runs with native interactions: %#v", view)
	}
	for _, raw := range runs {
		run := raw.(map[string]any)
		switch run["id"] {
		case approvalRun.ID, partialRun.ID, timeoutRun.ID, disconnectingRun.ID:
			if approvals := run["approvals"].([]any); len(approvals) != 1 || approvals[0].(map[string]any)["requestId"] != "approval-one" {
				t.Fatalf("approval target lost: %#v", run)
			}
		case questionRun.ID:
			if questions := run["questions"].([]any); len(questions) != 1 || questions[0].(map[string]any)["requestId"] != "question-one" {
				t.Fatalf("question target lost: %#v", run)
			}
		default:
			t.Fatalf("foreign or offline request leaked: %#v", run)
		}
	}
	unavailable := view["unavailableRunIds"].([]any)
	if len(unavailable) != 5 {
		t.Fatalf("offline or partially unavailable run status = %#v", unavailable)
	}
	for _, id := range []string{offlineRun.ID, partialRun.ID, timeoutRun.ID, disconnectingRun.ID, questionRun.ID} {
		if !slices.Contains(unavailable, any(id)) {
			t.Fatalf("missing unavailable status for %q: %#v", id, unavailable)
		}
	}
}
