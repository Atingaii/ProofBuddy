package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestProjectWorkRevisionHistoryAndScope(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	other, err := st.UpsertUser(ctx, "other", "secret")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.AgentByIDForUser(ctx, agentID, uid, false)
	if err != nil || len(agent.WorkingDirs) != 1 {
		t.Fatalf("machine fixture = %#v, %v", agent, err)
	}
	cwd := agent.WorkingDirs[0]
	projectInput := map[string]any{"name": "ProofBuddy demo", "agentId": agentID, "cwd": cwd}
	authedJSON(t, s, other.ID, http.MethodPost, "/api/projects", projectInput, http.StatusNotFound)
	authedJSON(t, s, uid, http.MethodPost, "/api/projects", map[string]any{"name": "Invalid directory", "agentId": agentID, "cwd": t.TempDir()}, http.StatusBadRequest)
	project := authedJSON(t, s, uid, http.MethodPost, "/api/projects", projectInput, http.StatusCreated)["project"].(map[string]any)
	projectPath := "/api/projects/" + project["id"].(string)
	getJSON(t, s, other.ID, projectPath, http.StatusNotFound)
	requirement := authedJSON(t, s, uid, http.MethodPost, projectPath+"/requirements", map[string]any{"title": "Discovery settings", "specification": "Initial requirements"}, http.StatusCreated)["requirement"].(map[string]any)
	requirementID := requirement["id"].(string)
	taskInput := map[string]any{"title": "CLI discovery", "goal": "Show configured runtimes", "requirementId": requirementID}
	first := authedJSON(t, s, uid, http.MethodPost, projectPath+"/tasks", taskInput, http.StatusCreated)["task"].(map[string]any)
	second := authedJSON(t, s, uid, http.MethodPost, projectPath+"/tasks", taskInput, http.StatusCreated)["task"].(map[string]any)
	firstID := first["id"].(string)
	secondID := second["id"].(string)
	requirementPath := projectPath + "/requirements/" + requirementID
	revisionInput := map[string]any{"baseVersion": 1, "specification": "Add an ACP eligibility signal", "reason": "Required by discovery settings"}
	authedJSON(t, s, uid, http.MethodPost, requirementPath+"/revisions", revisionInput, http.StatusBadRequest)
	revisionInput["affectedTaskIds"] = []string{firstID, "ptk_missing"}
	authedJSON(t, s, uid, http.MethodPost, requirementPath+"/revisions", revisionInput, http.StatusNotFound)
	revisionInput["affectedTaskIds"] = []string{firstID}
	authedJSON(t, s, uid, http.MethodPost, requirementPath+"/revisions", revisionInput, http.StatusCreated)
	authedJSON(t, s, uid, http.MethodPost, requirementPath+"/revisions", revisionInput, http.StatusConflict)
	view := getJSON(t, s, uid, projectPath, http.StatusOK)
	versions := map[string]map[string]any{}
	for _, raw := range view["tasks"].([]any) {
		task := raw.(map[string]any)
		versions[task["id"].(string)] = task
	}
	if versions[firstID]["status"] != "needs_review" || versions[firstID]["requirementVersion"] != float64(2) || versions[secondID]["status"] != "ready" || versions[secondID]["requirementVersion"] != float64(1) {
		t.Fatalf("unexpected task changes: %#v", versions)
	}
	history := getJSON(t, s, uid, requirementPath, http.StatusOK)["revisions"].([]any)
	if len(history) != 2 || history[0].(map[string]any)["specification"] != "Add an ACP eligibility signal" || history[1].(map[string]any)["specification"] != "Initial requirements" {
		t.Fatalf("revision history was lost: %#v", history)
	}
	authedJSON(t, s, uid, http.MethodPost, projectPath+"/archive", nil, http.StatusOK)
	authedJSON(t, s, uid, http.MethodPost, projectPath+"/tasks", taskInput, http.StatusConflict)
	getJSON(t, s, uid, requirementPath+"?beforeVersion=2", http.StatusOK)
	if err := st.Migrate(ctx); err != nil {
		t.Fatalf("repeated migration: %v", err)
	}
	getJSON(t, s, uid, projectPath, http.StatusOK)
}

