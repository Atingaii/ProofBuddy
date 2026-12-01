package hub

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestDefaultAssistantRetainsExistingSessionAndRejectsForeignMachines(t *testing.T) {
	s, st, uid, agent := newOrchestrationTestServer(t)
	ctx := context.Background()
	other, err := st.UpsertUser(ctx, "other-assistant", "secret")
	if err != nil {
		t.Fatal(err)
	}
	if initial := getJSON(t, s, uid, "/api/assistant", http.StatusOK); initial["assistant"] != nil {
		t.Fatalf("default assistant exists before setup: %#v", initial)
	}
	input := map[string]string{"agentId": agent}
	authedJSON(t, s, other.ID, http.MethodPost, "/api/assistant", input, http.StatusNotFound)
	created := authedJSON(t, s, uid, http.MethodPost, "/api/assistant", input, http.StatusCreated)["assistant"].(map[string]any)
	sid := created["id"].(string)
	if err := s.updateSessionRemoteThreadBySID(ctx, sid, "native-persistent-assistant"); err != nil {
		t.Fatal(err)
	}
	repeated := authedJSON(t, s, uid, http.MethodPost, "/api/assistant", input, http.StatusOK)["assistant"].(map[string]any)
	if repeated["id"] != sid || repeated["remoteThreadId"] != "native-persistent-assistant" {
		t.Fatalf("repeated configuration replaced session identity: %#v", repeated)
	}
	authedJSON(t, s, uid, http.MethodPost, "/api/assistant", map[string]string{"agentId": "new-machine"}, http.StatusConflict)
	if otherView := getJSON(t, s, other.ID, "/api/assistant", http.StatusOK); otherView["assistant"] != nil {
		t.Fatalf("private assistant binding crossed accounts: %#v", otherView)
	}
	authedJSON(t, s, uid, http.MethodDelete, "/api/sessions/"+sid, nil, http.StatusOK)
	if afterDelete := getJSON(t, s, uid, "/api/assistant", http.StatusOK); afterDelete["assistant"] != nil {
		t.Fatalf("dangling assistant session after explicit deletion: %#v", afterDelete)
	}
}

