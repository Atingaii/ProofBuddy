package hub

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/rollout"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestKnowledgeReviewRequiresRolloutAndExplicitApproval(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	machine, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.UpsertUser(ctx, "other-knowledge-review", "test-password")
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "Reviewed project", AgentID: agentID, CWD: machine.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	second, err := st.CreateProject(ctx, uid, store.Project{Name: "Second project", AgentID: agentID, CWD: machine.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	projectPath := "/api/projects/" + project.ID
	reviewPath := projectPath + "/knowledge-review"
	policyPath := reviewPath + "/policy"
	inbox := func(id string) map[string]any { return getJSON(t, s, id, "/api/inbox", http.StatusOK) }

	getJSON(t, s, uid, policyPath, http.StatusNotFound)
	if _, ok := inbox(uid)["knowledgeReviews"]; ok {
		t.Fatal("disabled review capability is projected in Inbox")
	}
	s.rollouts = rollout.New(map[string]string{rollout.FeatureScheduledKnowledgeReview: "all"})
	initial := getJSON(t, s, uid, policyPath, http.StatusOK)["policy"].(map[string]any)
	if initial["enabled"] != false || initial["nextAt"] != float64(0) || initial["revision"] != float64(1) {
		t.Fatalf("review implicitly enabled: %#v", initial)
	}
	change := map[string]any{"enabled": true, "expectedRevision": 1, "intervalSeconds": store.MinKnowledgeReviewInterval}
	authedJSON(t, s, other.ID, http.MethodPut, policyPath, change, http.StatusNotFound)
	policy := authedJSON(t, s, uid, http.MethodPut, policyPath, change, http.StatusOK)["policy"].(map[string]any)
	authedJSON(t, s, uid, http.MethodPut, policyPath, change, http.StatusConflict)
	due := time.Unix(int64(policy["nextAt"].(float64)), 0)

	req, _, err := st.CreateRequirement(ctx, uid, project.ID, "Project rules", "Source v1")
	if err != nil {
		t.Fatal(err)
	}
	version := store.ProjectKnowledgeVersion{Title: "Guide", Body: "Retained content", SourceRequirementID: req.ID, SourceVersion: 1}
	entry, err := st.SaveProjectKnowledge(ctx, uid, project.ID, "", 0, version)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.ApproveProjectKnowledge(ctx, uid, project.ID, entry.ID, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ReviseRequirement(ctx, uid, project.ID, 1, store.RequirementRevision{
		RequirementID: req.ID, Specification: "Source v2", Reason: "New scope", AffectedTaskIDs: []string{},
	}); err != nil {
		t.Fatal(err)
	}

	owner, err := st.UserByID(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	s.rollouts = rollout.New(map[string]string{rollout.FeatureScheduledKnowledgeReview: "users:" + other.Username})
	s.advanceKnowledgeReviews(ctx, store.KnowledgeReviewCursor{}, due)
	s.rollouts = rollout.New(map[string]string{rollout.FeatureScheduledKnowledgeReview: "users:" + owner.Username})
	sweeps := getJSON(t, s, uid, reviewPath+"/sweeps", http.StatusOK)["sweeps"].([]any)
	if len(sweeps) != 0 {
		t.Fatalf("disabled owner received a sweep: %#v", sweeps)
	}
	s.advanceKnowledgeReviews(ctx, store.KnowledgeReviewCursor{}, due)
	list := inbox(uid)["knowledgeReviews"].([]any)
	if len(list) != 1 || inbox(other.ID)["knowledgeReviews"] != nil {
		t.Fatalf("review Inbox scope mismatch: %#v", list)
	}
	proposal := list[0].(map[string]any)
	proposalPath := reviewPath + "/proposals/" + proposal["id"].(string)
	details := getJSON(t, s, uid, proposalPath, http.StatusOK)
	if details["sourceSpecification"] != "Source v1" || details["targetSpecification"] != "Source v2" ||
		details["knowledge"].(map[string]any)["body"] != version.Body {
		t.Fatalf("review evidence mismatch: %#v", details)
	}
	s.rollouts = rollout.New(map[string]string{rollout.FeatureScheduledKnowledgeReview: "all"})
	getJSON(t, s, other.ID, proposalPath, http.StatusNotFound)
	getJSON(t, s, uid, "/api/projects/"+second.ID+"/knowledge-review/proposals/"+proposal["id"].(string), http.StatusNotFound)

	approval := map[string]string{"title": "Guide confirmed", "body": "Owner-approved update"}
	searchNew := projectPath + "/knowledge?q=Owner-approved"
	if results := getJSON(t, s, uid, searchNew, http.StatusOK)["entries"].([]any); len(results) != 0 {
		t.Fatalf("generation approved knowledge: %#v", results)
	}
	authedJSON(t, s, other.ID, http.MethodPost, proposalPath+"/approve", approval, http.StatusNotFound)
	approved := authedJSON(t, s, uid, http.MethodPost, proposalPath+"/approve", approval, http.StatusOK)["proposal"].(map[string]any)
	if approved["state"] != "approved" || approved["appliedVersion"] != float64(2) {
		t.Fatalf("approval result = %#v", approved)
	}
	replay := authedJSON(t, s, uid, http.MethodPost, proposalPath+"/approve", approval, http.StatusOK)["proposal"].(map[string]any)
	if replay["decidedAt"] != approved["decidedAt"] || replay["appliedVersion"] != approved["appliedVersion"] {
		t.Fatalf("replayed approval mutated the decision: %#v", replay)
	}
	authedJSON(t, s, uid, http.MethodPost, proposalPath+"/reject", map[string]any{}, http.StatusConflict)
	if pending := inbox(uid)["knowledgeReviews"].([]any); len(pending) != 0 {
		t.Fatalf("approved decision still appears pending: %#v", pending)
	}
	matches := getJSON(t, s, uid, searchNew, http.StatusOK)["entries"].([]any)
	args, _ := json.Marshal(map[string]string{"projectId": project.ID, "query": "Owner-approved"})
	result, err := s.callAutomationTool(ctx, uid, "search_project_knowledge", args)
	if err != nil || len(matches) != 1 {
		t.Fatalf("knowledge searches: HTTP %#v, MCP %#v, %v", matches, result, err)
	}
	entries := result.(map[string]any)["entries"].([]store.ProjectKnowledge)
	if len(entries) != 1 || entries[0].ID != entry.ID || entries[0].Revision.Version != 2 ||
		entries[0].Revision.SourceVersion != 2 || entries[0].Revision.SourceStale {
		t.Fatalf("MCP did not return the approved version: %#v", entries)
	}
}

func TestKnowledgeReviewTickRotatesAcrossDueProjects(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	owner, err := st.UserByID(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	s.rollouts = rollout.New(map[string]string{rollout.FeatureScheduledKnowledgeReview: "users:" + owner.Username})
	machine, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Unix(1_800_000_000, 0)
	excludedOwner, err := st.UpsertUser(ctx, "excluded-review-owner", "test-password")
	if err != nil {
		t.Fatal(err)
	}
	excludedMachine, err := st.UpsertAgentForUser(ctx, excludedOwner.ID, "fixture", "excluded-review-machine", "", "", []string{"/test/excluded"})
	if err != nil {
		t.Fatal(err)
	}
	for range store.KnowledgeReviewTickLimit {
		project, err := st.CreateProject(ctx, excludedOwner.ID, store.Project{Name: "Excluded", AgentID: excludedMachine.ID, CWD: "/test/excluded"})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.SetKnowledgeReviewPolicy(ctx, excludedOwner.ID, project.ID, store.KnowledgeReviewPolicy{
			Enabled: true, IntervalSeconds: store.MinKnowledgeReviewInterval, Revision: 1,
		}, start.Add(-time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	var projects []string
	for range store.KnowledgeReviewTickLimit + 1 {
		project, err := st.CreateProject(ctx, uid, store.Project{Name: "Review project", AgentID: agentID, CWD: machine.WorkingDirs[0]})
		if err != nil {
			t.Fatal(err)
		}
		projects = append(projects, project.ID)
		if _, err := st.SetKnowledgeReviewPolicy(ctx, uid, project.ID, store.KnowledgeReviewPolicy{
			Enabled: true, IntervalSeconds: store.MinKnowledgeReviewInterval, Revision: 1,
		}, start); err != nil {
			t.Fatal(err)
		}
	}
	due := start.Add(store.MinKnowledgeReviewInterval * time.Second)
	cursor := s.advanceKnowledgeReviews(ctx, store.KnowledgeReviewCursor{}, due)
	remaining, _, err := st.DueKnowledgeReviews(ctx, store.KnowledgeReviewCursor{}, due)
	if cursor == (store.KnowledgeReviewCursor{}) || err != nil || len(remaining) != store.KnowledgeReviewTickLimit+1 {
		t.Fatalf("first pass should leave excluded owners and one eligible project due: cursor %#v, due %#v, error %v", cursor, remaining, err)
	}
	if s.advanceKnowledgeReviews(ctx, cursor, due) != (store.KnowledgeReviewCursor{}) {
		t.Fatal("cursor did not wrap after the final due project")
	}
	for _, projectID := range projects {
		sweeps, err := st.ListKnowledgeReviewSweeps(ctx, uid, projectID, "")
		if err != nil || len(sweeps) != 1 || sweeps[0].State != "completed" {
			t.Fatalf("project %s did not complete exactly one due sweep: %#v, %v", projectID, sweeps, err)
		}
	}
}
