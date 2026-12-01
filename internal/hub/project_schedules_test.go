package hub

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestProjectScheduleAuthorizationAndDispatchRecovery(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	s.rollouts = rollout.New(map[string]string{rollout.FeatureOrchestrationPlanWorkspace: "off"})
	ctx := context.Background()
	machine, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.UpsertUser(ctx, "other-schedule-owner", "fixture-password")
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "Scheduled work", AgentID: agentID, CWD: machine.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	req, _, err := st.CreateRequirement(ctx, uid, project.ID, "Review", "Use approved criteria")
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.CreateProjectTask(ctx, uid, store.ProjectTask{ProjectID: project.ID, RequirementID: req.ID, Title: "Review", Goal: "Review the project"})
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/projects/" + project.ID + "/schedules"
	authedJSON(t, s, other.ID, http.MethodGet, path, nil, http.StatusNotFound)
	unboundedTask, err := st.CreateProjectTask(ctx, uid, store.ProjectTask{ProjectID: project.ID, Title: "Legacy dynamic work", Goal: "Keep context"})
	if err != nil {
		t.Fatal(err)
	}
	unboundedScope, err := st.ProjectTaskExecution(ctx, uid, project.ID, unboundedTask.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateOrchestrationRun(ctx, store.CreateOrchestrationRunParams{
		UserID: uid, AgentID: agentID, CWD: project.CWD, Mode: "collaboration", ExecutionMode: "dynamic", Prompt: "Legacy dynamic run", ProjectTask: &unboundedScope,
	}); err != nil {
		t.Fatal(err)
	}
	unbounded := authedJSON(t, s, uid, http.MethodPost, path, map[string]any{
		"taskId": unboundedTask.ID, "requirementVersion": 0, "maxTurns": 1, "intervalSeconds": 3600, "requestId": "dynamic-plan", "enabled": true,
	}, http.StatusConflict)
	if unbounded["code"] != "PROJECT_SCHEDULE_UNBOUNDED_RUN" {
		t.Fatalf("unbounded run did not receive an explicit refusal: %#v", unbounded)
	}
	create := map[string]any{"taskId": task.ID, "requirementVersion": 1, "maxTurns": 1, "intervalSeconds": 3600, "prompt": "Review the new artifact", "requestId": "new-plan"}
	plan := authedJSON(t, s, uid, http.MethodPost, path, create, http.StatusCreated)["schedule"].(map[string]any)
	id := plan["id"].(string)
	planPath := path + "/" + id
	runPath := planPath + "/run-now"
	first := map[string]any{"expectedRevision": 1, "requestId": "first-manual"}
	paused := authedJSON(t, s, uid, http.MethodPost, runPath, first, http.StatusConflict)
	if paused["code"] != "PROJECT_SCHEDULE_PAUSED" {
		t.Fatalf("disabled plan accepted manual work: %#v", paused)
	}
	enabled := authedJSON(t, s, uid, http.MethodPatch, planPath, map[string]any{"expectedRevision": 1, "enabled": true}, http.StatusOK)["schedule"].(map[string]any)
	if enabled["revision"] != float64(2) || enabled["enabled"] != true {
		t.Fatalf("enabling produced wrong schedule: %#v", enabled)
	}
	replay := authedJSON(t, s, uid, http.MethodPost, path, create, http.StatusOK)["schedule"].(map[string]any)
	if replay["id"] != id || replay["revision"] != enabled["revision"] {
		t.Fatalf("recovered creation did not retain the same edited plan: %#v", replay)
	}
	create["intervalSeconds"] = 1200
	incompatible := authedJSON(t, s, uid, http.MethodPost, path, create, http.StatusConflict)
	if incompatible["code"] != "PROJECT_SCHEDULE_REQUEST_CONFLICT" {
		t.Fatalf("create request retry with different content = %#v", incompatible)
	}
	authedJSON(t, s, uid, http.MethodPatch, planPath, map[string]any{"expectedRevision": 1, "enabled": false}, http.StatusConflict)
	first["expectedRevision"] = 2
	authedJSON(t, s, other.ID, http.MethodPost, runPath, first, http.StatusNotFound)
	queued := authedJSON(t, s, uid, http.MethodPost, runPath, first, http.StatusAccepted)["occurrence"].(map[string]any)
	occurrenceID := queued["id"].(string)
	duplicate := authedJSON(t, s, uid, http.MethodPost, runPath, first, http.StatusOK)["occurrence"].(map[string]any)
	if duplicate["id"] != occurrenceID {
		t.Fatalf("lost manual response created a second occurrence: %#v", duplicate)
	}

	now := time.Now().Add(time.Minute)
	policyPath := "/api/assistant/dispatch-policy"
	initialPolicy := getJSON(t, s, uid, policyPath, http.StatusOK)["policy"].(map[string]any)
	if initialPolicy["paused"] != false || initialPolicy["revision"] != float64(1) {
		t.Fatalf("legacy account dispatch policy = %#v", initialPolicy)
	}
	authedJSON(t, s, uid, http.MethodPatch, policyPath, map[string]any{"expectedRevision": 1}, http.StatusBadRequest)
	pausedPolicy := authedJSON(t, s, uid, http.MethodPatch, policyPath, map[string]any{"expectedRevision": 1, "paused": true}, http.StatusOK)["policy"].(map[string]any)
	if pausedPolicy["paused"] != true || pausedPolicy["revision"] != float64(2) {
		t.Fatalf("pause returned an unexpected policy: %#v", pausedPolicy)
	}
	conflict := authedJSON(t, s, uid, http.MethodPatch, policyPath, map[string]any{"expectedRevision": 1, "paused": false}, http.StatusConflict)
	if conflict["code"] != "PROJECT_DISPATCH_POLICY_CHANGED" {
		t.Fatalf("stale pause/resume update returned %#v", conflict)
	}
	if err := s.dispatchProjectSchedules(ctx, now); err != nil {
		t.Fatal(err)
	}
	stillQueued, err := st.ProjectScheduleOccurrence(ctx, uid, project.ID, id, occurrenceID)
	if err != nil || stillQueued.State != "pending" || stillQueued.Attempts != 0 {
		t.Fatalf("paused workspace dispatched a pending occurrence: %+v %v", stillQueued, err)
	}
	// A recovery-only item may lose its committed receipt between the lookup
	// and dispatch. A vanished receipt cannot authorize a fresh instruction.
	if _, _, err := s.deliverProjectScheduleOccurrence(ctx, store.ProjectScheduleDispatch{
		Occurrence: stillQueued, UserID: uid, ProjectID: project.ID, TaskID: task.ID, AgentID: agentID,
		Enabled: true, CurrentRevision: stillQueued.ScheduleRevision, DispatchPaused: true,
	}, now); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("recovery-only dispatch without a receipt returned %v", err)
	}
	policyError := authedJSON(t, s, uid, http.MethodPost, runPath, map[string]any{"expectedRevision": 2, "requestId": "paused-new"}, http.StatusConflict)
	if policyError["code"] != "PROJECT_DISPATCH_PAUSED" {
		t.Fatalf("paused workspace admitted manual schedule work: %#v", policyError)
	}
	pausedReplay := authedJSON(t, s, uid, http.MethodPost, runPath, first, http.StatusOK)["occurrence"].(map[string]any)
	if pausedReplay["id"] != occurrenceID {
		t.Fatalf("paused workspace lost an existing manual occurrence: %#v", pausedReplay)
	}
	otherPolicy := getJSON(t, s, other.ID, policyPath, http.StatusOK)["policy"].(map[string]any)
	if otherPolicy["paused"] != false || otherPolicy["revision"] != float64(1) {
		t.Fatalf("pause changed another account policy: %#v", otherPolicy)
	}
	authedJSON(t, s, uid, http.MethodPatch, policyPath, map[string]any{"expectedRevision": 2, "paused": false}, http.StatusOK)
	unchangedPolicy := authedJSON(t, s, uid, http.MethodPatch, policyPath, map[string]any{"expectedRevision": 3, "paused": false}, http.StatusOK)["policy"].(map[string]any)
	if unchangedPolicy["revision"] != float64(3) {
		t.Fatalf("unchanged policy advanced the revision: %#v", unchangedPolicy)
	}
	if err := s.dispatchProjectSchedules(ctx, now); err != nil {
		t.Fatal(err)
	}
	offline, err := st.ProjectScheduleOccurrence(ctx, uid, project.ID, id, occurrenceID)
	if err != nil || offline.State != "deferred" || offline.Reason != "AGENT_OFFLINE" || offline.Attempts != 1 {
		t.Fatalf("offline attempt was not retryable: %+v, %v", offline, err)
	}
	scope, err := st.ProjectTaskExecution(ctx, uid, project.ID, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	oldReservation, err := st.CreateOrchestrationRun(ctx, store.CreateOrchestrationRunParams{
		UserID: uid, AgentID: agentID, CWD: project.CWD, Mode: "collaboration", MaxTurns: 12, Prompt: "Abandoned reservation", ProjectTask: &scope,
	})
	if err != nil {
		t.Fatal(err)
	}

	bridge := testBridgeConn(agentID, 4)
	bridge.capabilities = testCollaborationTemplateCapabilities()
	s.pool.RegisterAgent(bridge)
	t.Cleanup(func() { s.pool.UnregisterAgent(agentID, bridge) })
	now = time.Unix(offline.NextAttemptAt, 0)
	job, err := st.NextProjectScheduleDispatch(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	// Commit the instruction through the normal dispatch entry point, then
	// simulate loss of the separate occurrence state update.
	result, _, err := s.deliverProjectScheduleOccurrence(ctx, job, now)
	if err != nil || result.State != "accepted" || len(bridge.send) != 1 {
		t.Fatalf("expected an accepted instruction on the project's Bridge: %+v, %v", result, err)
	}
	frame := decodeTaskDispatchPayload(t, <-bridge.send)
	if frame.RunID != oldReservation.ID || frame.RunID != result.RunID || frame.PromptSeq != result.PromptSeq || frame.TaskPrompt != queued["prompt"] || frame.MaxTurnsRequested != 1 {
		t.Fatalf("dispatch and saved receipt disagree: %+v, %+v", frame, result)
	}
	authedJSON(t, s, uid, http.MethodPatch, policyPath, map[string]any{"expectedRevision": 3, "paused": true}, http.StatusOK)
	restarted := NewServer(s.cfg, st, BuildInfo{Version: "schedule-restart-test"})
	if err := restarted.dispatchProjectSchedules(ctx, now); err != nil {
		t.Fatal(err)
	}
	recovered, err := st.ProjectScheduleOccurrence(ctx, uid, project.ID, id, occurrenceID)
	if err != nil || recovered.State != "accepted" || recovered.RunID != result.RunID || recovered.PromptSeq != result.PromptSeq {
		t.Fatalf("restart lost the accepted operation: %+v, %v", recovered, err)
	}
	if len(bridge.send) != 0 {
		t.Fatal("receipt recovery dispatched the instruction twice")
	}
	authedJSON(t, restarted, uid, http.MethodPatch, policyPath, map[string]any{"expectedRevision": 4, "paused": false}, http.StatusOK)
	storedRun, err := st.OrchestrationRunByID(ctx, oldReservation.ID, uid)
	if err != nil || storedRun.MaxTurns != 1 {
		t.Fatalf("accepted schedule retained the obsolete reservation's budget: %+v, %v", storedRun, err)
	}
	authedJSON(t, s, uid, http.MethodPost, planPath+"/occurrences/"+occurrenceID+"/cancel", nil, http.StatusConflict)

	second := map[string]any{"expectedRevision": 2, "requestId": "second-manual"}
	queued = authedJSON(t, s, uid, http.MethodPost, runPath, second, http.StatusAccepted)["occurrence"].(map[string]any)
	canceledID := queued["id"].(string)
	if err := s.dispatchProjectSchedules(ctx, now); err != nil {
		t.Fatal(err)
	}
	busy, err := st.ProjectScheduleOccurrence(ctx, uid, project.ID, id, canceledID)
	if err != nil || busy.State != "deferred" || busy.Reason != "RUN_ACTIVE" || len(bridge.send) != 0 {
		t.Fatalf("schedule competed with the existing active run: %+v, %v", busy, err)
	}
	cancelPath := planPath + "/occurrences/" + canceledID + "/cancel"
	for range 2 {
		closed := authedJSON(t, s, uid, http.MethodPost, cancelPath, nil, http.StatusOK)["occurrence"].(map[string]any)
		if closed["state"] != "canceled" {
			t.Fatalf("cancellation was not idempotent: %#v", closed)
		}
	}
	if _, err := st.ReviseRequirement(ctx, uid, project.ID, 1, store.RequirementRevision{RequirementID: req.ID, Specification: "New criteria", Reason: "Changed scope", AffectedTaskIDs: []string{task.ID}}); err != nil {
		t.Fatal(err)
	}
	third := map[string]any{"expectedRevision": 2, "requestId": "stale-manual"}
	queued = authedJSON(t, s, uid, http.MethodPost, runPath, third, http.StatusAccepted)["occurrence"].(map[string]any)
	if err := s.dispatchProjectSchedules(ctx, now); err != nil {
		t.Fatal(err)
	}
	blocked, err := st.ProjectScheduleOccurrence(ctx, uid, project.ID, id, queued["id"].(string))
	if err != nil || blocked.State != "blocked" || blocked.Reason != "PROJECT_TASK_REVISION_CHANGED" {
		t.Fatalf("new requirement reused the earlier approval: %+v, %v", blocked, err)
	}
	storedPlan, err := st.ProjectSchedule(ctx, uid, project.ID, id)
	if err != nil || storedPlan.Enabled || storedPlan.Revision != 3 {
		t.Fatalf("schedule stayed enabled after its scope was revoked: %+v, %v", storedPlan, err)
	}
	newPlan := authedJSON(t, s, uid, http.MethodPatch, planPath, map[string]any{
		"expectedRevision": 3, "enabled": true, "requirementVersion": 2,
	}, http.StatusOK)["schedule"].(map[string]any)
	if newPlan["revision"] != float64(4) || newPlan["requirementVersion"] != float64(2) || newPlan["enabled"] != true {
		t.Fatalf("explicit renewed authorization failed: %#v", newPlan)
	}
	authedJSON(t, s, other.ID, http.MethodGet, planPath+"/occurrences", nil, http.StatusNotFound)
	if rows := getJSON(t, s, uid, planPath+"/occurrences", http.StatusOK)["occurrences"].([]any); len(rows) != 3 {
		t.Fatalf("schedule history contains unexpected entries: %#v", rows)
	}

	for index, name := range []string{"candidate-a", "candidate-b", "integrate", "review"} {
		payload := frame
		if index != 0 {
			select {
			case envelope := <-bridge.send:
				payload = decodeTaskDispatchPayload(t, envelope)
			default:
				t.Fatalf("no Bridge dispatch for %s", name)
			}
		}
		node := payload.TaskGraph.Tasks[0]
		if node.Name != name || payload.RunID != recovered.RunID {
			t.Fatalf("unexpected original run task: %+v", node)
		}
		ref := &protocol.TaskAttemptRef{GraphID: payload.TaskGraph.ID, TaskID: node.ID, AttemptID: node.AttemptID,
			Name: node.Name, Role: node.Role, WorkerSlot: node.WorkerSlot, Runtime: node.Runtime, PayloadDigest: node.PayloadDigest}
		s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{
			RunID: payload.RunID, Kind: "run.start", Task: ref,
		}))
		end := &protocol.RunEndData{
			NativeBinding: &protocol.TaskNativeBinding{Runtime: node.Runtime, Slot: node.WorkerSlot, SessionID: "native-" + name, CWD: project.CWD},
		}
		if name == "review" {
			end.TerminalReason = "verified-early"
			end.VerifierVerdict = &protocol.VerifierVerdict{Status: "pass"}
		}
		s.handleOrchestrationEventFromAgent(ctx, agentID, protocol.MustEnvelope(protocol.TypeOrchestrationEvent, "", protocol.OrchestrationEventPayload{
			RunID: payload.RunID, Kind: "run.end", Task: ref, Content: "Completed scheduled work", RunEndData: end,
		}))
	}
	tick := time.Unix(int64(newPlan["nextAt"].(float64)), 0)
	if err := s.dispatchProjectSchedules(ctx, tick); err != nil {
		t.Fatal(err)
	}
	select {
	case envelope := <-bridge.send:
		payload := decodeTaskDispatchPayload(t, envelope)
		if payload.RunID != recovered.RunID || payload.PromptSeq <= recovered.PromptSeq || !payload.Resume ||
			payload.ProjectTask == nil || payload.ProjectTask.RequirementVersion != 2 || payload.NativeBinding == nil || payload.NativeBinding.SessionID != "native-candidate-a" {
			t.Fatalf("periodic dispatch changed run, revision or native context: %+v", payload)
		}
	default:
		t.Fatal("the scheduler did not dispatch its due occurrence")
	}
	if err := s.dispatchProjectSchedules(ctx, tick); err != nil {
		t.Fatal(err)
	}
	if len(bridge.send) != 0 {
		t.Fatal("the same periodic slot dispatched more than once")
	}
	waiting := authedJSON(t, s, uid, http.MethodPost, runPath, map[string]any{
		"expectedRevision": 4, "requestId": "queued-before-pause",
	}, http.StatusAccepted)["occurrence"].(map[string]any)
	authedJSON(t, s, uid, http.MethodPatch, planPath, map[string]any{"expectedRevision": 4, "enabled": false}, http.StatusOK)
	if err := s.dispatchProjectSchedules(ctx, tick); err != nil {
		t.Fatal(err)
	}
	suppressed, err := st.ProjectScheduleOccurrence(ctx, uid, project.ID, id, waiting["id"].(string))
	if err != nil || suppressed.State != "canceled" || suppressed.RunID != "" || len(bridge.send) != 0 {
		t.Fatalf("pausing did not suppress a waiting occurrence: %+v, %v", suppressed, err)
	}
	stillRunning, err := st.OrchestrationRunByID(ctx, oldReservation.ID, uid)
	if err != nil || stillRunning.Status != store.OrchestrationRunning {
		t.Fatalf("pausing unexpectedly affected the active run: %+v, %v", stillRunning, err)
	}
	if _, err := st.ArchiveProject(ctx, uid, project.ID); err != nil {
		t.Fatal(err)
	}
	archived := authedJSON(t, s, uid, http.MethodPatch, planPath, map[string]any{
		"expectedRevision": 5, "enabled": false, "prompt": "Edit a paused plan",
	}, http.StatusConflict)
	if archived["code"] != "PROJECT_ARCHIVED" {
		t.Fatalf("archived project accepted a disabled schedule edit: %#v", archived)
	}
	unchanged, err := st.ProjectSchedule(ctx, uid, project.ID, id)
	if err != nil || unchanged.Revision != 5 || unchanged.Enabled || unchanged.Prompt == "Edit a paused plan" {
		t.Fatalf("archived schedule changed: %+v, %v", unchanged, err)
	}
}
