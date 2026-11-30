package hub

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"testing"

	"github.com/tencent/codex-bridge/internal/store"
)

func TestProjectKnowledgeApprovalHistoryAndMCPScope(t *testing.T) {
	s, st, uid, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	other, err := st.UpsertUser(ctx, "unrelated-knowledge-owner", "secret")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.AgentByID(ctx, agentID)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, uid, store.Project{Name: "Knowledge project", AgentID: agentID, CWD: agent.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	second, err := st.CreateProject(ctx, uid, store.Project{Name: "Other project", AgentID: agentID, CWD: agent.WorkingDirs[0]})
	if err != nil {
		t.Fatal(err)
	}
	requirement, _, err := st.CreateRequirement(ctx, uid, project.ID, "Source", "A source document")
	if err != nil {
		t.Fatal(err)
	}
	const keyword = "证明"
	path := "/api/projects/" + project.ID + "/knowledge"
	search := path + "?q=" + url.QueryEscape(keyword)
	input := map[string]any{"title": "Proof conventions", "body": "证明工具链 v1", "sourceRequirementId": requirement.ID, "sourceVersion": 1}
	authedJSON(t, s, uid, http.MethodPost, "/api/projects/"+second.ID+"/knowledge", input, http.StatusNotFound)
	authedJSON(t, s, other.ID, http.MethodPost, path, input, http.StatusNotFound)
	created := authedJSON(t, s, uid, http.MethodPost, path, input, http.StatusCreated)["entry"].(map[string]any)
	id := created["id"].(string)
	versions := path + "/" + id + "/versions"
	approve := path + "/" + id + "/approve"
	results := func() []any { return getJSON(t, s, uid, search, http.StatusOK)["entries"].([]any) }
	if n := len(results()); n != 0 {
		t.Fatalf("search exposes %d unapproved revisions", n)
	}
	authedJSON(t, s, uid, http.MethodPost, approve, map[string]any{"version": 1}, http.StatusOK)
	authedJSON(t, s, uid, http.MethodPost, approve, map[string]any{"version": 1}, http.StatusOK)
	input["body"], input["expectedVersion"] = "证明工具链 v2", 1
	authedJSON(t, s, uid, http.MethodPost, versions, input, http.StatusCreated)
	authedJSON(t, s, uid, http.MethodPost, versions, input, http.StatusConflict)
	authedJSON(t, s, uid, http.MethodPost, approve, map[string]any{"version": 1}, http.StatusConflict)
	matched := results()[0].(map[string]any)["revision"].(map[string]any)
	if matched["version"] != float64(1) || matched["body"] != "证明工具链 v1" || matched["sourceRequirementId"] != requirement.ID || matched["sourceStale"] != nil {
		t.Fatalf("search did not retain the previously approved material: %#v", matched)
	}
	authedJSON(t, s, uid, http.MethodPost, approve, map[string]any{"version": 2}, http.StatusOK)
	if _, err := st.ReviseRequirement(ctx, uid, project.ID, 1, store.RequirementRevision{
		RequirementID: requirement.ID, Specification: "Updated source", Reason: "Supersede source version", AffectedTaskIDs: []string{},
	}); err != nil {
		t.Fatal(err)
	}
	webRevision := results()[0].(map[string]any)["revision"].(map[string]any)
	if webRevision["sourceStale"] != true || webRevision["sourceVersion"] != float64(1) {
		t.Fatalf("web search did not mark the older approved source as historical: %#v", webRevision)
	}
	args, _ := json.Marshal(map[string]string{"projectId": project.ID, "query": keyword})
	getJSON(t, s, other.ID, search, http.StatusNotFound)
	if _, err := s.callAutomationTool(ctx, other.ID, "search_project_knowledge", args); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("foreign MCP search = %v", err)
	}
	data, err := s.callAutomationTool(ctx, uid, "search_project_knowledge", args)
	if err != nil {
		t.Fatal(err)
	}
	entries := data.(map[string]any)["entries"].([]store.ProjectKnowledge)
	if len(entries) != 1 || entries[0].Revision.Body != webRevision["body"] || !entries[0].Revision.SourceStale {
		t.Fatalf("MCP and web knowledge search disagreed: %+v", entries)
	}
	authedJSON(t, s, uid, http.MethodPost, versions, map[string]any{"title": "Retire conventions", "expectedVersion": 2, "withdrawn": true}, http.StatusCreated)
	authedJSON(t, s, uid, http.MethodPost, approve, map[string]any{"version": 3}, http.StatusOK)
	if n := len(results()); n != 0 {
		t.Fatalf("search exposes %d retired guidelines", n)
	}
	authedJSON(t, s, uid, http.MethodPost, "/api/projects/"+project.ID+"/archive", nil, http.StatusOK)
	authedJSON(t, s, uid, http.MethodPost, path, map[string]any{"title": "New draft", "body": "Read-only archive"}, http.StatusConflict)
	history := getJSON(t, s, uid, versions+"?beforeVersion=3", http.StatusOK)["versions"].([]any)
	if len(history) != 2 || history[1].(map[string]any)["body"] != "证明工具链 v1" || history[1].(map[string]any)["sourceStale"] != true {
		t.Fatalf("withdrawal lost immutable revision history: %#v", history)
	}
}