func TestAssistantRouteProposalAdoptsOnlyMatchingTaskVersionOnce(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	s.rollouts = rollout.New(map[string]string{rollout.FeatureOrchestrationPlanWorkspace: "off"})
	ctx := context.Background()
	agent, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	conn := testBridgeConn(agentID, 4)
	conn.capabilities = testCollaborationTemplateCapabilities()
	s.pool.RegisterAgent(conn)
	t.Cleanup(func() { s.pool.UnregisterAgent(agentID, conn) })
	authedJSON(t, s, uid, http.MethodPost, "/api/assistant", map[string]string{"agentId": agentID}, http.StatusCreated)
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "Assistant project", AgentID: agentID, CWD: agent.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	req, _, err := st.CreateRequirement(ctx, uid, project.ID, "Assistant route", "Review the project")
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.CreateProjectTask(ctx, uid, store.ProjectTask{ProjectID: project.ID, RequirementID: req.ID, Title: "Review", Goal: "Review the project"})
	if err != nil {
		t.Fatal(err)
	}
	input := assistantRouteRequest{RequestID: "route-v1", ProjectID: project.ID, TaskID: task.ID, RequirementVersion: 1, Prompt: "Review the saved task"}
	raw, _ := json.Marshal(input)
	result, err := s.callAutomationTool(ctx, uid, "propose_project_route", raw)
	if err != nil {
		t.Fatal(err)
	}
	proposal := result.(map[string]any)["route"].(store.AssistantRoute)
	if proposal.State != "pending" || len(conn.send) != 0 {
		t.Fatalf("proposal started work before adoption: %+v", proposal)
	}
	if _, err := st.ReviseRequirement(ctx, uid, project.ID, 1, store.RequirementRevision{RequirementID: req.ID, Specification: "Use new criteria", Reason: "New spec", AffectedTaskIDs: []string{task.ID}}); err != nil {
		t.Fatal(err)
	}
	path := "/api/assistant/routes/"
	authedJSON(t, s, uid, http.MethodPost, path+proposal.ID+"/accept", nil, http.StatusConflict)
	if len(conn.send) != 0 {
		t.Fatal("stale proposal started work")
	}
	input.RequestID, input.RequirementVersion = "route-v2", 2
	prepared := authedJSON(t, s, uid, http.MethodPost, "/api/assistant/routes", input, http.StatusCreated)["route"].(map[string]any)
	duplicate := authedJSON(t, s, uid, http.MethodPost, "/api/assistant/routes", input, http.StatusOK)["route"].(map[string]any)
	id := prepared["id"].(string)
	if duplicate["id"] != id {
		t.Fatalf("proposal retry created another route: %#v", duplicate)
	}
	// Reserve the real run, then reject an invalid graph after its transaction
	// has tentatively written the task prompt, snapshot and route receipt.
	scope, err := st.ProjectTaskExecution(ctx, uid, project.ID, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	reserved, err := st.CreateOrchestrationRun(ctx, store.CreateOrchestrationRunParams{
		ExecutionMode: "bounded", UserID: uid, AgentID: agent.ID, Mode: "collaboration", Prompt: "An older unaccepted instruction",
		CWD: project.CWD, MaxTurns: 1, ProjectTask: &scope,
	})
	if err != nil {
		t.Fatal(err)
	}
	scope.AssistantRouteID = id
	if _, _, err := st.AcceptDurableOrchestrationPrompt(ctx, store.OrchestrationEvent{RunID: reserved.ID, Kind: "user.message", Content: input.Prompt}, &scope, nil,
		func(int64) (store.OrchestrationTaskGraphDefinition, error) {
			return store.OrchestrationTaskGraphDefinition{PayloadJSON: "{}", PayloadDigest: "invalid-topology"}, nil
		}); err == nil {
		t.Fatal("an invalid graph accepted the route")
	}
	stillPending, err := st.AssistantRoute(ctx, uid, id)
	if err != nil || stillPending.State != "pending" || stillPending.RunID != "" {
		t.Fatalf("failed graph left a receipt: %+v, %v", stillPending, err)
	}
	if events, err := st.ListOrchestrationEvents(ctx, reserved.ID, 10); err != nil || len(events) != 0 {
		t.Fatalf("failed graph left an accepted instruction: %+v, %v", events, err)
	}
	if _, err := st.ProjectContextSnapshot(ctx, reserved.ID, 1); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("failed graph left a snapshot: %v", err)
	}
	accepted := authedJSON(t, s, uid, http.MethodPost, path+id+"/accept", nil, http.StatusOK)["route"].(map[string]any)
	replayed := authedJSON(t, s, uid, http.MethodPost, path+id+"/accept", nil, http.StatusOK)["route"].(map[string]any)
	if accepted["state"] != "applied" || accepted["runId"] != reserved.ID || accepted["runId"] != replayed["runId"] || accepted["promptSeq"] != replayed["promptSeq"] || len(conn.send) != 1 {
		t.Fatalf("acceptance did not retain a single prompt: %#v replay=%#v frames=%d", accepted, replayed, len(conn.send))
	}
	if recovered, err := st.OrchestrationRunByID(ctx, reserved.ID, uid); err != nil || recovered.Prompt != input.Prompt {
		t.Fatalf("recovered run kept the old unaccepted instruction: %+v, %v", recovered, err)
	}
	delivered := decodeTaskDispatchPayload(t, <-conn.send)
	if delivered.ProjectTask == nil || delivered.ProjectTask.TaskID != task.ID || delivered.PromptSeq != int64(accepted["promptSeq"].(float64)) || delivered.RunID != accepted["runId"] || delivered.TaskPrompt != input.Prompt {
		t.Fatalf("assistant dispatched different task or instruction: %+v", delivered)
	}
	if supportedChatRuntime(protocol.ChatRuntimeOpenCode) == false {
		t.Fatal("default assistant did not recognize the new runtime")
	}
}

