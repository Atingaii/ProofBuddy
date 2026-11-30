package hub

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestOpenCodeChatUsageReconcilesThoughtAndCache(t *testing.T) {
	testCases := []struct {
		name, raw, state string
		want             string
	}{
		{"native gateway reasoning", `{"source":"opencode-acp-turn","breakdown":true,"inputTokens":5148,"outputTokens":17,"thoughtTokens":32,"totalTokens":5197}`, chatUsageComplete,
			`{"inputTokens":5148,"inputUncachedTokens":5148,"cacheReadTokens":0,"cacheWriteTokens":0,"outputTokens":49,"reasoningTokens":32,"totalTokens":5197}`},
		{"native read and write cache", `{"source":"opencode-acp-turn","breakdown":true,"inputTokens":20,"outputTokens":3,"cachedReadTokens":40,"cachedWriteTokens":5,"totalTokens":68}`, chatUsageComplete,
			`{"inputTokens":60,"inputUncachedTokens":20,"cacheReadTokens":40,"cacheWriteTokens":5,"outputTokens":3,"reasoningTokens":0,"totalTokens":68}`},
		{"unexplained balance", `{"source":"opencode-acp-turn","breakdown":true,"inputTokens":20,"outputTokens":3,"totalTokens":28}`, chatUsagePartial,
			`{"inputTokens":null,"inputUncachedTokens":20,"cacheReadTokens":null,"cacheWriteTokens":null,"outputTokens":null,"reasoningTokens":null,"totalTokens":28}`},
		{"old Bridge record", `{"source":"opencode-acp-turn","inputTokens":20,"outputTokens":3,"totalTokens":28}`, chatUsagePartial,
			`{"inputTokens":20,"inputUncachedTokens":null,"cacheReadTokens":null,"cacheWriteTokens":null,"outputTokens":3,"reasoningTokens":null,"totalTokens":28}`},
	}
	for _, test := range testCases {
		t.Run(test.name, func(t *testing.T) {
			turn := projectChatUsage(store.Run{Status: store.RunSucceeded, UsageJSON: test.raw})
			actual, _ := json.Marshal(turn.Tokens)
			if turn.UsageState != test.state || string(actual) != test.want {
				t.Fatalf("turn = %s %s, want %s %s", turn.UsageState, actual, test.state, test.want)
			}
		})
	}
}

