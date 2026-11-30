package hub

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestChatRuntimeBindingRequiresExecutionCapabilityAndSurvivesDowngrade(t *testing.T) {
	for _, runtime := range []string{protocol.ChatRuntimeAntigravity, protocol.ChatRuntimeOpenCode} {
		t.Run(runtime, func(t *testing.T) { testChatRuntimeBinding(t, runtime) })
	}
}

func testChatRuntimeBinding(t *testing.T, runtime string) {
	t.Helper()
	s, st := newAuthTestServer(t)
	ctx := context.Background()
	user, err := st.UserByUsername(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, user.ID, "machine", "runtime-test-machine", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	cookie := loginCookie(t, s, map[string]string{"username": "admin", "password": "secret12345"})
	preflight := NewBridgeConn(agent.ID, nil, 5, &protocol.BridgeCapabilities{
		RuntimeDiscovery: &protocol.RuntimeDiscovery{Version: 1, Detected: []string{runtime}},
	}, "detection-only")
	s.pool.RegisterAgent(preflight)
	req := map[string]string{"agentId": agent.ID, "title": "Native chat", "runtime": runtime}
	blocked := authJSONRequestWithCookie(t, s, http.MethodPost, "/api/sessions", cookie, req, http.StatusConflict)
	if blocked["code"] != "CHAT_RUNTIME_UNAVAILABLE" {
		t.Fatalf("discovery-only enrollment: %#v", blocked)
	}
	legacy := authJSONRequestWithCookie(t, s, http.MethodPost, "/api/sessions", cookie,
		map[string]string{"agentId": agent.ID, "title": "Default chat"}, http.StatusCreated)["session"].(map[string]any)
	if _, exists := legacy["runtime"]; exists {
		t.Fatalf("historical default unexpectedly bound: %#v", legacy)
	}
	ready := NewBridgeConn(agent.ID, nil, 5, &protocol.BridgeCapabilities{
		Chat: map[string]protocol.BridgeCLICapability{
			runtime: {Available: true, BrowserApproval: true, ApprovalMode: "review-required"},
		},
	}, "native-acp")
	s.pool.RegisterAgent(ready)
	created := authJSONRequestWithCookie(t, s, http.MethodPost, "/api/sessions", cookie, req, http.StatusCreated)["session"].(map[string]any)
	sid := created["id"].(string)
	if created["runtime"] != runtime {
		t.Fatalf("created session: %#v", created)
	}
	session, err := st.SessionByID(ctx, sid, user.ID)
	if err != nil || session.Runtime != runtime {
		t.Fatalf("persisted binding: %+v, %v", session, err)
	}
	open := protocol.MustEnvelope(protocol.TypeOpenSession, sid, protocol.OpenSessionPayload{Sid: sid, Runtime: runtime})
	if err := s.pool.sendToChatAgent(agent.ID, session.Runtime, open); err != nil {
		t.Fatal(err)
	}
	if len(ready.send) != 1 {
		t.Fatal("capable connection did not receive explicit open request")
	}
	downgraded := NewBridgeConn(agent.ID, nil, 5, nil, "legacy")
	s.pool.RegisterAgent(downgraded)
	if err := s.pool.sendToChatAgent(agent.ID, session.Runtime, open); !errors.Is(err, errChatRuntimeUnavailable) {
		t.Fatalf("downgraded connection error = %v", err)
	}
	if len(downgraded.send) != 0 {
		t.Fatal("explicit native chat was delivered to a non-capable connection")
	}
	if err := s.pool.sendToChatAgent(agent.ID, "", open); err != nil {
		t.Fatalf("legacy runtime dispatch changed: %v", err)
	}
}
