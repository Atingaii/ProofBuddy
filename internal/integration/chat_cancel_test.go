package integration_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/bridge"
	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/hub"
	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestFirstCanceledCodexTurnResumesAfterBridgeRestart(t *testing.T) {
	for _, runner := range []string{"codex-exec", "codex-app-server"} {
		t.Run(runner, func(t *testing.T) { testFirstCanceledCodexTurnResumes(t, runner) })
	}
}

func testFirstCanceledCodexTurnResumes(t *testing.T, runner string) {
	ctx := t.Context()
	tmp := t.TempDir()
	t.Setenv("HOME", t.TempDir())
	cfg := config.Default()
	cfg.Hub.DBPath = filepath.Join(tmp, "hub.db")
	cfg.Hub.BrowserCloseSession = false
	cfg.Auth.JWTSecret = "isolated-chat-cancel-restart-key"
	cfg.Auth.AccessTokenTTL.Duration = time.Hour
	cfg.Bridge.Token = store.NewToken("enr")
	cfg.Bridge.Name = "chat-cancel-probe"
	cfg.Bridge.MachineIDFile = filepath.Join(tmp, "machine_id")
	cfg.Bridge.CWD = tmp
	cfg.Bridge.Runner = runner
	cfg.Bridge.CodexPath = filepath.Join(tmp, "fixture-codex")
	fixture := `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf 'codex-cli 0.172.0\n'
  exit 0
fi
prompt=$(cat)
if [ "$prompt" = "first" ]; then
  printf '%s\n' '{"type":"thread.started","thread_id":"original-thread"}'
  printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"draft before cancellation"}}'
  exec /bin/sleep 20
fi
subcommand=$2
while [ "$#" -gt 2 ]; do shift; done
if [ "$subcommand" = "resume" ] && [ "$1" = "original-thread" ] && [ "$2" = "-" ]; then
  printf '%s\n' '{"type":"thread.started","thread_id":"original-thread"}'
  printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"resumed original thread"}}'
else
  printf '%s\n' '{"type":"thread.started","thread_id":"fresh-thread"}'
  printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"started a new thread"}}'
fi
`
	if runner == "codex-app-server" {
		fixture = canceledChatAppServerFixture
	}
	if err := os.WriteFile(cfg.Bridge.CodexPath, []byte(fixture), 0o700); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(cfg.Hub.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	admin, err := st.UpsertUser(ctx, "admin", "secret")
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	createAdminEnrollToken(t, ctx, st, cfg.Bridge.Token, &expires)
	srv := httptest.NewServer(hub.NewServer(&cfg, st, hub.BuildInfo{Version: "test"}))
	defer srv.Close()
	cfg.Bridge.HubURL = srv.URL
	startBridge := func() func() {
		t.Helper()
		bridgeCtx, cancel := context.WithCancel(ctx)
		done := make(chan error, 1)
		go func() { done <- bridge.NewClient(&cfg, "test").Run(bridgeCtx) }()
		stopped := false
		stop := func() {
			if stopped {
				return
			}
			stopped = true
			cancel()
			select {
			case err := <-done:
				if err != nil && !errors.Is(err, context.Canceled) {
					t.Errorf("Bridge failed: %v", err)
				}
			case <-time.After(2 * time.Second):
				t.Error("Bridge did not stop")
			}
		}
		return stop
	}
	stop := startBridge()
	defer stop()
	client := httpClient(t)
	postJSON(t, client, srv.URL+"/api/login", map[string]string{"username": "admin", "password": "secret"}, http.StatusOK)
	waitAgents(t, client, srv.URL)
	sid := createSession(t, client, srv.URL, "cancel-restart")
	ws := dialBrowserWS(t, client, srv.URL, sid)
	defer ws.Close()
	sendPrompt := func(content, promptID string) {
		t.Helper()
		if err := ws.WriteJSON(protocol.MustEnvelope(protocol.TypePrompt, sid, protocol.PromptPayload{Content: content, PromptID: promptID})); err != nil {
			t.Fatal(err)
		}
	}
	sendPrompt("first", "prompt-one")
	draft, err := protocol.Decode[protocol.SessionUpdatePayload](waitBrowserEnvelope(t, ws, protocol.TypeSessionUpdate, sid))
	if err != nil || (draft.Content != "draft before cancellation" && draft.Delta != "draft before cancellation") {
		t.Fatalf("draft %#v %v", draft, err)
	}
	if err := ws.WriteJSON(protocol.MustEnvelope(protocol.TypeCancel, sid, nil)); err != nil {
		t.Fatal(err)
	}
	canceled, err := protocol.Decode[protocol.ErrorPayload](waitBrowserEnvelope(t, ws, protocol.TypeError, sid))
	if err != nil || canceled.Code != "CANCELED" || canceled.PromptID != "prompt-one" {
		t.Fatalf("cancellation %#v %v", canceled, err)
	}
	first, err := st.RunByID(ctx, canceled.RunID)
	if err != nil || first.Status != store.RunCanceled {
		t.Fatalf("run %s %v", first.Status, err)
	}
	saved, err := st.SessionByID(ctx, sid, admin.ID)
	if err != nil || saved.RemoteThreadID != "original-thread" {
		t.Fatalf("canceled thread was not persisted: %q %v", saved.RemoteThreadID, err)
	}
	messages, err := st.ListMessages(ctx, sid, 10)
	if err != nil || len(messages) != 1 || messages[0].Role != "user" || messages[0].Content != "first" {
		t.Fatalf("canceled draft entered the transcript: %#v, %v", messages, err)
	}
	ws.Close()
	stop()
	restop := startBridge()
	defer restop()
	waitAgents(t, client, srv.URL)
	ws = dialBrowserWS(t, client, srv.URL, sid)
	defer ws.Close()
	sendPrompt("second", "prompt-two")
	completed, err := protocol.Decode[protocol.PromptCompletePayload](waitBrowserEnvelope(t, ws, protocol.TypePromptComplete, sid))
	if err != nil || completed.PromptID != "prompt-two" || completed.RemoteThreadID != "original-thread" || completed.Content != "resumed original thread" {
		t.Fatalf("expected the original Codex thread to resume: %#v %v", completed, err)
	}
}

const canceledChatAppServerFixture = `#!/usr/bin/env python3
import json
import sys

if sys.argv[1] == "--version":
    print("codex-cli 0.172.0")
    sys.exit(0)

def emit(message):
    print(json.dumps(message), flush=True)

resumed = False
for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    if method == "initialize" or method == "thread/unsubscribe":
        emit({"id": request["id"], "result": {}})
    elif method == "thread/start":
        emit({"id": request["id"], "result": {"thread": {"id": "original-thread"}}})
    elif method == "thread/resume":
        resumed = request["params"]["threadId"] == "original-thread"
        emit({"id": request["id"], "result": {"thread": {"id": request["params"]["threadId"]}}})
    elif method == "turn/start":
        params = request["params"]
        first = params["input"][0]["text"] == "first"
        emit({"id": request["id"], "result": {"turn": {"id": "turn", "status": "inProgress"}}})
        text = "draft before cancellation" if first else ("resumed original thread" if resumed else "started a new thread")
        emit({"method": "item/agentMessage/delta", "params": {"threadId": params["threadId"], "turnId": "turn", "delta": text}})
        if not first:
            emit({"method": "turn/completed", "params": {"threadId": params["threadId"], "turn": {"id": "turn", "status": "completed"}}})
`