func TestChatUsageCountsOnlyTurnScopedMetrics(t *testing.T) {
	positive, zero, antigravityTotal, openCodeTotal := int64(115), int64(0), int64(11357), int64(16)
	for _, test := range []struct {
		name  string
		raw   string
		state string
		total *int64
	}{
		{
			name:  "native cache and reasoning included once",
			raw:   `{"source":"codex-app-server-turn","inputTokens":100,"cachedInputTokens":80,"cacheWriteInputTokens":5,"outputTokens":10,"reasoningOutputTokens":2}`,
			state: chatUsageComplete,
			total: &positive,
		},
		{
			name:  "reported zero",
			raw:   `{"source":"codex-app-server-turn","inputTokens":0,"cachedInputTokens":0,"cacheWriteInputTokens":0,"outputTokens":0,"reasoningOutputTokens":0}`,
			state: chatUsageComplete,
			total: &zero,
		},
		{
			name:  "Antigravity ACP usage keeps native cache accounting",
			raw:   `{"source":"antigravity-acp-turn","inputTokens":2342,"cachedReadTokens":8969,"cachedWriteTokens":0,"outputTokens":46,"thoughtTokens":35,"totalTokens":11357}`,
			state: chatUsageComplete,
			total: &antigravityTotal,
		},
		{
			name:  "OpenCode ACP puts a provider turn total beside unavailable components",
			raw:   `{"source":"opencode-acp-turn","inputTokens":11,"outputTokens":5,"totalTokens":16}`,
			state: chatUsagePartial,
			total: &openCodeTotal,
		},
		{
			name:  "recovery attempt leaves known lower bound",
			raw:   `{"source":"antigravity-acp-turn","inputTokens":2342,"cachedReadTokens":8969,"cachedWriteTokens":0,"outputTokens":46,"thoughtTokens":35,"totalTokens":11357,"partial":true}`,
			state: chatUsagePartial,
			total: &antigravityTotal,
		},
		{
			name:  "missing cache counters",
			raw:   `{"source":"codex-app-server-turn","inputTokens":100,"outputTokens":10}`,
			state: chatUsagePartial,
		},
		{
			name:  "invalid counters",
			raw:   `{"source":"codex-app-server-turn","inputTokens":-10,"outputTokens":9007199254740993}`,
			state: chatUsageUnavailable,
		},
		{
			name:  "all counters absent",
			raw:   `{"source":"codex-app-server-turn"}`,
			state: chatUsageUnavailable,
		},
		{
			name:  "legacy thread cumulative data",
			raw:   `{"input_tokens":44920,"cached_input_tokens":36352,"output_tokens":28}`,
			state: chatUsageUnavailable,
		},
		{
			name:  "older app-server snapshot without provenance",
			raw:   `{"inputTokens":0,"cachedInputTokens":0,"cacheWriteInputTokens":0,"outputTokens":0,"reasoningOutputTokens":0}`,
			state: chatUsageUnavailable,
		},
		{
			name:  "invalid persisted JSON",
			raw:   `{"source":"codex-app-server-turn","outputTokens":`,
			state: chatUsageUnavailable,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			turn := projectChatUsage(store.Run{Status: store.RunSucceeded, UsageJSON: test.raw})
			if turn.UsageState != test.state || (test.total == nil) != (turn.Tokens.Total == nil) ||
				(test.total != nil && *turn.Tokens.Total != *test.total) {
				t.Fatalf("turn usage = %+v; want %s total %v", turn, test.state, test.total)
			}
			if test.name == "native cache and reasoning included once" && (turn.Tokens.InputUncached == nil || *turn.Tokens.InputUncached != 20) {
				t.Fatalf("uncached: %v; want 20", turn.Tokens.InputUncached)
			}
			if test.name == "missing cache counters" && (turn.Tokens.Input == nil || *turn.Tokens.Input != 100 || turn.Tokens.InputUncached != nil) {
				t.Fatalf("expected raw input 100 and unknown uncached input: %+v", turn.Tokens)
			}
		})
	}
}

