package store

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestProjectKnowledgeCandidateDecisionsAndSnapshots(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	owner, err := st.UpsertUser(ctx, "knowledge-owner", "test-password")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, owner.ID, "fixture", "knowledge-machine", "", "", []string{"/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, owner.ID, Project{Name: "Verified knowledge", AgentID: agent.ID, CWD: "/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	req, _, err := st.CreateRequirement(ctx, owner.ID, project.ID, "Source", "Original requirement")
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.CreateProjectTask(ctx, owner.ID, ProjectTask{ProjectID: project.ID, RequirementID: req.ID, Title: "Verify setup", Goal: "Check prerequisites"})
	if err != nil {
		t.Fatal(err)
	}
	const runID = "legacy-run"
	if _, err := st.db.ExecContext(ctx, `INSERT INTO project_task_runs (task_id, run_id, requirement_version) VALUES (?, ?, 1)`, task.ID, runID); err != nil {
		t.Fatal(err)
	}
	for i, delivery := range []struct {
		id         string
		acceptedAt int64
	}{{"accepted", 40}, {"concurrent", 20}, {"stale", 20}} {
		if _, err := st.db.ExecContext(ctx, `INSERT INTO project_task_deliveries
			(id, task_id, run_id, prompt_seq, requirement_version, evidence_seq, git_head, source_digest, commands_json, created_at, accepted_at)
			VALUES (?, ?, ?, ?, 1, ?, ?, ?, '[]', 10, ?)`, delivery.id, task.ID, runID, i+1, i+5, strings.Repeat("a", 40), "source", delivery.acceptedAt); err != nil {
			t.Fatal(err)
		}
	}
	items, err := st.ListProjectKnowledgeCandidates(ctx, owner.ID, project.ID, "")
	if err != nil || len(items) != 3 || items[0].DeliveryID != "accepted" || items[0].State != "pending" {
		t.Fatalf("last accepted delivery must lead search even if it was submitted first: %#v, %v", items, err)
	}
	items, err = st.ListProjectKnowledgeCandidates(ctx, owner.ID, project.ID, "stale")
	if err != nil || len(items) != 1 || items[0].DeliveryID != "concurrent" || items[0].State != "pending" {
		t.Fatalf("candidate page = %#v, %v", items, err)
	}
	otherProject, err := st.CreateProject(ctx, owner.ID, Project{Name: "Different project", AgentID: agent.ID, CWD: "/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	otherTask, err := st.CreateProjectTask(ctx, owner.ID, ProjectTask{ProjectID: otherProject.ID, Title: "Foreign task", Goal: "Verify the other project"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.ExecContext(ctx, `INSERT INTO project_task_deliveries
		(id, task_id, run_id, prompt_seq, requirement_version, evidence_seq, git_head, source_digest, commands_json, created_at, accepted_at)
		VALUES ('foreign', ?, 'foreign-run', 1, 0, 2, ?, 'source', '[]', 10, 20)`, otherTask.ID, strings.Repeat("a", 40)); err != nil {
		t.Fatal(err)
	}
	if items, err := st.ListProjectKnowledgeCandidates(ctx, owner.ID, project.ID, "foreign"); err != nil || len(items) != 0 {
		t.Fatalf("foreign cursor unexpectedly paged local candidates: %#v, %v", items, err)
	}
	if _, err := st.DecideProjectKnowledgeCandidate(ctx, owner.ID, project.ID, "foreign", nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("same-owner, wrong-project decision returned %v", err)
	}
	scope, err := st.ProjectTaskExecution(ctx, owner.ID, project.ID, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	capture := func(seq int64, wantEntryID string) ProjectContextSnapshot {
		t.Helper()
		tx, err := st.db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		if _, err := tx.ExecContext(ctx, `INSERT INTO project_task_run_prompts (run_id, prompt_seq, requirement_version) VALUES (?, ?, 1)`, runID, seq); err != nil {
			t.Fatal(err)
		}
		if err := saveProjectContextSnapshot(ctx, tx, OrchestrationEvent{RunID: runID, Seq: seq}, scope); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		snapshot, err := st.ProjectContextSnapshot(ctx, runID, seq)
		if err != nil {
			t.Fatal(err)
		}
		knowledge := snapshot.Content.Knowledge
		if (wantEntryID == "" && len(knowledge) != 0) || (wantEntryID != "" && (len(knowledge) != 1 || knowledge[0].EntryID != wantEntryID)) {
			t.Fatalf("snapshot knowledge = %#v, want %q", knowledge, wantEntryID)
		}
		return snapshot
	}
	capture(1, "")
	approval := &ProjectKnowledgeCandidateApproval{Title: "Verified prerequisite", Body: "Check the local README first."}
	if _, err := st.db.ExecContext(ctx, `CREATE TEMP TRIGGER reject_knowledge_decision BEFORE INSERT ON project_delivery_knowledge_decisions
		BEGIN SELECT RAISE(ABORT, 'fixture decision failure'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DecideProjectKnowledgeCandidate(ctx, owner.ID, project.ID, "accepted", approval); err == nil {
		t.Fatal("approval with failed decision write succeeded")
	}
	capture(2, "")
	if _, err := st.db.ExecContext(ctx, `DROP TRIGGER reject_knowledge_decision`); err != nil {
		t.Fatal(err)
	}
	decided, err := st.DecideProjectKnowledgeCandidate(ctx, owner.ID, project.ID, "accepted", approval)
	if err != nil || decided.EntryID == "" || decided.State != "approved" {
		t.Fatalf("decision = %#v, %v", decided, err)
	}
	frozen := capture(3, decided.EntryID)
	if frozen.Content.Knowledge[0].Body != approval.Body || frozen.Content.Knowledge[0].SourceRequirementID != req.ID {
		t.Fatalf("approved context has incorrect knowledge provenance: %#v", frozen.Content.Knowledge)
	}
	if _, err := st.SaveProjectKnowledge(ctx, owner.ID, project.ID, decided.EntryID, 1, ProjectKnowledgeVersion{Title: approval.Title, Withdrawn: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ApproveProjectKnowledge(ctx, owner.ID, project.ID, decided.EntryID, 2); err != nil {
		t.Fatal(err)
	}
	capture(4, "")
	if old, err := st.ProjectContextSnapshot(ctx, runID, 3); err != nil || old.Digest != frozen.Digest || len(old.Content.Knowledge) != 1 {
		t.Fatalf("withdrawal modified frozen snapshot: %#v, %v", old, err)
	}
	if _, err := st.DecideProjectKnowledgeCandidate(ctx, owner.ID, project.ID, "accepted", &ProjectKnowledgeCandidateApproval{Title: approval.Title, Body: "Different body"}); !errors.Is(err, ErrProjectKnowledgeCandidateDecided) {
		t.Fatalf("different approval replay returned %v", err)
	}
	results := make(chan error, 2)
	for _, vote := range []*ProjectKnowledgeCandidateApproval{approval, nil} {
		go func(vote *ProjectKnowledgeCandidateApproval) {
			_, err := st.DecideProjectKnowledgeCandidate(ctx, owner.ID, project.ID, "concurrent", vote)
			results <- err
		}(vote)
	}
	one, two := <-results, <-results
	if !((one == nil && errors.Is(two, ErrProjectKnowledgeCandidateDecided)) || (two == nil && errors.Is(one, ErrProjectKnowledgeCandidateDecided))) {
		t.Fatalf("conflicting decision results = %v / %v", one, two)
	}
	if _, err := st.ReviseRequirement(ctx, owner.ID, project.ID, 1, RequirementRevision{
		RequirementID: req.ID, Specification: "Updated requirement", Reason: "Explicit update", AffectedTaskIDs: []string{task.ID},
	}); err != nil {
		t.Fatal(err)
	}
	if current, err := st.DecideProjectKnowledgeCandidate(ctx, owner.ID, project.ID, "stale", approval); !errors.Is(err, ErrProjectKnowledgeCandidateStale) || current.State != "pending" || current.Current || current.DecidedAt != 0 {
		t.Fatalf("expired source approval returned %+v, %v", current, err)
	}
	for i := 0; i < 2; i++ {
		rejected, err := st.DecideProjectKnowledgeCandidate(ctx, owner.ID, project.ID, "stale", nil)
		if err != nil || rejected.State != "rejected" || rejected.Current || rejected.EntryID != "" {
			t.Fatalf("reject expired source attempt %d: %#v, %v", i, rejected, err)
		}
	}
	if _, err := st.ArchiveProject(ctx, owner.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DecideProjectKnowledgeCandidate(ctx, owner.ID, project.ID, "stale", nil); !errors.Is(err, ErrProjectArchived) {
		t.Fatalf("archived project mutation returned %v", err)
	}
	if items, err := st.ListProjectKnowledgeCandidates(ctx, owner.ID, project.ID, ""); err != nil || len(items) != 3 {
		t.Fatalf("archived project candidates = %#v, %v", items, err)
	}
}
