package store

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestKnowledgeReviewSweepResumesAfterRestartAndPause(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "review.db")
	reopen := func() *Store {
		t.Helper()
		st, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = st.Close() })
		if err := st.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		return st
	}
	st := reopen()
	owner, err := st.UpsertUser(ctx, "review-owner", "test-password")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, owner.ID, "fixture", "review-machine", "", "", []string{"/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, owner.ID, Project{Name: "Review", AgentID: agent.ID, CWD: "/test/project"})
	if err != nil {
		t.Fatal(err)
	}
	req, _, err := st.CreateRequirement(ctx, owner.ID, project.ID, "Source", "Initial specification")
	if err != nil {
		t.Fatal(err)
	}
	total := knowledgeReviewPageSize + 2
	for i := 0; i < total; i++ {
		version := ProjectKnowledgeVersion{Title: fmt.Sprintf("Guide %d", i), Body: "Approved instructions", SourceRequirementID: req.ID, SourceVersion: 1}
		entry, err := st.SaveProjectKnowledge(ctx, owner.ID, project.ID, "", 0, version)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.ApproveProjectKnowledge(ctx, owner.ID, project.ID, entry.ID, 1); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			version.Body = "Unapproved edit"
			if _, err := st.SaveProjectKnowledge(ctx, owner.ID, project.ID, entry.ID, 1, version); err != nil {
				t.Fatal(err)
			}
		}
	}
	revise := func(base int) {
		t.Helper()
		if _, err := st.ReviseRequirement(ctx, owner.ID, project.ID, base, RequirementRevision{
			RequirementID: req.ID, Specification: fmt.Sprintf("Specification v%d", base+1), Reason: "Updated source",
		}); err != nil {
			t.Fatal(err)
		}
	}
	revise(1)
	now := time.Unix(1_800_000_000, 0)
	policy, err := st.SetKnowledgeReviewPolicy(ctx, owner.ID, project.ID, KnowledgeReviewPolicy{
		Enabled: true, Revision: 1, IntervalSeconds: MinKnowledgeReviewInterval,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	latestSlot := policy.NextAt + 3*policy.IntervalSeconds
	due := time.Unix(latestSlot+400, 0)
	advance := func(at time.Time) {
		t.Helper()
		if err := st.AdvanceKnowledgeReview(ctx, owner.ID, project.ID, at); err != nil {
			t.Fatal(err)
		}
	}
	sweeps := func() []KnowledgeReviewSweep {
		t.Helper()
		items, err := st.ListKnowledgeReviewSweeps(ctx, owner.ID, project.ID, "")
		if err != nil {
			t.Fatal(err)
		}
		return items
	}
	advance(now)
	if items := sweeps(); len(items) != 0 {
		t.Fatalf("early sweep: %#v", items)
	}
	advance(due)
	items := sweeps()
	if len(items) != 1 || items[0].ScheduledAt != latestSlot || items[0].State != "scanning" || items[0].Scanned != knowledgeReviewPageSize {
		t.Fatalf("first bounded sweep page: %#v", items)
	}
	id := items[0].ID
	dispatch, err := st.SetProjectDispatchPolicy(ctx, owner.ID, 1, true)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = reopen()
	advance(due)
	if entries, _, err := st.DueKnowledgeReviews(ctx, KnowledgeReviewCursor{}, due); err != nil || len(entries) != 0 {
		t.Fatalf("paused project was due: %#v, %v", entries, err)
	}
	if got := sweeps()[0]; got.State != "scanning" || got.Scanned != knowledgeReviewPageSize {
		t.Fatalf("paused scan advanced: %#v", got)
	}
	if _, err := st.SetProjectDispatchPolicy(ctx, owner.ID, dispatch.Revision, false); err != nil {
		t.Fatal(err)
	}
	advance(due)
	advance(due)
	items = sweeps()
	if len(items) != 1 || items[0].ID != id || items[0].State != "completed" || items[0].Scanned != total || items[0].Created != total-1 {
		t.Fatalf("restart repeated or lost a page: %#v", items)
	}
	proposals, err := st.PendingInboxKnowledgeReviews(ctx, owner.ID)
	if err != nil || len(proposals) != total-1 {
		t.Fatalf("pending proposals: count %d, error %v", len(proposals), err)
	}
	exit := time.Unix(latestSlot+policy.IntervalSeconds, 0)
	advance(exit)
	advance(exit)
	if got := sweeps()[0]; got.State != "completed" || got.Created != 0 || got.Scanned != total {
		t.Fatalf("another sweep duplicated the same proposals: %#v", got)
	}
	checkKnowledgeReviewDecisionRollback(t, st, ctx, owner.ID, project.ID, proposals[0], due)
	revise(2)
	review := proposals[1]
	approval := &ProjectKnowledgeContent{Title: "Guide", Body: "Confirmed text"}
	if _, err := st.DecideKnowledgeReviewProposal(ctx, owner.ID, project.ID, review.ID, approval, due); !errors.Is(err, ErrKnowledgeReviewStale) {
		t.Fatalf("approval with superseded source: %v", err)
	}
	if entries, err := st.PendingInboxKnowledgeReviews(ctx, owner.ID); err != nil || len(entries) != 0 {
		t.Fatalf("outdated baseline still in Inbox: %#v, %v", entries, err)
	}
	for i := 0; i < 2; i++ {
		item, err := st.DecideKnowledgeReviewProposal(ctx, owner.ID, project.ID, review.ID, nil, due)
		if err != nil || item.State != "rejected" || item.AppliedVersion != 0 {
			t.Fatalf("explicit stale rejection/replay: %#v, %v", item, err)
		}
	}
	scanAt := exit.Add(time.Duration(policy.IntervalSeconds) * time.Second)
	advance(scanAt)
	policy.Enabled = false
	policy, err = st.SetKnowledgeReviewPolicy(ctx, owner.ID, project.ID, policy, scanAt)
	if err != nil {
		t.Fatal(err)
	}
	advance(scanAt.Add(2 * time.Hour))
	if got := sweeps()[0]; got.State != "canceled" || got.Scanned != knowledgeReviewPageSize {
		t.Fatalf("disabling did not preserve the partially completed scan: %#v", got)
	}
	policy.Enabled = true
	policy, err = st.SetKnowledgeReviewPolicy(ctx, owner.ID, project.ID, policy, scanAt)
	if err != nil {
		t.Fatal(err)
	}
	advance(time.Unix(policy.NextAt, 0))
	if _, err := st.ArchiveProject(ctx, owner.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	if got := sweeps()[0]; got.State != "canceled" || got.Scanned != knowledgeReviewPageSize || got.FinishedAt < got.StartedAt {
		t.Fatalf("archive did not preserve canceled scan: %#v", got)
	}
	if archived, err := st.KnowledgeReviewPolicy(ctx, owner.ID, project.ID); err != nil || archived.Enabled || archived.NextAt != 0 {
		t.Fatalf("archive left a live schedule: %#v, %v", archived, err)
	}
}

func TestKnowledgeReviewPollingUsesPartialIndexes(t *testing.T) {
	st := openTestStore(t)
	for _, tt := range []struct {
		name, query, index string
		args               []any
	}{
		{"due", dueKnowledgeReviewsQuery, "idx_project_knowledge_review_due", []any{0, "", 1, 33}},
		{"pending", pendingInboxKnowledgeReviewsQuery, "idx_project_knowledge_review_pending", []any{"user", ProjectPageSize + 1}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rows, err := st.db.QueryContext(context.Background(), "EXPLAIN QUERY PLAN "+tt.query, tt.args...)
			if err != nil {
				t.Fatal(err)
			}
			details, err := readProjectRows(rows, nil, func(row interface{ Scan(...any) error }) (string, error) {
				var id, parent, unused int
				var detail string
				err := row.Scan(&id, &parent, &unused, &detail)
				return detail, err
			})
			if err != nil || !strings.Contains(strings.Join(details, "\n"), tt.index) {
				t.Fatalf("query plan must use %s: %v, %v", tt.index, details, err)
			}
		})
	}
}

func checkKnowledgeReviewDecisionRollback(t *testing.T, st *Store, ctx context.Context, uid, projectID string, review KnowledgeReviewProposal, now time.Time) {
	t.Helper()
	if _, err := st.db.ExecContext(ctx, `CREATE TEMP TRIGGER fail_review_decision BEFORE UPDATE ON project_knowledge_review_proposals
		BEGIN SELECT RAISE(ABORT, 'fixture decision write failed'); END`); err != nil {
		t.Fatal(err)
	}
	approval := &ProjectKnowledgeContent{Title: "Guide confirmed", Body: "Replacement approved by owner"}
	if _, err := st.DecideKnowledgeReviewProposal(ctx, uid, projectID, review.ID, approval, now); err == nil {
		t.Fatal("failed decision write committed")
	}
	versions, err := st.ListProjectKnowledgeVersions(ctx, uid, projectID, review.EntryID, 0)
	if err != nil || len(versions) != 1 {
		t.Fatalf("failed decision left a version: %#v, %v", versions, err)
	}
	if _, err := st.db.ExecContext(ctx, `DROP TRIGGER fail_review_decision`); err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for _, vote := range []*ProjectKnowledgeContent{approval, nil} {
		go func(vote *ProjectKnowledgeContent) {
			_, err := st.DecideKnowledgeReviewProposal(ctx, uid, projectID, review.ID, vote, now)
			results <- err
		}(vote)
	}
	one, two := <-results, <-results
	if !((one == nil && errors.Is(two, ErrKnowledgeReviewDecided)) || (two == nil && errors.Is(one, ErrKnowledgeReviewDecided))) {
		t.Fatalf("competing decisions: %v / %v", one, two)
	}
}