func TestChatUsageEndpointRequiresOwnershipAndPaginatesTerminalRuns(t *testing.T) {
	s, st := newAuthTestServer(t)
	ctx := context.Background()
	owner, err := st.UserByUsername(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpsertUser(ctx, "another-user", "another12345"); err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, owner.ID, "machine", "chat-usage-machine", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := st.CreateSession(ctx, owner.ID, agent.ID, "Chat with usage")
	if err != nil {
		t.Fatal(err)
	}
	secondSession, err := st.CreateSession(ctx, owner.ID, agent.ID, "Another chat")
	if err != nil {
		t.Fatal(err)
	}
	const complete = `{"source":"codex-app-server-turn","model":"actual-model","inputTokens":100,"cachedInputTokens":80,"cacheWriteInputTokens":0,"outputTokens":10,"reasoningOutputTokens":2}`
	for _, item := range []struct {
		prompt, status, usage string
	}{
		{"prompt-complete", store.RunSucceeded, complete},
		{"prompt-partial", store.RunSucceeded, `{"source":"codex-app-server-turn","outputTokens":0}`},
		{"prompt-unknown", store.RunCanceled, ""},
		{"prompt-active", store.RunRunning, ""},
	} {
		run, err := st.CreateRun(ctx, session.ID, item.prompt)
		if err != nil {
			t.Fatal(err)
		}
		if err := st.UpdateRunStatus(ctx, run.ID, item.status, "", item.usage); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.AddMessage(ctx, session.ID, "assistant", "do not return message content", complete); err != nil {
		t.Fatal(err)
	}

	ownerCookie := loginCookie(t, s, map[string]string{"username": "admin", "password": "secret12345"})
	otherCookie := loginCookie(t, s, map[string]string{"username": "another-user", "password": "another12345"})
	path := "/api/sessions/" + session.ID + "/stats"
	recorder := httptest.NewRecorder()
	s.httpSrv.Handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("unsigned status = %d", recorder.Code)
	}
	authRequestWithCookie(t, s, http.MethodGet, path, otherCookie, http.StatusNotFound)
	authRequestWithCookie(t, s, http.MethodGet, path+"?cursor=invalid", ownerCookie, http.StatusBadRequest)
	authRequestWithCookie(t, s, http.MethodGet, path+"?limit=201", ownerCookie, http.StatusBadRequest)
	all := authRequestWithCookie(t, s, http.MethodGet, path, ownerCookie, http.StatusOK)
	decode := func(body map[string]any) chatUsagePage {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		var page chatUsagePage
		if err := json.Unmarshal(data, &page); err != nil {
			t.Fatal(err)
		}
		return page
	}
	allPage := decode(all)
	if len(allPage.Turns) != 3 || allPage.Summary.TurnCount != 3 || allPage.Summary.UnknownTurnCount != 1 || allPage.Summary.PartialTurnCount != 1 ||
		allPage.Summary.KnownTokens.Total == nil || *allPage.Summary.KnownTokens.Total != 110 {
		t.Fatalf("all usage: %+v", allPage)
	}
	var paged []string
	cursor := ""
	for range allPage.Turns {
		page := decode(authRequestWithCookie(t, s, http.MethodGet, path+"?limit=1&cursor="+url.QueryEscape(cursor), ownerCookie, http.StatusOK))
		if len(page.Turns) != 1 || page.Summary.TurnCount != 1 {
			t.Fatalf("page: %+v", page)
		}
		paged = append(paged, page.Turns[0].RunID)
		cursor = page.NextCursor
		if len(paged) == 1 {
			otherPath := "/api/sessions/" + secondSession.ID + "/stats?cursor=" + url.QueryEscape(cursor)
			authRequestWithCookie(t, s, http.MethodGet, otherPath, ownerCookie, http.StatusBadRequest)
		}
	}
	if cursor != "" {
		t.Fatalf("last cursor = %q; want empty", cursor)
	}
	for i, turn := range allPage.Turns {
		if paged[i] != turn.RunID {
			t.Fatalf("pagination result: %v; expected %v", paged, allPage.Turns)
		}
	}
}

func TestChatUsageKeepsCanceledTurnDataAndRejectsStaleError(t *testing.T) {
	s, st, userID, agentID := newOrchestrationTestServer(t)
	ctx := context.Background()
	session, err := st.CreateSession(ctx, userID, agentID, "Native chat")
	if err != nil {
		t.Fatal(err)
	}
	run, err := st.CreateRun(ctx, session.ID, "cancelled-with-usage")
	if err != nil {
		t.Fatal(err)
	}
	event := protocol.ErrorPayload{
		Code: "CANCELED", RunID: run.ID, PromptID: run.PromptID, Message: "cancelled",
		Usage: json.RawMessage(`{"source":"codex-app-server-turn","inputTokens":100,"cachedInputTokens":80,"cacheWriteInputTokens":0,"outputTokens":10,"reasoningOutputTokens":2}`),
	}
	s.handleBridgeError(ctx, protocol.MustEnvelope(protocol.TypeError, "different-session", event))
	before, err := st.RunByID(ctx, run.ID)
	if err != nil || before.Status != store.RunRunning {
		t.Fatalf("unrelated session changed actual run: %+v, %v", before, err)
	}
	s.handleBridgeError(ctx, protocol.MustEnvelope(protocol.TypeError, session.ID, event))
	s.handleBridgeError(ctx, protocol.MustEnvelope(protocol.TypeError, session.ID, protocol.ErrorPayload{RunID: run.ID, Message: "late error"}))
	after, err := st.RunByID(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	usage := projectChatUsage(after)
	if after.Status != store.RunCanceled || usage.UsageState != chatUsagePartial || usage.Tokens.Total == nil || *usage.Tokens.Total != 110 {
		t.Fatalf("canceled turn data changed: %+v, %+v", after, usage)
	}
}
