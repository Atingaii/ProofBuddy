package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

var (
	errSessionNotOpen = errors.New("session is not open")
	errSessionBusy    = errors.New("session already has an active prompt")
)

type SessionManager struct {
	cfg      *config.Config
	mu       sync.Mutex
	sessions map[string]*Session
}

type Session struct {
	sid            string
	runtime        string
	remoteThreadID string
	runner         Runner
	cancel         context.CancelFunc
	busy           bool
	out            chan<- protocol.Envelope
	runID          string
	promptID       string
	pending        []protocol.Envelope
	approvals      map[string]chan protocol.ApprovalResponsePayload
	cwd            string
	// nativeResumeID/nativeResumeCommand carry the ACP runner's local takeover
	// hints (target B). Empty for non-ACP runners.
	nativeResumeID      string
	nativeResumeCommand string
}

func NewSessionManager(cfg *config.Config) *SessionManager {
	return &SessionManager{
		cfg:      cfg,
		sessions: make(map[string]*Session),
	}
}

func (m *SessionManager) Open(sid, remoteThreadID, cwd string, out chan<- protocol.Envelope) error {
	return m.open(sid, remoteThreadID, cwd, "", out)
}

func (m *SessionManager) open(sid, remoteThreadID, cwd, runtime string, out chan<- protocol.Envelope) error {
	if sid == "" {
		return errors.New("sid is required")
	}
	if m.cfg.Bridge.StrictWorkspace {
		if _, _, err := strictWorkspaceDirectory(m.cfg.Bridge.CWD, cwd); err != nil {
			return err
		}
	}
	m.mu.Lock()
	if existing := m.sessions[sid]; existing != nil {
		if existing.runtime != runtime {
			m.mu.Unlock()
			return errors.New("chat runtime does not match the original session")
		}
		if remoteThreadID != "" {
			existing.remoteThreadID = remoteThreadID
		}
		if cwd != "" {
			existing.cwd = cwd
		}
		existing.out = out
		pending := append([]protocol.Envelope(nil), existing.pending...)
		existing.pending = nil
		opened := protocol.MustEnvelope(protocol.TypeSessionOpened, sid, protocol.SessionOpenedPayload{
			RemoteThreadID:      existing.remoteThreadID,
			Runner:              existing.runner.Name(),
			NativeResumeID:      existing.nativeResumeID,
			NativeResumeCommand: existing.nativeResumeCommand,
		})
		m.mu.Unlock()
		for _, env := range pending {
			send(out, env)
		}
		send(out, opened)
		return nil
	}
	if max := m.cfg.Bridge.MaxSessions; max > 0 && len(m.sessions) >= max {
		m.mu.Unlock()
		return fmt.Errorf("max sessions reached (%d)", max)
	}
	runner, err := m.runnerForChat(runtime)
	if err != nil {
		m.mu.Unlock()
		return err
	}
	s := &Session{sid: sid, runtime: runtime, remoteThreadID: remoteThreadID, runner: runner, out: out, cwd: cwd, approvals: make(map[string]chan protocol.ApprovalResponsePayload)}
	m.sessions[sid] = s
	m.mu.Unlock()
	send(out, protocol.MustEnvelope(protocol.TypeSessionOpened, sid, protocol.SessionOpenedPayload{
		RemoteThreadID: remoteThreadID,
		Runner:         runner.Name(),
	}))
	return nil
}

func (m *SessionManager) runnerForChat(runtime string) (Runner, error) {
	switch runtime {
	case "":
		return NewRunner(m.cfg)
	case protocol.ChatRuntimeAntigravity:
		command, err := antigravityChatCommand(m.cfg)
		if err != nil {
			return nil, err
		}
		runner := NewACPRunner(m.cfg)
		runner.antigravityPath = command
		return runner, nil
	case protocol.ChatRuntimeOpenCode:
		command, err := openCodeChatCommand(m.cfg)
		if err != nil {
			return nil, err
		}
		runner := NewACPRunner(m.cfg)
		runner.openCodePath = command
		return runner, nil
	default:
		return nil, fmt.Errorf("unsupported chat runtime %q", runtime)
	}
}

