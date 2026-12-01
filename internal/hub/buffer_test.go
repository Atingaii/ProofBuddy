package hub

import (
	"context"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
	"github.com/tencent/codex-bridge/internal/web"
)

func TestAssistantBufferDeltaAndContentSemantics(t *testing.T) {
	s, st := newAuthTestServer(t)
	session, run := newAssistantBufferRun(t, st, "buffer-semantics")
	appendOutput := func(delta, content string) {
		s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: delta, Content: content})
	}

	s.startAssistantBuffer(session.AgentID, session.ID, run)
	appendOutput("hel", "")
	appendOutput("lo", "")
	if got, _ := s.consumeAssistantBuffer(session.ID, run.ID); got != "hello" {
		t.Fatalf("delta buffer = %q", got)
	}

	s.startAssistantBuffer(session.AgentID, session.ID, run)
	appendOutput("draft", "")
	appendOutput("", "final")
	if got, _ := s.consumeAssistantBuffer(session.ID, run.ID); got != "final" {
		t.Fatalf("content should replace delta buffer, got %q", got)
	}

	s.startAssistantBuffer(session.AgentID, session.ID, run)
	appendOutput("", "first")
	appendOutput("", "second")
	if got, _ := s.consumeAssistantBuffer(session.ID, run.ID); got != "second" {
		t.Fatalf("latest content should win, got %q", got)
	}
}

func TestAssistantBufferClipsOutputAndFreesSettledBridgeCapacity(t *testing.T) {
	s, st := newAuthTestServer(t)
	s.cfg.Hub.MaxAssistantMessageBytes = 5
	first, firstRun := newAssistantBufferRun(t, st, "buffer-first")
	second, secondRun := newAssistantBufferRun(t, st, "buffer-second")
	s.startAssistantBuffer(first.AgentID, first.ID, firstRun)
	s.startAssistantBuffer(second.AgentID, second.ID, secondRun)
	s.acceptAssistantUpdate(t.Context(), first.AgentID, first.ID, protocol.SessionUpdatePayload{PromptID: firstRun.PromptID, Delta: "hello"})
	s.acceptAssistantUpdate(t.Context(), first.AgentID, first.ID, protocol.SessionUpdatePayload{PromptID: firstRun.PromptID, Delta: " world"})
	if got, clipped := s.consumeAssistantBuffer(first.ID, firstRun.ID); got != "hello" || !clipped {
		t.Fatalf("bounded assistant buffer = %q, truncated = %t", got, clipped)
	}
	s.startAssistantBuffer(first.AgentID, first.ID, firstRun)
	s.acceptAssistantUpdate(t.Context(), first.AgentID, first.ID, protocol.SessionUpdatePayload{RunID: firstRun.ID, Content: "abc"})
	s.acceptAssistantUpdate(t.Context(), second.AgentID, second.ID, protocol.SessionUpdatePayload{RunID: secondRun.ID, Content: "xy"})
	s.clearAssistantBuffersForAgent(first.AgentID)
	if s.currentAssistantBuffer(first.ID, firstRun.ID) != "" || s.currentAssistantBuffer(second.ID, secondRun.ID) != "xy" || s.bufferBytes != 2 {
		t.Fatal("settling the Bridge did not release only its buffer capacity")
	}
}

func TestAssistantBufferRetainsContiguousUTF8Prefix(t *testing.T) {
	s, st := newAuthTestServer(t)
	session, run := newAssistantBufferRun(t, st, "buffer-prefix")
	s.startAssistantBuffer(session.AgentID, session.ID, run)
	s.bufferBytes = maxAssistantBufferBytes - 2
	s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: "A中"})
	s.bufferBytes = 1 // Another run released the remaining capacity.
	s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: "later"})
	if got, clipped := s.consumeAssistantBuffer(session.ID, run.ID); got != "A" || !clipped {
		t.Fatalf("expected the original contiguous prefix, got %q (clipped = %t)", got, clipped)
	}

	s.startAssistantBuffer(session.AgentID, session.ID, run)
	s.bufferBytes = maxAssistantBufferBytes
	s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: "first"})
	s.bufferBytes = 0
	s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: "later"})
	if got, clipped := s.consumeAssistantBuffer(session.ID, run.ID); got != "" || !clipped {
		t.Fatalf("a missing first chunk was replaced with a suffix: %q (clipped = %t)", got, clipped)
	}
}

