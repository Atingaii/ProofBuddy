package hub

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestEmptyPromptCompleteFailsRun(t *testing.T) {
	t.Parallel()

	s, st := newAuthTestServer(t)
	ctx := context.Background()
	user, err := st.UserByUsername(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, user.ID, "bridge", "machine-empty", "host", "inst", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := st.CreateSession(ctx, user.ID, agent.ID, "Empty reply")
	if err != nil {
		t.Fatal(err)
	}
	run, err := st.CreateRun(ctx, session.ID, "prompt-empty")
	if err != nil {
		t.Fatal(err)
	}

	s.handleBridgeEnvelope(ctx, agent.ID, protocol.MustEnvelope(protocol.TypePromptComplete, session.ID, protocol.PromptCompletePayload{
		RunID: run.ID, PromptID: run.PromptID,
	}))

	got, err := st.RunByID(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != store.RunFailed || got.Error != "runner completed without an assistant response" {
		t.Fatalf("run = %#v", got)
	}
	messages, err := st.ListMessages(ctx, session.ID, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 0 {
		t.Fatalf("empty completion persisted messages: %#v", messages)
	}
}

func TestChatCompletionCommitsOnceInTheOwningSession(t *testing.T) {
	t.Parallel()
	s, st := newAuthTestServer(t)
	ctx := context.Background()
	user, err := st.UserByUsername(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, user.ID, "bridge", "machine-session-complete", "host", "inst", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := st.CreateSession(ctx, user.ID, agent.ID, "Complete once")
	if err != nil {
		t.Fatal(err)
	}
	run, err := st.CreateRun(ctx, session.ID, "prompt-complete-once")
	if err != nil {
		t.Fatal(err)
	}
	otherSession, err := st.CreateSession(ctx, user.ID, agent.ID, "Other session")
	if err != nil {
		t.Fatal(err)
	}
	if completed, err := st.CompleteActiveChatRun(ctx, otherSession.ID, run.ID, store.ChatRunCompletion{Content: "reply"}); err != nil || completed {
		t.Fatalf("unmatched session completion = %t, %v", completed, err)
	}
	frame := protocol.MustEnvelope(protocol.TypePromptComplete, session.ID, protocol.PromptCompletePayload{
		RunID: run.ID, PromptID: run.PromptID, Content: "reply", RemoteThreadID: "native-thread",
	})
	s.handleBridgeEnvelope(ctx, agent.ID, frame)
	s.handleBridgeEnvelope(ctx, agent.ID, frame)
	messages, err := st.ListMessages(ctx, session.ID, 10)
	if err != nil || len(messages) != 1 || messages[0].Content != "reply" {
		t.Fatalf("completion messages = %#v, %v", messages, err)
	}
	finished, err := st.RunByID(ctx, run.ID)
	if err != nil || finished.Status != store.RunSucceeded {
		t.Fatalf("completion run = %#v, %v", finished, err)
	}
	current, err := st.SessionByID(ctx, session.ID, user.ID)
	if err != nil || current.RemoteThreadID != "native-thread" {
		t.Fatalf("completion thread = %q, %v", current.RemoteThreadID, err)
	}
}

func TestBridgeCannotWriteForeignOrDeletedSession(t *testing.T) {
	t.Parallel()

	s, st := newAuthTestServer(t)
	ctx := context.Background()
	user, err := st.UserByUsername(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	owner, err := st.UpsertAgentForUser(ctx, user.ID, "owner", "machine-owner", "host", "inst", nil)
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := st.UpsertAgentForUser(ctx, user.ID, "foreign", "machine-foreign", "host", "inst", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := st.CreateSession(ctx, user.ID, owner.ID, "Owned")
	if err != nil {
		t.Fatal(err)
	}
	run, err := st.CreateRun(ctx, session.ID, "owned-output")
	if err != nil {
		t.Fatal(err)
	}
	s.startAssistantBuffer(owner.ID, session.ID, run)

	s.handleBridgeEnvelope(ctx, foreign.ID, protocol.MustEnvelope(protocol.TypeSessionUpdate, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: "foreign"}))
	if buffered := s.currentAssistantBuffer(session.ID, run.ID); buffered != "" {
		t.Fatalf("foreign bridge populated assistant buffer: %q", buffered)
	}
	s.handleBridgeEnvelope(ctx, owner.ID, protocol.MustEnvelope(protocol.TypeSessionUpdate, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: "owned"}))
	if buffered, _ := s.consumeAssistantBuffer(session.ID, run.ID); buffered != "owned" {
		t.Fatalf("owner output was not buffered: %q", buffered)
	}
	if err := st.DeleteSession(ctx, session.ID, user.ID); err != nil {
		t.Fatal(err)
	}
	s.forgetSessionOwner(session.ID)
	s.handleBridgeEnvelope(ctx, owner.ID, protocol.MustEnvelope(protocol.TypeSessionUpdate, session.ID, protocol.SessionUpdatePayload{RunID: run.ID, Delta: "late"}))
	if buffered := s.currentAssistantBuffer(session.ID, run.ID); buffered != "" {
		t.Fatalf("deleted session accepted late output: %q", buffered)
	}
}

func TestChatSettlesOnlyTheMatchingOutputBuffer(t *testing.T) {
	s, st := newAuthTestServer(t)
	s.cfg.Hub.MaxAssistantMessageBytes = 22
	session, first := newAssistantBufferRun(t, st, "buffer-lifecycle")
	s.startAssistantBuffer(session.AgentID, session.ID, first)
	ctx := t.Context()
	emit := func(kind string, payload any) {
		s.handleBridgeEnvelope(ctx, session.AgentID, protocol.MustEnvelope(kind, session.ID, payload))
	}
	emit(protocol.TypeSessionUpdate, protocol.SessionUpdatePayload{RunID: first.ID, Delta: "draft"})
	emit(protocol.TypeError, protocol.ErrorPayload{RunID: first.ID, Code: "CANCELED"})
	if row, err := st.RunByID(ctx, first.ID); err != nil || row.Status != store.RunCanceled || s.bufferBytes != 0 {
		t.Fatalf("Bridge cancellation left run or buffer active: %+v, %d bytes, %v", row, s.bufferBytes, err)
	}

	second, err := st.CreateRun(ctx, session.ID, "next-output")
	if err != nil {
		t.Fatal(err)
	}
	s.startAssistantBuffer(session.AgentID, session.ID, second)
	conn := NewBrowserConn(session.ID, nil, 16)
	s.pool.AddBrowser(session.ID, conn)
	defer s.pool.RemoveBrowser(session.ID, conn)
	emit(protocol.TypeSessionUpdate, protocol.SessionUpdatePayload{RunID: first.ID, Delta: "late draft"})
	emit(protocol.TypeSessionUpdate, protocol.SessionUpdatePayload{Delta: "output with no turn"})
	emit(protocol.TypeSessionUpdate, protocol.SessionUpdatePayload{RunID: second.ID, Delta: "second draft"})
	emit(protocol.TypeSessionUpdate, protocol.SessionUpdatePayload{PromptID: first.PromptID, Delta: "late prompt output"})
	emit(protocol.TypeSessionUpdate, protocol.SessionUpdatePayload{RunID: second.ID, PromptID: first.PromptID, Delta: "inconsistent turn"})
	emit(protocol.TypeError, protocol.ErrorPayload{RunID: first.ID, Code: "CANCELED"})
	if got := s.currentAssistantBuffer(session.ID, second.ID); got != "second draft" {
		t.Fatalf("late events changed the active output: %q", got)
	}
	if len(conn.send) != 1 {
		t.Fatalf("browser received %d frames for one current update", len(conn.send))
	}
	update, err := protocol.Decode[protocol.SessionUpdatePayload](<-conn.send)
	if err != nil || update.RunID != second.ID || update.Delta != "second draft" {
		t.Fatalf("browser received the wrong update: %+v, %v", update, err)
	}
	s.handleBrowserEnvelope(httptest.NewRequest(http.MethodGet, "/ws/chat", nil), session.UserID, session, conn,
		protocol.MustEnvelope(protocol.TypeCancel, session.ID, nil))
	if row, err := st.RunByID(ctx, second.ID); err != nil || row.Status != store.RunCanceled || s.bufferBytes != 0 {
		t.Fatalf("offline cancellation left run or buffer active: %+v, %d bytes, %v", row, s.bufferBytes, err)
	}

	third, err := st.CreateRun(ctx, session.ID, "bounded-output")
	if err != nil {
		t.Fatal(err)
	}
	s.startAssistantBuffer(session.AgentID, session.ID, third)
	const fullPrefix = "0123456789012345678901"
	emit(protocol.TypeSessionUpdate, protocol.SessionUpdatePayload{RunID: third.ID, Delta: fullPrefix + " clipped"})
	emit(protocol.TypePromptComplete, protocol.PromptCompletePayload{RunID: third.ID})
	messages, err := st.ListMessages(ctx, session.ID, 10)
	if err != nil || len(messages) != 1 || messages[0].Content != fullPrefix+assistantTruncationNotice || s.bufferBytes != 0 {
		t.Fatalf("unexpected stored completion: %+v, %d bytes, %v", messages, s.bufferBytes, err)
	}
	var completed protocol.Envelope
	for range len(conn.send) {
		completed = <-conn.send
	}
	completion, err := protocol.Decode[protocol.PromptCompletePayload](completed)
	if err != nil || completion.Content != messages[0].Content || !completion.ContentTruncated {
		t.Fatalf("live completion differs from the stored transcript: %+v (%v)", completion, err)
	}
	bridgeRun, err := st.CreateRun(ctx, session.ID, "bridge-limited")
	if err != nil {
		t.Fatal(err)
	}
	emit(protocol.TypePromptComplete, protocol.PromptCompletePayload{RunID: bridgeRun.ID, Content: "原文", ContentTruncated: true})
	if len(conn.send) != 1 {
		t.Fatal("Bridge-limited completion was not sent to the browser")
	}
	bridgeCompletion, err := protocol.Decode[protocol.PromptCompletePayload](<-conn.send)
	if err != nil || bridgeCompletion.Content != "原文"+assistantTruncationNotice || !bridgeCompletion.ContentTruncated {
		t.Fatalf("Bridge truncation notice was lost: %+v (%v)", bridgeCompletion, err)
	}
}

func TestChatCancellationBindsOnlyTheMatchingActiveCodexPrompt(t *testing.T) {
	s, st := newAuthTestServer(t)
	session, first := newAssistantBufferRun(t, st, "native-cancel-receipt")
	ctx := t.Context()
	receipt := protocol.ErrorPayload{
		Code: "CANCELED", RunID: first.ID, PromptID: first.PromptID,
		CanceledCodexThreadID: "first-thread",
	}
	receive := func(agentID string, receipt protocol.ErrorPayload) {
		t.Helper()
		s.handleBridgeEnvelope(ctx, agentID, protocol.MustEnvelope(protocol.TypeError, session.ID, receipt))
	}
	expect := func(runID, status, threadID string) {
		t.Helper()
		gotRun, err := st.RunByID(ctx, runID)
		if err != nil || gotRun.Status != status {
			t.Fatalf("run status = %q, want %q (%v)", gotRun.Status, status, err)
		}
		gotSession, err := st.SessionByID(ctx, session.ID, session.UserID)
		if err != nil || gotSession.RemoteThreadID != threadID {
			t.Fatalf("thread = %q, want %q (%v)", gotSession.RemoteThreadID, threadID, err)
		}
	}

	receive("other-bridge", receipt)
	expect(first.ID, first.Status, "")
	mismatched := receipt
	mismatched.PromptID = "other-prompt"
	receive(session.AgentID, mismatched)
	expect(first.ID, first.Status, "")
	mismatched.PromptID = ""
	receive(session.AgentID, mismatched)
	expect(first.ID, first.Status, "")
	receive(session.AgentID, receipt)
	expect(first.ID, store.RunCanceled, "first-thread")

	second, err := st.CreateRun(ctx, session.ID, "next-prompt")
	if err != nil {
		t.Fatal(err)
	}
	receipt.CanceledCodexThreadID = "different-thread"
	receive(session.AgentID, receipt)
	expect(first.ID, store.RunCanceled, "first-thread")
	expect(second.ID, second.Status, "first-thread")
	receipt.RunID, receipt.PromptID = second.ID, second.PromptID
	receive(session.AgentID, receipt)
	expect(second.ID, store.RunCanceled, "first-thread")
}

func TestChatCancellationWithoutValidNativeObservation(t *testing.T) {
	for _, tc := range []struct {
		name, runtime, threadID string
	}{
		{name: "legacy receipt"},
		{name: "invalid ID", threadID: "../invalid-thread"},
		{name: "ACP session", runtime: protocol.ChatRuntimeAntigravity, threadID: "codex-thread"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, st := newAuthTestServer(t)
			existing, _ := newAssistantBufferRun(t, st, "cancel-without-binding")
			ctx := t.Context()
			session, err := st.CreateSessionWithRuntime(ctx, existing.UserID, existing.AgentID, "Secondary session", tc.runtime)
			if err != nil {
				t.Fatal(err)
			}
			run, err := st.CreateRun(ctx, session.ID, "cancel-prompt")
			if err != nil {
				t.Fatal(err)
			}
			frame := protocol.MustEnvelope(protocol.TypeError, session.ID, protocol.ErrorPayload{
				Code: "CANCELED", RunID: run.ID, PromptID: run.PromptID, CanceledCodexThreadID: tc.threadID,
			})
			s.handleBridgeEnvelope(ctx, session.AgentID, frame)
			gotRun, err := st.RunByID(ctx, run.ID)
			if err != nil || gotRun.Status != store.RunCanceled {
				t.Fatalf("cancellation did not settle: %+v, %v", gotRun, err)
			}
			gotSession, err := st.SessionByID(ctx, session.ID, session.UserID)
			if err != nil || gotSession.RemoteThreadID != "" {
				t.Fatalf("cancellation bound an unverified thread: %q, %v", gotSession.RemoteThreadID, err)
			}
		})
	}
}

func TestDeleteSessionCascadesAndClosesBridgeSession(t *testing.T) {
	t.Parallel()

	s, st := newAuthTestServer(t)
	ctx := context.Background()
	user, err := st.UserByUsername(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.UpsertAgentForUser(ctx, user.ID, "bridge", "machine-delete-session", "host", "inst", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := st.CreateSession(ctx, user.ID, agent.ID, "Delete me")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddMessage(ctx, session.ID, "user", "hello", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateRun(ctx, session.ID, "prompt-delete"); err != nil {
		t.Fatal(err)
	}
	conn := &BridgeConn{agentID: agent.ID, wsSender: wsSender{send: make(chan protocol.Envelope, 2), done: make(chan struct{})}}
	s.pool.RegisterAgent(conn)

	authedJSON(t, s, user.ID, http.MethodDelete, "/api/sessions/"+session.ID, nil, http.StatusOK)

	select {
	case env := <-conn.send:
		if env.Type != protocol.TypeCloseSession || env.Sid != session.ID {
			t.Fatalf("close envelope = %#v", env)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for close_session")
	}
	if _, err := st.SessionByID(ctx, session.ID, user.ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("deleted session lookup = %v", err)
	}
	if messages, err := st.ListMessages(ctx, session.ID, 10); err != nil || len(messages) != 0 {
		t.Fatalf("messages after deletion = %#v, %v", messages, err)
	}
	if runs, err := st.ListRuns(ctx, session.ID, 10); err != nil || len(runs) != 0 {
		t.Fatalf("runs after deletion = %#v, %v", runs, err)
	}
}