func (m *SessionManager) Prompt(parent context.Context, sid string, payload protocol.PromptPayload, out chan<- protocol.Envelope) {
	content := payload.Content
	runID := payload.RunID
	promptID := payload.PromptID
	s, remoteThreadID, ctx, cancel, err := m.beginPrompt(sid, runID, promptID, out)
	if err != nil {
		code := "NO_SESSION"
		if errors.Is(err, errSessionBusy) {
			code = "RUN_ACTIVE"
		}
		send(out, protocol.MustEnvelope(protocol.TypeError, sid, protocol.ErrorPayload{Code: code, Message: err.Error(), RunID: runID, PromptID: promptID}))
		return
	}
	m.mu.Lock()
	cwd := s.cwd
	m.mu.Unlock()
	code := "ATTACHMENT_ERROR"
	if m.cfg.Bridge.StrictWorkspace {
		if _, _, err = strictWorkspaceDirectory(m.cfg.Bridge.CWD, cwd); err != nil {
			code = "WORKSPACE_UNAVAILABLE"
		}
	}
	var cleanup func()
	if err == nil {
		content, cleanup, err = m.preparePromptContent(sid, content, payload.Attachments)
	}
	if err != nil {
		cancel()
		m.mu.Lock()
		s.cancel = nil
		s.busy = false
		s.runID = ""
		s.promptID = ""
		m.mu.Unlock()
		send(out, protocol.MustEnvelope(protocol.TypeError, sid, protocol.ErrorPayload{Code: code, Message: err.Error(), RunID: runID, PromptID: promptID}))
		return
	}
	defer cleanup()

	approvals := sessionApprovalRequester{manager: m, sid: sid, runID: runID, promptID: promptID}

	var (
		result        RunnerResult
		nativeID      string
		nativeCmd     string
		handle        SessionHandle
		sessionRunner SessionRunner
	)
	if sr, ok := s.runner.(SessionRunner); ok {
		// Interactive long-session path (ACP runner). Open or reuse the resident
		// session, then prompt into it. Both ids round-trip back to the browser.
		sessionRunner = sr
		handle, err = sr.OpenSession(ctx, OpenSessionRequest{
			SID:            sid,
			CWD:            cwd,
			RemoteThreadID: remoteThreadID,
			Approvals:      approvals,
		})
		if shouldRetryChatSessionOpen(ctx, err) {
			if waitErr := waitForChatRecovery(ctx); waitErr == nil {
				handle, err = sr.OpenSession(ctx, OpenSessionRequest{
					SID:            sid,
					CWD:            cwd,
					RemoteThreadID: remoteThreadID,
					Approvals:      approvals,
				})
			} else {
				err = waitErr
			}
		}
		if err == nil {
			nativeID = handle.NativeResumeID
			nativeCmd = handle.NativeResumeCommand
			if handle.ACPSessionID != "" && handle.ACPSessionID != remoteThreadID {
				m.mu.Lock()
				s.remoteThreadID = handle.ACPSessionID
				m.mu.Unlock()
				m.sendSessionEnvelope(sid, protocol.MustEnvelope(protocol.TypeSessionOpened, sid, protocol.SessionOpenedPayload{
					RemoteThreadID:      handle.ACPSessionID,
					Runner:              s.runner.Name(),
					NativeResumeID:      nativeID,
					NativeResumeCommand: nativeCmd,
				}))
			}
		}
	}

	accumulated := newChatPromptEvidence(m.chatTranscriptLimit())
	currentThreadID := remoteThreadID
	if handle.ACPSessionID != "" {
		currentThreadID = handle.ACPSessionID
	}
	if err == nil {
		result, err = m.runChatPromptAttempt(ctx, s.runner, sessionRunner, chatPromptAttemptRequest{
			sid:            sid,
			content:        content,
			remoteThreadID: currentThreadID,
			runID:          runID,
			promptID:       promptID,
			cwd:            cwd,
			approvals:      approvals,
		}, accumulated)
		if result.RemoteThreadID != "" {
			currentThreadID = result.RemoteThreadID
		} else {
			result.RemoteThreadID = currentThreadID
		}

		if shouldContinueChatPrompt(ctx, result, err, accumulated) {
			if waitErr := waitForChatRecovery(ctx); waitErr == nil {
				continuation := composeChatRecoveryPrompt(accumulated, err)
				result, err = m.runChatPromptAttempt(ctx, s.runner, sessionRunner, chatPromptAttemptRequest{
					sid:            sid,
					content:        continuation,
					remoteThreadID: currentThreadID,
					runID:          runID,
					promptID:       promptID,
					cwd:            cwd,
					approvals:      approvals,
				}, accumulated)
				result.Usage = partialChatTurnUsage(result.Usage)
				if result.RemoteThreadID != "" {
					currentThreadID = result.RemoteThreadID
				} else {
					result.RemoteThreadID = currentThreadID
				}
			} else {
				err = waitErr
			}
		}
	}
	if err == nil && strings.TrimSpace(result.Content) == "" {
		result.Content = accumulated.contentText()
	} else if strings.TrimSpace(result.Content) != "" {
		accumulated.addContent(result.Content)
		result.Content = accumulated.contentText()
	}
	if result.RemoteThreadID == "" {
		result.RemoteThreadID = currentThreadID
	}
	cancel()

	m.mu.Lock()
	if result.RemoteThreadID != "" {
		s.remoteThreadID = result.RemoteThreadID
	}
	if nativeID != "" {
		s.nativeResumeID = nativeID
		s.nativeResumeCommand = nativeCmd
	}
	s.cancel = nil
	s.busy = false
	s.runID = ""
	s.promptID = ""
	m.mu.Unlock()

	if err != nil {
		payload := protocol.ErrorPayload{
			Code: "RUNNER_ERROR", Message: err.Error(),
			RunID: runID, PromptID: promptID, Usage: recognizedChatTurnUsage(result.Usage),
		}
		if errors.Is(err, context.Canceled) {
			payload.Code = "CANCELED"
			payload.Message = "canceled by user"
			switch s.runner.(type) {
			case *CodexExecRunner, *CodexAppServerRunner:
				if remoteThreadID == "" && runID != "" && promptID != "" && protocol.ValidNativeCLIIdentity(result.RemoteThreadID) {
					payload.CanceledCodexThreadID = result.RemoteThreadID
				}
			}
		}
		m.sendSessionEnvelope(sid, protocol.MustEnvelope(protocol.TypeError, sid, payload))
		return
	}
	if strings.TrimSpace(result.Content) == "" {
		m.sendSessionEnvelope(sid, protocol.MustEnvelope(protocol.TypeError, sid, protocol.ErrorPayload{
			Code:     "EMPTY_RESPONSE",
			Message:  "runner completed without an assistant response",
			RunID:    runID,
			PromptID: promptID,
			Usage:    recognizedChatTurnUsage(result.Usage),
		}))
		return
	}
	m.sendSessionEnvelope(sid, protocol.MustEnvelope(protocol.TypePromptComplete, sid, protocol.PromptCompletePayload{
		Content:             result.Content,
		ContentTruncated:    accumulated.truncated,
		Usage:               result.Usage,
		RemoteThreadID:      result.RemoteThreadID,
		RunID:               runID,
		PromptID:            promptID,
		NativeResumeID:      nativeID,
		NativeResumeCommand: nativeCmd,
	}))
}

