package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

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
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = open()
	resumedAt := start.Add(31 * time.Minute)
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
	if _, err := st.ArchiveProject(ctx, owner.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.QueueDueProjectSchedule(ctx, start.Add(45*time.Minute)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived project registered another slot: %v", err)
	}
}
