package store

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestProjectSchedulePauseProvenanceMigration(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	owner, err := st.UpsertUser(ctx, "schedule-migration-owner", "test-password")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, owner.ID, "test machine", "migration-machine", "", "", []string{"/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, owner.ID, Project{Name: "Migration project", AgentID: agent.ID, CWD: "/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.CreateProjectTask(ctx, owner.ID, ProjectTask{ProjectID: project.ID, Title: "Check migration", Goal: "Keep the schedule history"})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1_800_000_000, 0)
	plan, _, err := st.CreateProjectSchedule(ctx, owner.ID, ProjectSchedule{
		ProjectID: project.ID, TaskID: task.ID, Prompt: task.Goal, MaxTurns: 1, IntervalSeconds: 300, Enabled: true,
	}, "migration-plan", "digest", now)
	if err != nil {
		t.Fatal(err)
	}
	block := func(plan ProjectSchedule, id string) ProjectScheduleOccurrence {
		t.Helper()
		item, _, err := st.QueueManualProjectSchedule(ctx, owner.ID, project.ID, plan.ID, id, plan.Revision, now)
		if err != nil {
			t.Fatal(err)
		}
		item.State, item.Reason, item.NextAttemptAt = "blocked", "PROJECT_DIRECTORY_UNAVAILABLE", 0
		if err := st.ResolveProjectScheduleOccurrence(ctx, item, true, now); err != nil {
			t.Fatal(err)
		}
		return item
	}
	legacyBlock := block(plan, "legacy-block")
	// Recreate the former schema with the same schedule and occurrence history.
	if _, err := st.db.ExecContext(ctx, `ALTER TABLE project_schedules DROP COLUMN auto_paused_occurrence_id`); err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	issues, err := st.PendingInboxScheduleIssues(ctx, owner.ID)
	if err != nil || len(issues) != 0 {
		t.Fatalf("migration inferred an unrecorded auto-pause cause: %+v, %v", issues, err)
	}
	paused, err := st.ProjectSchedule(ctx, owner.ID, project.ID, plan.ID)
	if err != nil || paused.Enabled || paused.Revision != plan.Revision+1 {
		t.Fatalf("migration changed the legacy pause: %+v, %v", paused, err)
	}
	enabled := true
	resumed, err := st.UpdateProjectSchedule(ctx, owner.ID, project.ID, plan.ID, ProjectScheduleUpdate{
		ExpectedRevision: paused.Revision, Enabled: &enabled,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	currentBlock := block(resumed, "recorded-block")
	if err := st.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	issues, err = st.PendingInboxScheduleIssues(ctx, owner.ID)
	if err != nil || len(issues) != 1 || issues[0].OccurrenceID != currentBlock.ID {
		t.Fatalf("repeat migration lost the recorded auto-pause cause: %+v, %v", issues, err)
	}
	history, err := st.ListProjectScheduleOccurrences(ctx, owner.ID, project.ID, plan.ID, "")
	if err != nil || len(history) != 2 || !slices.Contains(history, legacyBlock) {
		t.Fatalf("migration changed the original blocked occurrence: %+v, %v", history, err)
	}
}

func TestProjectScheduleCoalescesMissedTimeAndRecoversPendingSlot(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "schedules.sqlite")
	open := func() *Store {
		t.Helper()
		st, err := Open(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = st.Close() })
		if err := st.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		return st
	}
	st := open()
	owner, err := st.UpsertUser(ctx, "schedule-owner", "test-password")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.UpsertUser(ctx, "schedule-other", "test-password")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, owner.ID, "test machine", "machine-schedule", "", "", []string{"/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, owner.ID, Project{Name: "Test Project", AgentID: agent.ID, CWD: "/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	req, _, err := st.CreateRequirement(ctx, owner.ID, project.ID, "Review artifacts", "Check newest approved artifacts")
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.CreateProjectTask(ctx, owner.ID, ProjectTask{ProjectID: project.ID, RequirementID: req.ID, Title: "Scheduled review", Goal: "Inspect the result"})
	if err != nil {
		t.Fatal(err)
	}
	start := time.Unix(1_800_000_000, 0)
	input := ProjectSchedule{ProjectID: project.ID, TaskID: task.ID, RequirementVersion: 1, Prompt: "Review saved artifacts", MaxTurns: 1, IntervalSeconds: 300}
	if _, _, err := st.CreateProjectSchedule(ctx, other.ID, input, "foreign", "digest", start); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign project schedule: %v", err)
	}
	stale := input
	stale.RequirementVersion = 2
	if _, _, err := st.CreateProjectSchedule(ctx, owner.ID, stale, "stale", "digest", start); !errors.Is(err, ErrConflict) {
		t.Fatalf("unauthorized requirement version for schedule: %v", err)
	}
	if _, _, err := st.CreateProjectSchedule(ctx, owner.ID, input, "disabled", "digest", start); err != nil {
		t.Fatal(err)
	}
	input.Enabled = true
	planned, _, err := st.CreateProjectSchedule(ctx, owner.ID, input, "enabled", "digest", start)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.QueueDueProjectSchedule(ctx, start.Add(4*time.Minute)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("execution happened before the enabled schedule was due: %v", err)
	}
	// Simulate a write failure after advancing next_at but before storing the slot.
	if _, err := st.db.ExecContext(ctx, `CREATE TEMP TRIGGER reject_occurrence BEFORE INSERT ON project_schedule_occurrences
		BEGIN SELECT RAISE(ABORT, 'fixture occurrence failure'); END`); err != nil {
		t.Fatal(err)
	}
	now := start.Add(17 * time.Minute)
	if _, err := st.SetProjectDispatchPolicy(ctx, owner.ID, 1, true); err != nil {
		t.Fatal(err)
	}
	if _, err := st.QueueDueProjectSchedule(ctx, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("paused workspace unexpectedly queued a due slot: %v", err)
	}
	whilePaused, err := st.ProjectSchedule(ctx, owner.ID, project.ID, planned.ID)
	if err != nil || whilePaused != planned {
		t.Fatalf("paused workspace changed schedule clock or revision: %+v, %v", whilePaused, err)
	}
	if _, err := st.SetProjectDispatchPolicy(ctx, owner.ID, 2, false); err != nil {
		t.Fatal(err)
	}
	if _, err := st.QueueDueProjectSchedule(ctx, now); err == nil {
		t.Fatal("slot insertion failure did not propagate")
	}
	if _, err := st.db.ExecContext(ctx, `DROP TRIGGER reject_occurrence`); err != nil {
		t.Fatal(err)
	}
	item, err := st.QueueDueProjectSchedule(ctx, now)
	if err != nil || item.ScheduleID != planned.ID || item.ScheduledAt != start.Add(15*time.Minute).Unix() || item.State != "pending" || item.Prompt != input.Prompt || item.RequirementVersion != 1 {
		t.Fatalf("first coalesced slot = %+v, %v", item, err)
	}
	if _, err := st.SetProjectDispatchPolicy(ctx, owner.ID, 3, true); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = open()
	resumedAt := start.Add(31 * time.Minute)
	if policy, err := st.ProjectDispatchPolicy(ctx, owner.ID); err != nil || !policy.Paused || policy.Revision != 4 {
		t.Fatalf("workspace pause did not survive reopening SQLite: %+v %v", policy, err)
	}
	if _, err := st.NextProjectScheduleDispatch(ctx, resumedAt); !errors.Is(err, ErrNotFound) {
		t.Fatalf("paused workspace made an unaccepted occurrence dispatchable after restart: %v", err)
	}
	peerAgent, err := st.UpsertAgentForUser(ctx, other.ID, "peer machine", "peer-schedule", "", "", []string{"/test/peer"})
	if err != nil {
		t.Fatal(err)
	}
	peerProject, err := st.CreateProject(ctx, other.ID, Project{Name: "Peer Project", AgentID: peerAgent.ID, CWD: "/test/peer"})
	if err != nil {
		t.Fatal(err)
	}
	peerTask, err := st.CreateProjectTask(ctx, other.ID, ProjectTask{ProjectID: peerProject.ID, Title: "Peer review", Goal: "Review a separate project"})
	if err != nil {
		t.Fatal(err)
	}
	peerPlan, _, err := st.CreateProjectSchedule(ctx, other.ID, ProjectSchedule{
		ProjectID: peerProject.ID, TaskID: peerTask.ID, MaxTurns: 1, IntervalSeconds: 300, Enabled: true,
	}, "peer-plan", "digest", resumedAt.Add(-5*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	peerSlot, err := st.QueueDueProjectSchedule(ctx, resumedAt)
	if err != nil || peerSlot.ScheduleID != peerPlan.ID {
		t.Fatalf("paused account affected peer due work: %+v, %v", peerSlot, err)
	}
	peerJob, err := st.NextProjectScheduleDispatch(ctx, resumedAt)
	if err != nil || peerJob.UserID != other.ID || peerJob.Occurrence.ID != peerSlot.ID || peerJob.DispatchPaused {
		t.Fatalf("paused account affected peer dispatch: %+v, %v", peerJob, err)
	}
	peerSlot.State = "canceled"
	if err := st.ResolveProjectScheduleOccurrence(ctx, peerSlot, false, resumedAt); err != nil {
		t.Fatal(err)
	}
	disabled := false
	if _, err := st.UpdateProjectSchedule(ctx, other.ID, peerProject.ID, peerPlan.ID, ProjectScheduleUpdate{ExpectedRevision: peerPlan.Revision, Enabled: &disabled}, resumedAt); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SetProjectDispatchPolicy(ctx, owner.ID, 4, false); err != nil {
		t.Fatal(err)
	}
	type queueResult struct {
		item ProjectScheduleOccurrence
		err  error
	}
	results := make(chan queueResult, 2)
	for range 2 {
		go func() {
			resumed, err := st.QueueDueProjectSchedule(ctx, resumedAt)
			results <- queueResult{item: resumed, err: err}
		}()
	}
	var advances int
	for range 2 {
		resumed := <-results
		if errors.Is(resumed.err, ErrNotFound) {
			continue
		}
		if resumed.err != nil || resumed.item != item {
			t.Fatalf("restart replaced the pending execution identity: first=%+v resumed=%+v err=%v", item, resumed.item, resumed.err)
		}
		advances++
	}
	if advances != 1 {
		t.Fatalf("concurrent resume advanced %d schedule clocks, want 1", advances)
	}
	if _, err := st.SetProjectDispatchPolicy(ctx, owner.ID, 5, true); err != nil {
		t.Fatal(err)
	}
	updatedPrompt := "Review the edited schedule"
	edited, err := st.UpdateProjectSchedule(ctx, owner.ID, project.ID, planned.ID, ProjectScheduleUpdate{
		ExpectedRevision: planned.Revision, Prompt: &updatedPrompt,
	}, start.Add(32*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.SetProjectDispatchPolicy(ctx, owner.ID, 6, false); err != nil {
		t.Fatal(err)
	}
	catchUpAt := start.Add(51 * time.Minute)
	sibling, _, err := st.CreateProjectSchedule(ctx, owner.ID, input, "same-account-schedule", "digest", catchUpAt.Add(-5*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = open()
	siblingSlot, err := st.QueueDueProjectSchedule(ctx, catchUpAt)
	if err != nil || siblingSlot.ScheduleID != sibling.ID {
		t.Fatalf("stale slot prevented unrelated due work in the same project: %+v, %v", siblingSlot, err)
	}
	if _, err := st.QueueDueProjectSchedule(ctx, catchUpAt); !errors.Is(err, ErrNotFound) {
		t.Fatalf("after restart, stale periodic slot should be reconciled before registering catch-up: %v", err)
	}
	awaitingReconciliation, err := st.ProjectSchedule(ctx, owner.ID, project.ID, planned.ID)
	if err != nil || awaitingReconciliation.NextAt != edited.NextAt {
		t.Fatalf("stale periodic slot advanced the due clock: %+v, %v", awaitingReconciliation, err)
	}
	oldJob, err := st.NextProjectScheduleDispatch(ctx, catchUpAt)
	if err != nil || oldJob.Occurrence.ID != item.ID {
		t.Fatalf("original periodic slot must remain available for receipt recovery: %+v, %v", oldJob, err)
	}
	oldJob.Occurrence.State, oldJob.Occurrence.Reason = "canceled", "PROJECT_SCHEDULE_REVISION_CHANGED"
	if err := st.ResolveProjectScheduleOccurrence(ctx, oldJob.Occurrence, false, catchUpAt); err != nil {
		t.Fatal(err)
	}
	catchUp, err := st.QueueDueProjectSchedule(ctx, catchUpAt)
	if err != nil || catchUp.ID == item.ID || catchUp.ScheduleRevision != edited.Revision || catchUp.Prompt != updatedPrompt || catchUp.ScheduledAt != start.Add(50*time.Minute).Unix() {
		t.Fatalf("edited schedule lost the catch-up cycle: %+v, %v", catchUp, err)
	}
	if _, err := st.ArchiveProject(ctx, owner.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.QueueDueProjectSchedule(ctx, start.Add(time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived project registered another slot: %v", err)
	}
}