func partialChatTurnUsage(raw json.RawMessage) json.RawMessage {
	usage := chatTurnUsageFields(raw)
	if usage == nil {
		return raw
	}
	usage["partial"] = json.RawMessage("true")
	encoded, err := json.Marshal(usage)
	if err != nil {
		return raw
	}
	return encoded
}

func recognizedChatTurnUsage(raw json.RawMessage) json.RawMessage {
	if chatTurnUsageFields(raw) == nil {
		return nil
	}
	return raw
}

func chatTurnUsageFields(raw json.RawMessage) map[string]json.RawMessage {
	var usage map[string]json.RawMessage
	if json.Unmarshal(raw, &usage) != nil {
		return nil
	}
	var source string
	if json.Unmarshal(usage["source"], &source) != nil {
		return nil
	}
	switch source {
	case protocol.ChatUsageCodexAppServerTurn, protocol.ChatUsageAntigravityACPTurn, protocol.ChatUsageOpenCodeACPTurn:
		return usage
	default:
		return nil
	}
}

func (m *SessionManager) beginPrompt(sid, runID, promptID string, out chan<- protocol.Envelope) (*Session, string, context.Context, context.CancelFunc, error) {
	ctx, cancel := context.WithCancel(context.Background())
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[sid]
	if s == nil {
		cancel()
		return nil, "", nil, nil, errSessionNotOpen
	}
	if s.busy {
		cancel()
		return nil, "", nil, nil, errSessionBusy
	}
	s.cancel = cancel
	s.busy = true
	s.out = out
	s.runID = runID
	s.promptID = promptID
	return s, s.remoteThreadID, ctx, cancel, nil
}

type sessionApprovalRequester struct {
	manager  *SessionManager
	sid      string
	runID    string
	promptID string
}

const sessionApprovalRetryInterval = time.Second

func updateEvent(update RunnerUpdate) string {
	if update.Tool != nil {
		return "tool"
	}
	if update.Content != "" {
		return "content"
	}
	if update.Delta != "" {
		return "delta"
	}
	return ""
}

func (m *SessionManager) sendSessionEnvelope(sid string, env protocol.Envelope) {
	m.mu.Lock()
	s := m.sessions[sid]
	var out chan<- protocol.Envelope
	if s != nil {
		out = s.out
		if out == nil {
			s.pending = appendPending(s.pending, env)
		}
	}
	m.mu.Unlock()
	if out != nil {
		if !send(out, env) {
			var retry chan<- protocol.Envelope
			m.mu.Lock()
			if s := m.sessions[sid]; s != nil {
				if s.out != nil && s.out != out {
					retry = s.out
				} else {
					s.pending = appendPending(s.pending, env)
				}
			}
			m.mu.Unlock()
			if retry != nil {
				send(retry, env)
			}
		}
	}
}

