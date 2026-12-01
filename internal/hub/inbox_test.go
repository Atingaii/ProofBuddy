package hub

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/store"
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

func TestInboxProjectsOnlyCurrentOwnedScheduleIssues(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	now := time.Unix(1_800_000_000, 0)
	agent, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.UpsertUser(ctx, "schedule-inbox-peer", "fixture-password")
	if err != nil {
		t.Fatal(err)
	}
	peerAgent, err := st.UpsertAgentForUser(ctx, other.ID, "Peer", "inbox-peer", "", "", []string{"/peer/project"})
	if err != nil {
		t.Fatal(err)
	}
	setup := func(ownerID string, selected store.Agent) (store.Project, store.ProjectTask) {
		t.Helper()
		project, err := st.CreateProject(ctx, ownerID, store.Project{Name: "Inbox source", AgentID: selected.ID, CWD: selected.WorkingDirs[0]})
		if err != nil {
			t.Fatal(err)
		}
		task, err := st.CreateProjectTask(ctx, ownerID, store.ProjectTask{ProjectID: project.ID, Title: "Review", Goal: "Review evidence"})
		if err != nil {
			t.Fatal(err)
		}
		return project, task
	}
	newPlan := func(ownerID string, project store.Project, task store.ProjectTask, key string) store.ProjectSchedule {
		t.Helper()
		plan, _, err := st.CreateProjectSchedule(ctx, ownerID, store.ProjectSchedule{
			ProjectID: project.ID, TaskID: task.ID, Prompt: "Review input", MaxTurns: 1, IntervalSeconds: 300, Enabled: true,
		}, key, key, now)
		if err != nil {
			t.Fatal(err)
		}
		return plan
	}
	record := func(ownerID string, plan store.ProjectSchedule, key, state, reason string) store.ProjectScheduleOccurrence {
		t.Helper()
		item, _, err := st.QueueManualProjectSchedule(ctx, ownerID, plan.ProjectID, plan.ID, key, plan.Revision, now)
		if err != nil {
			t.Fatal(err)
		}
		item.State, item.Reason, item.Attempts = state, reason, 1
		item.NextAttemptAt = 0
		if state == "deferred" {
			item.NextAttemptAt = now.Add(time.Minute).Unix()
		}
		if err := st.ResolveProjectScheduleOccurrence(ctx, item, state == "blocked", now); err != nil {
			t.Fatal(err)
		}
		return item
	}
	project, task := setup(uid, agent)
	blocked := newPlan(uid, project, task, "blocked-plan")
	blockedItem := record(uid, blocked, "blocked", "blocked", "PROJECT_DIRECTORY_UNAVAILABLE")
	offline := newPlan(uid, project, task, "offline-plan")
	record(uid, offline, "older-offline", "deferred", "AGENT_OFFLINE")
	offlineItem := record(uid, offline, "latest-offline", "deferred", "AGENT_OFFLINE")
	record(uid, newPlan(uid, project, task, "active-plan"), "active", "deferred", "RUN_ACTIVE")
	manual := newPlan(uid, project, task, "manually-paused")
	late, _, err := st.QueueManualProjectSchedule(ctx, uid, project.ID, manual.ID, "late-block", manual.Revision, now)
	if err != nil {
		t.Fatal(err)
	}
	disabled := false
	if _, err := st.UpdateProjectSchedule(ctx, uid, project.ID, manual.ID, store.ProjectScheduleUpdate{ExpectedRevision: manual.Revision, Enabled: &disabled}, now); err != nil {
		t.Fatal(err)
	}
	late.State, late.Reason, late.NextAttemptAt = "blocked", "PROJECT_DIRECTORY_UNAVAILABLE", 0
	if err := st.ResolveProjectScheduleOccurrence(ctx, late, true, now); err != nil {
		t.Fatal(err)
	}
	manualHistory, err := st.ListProjectScheduleOccurrences(ctx, uid, project.ID, manual.ID, "")
	if err != nil || len(manualHistory) != 1 || manualHistory[0].ID != late.ID || manualHistory[0].State != "blocked" {
		t.Fatalf("manual pause must preserve the late block in history: %#v, %v", manualHistory, err)
	}
	peerProject, peerTask := setup(other.ID, peerAgent)
	peerItem := record(other.ID, newPlan(other.ID, peerProject, peerTask, "peer-plan"), "peer-offline", "deferred", "AGENT_OFFLINE")
	issues := func(ownerID string) []any {
		t.Helper()
		view := getJSON(t, s, ownerID, "/api/inbox", http.StatusOK)
		if view["scheduleIssuesUnavailable"] != false || view["hasMoreScheduleIssues"] != false {
			t.Fatalf("unexpected schedule issue availability: %#v", view)
		}
		return view["scheduleIssues"].([]any)
	}
	got := issues(uid)
	if len(got) != 2 || got[0].(map[string]any)["occurrenceId"] != blockedItem.ID || got[1].(map[string]any)["occurrenceId"] != offlineItem.ID {
		t.Fatalf("wrong owned schedule issues: %#v", got)
	}
	offlineView := got[1].(map[string]any)
	if offlineView["projectId"] != project.ID || offlineView["taskId"] != task.ID || offlineView["scheduleId"] != offline.ID || offlineView["nextAttemptAt"] != float64(offlineItem.NextAttemptAt) {
		t.Fatalf("offline issue lost its source: %#v", offlineView)
	}
	if offlineView["projectName"] != project.Name || offlineView["taskTitle"] != task.Title || offlineView["state"] != "deferred" ||
		offlineView["reason"] != "AGENT_OFFLINE" || offlineView["requirementVersion"] != float64(0) {
		t.Fatalf("offline issue lost its presentation or authorization data: %#v", offlineView)
	}
	if got := issues(other.ID); len(got) != 1 || got[0].(map[string]any)["occurrenceId"] != peerItem.ID {
		t.Fatalf("foreign account scope changed: %#v", got)
	}
	if _, err := st.SetProjectDispatchPolicy(ctx, uid, 1, true); err != nil {
		t.Fatal(err)
	}
	if got := issues(uid); len(got) != 1 || got[0].(map[string]any)["occurrenceId"] != blockedItem.ID {
		t.Fatalf("workspace pause changed ownership or exposed a suspended retry: %#v", got)
	}
	enabled := true
	if _, err := st.UpdateProjectSchedule(ctx, uid, project.ID, blocked.ID, store.ProjectScheduleUpdate{ExpectedRevision: blocked.Revision + 1, Enabled: &enabled}, now); err != nil {
		t.Fatal(err)
	}
	if got := issues(uid); len(got) != 0 {
		t.Fatalf("old blocked revision remained visible: %#v", got)
	}
	if _, err := st.SetProjectDispatchPolicy(ctx, uid, 2, false); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ArchiveProject(ctx, uid, project.ID); err != nil {
		t.Fatal(err)
	}
	if got := issues(uid); len(got) != 0 {
		t.Fatalf("archived project had live schedule issues: %#v", got)
	}

	project, task = setup(uid, agent)
	blocked = newPlan(uid, project, task, "blocked-before-page-limit")
	blockedItem = record(uid, blocked, "blocked-before-page-limit", "blocked", "PROJECT_DIRECTORY_UNAVAILABLE")
	for i := range store.ProjectPageSize {
		key := fmt.Sprintf("offline-page-%d", i)
		record(uid, newPlan(uid, project, task, key), key, "deferred", "AGENT_OFFLINE")
	}
	page := getJSON(t, s, uid, "/api/inbox", http.StatusOK)
	items := page["scheduleIssues"].([]any)
	if page["hasMoreScheduleIssues"] != true || len(items) != store.ProjectPageSize || items[0].(map[string]any)["occurrenceId"] != blockedItem.ID {
		t.Fatalf("schedule issue limit lost count or priority: more=%v, count=%d, blocked occurrence=%s", page["hasMoreScheduleIssues"], len(items), blockedItem.ID)
	}
}

