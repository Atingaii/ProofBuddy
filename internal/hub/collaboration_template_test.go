package hub

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestCollaborationPrivateNativeBindingStaysInStore(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	run, err := st.CreateOrchestrationRun(ctx, store.CreateOrchestrationRunParams{
		UserID: uid, AgentID: agentID, Mode: "collaboration", Prompt: "Audit test evidence", MaxTurns: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	receipt := &protocol.TaskNativeBinding{Runtime: "antigravity", Slot: "antigravity", SessionID: "private-native-id", CWD: "/internal/review"}
	event, err := st.AddOrchestrationEvent(ctx, store.OrchestrationEvent{RunID: run.ID, Kind: "run.end", RunEndData: &protocol.RunEndData{
		NativeBinding: receipt, TerminalReason: "verified-early",
	}})
	if err != nil {
		t.Fatal(err)
	}
	projected := eventToPayload(event)
	if projected.RunEndData.NativeBinding != nil || projected.RunEndData.TerminalReason != "verified-early" || event.RunEndData.NativeBinding == nil {
		t.Fatalf("browser live projection altered evidence or stored binding: %+v", projected)
	}
	page := getJSON(t, s, uid, "/api/orchestrations/"+run.ID+"/events", http.StatusOK)
	items := page["events"].([]any)
	end := items[len(items)-1].(map[string]any)["runEndData"].(map[string]any)
	if end["nativeBinding"] != nil || end["terminalReason"] != "verified-early" {
		t.Fatalf("browser history projection altered evidence or returned the binding: %+v", end)
	}
	saved, err := st.ListOrchestrationEvents(ctx, run.ID, 5)
	if err != nil || len(saved) == 0 || saved[len(saved)-1].RunEndData == nil || saved[len(saved)-1].RunEndData.NativeBinding == nil ||
		saved[len(saved)-1].RunEndData.NativeBinding.SessionID != receipt.SessionID {
		t.Fatalf("native binding was lost from durable history: %+v, %v", saved, err)
	}
}

func TestCollaborationTemplateDispatchAndContinue(t *testing.T) {
	s, st, userID, agentID := newOrchestrationTestServer(t)
	s.rollouts = rollout.New(map[string]string{
		rollout.FeatureOrchestrationPlanWorkspace: "off",
		rollout.FeatureNativeUserInput:            "on",
	})
	ctx := context.Background()
	cwd := t.TempDir()
	template := protocol.CollaborationTemplateThreeRuntimes
	conn := testBridgeConn(agentID, 16)
	s.pool.RegisterAgent(conn)
	t.Cleanup(func() { s.pool.UnregisterAgent(agentID, conn) })
	params := map[string]any{"template": template, "agentId": agentID, "cwd": cwd, "prompt": "Complete the selected task", "maxTurns": 1}
	authedJSON(t, s, userID, http.MethodPost, "/api/orchestrations", params, http.StatusConflict)
	s.pool.UnregisterAgent(agentID, conn)
	conn = testBridgeConn(agentID, 16)
	conn.capabilities = testCollaborationTemplateCapabilities()
	s.pool.RegisterAgent(conn)
	created := authedJSON(t, s, userID, http.MethodPost, "/api/orchestrations", params, http.StatusCreated)
	createdRun := created["run"].(map[string]any)
	runID := createdRun["id"].(string)
	if createdRun["template"] != template {
		t.Fatalf("created run = %#v", createdRun)
	}

	completeRound := func(generation int) {
		t.Helper()
		bindings := []struct{ name, runtime, session string }{
			{"candidate-a", "claude", "claude-candidate-private"},
			{"candidate-b", "codex", "codex-candidate-private"},
			{"integrate", "claude", "claude-integrator-private"},
			{"review", protocol.ChatRuntimeAntigravity, "acp-reviewer-private"},
		}
		for _, want := range bindings {
			var env protocol.Envelope
			select {
			case env = <-conn.send:
			case <-time.After(2 * time.Second):
				t.Fatalf("generation %d did not dispatch %s", generation, want.name)
			}
			payload := decodeTaskDispatchPayload(t, env)
			task := payload.TaskGraph.Tasks[0]
			if payload.Template != template || payload.RunID != runID || payload.TaskGraph.Generation != generation || task.Name != want.name || task.Runtime != want.runtime || strings.Contains(payload.Context, "nativeBinding") {
				t.Fatalf("generation %d payload for %s = %#v (task %#v)", generation, want.name, payload, task)
			}
			binding := protocol.TaskNativeBinding{Runtime: task.Runtime, Slot: task.WorkerSlot, SessionID: want.session, CWD: cwd}
			reset := generation == 3 && task.Name == "candidate-a"
			if (generation == 1 || reset) && (payload.NativeBinding != nil || payload.Resume) {
				t.Fatalf("fresh lane reused an unrelated session: %#v", payload.NativeBinding)
			}
			if generation > 1 && !reset && (payload.NativeBinding == nil || *payload.NativeBinding != binding || !payload.Resume || payload.RunCWD != cwd) {
				t.Fatalf("follow-up did not resume its original lane: %#v", payload)
			}
			ref := &protocol.TaskAttemptRef{GraphID: payload.TaskGraph.ID, TaskID: task.ID, AttemptID: task.AttemptID, Name: task.Name, Role: task.Role, WorkerSlot: task.WorkerSlot, Runtime: task.Runtime, Round: payload.TaskGraph.Round, MaxRounds: payload.TaskGraph.MaxRounds, PayloadDigest: task.PayloadDigest}
			s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{RunID: runID, Kind: "run.start", Task: ref, RunStartData: &protocol.RunStartData{CWD: cwd}}))
			if task.Name == "review" {
				s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{RunID: runID, Kind: "turn.usage", CLI: task.Runtime, TurnID: task.AttemptID, Task: ref, Role: task.Role,
					Data: map[string]any{"native": true, "inputTokens": 6, "cacheReadTokens": 4, "outputTokens": 3, "reasoningTokens": 2}}))
			}
			terminal := protocol.OrchestrationEventPayload{RunID: runID, Kind: "run.end", CLI: task.Runtime, Task: ref, Content: "Lane handoff", RunEndData: &protocol.RunEndData{NativeBinding: &binding}}
			if task.Name == "review" {
				terminal.RunEndData.TerminalReason = "verified-early"
				terminal.RunEndData.VerifierVerdict = &protocol.VerifierVerdict{Status: "pass", Reason: "isolated acceptance fixture", Evidence: []string{"go test ./..."}}
				terminal.RunConclusion = &protocol.RunConclusion{Outcome: "completed", Summary: "Accepted"}
			}
			s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", terminal))
		}
	}
	completeRound(1)
	run, err := st.OrchestrationRunByID(ctx, runID, userID)
	if err != nil || run.Status != store.OrchestrationCompleted || run.Template != template {
		t.Fatalf("first run = %+v, %v", run, err)
	}
	followUp := "/api/orchestrations/" + runID + "/prompts"
	authedJSON(t, s, userID, http.MethodPost, followUp, map[string]any{"prompt": "continue", "cwd": t.TempDir()}, http.StatusBadRequest)
	authedJSON(t, s, userID, http.MethodPost, followUp, map[string]any{"prompt": "continue", "workerPair": "codex-codex"}, http.StatusBadRequest)
	authedJSON(t, s, userID, http.MethodPost, followUp, map[string]any{"prompt": "continue"}, http.StatusOK)
	completeRound(2)
	stats := getJSON(t, s, userID, "/api/orchestrations/"+runID+"/stats", http.StatusOK)
	encoded, _ := json.Marshal(stats)
	if !strings.Contains(string(encoded), `"cli":"antigravity"`) || !strings.Contains(string(encoded), `"reasoningTokens":4`) {
		t.Fatalf("Antigravity usage was lost: %s", encoded)
	}
	authedJSON(t, s, userID, http.MethodPost, followUp, map[string]any{"prompt": "continue", "restartNativeTasks": []string{"another-run-task"}}, http.StatusBadRequest)
	s.cfg.Automation.PublicURL = "https://lab.example.test"
	access := getJSON(t, s, userID, "/api/automation/access", http.StatusOK)
	server := httptest.NewServer(s.httpSrv.Handler)
	defer server.Close()
	session := automationSDKClient(t, server.URL+"/mcp", access["token"].(string))
	continued := callAutomationSDK(t, session, "continue_run", map[string]any{
		"runId": runID, "operation": "follow_up", "clientRequestId": "restart-candidate-a",
		"prompt": "restart the candidate-a context", "restartNativeTasks": []string{"candidate-a"},
	}, false)
	if continued["runId"] != runID || continued["state"] != "accepted" || continued["promptSeq"].(float64) <= 0 {
		t.Fatalf("MCP follow-up returned %#v", continued)
	}
	completeRound(3)
}