func TestProjectTaskContinuationUsesExplicitRevisionAndSameRun(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	s.rollouts = rollout.New(map[string]string{rollout.FeatureOrchestrationPlanWorkspace: "off"})
	ctx := context.Background()
	agent, err := st.AgentByIDForUser(ctx, agentID, uid, false)
	if err != nil || len(agent.WorkingDirs) != 1 {
		t.Fatalf("machine fixture = %#v, %v", agent, err)
	}
	conn := testBridgeConn(agentID, 8)
	conn.capabilities = testCollaborationTemplateCapabilities()
	s.pool.RegisterAgent(conn)
	t.Cleanup(func() { s.pool.UnregisterAgent(agentID, conn) })
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "Project run", AgentID: agent.ID, CWD: agent.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	req, _, err := st.CreateRequirement(ctx, uid, project.ID, "Review workflow", "Original requirement input")
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.CreateProjectTask(ctx, uid, store.ProjectTask{ProjectID: project.ID, RequirementID: req.ID, Title: "Review", Goal: "Inspect topic"})
	if err != nil {
		t.Fatal(err)
	}
	taskPath := "/api/projects/" + project.ID + "/tasks/" + task.ID
	createKnowledge := func(title, body string, approve bool) store.ProjectKnowledge {
		t.Helper()
		entry, err := st.SaveProjectKnowledge(ctx, uid, project.ID, "", 0, store.ProjectKnowledgeVersion{Title: title, Body: body})
		if err != nil {
			t.Fatal(err)
		}
		if approve {
			if _, err := st.ApproveProjectKnowledge(ctx, uid, project.ID, entry.ID, entry.LatestVersion); err != nil {
				t.Fatal(err)
			}
		}
		return entry
	}
	editKnowledge := func(entry store.ProjectKnowledge, revision store.ProjectKnowledgeVersion) {
		t.Helper()
		next, err := st.SaveProjectKnowledge(ctx, uid, project.ID, entry.ID, entry.LatestVersion, revision)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.ApproveProjectKnowledge(ctx, uid, project.ID, entry.ID, next.LatestVersion); err != nil {
			t.Fatal(err)
		}
	}
	stableKnowledge, err := st.SaveProjectKnowledge(ctx, uid, project.ID, "", 0, store.ProjectKnowledgeVersion{
		Title: "Stable guide", Body: "stable approved source", SourceRequirementID: req.ID, SourceVersion: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.ApproveProjectKnowledge(ctx, uid, project.ID, stableKnowledge.ID, 1); err != nil {
		t.Fatal(err)
	}
	changedKnowledge := createKnowledge("Changed guide", "previous approved source", true)
	withdrawnKnowledge := createKnowledge("Withdrawal example", "previously active example", true)
	createKnowledge("Long Unicode guide", strings.Repeat("说明", 210)+"outside knowledge budget", true)
	createKnowledge("Draft guide", "unapproved reference", false)
	getJSON(t, s, uid, taskPath+"/context", http.StatusNotFound)
	firstInput := map[string]any{"requirementVersion": 1, "requestId": "start-review"}
	conn.capabilities.ProjectTasks = 1
	authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", firstInput, http.StatusConflict)
	conn.capabilities.ProjectTasks = protocol.ProjectTaskContextVersion
	start := authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", firstInput, http.StatusCreated)
	runID := start["run"].(map[string]any)["id"].(string)
	assertReceipt := func(response map[string]any, promptSeq int64) {
		t.Helper()
		receipt := response["receipt"].(map[string]any)
		if response["run"].(map[string]any)["id"] != runID || receipt["runId"] != runID || receipt["promptSeq"] != float64(promptSeq) {
			t.Fatalf("task request receipt = %#v, want run %s prompt %d", receipt, runID, promptSeq)
		}
	}
	readDispatch := func(want string, resume bool) protocol.OrchestrationStartPayload {
		t.Helper()
		select {
		case envelope := <-conn.send:
			payload, err := protocol.Decode[protocol.OrchestrationStartPayload](envelope)
			if err != nil || payload.RunID != runID || !strings.Contains(payload.ProjectInputContext, want) || payload.Resume != resume {
				t.Fatalf("project dispatch = %#v, %v", payload, err)
			}
			return payload
		default:
			t.Fatal("no execution dispatched for the project task")
		}
		return protocol.OrchestrationStartPayload{}
	}
	first := readDispatch("Original requirement input", false)
	assertReceipt(start, first.PromptSeq)
	assertReceipt(authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", firstInput, http.StatusOK), first.PromptSeq)
	changedRequest := authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", map[string]any{
		"requirementVersion": 1, "requestId": "start-review", "prompt": "A different instruction",
	}, http.StatusConflict)
	if changedRequest["code"] != "PROJECT_TASK_REQUEST_CONFLICT" || len(conn.send) != 0 {
		t.Fatalf("retry dispatched another instruction: %#v, %d frames", changedRequest, len(conn.send))
	}
	other, err := st.UpsertUser(ctx, "unrelated-task-owner", "fixture-password")
	if err != nil {
		t.Fatal(err)
	}
	authedJSON(t, s, other.ID, http.MethodPost, taskPath+"/runs", firstInput, http.StatusNotFound)
	firstSnapshot := getJSON(t, s, uid, taskPath+"/context", http.StatusOK)["snapshot"].(map[string]any)
	if !strings.Contains(first.ProjectInputContext, "stable approved source") || !strings.Contains(first.ProjectInputContext, "previous approved source") ||
		!strings.Contains(first.ProjectInputContext, `"truncated":true`) || strings.Contains(first.ProjectInputContext, "outside knowledge budget") ||
		strings.Contains(first.ProjectInputContext, "unapproved reference") || !strings.Contains(first.ProjectInputContext, firstSnapshot["digest"].(string)) {
		t.Fatal("first dispatch did not contain the bounded, approved snapshot")
	}
	editKnowledge(changedKnowledge, store.ProjectKnowledgeVersion{Title: "Changed guide", Body: "new approved source"})
	editKnowledge(withdrawnKnowledge, store.ProjectKnowledgeVersion{Title: "Withdrawal example", Withdrawn: true})
	authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", map[string]any{"requirementVersion": 1}, http.StatusConflict)
	if _, err := st.ReviseRequirement(ctx, uid, project.ID, 1, store.RequirementRevision{RequirementID: req.ID, Specification: "Updated requirement input", Reason: "Audit policy changed", AffectedTaskIDs: []string{task.ID}}); err != nil {
		t.Fatal(err)
	}
	assertLiveInputRejected := func(wantCode string) {
		t.Helper()
		running, err := st.OrchestrationRunByID(ctx, runID, uid)
		if err != nil || running.Status != store.OrchestrationRunning {
			t.Fatalf("expected live project run for guard test: %+v, %v", running, err)
		}
		_, _, err = s.orchestrationMessageOperation(ctx, running, "live-project-guard-"+wantCode, "Continue the active assignment", "queue")
		var operation *operationError
		if !errors.As(err, &operation) || operation.Code != wantCode {
			t.Fatalf("live project instruction = %v, want %s", err, wantCode)
		}
	}
	assertLiveInputRejected("PROJECT_TASK_REVISION_CHANGED")
	for _, name := range []string{"candidate-a", "candidate-b", "integrate", "review"} {
		payload := first
		if name != "candidate-a" {
			payload = readDispatch("Original requirement input", false)
			if payload.ProjectInputContext != first.ProjectInputContext {
				t.Fatalf("pending lane %q received inputs from after the instruction was accepted", name)
			}
		}
		node := payload.TaskGraph.Tasks[0]
		if node.Name != name {
			t.Fatalf("dispatched %q, want %q", node.Name, name)
		}
		ref := &protocol.TaskAttemptRef{GraphID: payload.TaskGraph.ID, TaskID: node.ID, AttemptID: node.AttemptID, Name: node.Name, Role: node.Role, WorkerSlot: node.WorkerSlot, Runtime: node.Runtime, PayloadDigest: node.PayloadDigest}
		s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{RunID: runID, Kind: "run.start", Task: ref}))
		end := protocol.OrchestrationEventPayload{RunID: runID, Kind: "run.end", Task: ref, Content: "Handoff",
			RunEndData: &protocol.RunEndData{NativeBinding: &protocol.TaskNativeBinding{Runtime: node.Runtime, Slot: node.WorkerSlot, SessionID: "native-" + node.Name, CWD: project.CWD}}}
		if node.Name == "review" {
			end.RunEndData.TerminalReason = "verified-early"
			end.RunEndData.VerifierVerdict = &protocol.VerifierVerdict{Status: "pass"}
		}
		s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", end))
	}
	changed := authedJSON(t, s, uid, http.MethodPost, "/api/orchestrations/"+runID+"/prompts", map[string]any{"prompt": "continue"}, http.StatusConflict)
	if changed["code"] != "PROJECT_TASK_REVISION_CHANGED" {
		t.Fatalf("generic continuation did not require an explicit revision: %#v", changed)
	}
	authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", map[string]any{"requirementVersion": 1}, http.StatusConflict)
	assertReceipt(authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", firstInput, http.StatusOK), first.PromptSeq)
	secondInput := map[string]any{"requirementVersion": 2, "prompt": "continue", "requestId": "continue-review"}
	continued := authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", secondInput, http.StatusOK)
	second := readDispatch("Updated requirement input", true)
	assertReceipt(continued, second.PromptSeq)
	assertReceipt(authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", secondInput, http.StatusOK), second.PromptSeq)
	if len(conn.send) != 0 {
		t.Fatalf("continuation replay dispatched %d new frames", len(conn.send))
	}
	if second.NativeBinding == nil || second.NativeBinding.SessionID != "native-candidate-a" || second.ProjectTask.RequirementVersion != 2 {
		t.Fatalf("task native lane or revision was replaced: %#v", second)
	}
	if strings.Contains(second.ProjectInputContext, "stable approved source") || strings.Contains(second.ProjectInputContext, "previously active example") ||
		!strings.Contains(second.ProjectInputContext, "new approved source") || !strings.Contains(second.ProjectInputContext, firstSnapshot["digest"].(string)) ||
		!strings.Contains(second.ProjectInputContext, `"outsideCurrentSnapshot":["`+withdrawnKnowledge.ID+`"]`) {
		t.Fatal("continued native lane did not receive the changed sources and withdrawal without repeating unchanged bodies")
	}
	_, inputJSON, _ := strings.Cut(second.ProjectInputContext, "\n")
	var continuedSnapshot store.ProjectContextSnapshot
	if err := json.Unmarshal([]byte(inputJSON), &continuedSnapshot); err != nil {
		t.Fatal(err)
	}
	var staleFound bool
	for _, source := range continuedSnapshot.Content.Knowledge {
		if source.EntryID == stableKnowledge.ID {
			staleFound = source.SourceStale && source.SourceVersion == 1 && source.Body == ""
		}
	}
	if !staleFound {
		t.Fatalf("continued lane did not receive the source freshness change: %#v", continuedSnapshot.Content.Knowledge)
	}
	history := getJSON(t, s, uid, fmt.Sprintf("%s/context?promptSeq=%d", taskPath, first.PromptSeq), http.StatusOK)["snapshot"].(map[string]any)
	if history["digest"] != firstSnapshot["digest"] || history["content"].(map[string]any)["requirementVersion"] != float64(1) {
		t.Fatal("previous instruction's approved snapshot changed")
	}
	for _, source := range history["content"].(map[string]any)["knowledge"].([]any) {
		if source.(map[string]any)["sourceStale"] != nil {
			t.Fatalf("historical snapshot was recomputed at the latest revision: %#v", source)
		}
	}
	view := getJSON(t, s, uid, taskPath, http.StatusOK)["task"].(map[string]any)
	if view["runId"] != runID || view["runRequirementVersion"] != float64(2) || view["lastPromptSeq"] != float64(second.PromptSeq) {
		t.Fatalf("task run revision or durable prompt anchor = %#v", view)
	}
	if _, err := st.ArchiveProject(ctx, uid, project.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	s.pool.UnregisterAgent(agentID, conn)
	restarted := NewServer(s.cfg, st, BuildInfo{Version: "test-restarted"})
	assertReceipt(authedJSON(t, restarted, uid, http.MethodPost, taskPath+"/runs", firstInput, http.StatusOK), first.PromptSeq)
	assertLiveInputRejected("PROJECT_ARCHIVED")
}

func TestProjectRecoversEmptyReservationWithAcceptedPrompt(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	agent, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	conn := testBridgeConn(agentID, 8)
	conn.capabilities = testCollaborationTemplateCapabilities()
	s.pool.RegisterAgent(conn)
	t.Cleanup(func() { s.pool.UnregisterAgent(agentID, conn) })
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "Existing project", AgentID: agentID, CWD: agent.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.CreateProjectTask(ctx, uid, store.ProjectTask{ProjectID: project.ID, Title: "Pending work", Goal: "Verify changes"})
	if err != nil {
		t.Fatal(err)
	}
	scope, err := st.ProjectTaskExecution(ctx, uid, project.ID, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	reserved, err := st.CreateOrchestrationRun(ctx, store.CreateOrchestrationRunParams{
		UserID: uid, AgentID: agentID, CWD: project.CWD, Mode: "collaboration", MaxTurns: 1,
		Prompt: "Abandoned request", ProjectTask: &scope,
	})
	if err != nil {
		t.Fatal(err)
	}
	scope.RequestID = "recover-reserved-run"
	scope.RequestDigest = "failed-graph-digest"
	_, _, err = st.AcceptDurableOrchestrationPrompt(ctx, store.OrchestrationEvent{
		RunID: reserved.ID, Kind: "user.message", Content: "An instruction with no valid graph",
	}, &scope, nil, func(int64) (store.OrchestrationTaskGraphDefinition, error) {
		return store.OrchestrationTaskGraphDefinition{}, nil
	})
	if err == nil {
		t.Fatal("invalid graph accepted a task instruction")
	}
	if _, err := st.ProjectTaskPromptReceipt(ctx, uid, project.ID, task.ID, scope.RequestID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("failed acceptance left a submission receipt: %v", err)
	}
	path := "/api/projects/" + project.ID + "/tasks/" + task.ID + "/runs"
	result := authedJSON(t, s, uid, http.MethodPost, path, map[string]any{
		"prompt": "Verify current work", "requestId": scope.RequestID,
	}, http.StatusOK)
	run := result["run"].(map[string]any)
	receipt := result["receipt"].(map[string]any)
	if run["id"] != reserved.ID || run["prompt"] != "Verify current work" || receipt["runId"] != reserved.ID || receipt["promptSeq"] != float64(1) {
		t.Fatalf("retry response did not match the accepted instruction: %#v", run)
	}
	if err := st.UpdateOrchestrationRunStatus(ctx, reserved.ID, store.OrchestrationCompleted, ""); err != nil {
		t.Fatal(err)
	}
	view := getJSON(t, s, uid, strings.TrimSuffix(path, "/runs"), http.StatusOK)["task"].(map[string]any)
	if candidate, present := view["deliveryCandidate"]; view["runStatus"] != store.OrchestrationCompleted || !present || candidate != nil {
		t.Fatalf("completed task without review exposed a delivery candidate: %#v", view)
	}
}

func TestProjectDeliveryRequiresCurrentVerifiedReviewerCommand(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	s.rollouts = rollout.New(map[string]string{rollout.FeatureOrchestrationPlanWorkspace: "off"})
	ctx := context.Background()
	agent, err := st.AgentByIDForUser(ctx, agentID, uid, false)
	if err != nil || len(agent.WorkingDirs) != 1 {
		t.Fatalf("machine fixture = %#v, %v", agent, err)
	}
	conn := testBridgeConn(agentID, 8)
	conn.capabilities = testCollaborationTemplateCapabilities()
	s.pool.RegisterAgent(conn)
	t.Cleanup(func() { s.pool.UnregisterAgent(agentID, conn) })
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "Verified delivery", AgentID: agent.ID, CWD: agent.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	requirement, _, err := st.CreateRequirement(ctx, uid, project.ID, "Successful check", "README.md must be documented")
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.CreateProjectTask(ctx, uid, store.ProjectTask{ProjectID: project.ID, RequirementID: requirement.ID, Title: "README", Goal: "Verify README.md"})
	if err != nil {
		t.Fatal(err)
	}
	taskPath := "/api/projects/" + project.ID + "/tasks/" + task.ID
	started := authedJSON(t, s, uid, http.MethodPost, taskPath+"/runs", map[string]any{"requirementVersion": 1, "maxTurns": 1}, http.StatusCreated)
	runID := started["run"].(map[string]any)["id"].(string)
	deliveryPath := taskPath + "/deliveries"
	head := strings.Repeat("a", 40)
	input := map[string]any{"head": head, "requirementVersion": 1}
	authedJSON(t, s, uid, http.MethodPost, deliveryPath, input, http.StatusConflict)
	for _, name := range []string{"candidate-a", "candidate-b", "integrate", "review"} {
		var payload protocol.OrchestrationStartPayload
		select {
		case frame := <-conn.send:
			payload = decodeTaskDispatchPayload(t, frame)
		default:
			t.Fatalf("did not dispatch %s", name)
		}
		node := payload.TaskGraph.Tasks[0]
		if node.Name != name || payload.ProjectTask == nil || payload.ProjectTask.TaskID != task.ID || payload.ProjectTask.RequirementVersion != 1 {
			t.Fatalf("invalid project task dispatch: %#v", payload)
		}
		ref := &protocol.TaskAttemptRef{GraphID: payload.TaskGraph.ID, TaskID: node.ID, AttemptID: node.AttemptID, Name: node.Name, Role: node.Role, WorkerSlot: node.WorkerSlot, Runtime: node.Runtime, PayloadDigest: node.PayloadDigest}
		s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{RunID: runID, Kind: "run.start", Task: ref}))
		end := protocol.OrchestrationEventPayload{RunID: runID, Kind: "run.end", Task: ref, Content: "Handoff"}
		if node.Name == "review" {
			zero := 0
			s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{RunID: runID, Kind: "command.end", Task: ref,
				CommandData: &protocol.CommandData{ID: "readme-check", Command: "test -f README.md", Status: "completed", ExitCode: &zero}}))
			end.RunEndData = &protocol.RunEndData{TerminalReason: "verified-early", VerifierVerdict: &protocol.VerifierVerdict{Status: "pass"},
				ProjectVerification: &protocol.ProjectVerificationSnapshot{Task: *payload.ProjectTask, PromptSeq: payload.PromptSeq, GitHead: head,
					SourceDigest: strings.Repeat("b", 64), ReviewerCommandIDs: []string{"readme-check"}}}
		}
		s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", end))
	}
	run, err := st.OrchestrationRunByID(ctx, runID, uid)
	if err != nil || run.Status != store.OrchestrationCompleted {
		t.Fatalf("reviewed project run status = %q, %s (%v)", run.Status, run.Error, err)
	}
	events, err := st.ListOrchestrationEvents(ctx, runID, 100)
	if err != nil {
		t.Fatal(err)
	}
	var reviewReceipts, commandReceipts int
	for _, event := range events {
		if event.Task == nil || event.Task.Role != store.TaskRoleReviewer {
			continue
		}
		if event.RunEndData != nil && event.RunEndData.ProjectVerification != nil {
			reviewReceipts++
		}
		if event.CommandData != nil && event.CommandData.ID == "readme-check" {
			commandReceipts++
		}
	}
	if reviewReceipts != 1 || commandReceipts != 1 {
		t.Fatalf("saved reviewer evidence = %d review receipts, %d command receipts", reviewReceipts, commandReceipts)
	}
	view := getJSON(t, s, uid, taskPath, http.StatusOK)["task"].(map[string]any)
	candidate := view["deliveryCandidate"].(map[string]any)
	if candidate["gitHead"] != head || candidate["promptSeq"] != view["lastPromptSeq"] || candidate["requirementVersion"] != float64(1) {
		t.Fatalf("current verified delivery candidate = %#v", candidate)
	}
	badHead := map[string]any{"head": strings.Repeat("c", 40), "requirementVersion": 1}
	authedJSON(t, s, uid, http.MethodPost, deliveryPath, badHead, http.StatusConflict)
	delivery := authedJSON(t, s, uid, http.MethodPost, deliveryPath, input, http.StatusOK)["delivery"].(map[string]any)
	if candidate["evidenceSeq"] != delivery["evidenceSeq"] {
		t.Fatalf("task candidate and delivery use different verification evidence: %#v, %#v", candidate, delivery)
	}
	deliveryID := delivery["id"].(string)
	repeated := authedJSON(t, s, uid, http.MethodPost, deliveryPath, input, http.StatusOK)["delivery"].(map[string]any)
	if repeated["id"] != deliveryID || len(delivery["commands"].([]any)) != 1 {
		t.Fatalf("frozen delivery = %#v, repeated = %#v", delivery, repeated)
	}
	acceptPath := deliveryPath + "/" + deliveryID + "/accept"
	projectPath := "/api/projects/" + project.ID
	knowledgeCandidates := projectPath + "/knowledge-candidates"
	knowledgeCandidate := knowledgeCandidates + "/" + deliveryID
	approval := map[string]any{"title": "Review checklist", "body": "Verify README before approval."}
	if pending := getJSON(t, s, uid, knowledgeCandidates, http.StatusOK)["candidates"].([]any); len(pending) != 0 {
		t.Fatalf("unaccepted delivery appeared as a knowledge candidate: %#v", pending)
	}
	authedJSON(t, s, uid, http.MethodPost, knowledgeCandidate+"/approve", approval, http.StatusNotFound)
	accepted := authedJSON(t, s, uid, http.MethodPost, acceptPath, nil, http.StatusOK)["delivery"].(map[string]any)
	if accepted["acceptedAt"] == nil {
		t.Fatalf("acceptance was not recorded: %#v", accepted)
	}
	items := getJSON(t, s, uid, knowledgeCandidates, http.StatusOK)["candidates"].([]any)
	if len(items) != 1 {
		t.Fatalf("accepted delivery produced %d knowledge candidates", len(items))
	}
	captured := items[0].(map[string]any)
	if captured["deliveryId"] != deliveryID || captured["runId"] != runID || captured["gitHead"] != head ||
		captured["evidenceSeq"] != delivery["evidenceSeq"] || captured["state"] != "pending" || captured["current"] != true {
		t.Fatalf("wrong candidate evidence: %#v", captured)
	}
	if seeded := getJSON(t, s, uid, projectPath+"/knowledge?q=checklist", http.StatusOK)["entries"].([]any); len(seeded) != 0 {
		t.Fatalf("pending candidate affected known knowledge: %#v", seeded)
	}
	other, err := st.UpsertUser(ctx, "candidate-observer", "test-password")
	if err != nil {
		t.Fatal(err)
	}
	getJSON(t, s, other.ID, knowledgeCandidates, http.StatusNotFound)
	authedJSON(t, s, other.ID, http.MethodPost, knowledgeCandidate+"/approve", approval, http.StatusNotFound)
	authedJSON(t, s, uid, http.MethodPost, knowledgeCandidate+"/approve", map[string]any{"title": "Incomplete"}, http.StatusBadRequest)
	authedJSON(t, s, uid, http.MethodPost, knowledgeCandidate+"/approve", map[string]any{"title": "Checklist", "body": "Check README", "entryId": "ignored"}, http.StatusBadRequest)
	var nullDecision *struct{}
	authedJSON(t, s, uid, http.MethodPost, knowledgeCandidate+"/reject", nullDecision, http.StatusBadRequest)
	decision := authedJSON(t, s, uid, http.MethodPost, knowledgeCandidate+"/approve", approval, http.StatusOK)["candidate"].(map[string]any)
	entryID, _ := decision["entryId"].(string)
	if decision["state"] != "approved" || decision["decidedAt"] == nil || entryID == "" {
		t.Fatalf("approval lacked receipt or knowledge entry: %#v", decision)
	}
	replay := authedJSON(t, s, uid, http.MethodPost, knowledgeCandidate+"/approve", approval, http.StatusOK)["candidate"].(map[string]any)
	if replay["entryId"] != entryID || replay["decidedAt"] != decision["decidedAt"] {
		t.Fatalf("approval replay changed receipt: %#v", replay)
	}
	conflict := authedJSON(t, s, uid, http.MethodPost, knowledgeCandidate+"/reject", map[string]any{}, http.StatusConflict)
	if conflict["code"] != "KNOWLEDGE_CANDIDATE_DECIDED" {
		t.Fatalf("decision conflict response: %#v", conflict)
	}
	if current := conflict["candidate"].(map[string]any); current["state"] != "approved" || current["entryId"] != entryID {
		t.Fatalf("decision conflict lost the committed candidate: %#v", current)
	}
	entries := getJSON(t, s, uid, projectPath+"/knowledge?q=checklist", http.StatusOK)["entries"].([]any)
	if len(entries) != 1 || entries[0].(map[string]any)["id"] != entryID {
		t.Fatalf("approved entry not returned uniquely in search: %#v", entries)
	}
	if _, err := st.ReviseRequirement(ctx, uid, project.ID, 1, store.RequirementRevision{RequirementID: requirement.ID, Specification: "README with examples", Reason: "New acceptance criteria", AffectedTaskIDs: []string{task.ID}}); err != nil {
		t.Fatal(err)
	}
	authedJSON(t, s, uid, http.MethodPost, acceptPath, nil, http.StatusConflict)
	authedJSON(t, s, uid, http.MethodPost, deliveryPath, input, http.StatusConflict)
	view = getJSON(t, s, uid, taskPath, http.StatusOK)["task"].(map[string]any)
	if view["deliveryCandidate"] != nil {
		t.Fatalf("superseded verification remained eligible: %#v", view)
	}
	history := getJSON(t, s, uid, deliveryPath, http.StatusOK)["deliveries"].([]any)
	if len(history) != 1 || history[0].(map[string]any)["acceptedAt"] != accepted["acceptedAt"] {
		t.Fatalf("superseded verification history was changed: %#v", history)
	}
}

func TestConcurrentRequirementRevisionHasOneWinner(t *testing.T) {
	_, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	agent, err := st.AgentByIDForUser(ctx, agentID, uid, false)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "Revision race", AgentID: agent.ID, CWD: agent.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	req, _, err := st.CreateRequirement(ctx, uid, project.ID, "Revision", "Original")
	if err != nil {
		t.Fatal(err)
	}
	var started sync.WaitGroup
	start := make(chan struct{})
	results := make(chan error, 2)
	started.Add(2)
	for _, specification := range []string{"revision one", "revision two"} {
		go func() {
			started.Done()
			<-start
			_, reviseErr := st.ReviseRequirement(ctx, uid, project.ID, 1, store.RequirementRevision{RequirementID: req.ID, Specification: specification, Reason: "Fixture update", AffectedTaskIDs: []string{}})
			results <- reviseErr
		}()
	}
	started.Wait()
	close(start)
	first, second := <-results, <-results
	if !((first == nil && second == store.ErrConflict) || (second == nil && first == store.ErrConflict)) {
		t.Fatalf("revision commit results = %v and %v", first, second)
	}
}