func TestInboxKeepsRunStateWhenScheduleIssuesAreUnavailable(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	run := createOrchestrationRun(t, st, uid, agentID)
	// Break only the schedule projection in the temporary database.
	db, err := sql.Open("sqlite", s.cfg.Hub.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`DROP TABLE project_schedule_occurrences`); err != nil {
		t.Fatal(err)
	}
	view := getJSON(t, s, uid, "/api/inbox", http.StatusOK)
	if view["scheduleIssuesUnavailable"] != true || view["hasMoreScheduleIssues"] != false || len(view["scheduleIssues"].([]any)) != 0 {
		t.Fatalf("schedule failure was not reported as partial: %#v", view)
	}
	if unavailable := view["unavailableRunIds"].([]any); len(unavailable) != 1 || unavailable[0] != run.ID {
		t.Fatalf("schedule failure affected run reporting: %#v", view)
	}
}

func TestInboxKeepsRunStateWhenKnowledgeReviewsAreUnavailable(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	s.rollouts = rollout.New(map[string]string{rollout.FeatureScheduledKnowledgeReview: "all"})
	run := createOrchestrationRun(t, st, uid, agentID)
	response := make(map[string]any)
	s.addInboxKnowledgeReviews(context.Background(), "missing-user", response)
	if items, ok := response["knowledgeReviews"].([]store.KnowledgeReviewProposal); !ok || items == nil || len(items) != 0 ||
		response["hasMoreKnowledgeReviews"] != false || response["knowledgeReviewsUnavailable"] != true {
		t.Fatalf("user lookup failure returned a partial envelope: %#v", response)
	}

	db, err := sql.Open("sqlite", s.cfg.Hub.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`DROP TABLE project_knowledge_review_proposals`); err != nil {
		t.Fatal(err)
	}
	view := getJSON(t, s, uid, "/api/inbox", http.StatusOK)
	if items, ok := view["knowledgeReviews"].([]any); !ok || len(items) != 0 ||
		view["knowledgeReviewsUnavailable"] != true || view["hasMoreKnowledgeReviews"] != false {
		t.Fatalf("knowledge review failure returned a partial envelope: %#v", view)
	}
	if unavailable := view["unavailableRunIds"].([]any); len(unavailable) != 1 || unavailable[0] != run.ID {
		t.Fatalf("knowledge review failure affected run reporting: %#v", view)
	}
}