func TestAssistantBufferReopensSlotForStreamingOnlyCompletion(t *testing.T) {
	s, st := newAuthTestServer(t)
	session, run := newAssistantBufferRun(t, st, "buffer-slot-compat")
	for i := range maxAssistantBufferedSessions {
		s.startAssistantBuffer(session.AgentID, fmt.Sprintf("occupied-%d", i), store.Run{ID: "existing"})
	}
	s.startAssistantBuffer(session.AgentID, session.ID, run)
	if !s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: "early output"}) {
		t.Fatal("a full buffer removed live chat output")
	}
	s.clearAssistantBuffer("occupied-0", "existing")
	s.handleBridgeEnvelope(t.Context(), session.AgentID, protocol.MustEnvelope(protocol.TypeSessionUpdate, session.ID,
		protocol.SessionUpdatePayload{RunID: run.ID, Delta: "retained output"}))
	s.handleBridgeEnvelope(t.Context(), session.AgentID, protocol.MustEnvelope(protocol.TypePromptComplete, session.ID,
		protocol.PromptCompletePayload{RunID: run.ID}))
	messages, err := st.ListMessages(t.Context(), session.ID, 10)
	if err != nil || len(messages) != 1 || messages[0].Content != "retained output"+assistantTruncationNotice {
		t.Fatalf("streaming-only completion lost the remaining transcript: %+v (%v)", messages, err)
	}
}

func TestAssistantBufferDrainsAfterInterruptedRunIsClosed(t *testing.T) {
	s, st := newAuthTestServer(t)
	session, run := newAssistantBufferRun(t, st, "buffer-interrupted")
	update := protocol.SessionUpdatePayload{RunID: run.ID, Delta: "partial reply"}
	s.startAssistantBuffer(session.AgentID, session.ID, run)
	s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, update)

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := s.settleOfflineBridge(ctx, session.AgentID, "bridge interrupted"); err == nil {
		t.Fatal("settlement succeeded with a canceled database context")
	}
	if got := s.currentAssistantBuffer(session.ID, run.ID); got != update.Delta {
		t.Fatalf("settlement discarded a still-active run's buffer: %q", got)
	}
	if err := s.settleOfflineBridge(t.Context(), session.AgentID, "bridge interrupted"); err != nil {
		t.Fatal(err)
	}
	if closed, err := st.RunByID(t.Context(), run.ID); err != nil || closed.Status != store.RunFailed {
		t.Fatalf("interrupted run status = %q (%v)", closed.Status, err)
	}
	if s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, update) || len(s.buffers) != 0 || s.bufferBytes != 0 {
		t.Fatal("a late update kept the closed run's buffer alive")
	}
}

func TestAssistantBufferEvictsClosedTurnOnToolUpdate(t *testing.T) {
	s, st := newAuthTestServer(t)
	session, closed := newAssistantBufferRun(t, st, "buffer-tool-update")
	s.startAssistantBuffer(session.AgentID, session.ID, closed)
	s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, protocol.SessionUpdatePayload{RunID: closed.ID, Delta: "old reply"})
	if ended, err := st.FailActiveChatRun(t.Context(), session.ID, closed.ID, store.RunFailed, "bridge interrupted", ""); err != nil || !ended {
		t.Fatalf("close old run = %t (%v)", ended, err)
	}
	active, err := st.CreateRun(t.Context(), session.ID, "next-prompt")
	if err != nil {
		t.Fatal(err)
	}
	update := protocol.SessionUpdatePayload{RunID: active.ID, Tool: &protocol.ToolEvent{ID: "tool-1"}}
	if !s.acceptAssistantUpdate(t.Context(), session.AgentID, session.ID, update) || len(s.buffers) != 0 || s.bufferBytes != 0 {
		t.Fatal("an active turn's tool update should release the obsolete slot without allocating a new one")
	}
}