func TestAssistantRoutesKeepOneChatAcrossTwoOwnedProjects(t *testing.T) {
	s, st, uid, assistantMachineID := newOrchestrationTestServer(t)
	s.rollouts = rollout.New(map[string]string{rollout.FeatureOrchestrationPlanWorkspace: "off"})
	ctx := context.Background()
	assistantMachine, err := st.AgentByID(ctx, assistantMachineID)
	if err != nil {
		t.Fatal(err)
	}
	secondMachine, err := st.UpsertAgentForUser(ctx, uid, "second workspace", "second-assistant-machine", "", "", []string{t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	assistant := authedJSON(t, s, uid, http.MethodPost, "/api/assistant", map[string]string{"agentId": assistantMachineID}, http.StatusCreated)["assistant"].(map[string]any)
	sid := assistant["id"].(string)
	const nativeThreadID = "assistant-native-thread"
	if err := s.updateSessionRemoteThreadBySID(ctx, sid, nativeThreadID); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(s.httpSrv.Handler)
	t.Cleanup(server.Close)
	access := authedJSON(t, s, uid, http.MethodGet, "/api/automation/access", nil, http.StatusOK)
	mcpSession := automationSDKClient(t, server.URL+"/mcp", access["token"].(string))

	var runIDs []string
	for _, machine := range []store.Agent{assistantMachine, secondMachine} {
		bridge := testBridgeConn(machine.ID, 4)
		bridge.capabilities = testCollaborationTemplateCapabilities()
		s.pool.RegisterAgent(bridge)
		t.Cleanup(func() { s.pool.UnregisterAgent(machine.ID, bridge) })
		project, err := st.CreateProject(ctx, uid, store.Project{Name: machine.Name, AgentID: machine.ID, CWD: machine.WorkingDirs[0]})
		if err != nil {
			t.Fatal(err)
		}
		requirement, _, err := st.CreateRequirement(ctx, uid, project.ID, "Review", "Acceptance criteria for "+machine.Name)
		if err != nil {
			t.Fatal(err)
		}
		task, err := st.CreateProjectTask(ctx, uid, store.ProjectTask{ProjectID: project.ID, RequirementID: requirement.ID, Title: "Review", Goal: "Review the project"})
		if err != nil {
			t.Fatal(err)
		}
		instruction := "Review only " + project.Name
		input := assistantRouteRequest{RequestID: project.ID, ProjectID: project.ID, TaskID: task.ID, RequirementVersion: 1, Prompt: instruction}
		result := callAutomationSDK(t, mcpSession, "propose_project_route", input, false)
		pending := result["route"].(map[string]any)
		if pending["state"] != "pending" || len(bridge.send) != 0 {
			t.Fatalf("proposal dispatched before approval: %+v", pending)
		}
		path := "/api/assistant/routes/" + pending["id"].(string) + "/accept"
		accepted := authedJSON(t, s, uid, http.MethodPost, path, nil, http.StatusOK)["route"].(map[string]any)
		replayed := authedJSON(t, s, uid, http.MethodPost, path, nil, http.StatusOK)["route"].(map[string]any)
		if accepted["state"] != "applied" || accepted["runId"] != replayed["runId"] || accepted["promptSeq"] != replayed["promptSeq"] || len(bridge.send) != 1 {
			t.Fatalf("expected one dispatch on the selected machine: accepted=%+v replayed=%+v queued=%d", accepted, replayed, len(bridge.send))
		}
		payload := decodeTaskDispatchPayload(t, <-bridge.send)
		if payload.RunID != accepted["runId"] || payload.PromptSeq != int64(accepted["promptSeq"].(float64)) || payload.TaskPrompt != instruction || payload.CWD != project.CWD || payload.ProjectTask == nil || payload.ProjectTask.TaskID != task.ID {
			t.Fatalf("dispatch did not retain the approved project scope: %+v", payload)
		}
		snapshot, err := st.ProjectContextSnapshot(ctx, payload.RunID, payload.PromptSeq)
		if err != nil || snapshot.Content.ProjectID != project.ID || snapshot.Content.TaskID != task.ID || snapshot.Content.RequirementVersion != 1 {
			t.Fatalf("incorrect frozen project scope: %+v, %v", snapshot, err)
		}
		runIDs = append(runIDs, payload.RunID)
	}
	if runIDs[0] == runIDs[1] {
		t.Fatalf("independent projects reused a run: %v", runIDs)
	}
	sessions, err := st.ListSessions(ctx, uid, 10)
	if err != nil || len(sessions) != 1 || sessions[0].ID != sid || sessions[0].RemoteThreadID != nativeThreadID {
		t.Fatalf("project routing changed the Assistant chat: %+v, %v", sessions, err)
	}
}

func TestAssistantMCPReadsSameOwnedProjectsAndVersionsAsWeb(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	agent, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "MCP project", AgentID: agentID, CWD: agent.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	req, _, err := st.CreateRequirement(ctx, uid, project.ID, "User-managed workflow", "Read existing project data before routing work")
	if err != nil {
		t.Fatal(err)
	}
	args, _ := json.Marshal(map[string]string{"projectId": project.ID, "requirementId": req.ID})
	data, err := s.callAutomationTool(ctx, uid, "get_project", args)
	if err != nil {
		t.Fatal(err)
	}
	view, ok := data.(projectWorkResponse)
	ordinary := getJSON(t, s, uid, "/api/projects/"+project.ID, http.StatusOK)
	if !ok || view.Project.ID != ordinary["project"].(map[string]any)["id"] || view.CurrentRequirement == nil || view.CurrentRequirement.RequirementID != req.ID || view.CurrentRequirement.Version != 1 {
		t.Fatalf("MCP project view = %#v, web view = %#v", data, ordinary)
	}
	other, err := st.UpsertUser(ctx, "other-projects", "secret")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.callAutomationTool(ctx, other.ID, "get_project", args); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("cross-account MCP detail = %v", err)
	}
	result, err := s.callAutomationTool(ctx, other.ID, "list_projects", json.RawMessage(`{}`))
	if err != nil || len(result.(map[string]any)["projects"].([]store.Project)) != 0 {
		t.Fatalf("cross-account MCP list = %#v, %v", result, err)
	}
}