func (r sessionApprovalRequester) RequestApproval(ctx context.Context, req protocol.ApprovalRequestPayload) (protocol.ApprovalResponsePayload, error) {
	if req.RequestID == "" {
		req.RequestID = fmt.Sprintf("apr_%d", time.Now().UnixNano())
	}
	req.RunID = r.runID
	req.PromptID = r.promptID
	ch := make(chan protocol.ApprovalResponsePayload, 1)
	m := r.manager
	m.mu.Lock()
	s := m.sessions[r.sid]
	if s == nil {
		m.mu.Unlock()
		return protocol.ApprovalResponsePayload{}, errSessionNotOpen
	}
	if s.approvals == nil {
		s.approvals = make(map[string]chan protocol.ApprovalResponsePayload)
	}
	s.approvals[req.RequestID] = ch
	m.mu.Unlock()

	env := protocol.MustEnvelope(protocol.TypeApprovalRequest, r.sid, req)
	// Preserve one request for the next Bridge connection, then retry only while
	// an output is currently attached. A browser can reconnect after the initial
	// request was delivered, so the stable request ID lets the UI upsert it.
	m.sendSessionEnvelope(r.sid, env)
	ticker := time.NewTicker(sessionApprovalRetryInterval)
	defer ticker.Stop()
	for {
		select {
		case res := <-ch:
			return res, nil
		case <-ticker.C:
			m.retrySessionApproval(r.sid, req.RequestID, ch, env)
		case <-ctx.Done():
			m.removeApproval(r.sid, req.RequestID)
			return protocol.ApprovalResponsePayload{}, ctx.Err()
		}
	}
}

func (m *SessionManager) retrySessionApproval(sid, requestID string, ch chan protocol.ApprovalResponsePayload, env protocol.Envelope) {
	m.mu.Lock()
	s := m.sessions[sid]
	var out chan<- protocol.Envelope
	if s != nil && s.approvals[requestID] == ch {
		out = s.out
	}
	m.mu.Unlock()
	if out != nil {
		// Do not buffer a recurring retransmission while disconnected. The first
		// request above is retained once in pending and the next tick will use the
		// newly attached output channel.
		send(out, env)
	}
}

func (m *SessionManager) ApprovalResponse(sid string, res protocol.ApprovalResponsePayload) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[sid]
	if s == nil || s.approvals == nil {
		return false
	}
	ch := s.approvals[res.RequestID]
	if ch == nil {
		return false
	}
	delete(s.approvals, res.RequestID)
	ch <- res
	return true
}

func (m *SessionManager) removeApproval(sid, requestID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[sid]; s != nil && s.approvals != nil {
		delete(s.approvals, requestID)
	}
}

func appendPending(pending []protocol.Envelope, env protocol.Envelope) []protocol.Envelope {
	const maxPending = 256
	pending = append(pending, env)
	if len(pending) > maxPending {
		copy(pending, pending[len(pending)-maxPending:])
		pending = pending[:maxPending]
	}
	return pending
}

func (m *SessionManager) DetachOut(out chan<- protocol.Envelope) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if s.out == out {
			s.out = nil
		}
	}
}

func (m *SessionManager) AttachOut(out chan<- protocol.Envelope) {
	m.mu.Lock()
	var pending []protocol.Envelope
	for _, s := range m.sessions {
		s.out = out
		if len(s.pending) > 0 {
			pending = append(pending, s.pending...)
			s.pending = nil
		}
	}
	m.mu.Unlock()
	for _, env := range pending {
		send(out, env)
	}
}

func (m *SessionManager) Cancel(sid, runID, promptID string) {
	var cancel context.CancelFunc
	m.mu.Lock()
	if s := m.sessions[sid]; s != nil &&
		(runID == "" || s.runID == runID) &&
		(promptID == "" || s.promptID == promptID) {
		cancel = s.cancel
	}
	m.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (m *SessionManager) Close(sid string) {
	m.mu.Lock()
	s := m.sessions[sid]
	delete(m.sessions, sid)
	m.mu.Unlock()
	if s == nil {
		return
	}
	if s.cancel != nil {
		s.cancel()
	}
	for _, ch := range s.approvals {
		ch <- protocol.ApprovalResponsePayload{Decision: "cancel"}
	}
	s.runner.Close()
}

func (m *SessionManager) CloseAll() {
	m.mu.Lock()
	var sessions []*Session
	for sid, s := range m.sessions {
		sessions = append(sessions, s)
		delete(m.sessions, sid)
	}
	m.mu.Unlock()
	for _, s := range sessions {
		if s.cancel != nil {
			s.cancel()
		}
		for _, ch := range s.approvals {
			ch <- protocol.ApprovalResponsePayload{Decision: "cancel"}
		}
		s.runner.Close()
	}
}