func newAssistantBufferRun(t *testing.T, st *store.Store, key string) (store.Session, store.Run) {
	t.Helper()
	ctx := context.Background()
	user, err := st.UserByUsername(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, user.ID, "bridge", key, "host", "inst", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := st.CreateSession(ctx, user.ID, agent.ID, key)
	if err != nil {
		t.Fatal(err)
	}
	run, err := st.CreateRun(ctx, session.ID, key)
	if err != nil {
		t.Fatal(err)
	}
	return session, run
}

func TestCheckOriginExactHost(t *testing.T) {
	cfg := config.Default()
	cfg.Hub.AllowedOrigins = []string{"https://sparkapi.tech"}
	s := &Server{cfg: &cfg}

	allowed := httptest.NewRequest(http.MethodGet, "https://sparkapi.tech/ws/chat", nil)
	allowed.Host = "sparkapi.tech"
	allowed.Header.Set("Origin", "https://sparkapi.tech")
	if !s.checkOrigin(allowed) {
		t.Fatal("same host origin should be allowed")
	}

	spoofed := httptest.NewRequest(http.MethodGet, "https://sparkapi.tech/ws/chat", nil)
	spoofed.Host = "sparkapi.tech"
	spoofed.Header.Set("Origin", "https://evil.example/?next=://sparkapi.tech")
	if s.checkOrigin(spoofed) {
		t.Fatal("origin containing host as substring should not be allowed")
	}
}

func TestSecurityHeaders(t *testing.T) {
	h := securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/", nil))
	for _, key := range []string{"Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy"} {
		if rr.Header().Get(key) == "" {
			t.Fatalf("missing security header %s", key)
		}
	}
	csp := rr.Header().Get("Content-Security-Policy")
	for _, source := range []string{"blob:", "script-src 'self' https://challenges.cloudflare.com", "connect-src 'self' ws: wss: https://challenges.cloudflare.com", "frame-src https://challenges.cloudflare.com"} {
		if !strings.Contains(csp, source) {
			t.Fatalf("CSP should allow %q, got %q", source, csp)
		}
	}
}

func TestStaticHandlerSPAFallbackRoutes(t *testing.T) {
	s := &Server{}

	for _, path := range []string{"/conversation-snapshot", "/share/shr_example", "/blog/orchestration-design", "/blog/orchestration-design/"} {
		rr := httptest.NewRecorder()
		s.staticHandler().ServeHTTP(rr, httptest.NewRequest(http.MethodGet, path, nil))

		if rr.Code != http.StatusOK {
			t.Fatalf("%s route status = %d", path, rr.Code)
		}
		body := rr.Body.String()
		for _, needle := range []string{"ProofBuddy", `<div id="root"></div>`, `type="module"`} {
			if !strings.Contains(body, needle) {
				t.Fatalf("%s route did not return SPA index, missing %q", path, needle)
			}
		}
	}
}

func TestStaticHandlerArticleAssetsStayFiles(t *testing.T) {
	s := &Server{}
	rr := httptest.NewRecorder()
	s.staticHandler().ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/blog/orchestration-design/01-closed-cycle.svg", nil))
	if rr.Code != http.StatusOK || !strings.Contains(rr.Header().Get("Content-Type"), "image/svg+xml") || !strings.Contains(rr.Body.String(), "<svg") {
		t.Fatal("article SVG must remain a real static asset beside its SPA route")
	}
}

func TestStaticHandlerCacheHeaders(t *testing.T) {
	s := &Server{}
	jsAssets, err := fs.Glob(web.StaticFS, "static/assets/*.js")
	if err != nil {
		t.Fatal(err)
	}
	if len(jsAssets) == 0 {
		t.Fatal("missing embedded JS asset")
	}
	jsAssetPath := "/" + strings.TrimPrefix(jsAssets[0], "static/")

	for _, tc := range []struct {
		path        string
		contentType string
		cache       string
	}{
		{path: "/sw.js", contentType: "application/javascript", cache: "no-store"},
		{path: "/app-recovery.js", contentType: "application/javascript", cache: "no-store"},
		{path: jsAssetPath, cache: "public, max-age=31536000, immutable"},
		{path: "/", cache: "no-store"},
	} {
		rr := httptest.NewRecorder()
		s.staticHandler().ServeHTTP(rr, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if rr.Code != http.StatusOK {
			t.Fatalf("%s route status = %d", tc.path, rr.Code)
		}
		if got := rr.Header().Get("Cache-Control"); got != tc.cache {
			t.Fatalf("%s Cache-Control = %q, want %q", tc.path, got, tc.cache)
		}
		if tc.contentType != "" {
			if got := rr.Header().Get("Content-Type"); !strings.Contains(got, tc.contentType) {
				t.Fatalf("%s Content-Type = %q, want substring %q", tc.path, got, tc.contentType)
			}
		}
	}
}

func TestStaticHandlerRedirectsStaleHashedAssets(t *testing.T) {
	s := &Server{}
	root, err := fs.Sub(web.StaticFS, "static")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		path      string
		extension string
	}{
		{path: "/assets/index-stale.js", extension: ".js"},
		{path: "/assets/index-stale.css", extension: ".css"},
	} {
		rr := httptest.NewRecorder()
		s.staticHandler().ServeHTTP(rr, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if rr.Code != http.StatusTemporaryRedirect {
			t.Fatalf("%s status = %d, want 307", tc.path, rr.Code)
		}
		if location := rr.Header().Get("Location"); location != currentStaticAsset(root, tc.extension) {
			t.Fatalf("%s location = %q", tc.path, location)
		}
		if got := rr.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s Cache-Control = %q, want no-store", tc.path, got)
		}
	}
}

func TestValidatePromptAttachments(t *testing.T) {
	cfg := config.Default()
	cfg.Hub.MaxAttachmentBytes = 10
	s := &Server{cfg: &cfg}

	if err := s.validatePromptAttachments([]protocol.AttachmentPayload{{
		Name:     "image.png",
		MimeType: "image/png",
		Size:     10,
		Data:     "abcd",
	}}); err != nil {
		t.Fatal(err)
	}
	if err := s.validatePromptAttachments([]protocol.AttachmentPayload{{
		Name:     "file.txt",
		MimeType: "text/plain",
		Size:     4,
		Data:     "abcd",
	}}); err == nil {
		t.Fatal("text attachment should be rejected")
	}
	if err := s.validatePromptAttachments([]protocol.AttachmentPayload{{
		Name:     "big.png",
		MimeType: "image/png",
		Size:     11,
		Data:     "abcd",
	}}); err == nil {
		t.Fatal("oversized image should be rejected")
	}
}
