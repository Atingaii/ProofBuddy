package hub

import (
	"context"
	"net/http"
	"testing"

	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestInboxProjectsOnlyOwnedLiveNativeInteractions(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	approvalRun := createOrchestrationRun(t, st, uid, agentID)
	questionRun := createOrchestrationRun(t, st, uid, agentID)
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
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case frame := <-bridge.send:
				const instance = "verified-bridge-instance"
				switch frame.Type {
				case protocol.TypeApprovalSync:
					p, _ := protocol.Decode[protocol.ApprovalSyncPayload](frame)
					reply := protocol.ApprovalSnapshotPayload{RunID: p.RunID, SyncID: p.SyncID, InstanceID: instance}
					if p.RunID == approvalRun.ID {
						reply.Requests = []protocol.ApprovalRequestPayload{{RunID: p.RunID, InstanceID: instance, ExecutionID: "approval-attempt", RequestID: "approval-one", Command: "go test ./..."}}
					}
					s.handleBridgeEnvelope(ctx, agentID, protocol.MustEnvelope(protocol.TypeApprovalSnapshot, "", reply))
				case protocol.TypeUserInputSync:
					p, _ := protocol.Decode[protocol.UserInputSyncPayload](frame)
					reply := protocol.UserInputSnapshotPayload{RunID: p.RunID, SyncID: p.SyncID, InstanceID: instance}
					if p.RunID == questionRun.ID {
						reply.Requests = []protocol.UserInputRequestPayload{{RunID: p.RunID, InstanceID: instance, ExecutionID: "question-attempt", RequestID: "question-one", CLI: "codex",
							Questions: []protocol.UserInputQuestion{{ID: "pkg", Question: "Which module should be checked?"}}}}
					}
					s.handleBridgeEnvelope(ctx, agentID, protocol.MustEnvelope(protocol.TypeUserInputSnapshot, "", reply))
				}
			}
		}
	}()
	view := getJSON(t, s, uid, "/api/inbox", http.StatusOK)
	runs := view["interactions"].([]any)
	if len(runs) != 2 {
		t.Fatalf("expected two owned runs with native interactions: %#v", view)
	}
	for _, raw := range runs {
		run := raw.(map[string]any)
		switch run["id"] {
		case approvalRun.ID:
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
	if unavailable := view["unavailableRunIds"].([]any); len(unavailable) != 1 || unavailable[0] != offlineRun.ID {
		t.Fatalf("offline run status = %#v", unavailable)
	}
}