func TestNativeRecoveryAcceptsPlanningTasksAfterLaterRound(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	run, err := st.CreateOrchestrationRun(ctx, store.CreateOrchestrationRunParams{
		UserID: uid, AgentID: agentID, Mode: "collaboration", MaxTurns: 2,
		Prompt: "Complete a planned task", Template: protocol.CollaborationTemplateThreeRuntimes,
	})
	if err != nil {
		t.Fatal(err)
	}
	payload := protocol.OrchestrationStartPayload{RunID: run.ID, Mode: run.Mode, Round: 1, PlanWorkspace: true}
	first, err := defineOrchestrationTaskGraph(payload)
	if err != nil {
		t.Fatal(err)
	}
	graph, err := st.CreateOrchestrationTaskGraph(ctx, run.ID, first.PayloadJSON, first.PayloadDigest, first.Tasks)
	if err != nil {
		t.Fatal(err)
	}
	payload.Round = 2
	second, err := defineOrchestrationTaskGraph(payload)
	if err != nil {
		t.Fatal(err)
	}
	if _, created, err := st.CreateNextOrchestrationTaskGraph(ctx, run.ID, graph.ID, second.PayloadJSON, second.PayloadDigest, second.Tasks); err != nil || !created {
		t.Fatalf("second round created=%v, err=%v", created, err)
	}
	if err := st.UpdateOrchestrationRunStatus(ctx, run.ID, store.OrchestrationCompleted, ""); err != nil {
		t.Fatal(err)
	}
	run, err = st.OrchestrationRunByID(ctx, run.ID, uid)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.validateNativeTaskRestarts(ctx, run, false, []string{"plan", "plan-review"}); err != nil {
		t.Fatalf("planning tasks should return on continuation: %v", err)
	}
	if err := s.validateNativeTaskRestarts(ctx, run, false, []string{"plan", "plan"}); err == nil {
		t.Fatal("duplicate native task names were accepted")
	}
}

func testCollaborationTemplateCapabilities() *protocol.BridgeCapabilities {
	ready := protocol.BridgeCLICapability{Available: true, BrowserApproval: true, ApprovalMode: "review-required"}
	return &protocol.BridgeCapabilities{
		DurableTaskGraph: true, AutomationInteractions: 1, ProjectTasks: protocol.ProjectTaskContextVersion,
		CollaborationTemplates: []string{protocol.CollaborationTemplateThreeRuntimes},
		Orchestration:          map[string]protocol.BridgeCLICapability{"codex": ready, "claude": ready, protocol.ChatRuntimeAntigravity: ready},
		NativeUserInput:        map[string]protocol.NativeUserInputCapability{"codex": {Version: 3, Available: true}, "claude": {Version: 3, Available: true}},
	}
}

func TestCollaborationTemplateMCPPreview(t *testing.T) {
	s, _, userID, agentID := newOrchestrationTestServer(t)
	s.rollouts = rollout.New(map[string]string{rollout.FeatureNativeUserInput: "on"})
	conn := testBridgeConn(agentID, 4)
	conn.capabilities = testCollaborationTemplateCapabilities()
	s.pool.RegisterAgent(conn)
	t.Cleanup(func() { s.pool.UnregisterAgent(agentID, conn) })
	raw, _ := json.Marshal(map[string]any{"endpointId": agentID, "prompt": "Review the repository", "template": protocol.CollaborationTemplateThreeRuntimes})
	plan, err := s.resolveAutomationRun(context.Background(), userID, raw, nil)
	if err != nil {
		t.Fatal(err)
	}
	if plan.request.Template != protocol.CollaborationTemplateThreeRuntimes || !strings.Contains(string(plan.Configuration), `"antigravity":{"cli":"antigravity","nativeDefault":true}`) || len(conn.send) != 0 {
		t.Fatalf("collaboration preview = %s, dispatches = %d", plan.Configuration, len(conn.send))
	}
}
