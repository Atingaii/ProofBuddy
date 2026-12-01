package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

// ACPRunner keeps one resident Agent Client Protocol adapter process per chat
// session. It maps ACP session/update notifications to RunnerUpdate streams and
// routes session/request_permission reverse requests through the existing
// browser approval channel. It implements both Runner (one-shot Prompt) and
// SessionRunner (interactive long session).
type ACPRunner struct {
	cfg             *config.Config
	antigravityPath string
	openCodePath    string
	managedWorker   bool

	mu       sync.Mutex
	sessions map[string]*acpSession
}

// acpSession is one resident ACP conversation tied to a chat sid.
type acpSession struct {
	client       *acpClient
	acpSessionID string
	nativeResume string
	cwd          string
	resumeMethod string
	assets       nativeRuntimeAssets
}

const (
	acpProtocolVersion = 1
	acpSetupTimeout    = 15 * time.Second
	acpPromptTimeout   = 30 * time.Minute
)

func NewACPRunner(cfg *config.Config) *ACPRunner {
	return &ACPRunner{cfg: cfg, sessions: make(map[string]*acpSession)}
}

func (r *ACPRunner) Name() string { return "acp" }

// Prompt implements the one-shot Runner interface for callers that do not use
// the SessionRunner long-session path. It transparently opens (or reuses) the
// resident session, sends the prompt, and keeps the process alive afterward so
// subsequent prompts on the same sid stay in the same conversation.
func (r *ACPRunner) Prompt(ctx context.Context, req RunnerRequest, onUpdate func(update RunnerUpdate)) (RunnerResult, error) {
	handle, err := r.OpenSession(ctx, OpenSessionRequest{
		SID:            req.SID,
		CWD:            req.CWD,
		RemoteThreadID: req.RemoteThreadID,
		Approvals:      req.Approvals,
	})
	if err != nil {
		return RunnerResult{}, err
	}
	result, err := r.PromptSession(ctx, PromptSessionRequest{
		SID:       req.SID,
		Content:   req.Content,
		RunID:     req.RunID,
		PromptID:  req.PromptID,
		Approvals: req.Approvals,
	}, onUpdate)
	if result.RemoteThreadID == "" {
		result.RemoteThreadID = handle.ACPSessionID
	}
	return result, err
}

// OpenSession starts or reuses the resident adapter process for a sid.
func (r *ACPRunner) OpenSession(ctx context.Context, req OpenSessionRequest) (SessionHandle, error) {
	if err := ctx.Err(); err != nil {
		return SessionHandle{}, err
	}
	cwd := r.resolveCWD(req.CWD)
	var assets nativeRuntimeAssets
	if r.openCodePath != "" {
		var err error
		assets, err = loadNativeRuntimeAssets(r.cfg)
		if err != nil {
			return SessionHandle{}, err
		}
	}

	var superseded *acpClient
	r.mu.Lock()
	if existing := r.sessions[req.SID]; existing != nil && existing.client != nil && !existing.client.isClosed() {
		if req.RemoteThreadID != "" && req.RemoteThreadID != existing.acpSessionID {
			r.mu.Unlock()
			return SessionHandle{}, errors.New("stored ACP session ID does not match the active chat")
		}
		if r.openCodePath != "" && cwd != existing.cwd {
			r.mu.Unlock()
			return SessionHandle{}, errors.New("selected directory does not match the original OpenCode session")
		}
		if r.openCodePath == "" || existing.assets.Revision == assets.Revision {
			handle := r.handleFor(existing)
			r.mu.Unlock()
			return handle, nil
		}
		req.RemoteThreadID = existing.acpSessionID
		superseded = existing.client
		delete(r.sessions, req.SID)
	}
	r.mu.Unlock()
	if superseded != nil {
		superseded.close()
	}

	ctx, cancel := context.WithTimeout(ctx, acpSetupTimeout)
	defer cancel()
	command, args, err := r.adapterCommand()
	if err != nil {
		return SessionHandle{}, err
	}
	// Startup requests use ctx. The adapter itself remains resident until the
	// chat closes, even after the context of the first prompt is cancelled.
	var env []string
	if r.managedWorker {
		env = append(os.Environ(), managedWorkerEnvironment)
	}
	if r.openCodePath != "" {
		env, err = openCodeReviewEnvironment(assets.Skills)
		if err != nil {
			return SessionHandle{}, err
		}
	}
	client, err := startACPClient(context.WithoutCancel(ctx), command, args, cwd, env, r.cfg, r.strictWorkspaceResumeOptions(req.RemoteThreadID))
	if err != nil {
		return SessionHandle{}, fmt.Errorf("start acp adapter %q: %w", command, err)
	}

	sess := &acpSession{client: client, cwd: cwd, assets: assets}
	if err := r.initialize(ctx, sess); err != nil {
		client.close()
		return SessionHandle{}, err
	}

	if strings.TrimSpace(req.RemoteThreadID) != "" {
		if sess.resumeMethod == "" {
			client.close()
			return SessionHandle{}, fmt.Errorf("ACP adapter %q: session/resume or session/load is required to continue an existing session", command)
		}
		if err := r.loadSession(ctx, sess, req.RemoteThreadID); err != nil {
			client.close()
			return SessionHandle{}, err
		}
		sess.acpSessionID = req.RemoteThreadID
	} else {
		id, err := r.newSession(ctx, sess)
		if err != nil {
			client.close()
			return SessionHandle{}, err
		}
		sess.acpSessionID = id
	}
	mode := ""
	if r.antigravityPath != "" {
		// The native default may otherwise be auto mode on recent releases.
		// Explicit local Ask/Deny/Allow rules still apply inside the adapter.
		mode = "default"
	} else if r.openCodePath != "" {
		mode = openCodeReviewAgent
	}
	if mode != "" {
		if _, err := client.request(ctx, "session/set_mode", map[string]string{
			"sessionId": sess.acpSessionID,
			"modeId":    mode,
		}); err != nil {
			client.close()
			return SessionHandle{}, fmt.Errorf("set ACP review mode: %w", err)
		}
	}

	sess.nativeResume = r.resolveNativeResumeID(sess.acpSessionID, cwd)

	r.mu.Lock()
	// Defend against a concurrent open that won the race.
	if existing := r.sessions[req.SID]; existing != nil && existing.client != nil && !existing.client.isClosed() {
		handle := r.handleFor(existing)
		r.mu.Unlock()
		client.close()
		return handle, nil
	}
	r.sessions[req.SID] = sess
	handle := r.handleFor(sess)
	r.mu.Unlock()
	return handle, nil
}

// Resume is an alias for OpenSession with the persisted ACP session id; it is
// kept separate so callers can express intent and so future load-only behavior
// can diverge.
func (r *ACPRunner) Resume(ctx context.Context, req ResumeRequest) (SessionHandle, error) {
	return r.OpenSession(ctx, OpenSessionRequest{
		SID:            req.SID,
		CWD:            req.CWD,
		RemoteThreadID: req.RemoteThreadID,
		Approvals:      req.Approvals,
	})
}

// PromptSession sends one prompt into a resident session and streams updates.
func (r *ACPRunner) PromptSession(ctx context.Context, req PromptSessionRequest, onUpdate func(update RunnerUpdate)) (RunnerResult, error) {
	r.mu.Lock()
	sess := r.sessions[req.SID]
	r.mu.Unlock()
	if sess == nil || sess.client == nil || sess.client.isClosed() {
		return RunnerResult{}, errSessionNotOpen
	}

	turnCtx, cancel := context.WithTimeout(ctx, acpPromptTimeout)
	defer cancel()

	result := RunnerResult{RemoteThreadID: sess.acpSessionID}
	var text strings.Builder

	// Consume notifications and reverse requests for the duration of the turn.
	stop := make(chan struct{})
	pumpDone := make(chan struct{})
	go func() {
		defer close(pumpDone)
		r.pump(turnCtx, sess, req, onUpdate, &text, stop)
	}()

	content := sanitizePromptText(req.Content)
	if r.openCodePath != "" && strings.HasPrefix(strings.TrimSpace(content), "/") {
		// Start a text prompt even when it begins with a native slash command.
		content = "User request:\n" + content
	}
	prompt := []map[string]any{{"type": "text", "text": content}}
	if sess.assets.Context != "" {
		prompt = append(prompt, map[string]any{"type": "text", "text": sess.assets.Context, "annotations": map[string][]string{"audience": {"assistant"}}})
	}
	params := map[string]any{"sessionId": sess.acpSessionID, "prompt": prompt}
	raw, err := sess.client.request(turnCtx, "session/prompt", params)
	close(stop)
	<-pumpDone
	// The prompt response can race ahead of session/update notifications that
	// the adapter emitted just before it. Drain any already-queued notifications
	// so the final tool/message updates are not lost.
	r.drainPending(sess, onUpdate, &text)
	if err != nil {
		if ctxErr := turnCtx.Err(); ctxErr != nil {
			// Best-effort cancel notification to the adapter.
			_ = sess.client.notify("session/cancel", map[string]any{"sessionId": sess.acpSessionID})
			// Fence late output from the interrupted turn before allowing
			// another prompt. The next open resumes the persisted ACP ID.
			r.CloseSession(req.SID)
			return result, ctxErr
		}
		return result, err
	}
	if r.antigravityPath != "" {
		var response struct {
			Usage *protocol.AntigravityChatUsage `json:"usage"`
		}
		if json.Unmarshal(raw, &response) == nil && response.Usage != nil {
			response.Usage.Source = protocol.ChatUsageAntigravityACPTurn
			result.Usage, _ = json.Marshal(response.Usage)
		}
	}
	if r.openCodePath != "" {
		var response struct {
			Usage *protocol.OpenCodeChatUsage `json:"usage"`
		}
		if json.Unmarshal(raw, &response) == nil && response.Usage != nil {
			response.Usage.Source = protocol.ChatUsageOpenCodeACPTurn
			response.Usage.Breakdown = true
			result.Usage, _ = json.Marshal(response.Usage)
		}
	}
	if reason := acpStopReason(raw); reason == "cancelled" {
		return result, context.Canceled
	}
	if text.Len() > 0 {
		result.Content = text.String()
	}
	return result, nil
}

// drainPending consumes notifications and reverse requests that were buffered
// before the prompt response arrived, without blocking on the channels.
func (r *ACPRunner) drainPending(sess *acpSession, onUpdate func(update RunnerUpdate), text *strings.Builder) {
	for {
		select {
		case msg, ok := <-sess.client.notifs:
			if !ok {
				return
			}
			r.handleNotification(sess.acpSessionID, msg, onUpdate, text)
		default:
			return
		}
	}
}

// pump reads agent->client notifications and reverse requests during a turn.
func (r *ACPRunner) pump(ctx context.Context, sess *acpSession, req PromptSessionRequest, onUpdate func(update RunnerUpdate), text *strings.Builder, stop <-chan struct{}) {
	for {
		select {
		case <-stop:
			return
		case <-ctx.Done():
			return
		case msg, ok := <-sess.client.notifs:
			if !ok {
				return
			}
			r.handleNotification(sess.acpSessionID, msg, onUpdate, text)
		case msg, ok := <-sess.client.requests:
			if !ok {
				return
			}
			r.handleReverseRequest(ctx, sess, msg, req)
		}
	}
}

func (r *ACPRunner) handleNotification(sessionID string, msg acpMessage, onUpdate func(update RunnerUpdate), text *strings.Builder) {
	if msg.Method != "session/update" {
		return
	}
	var params struct {
		SessionID string          `json:"sessionId"`
		Update    json.RawMessage `json:"update"`
	}
	if err := json.Unmarshal(msg.Params, &params); err != nil || params.SessionID != sessionID {
		return
	}
	if update, tool, kind := mapACPUpdate(params.Update); kind != "" {
		switch kind {
		case "message_delta":
			text.WriteString(update)
			onUpdate(RunnerUpdate{Delta: update})
		case "tool":
			if tool != nil {
				onUpdate(RunnerUpdate{Tool: tool})
			}
		}
	}
}

func (r *ACPRunner) handleReverseRequest(ctx context.Context, sess *acpSession, msg acpMessage, req PromptSessionRequest) {
	switch msg.Method {
	case "session/request_permission":
		if acpSessionID(msg.Params) != sess.acpSessionID {
			_ = sess.client.respond(msg.ID, acpPermissionOutcome(""))
			return
		}
		r.handlePermission(ctx, sess, msg, req)
	default:
		// Unsupported client method (for example fs/* or terminal/* when we did
		// not advertise the capability). Answer with a method-not-found error so
		// the adapter does not block.
		_ = sess.client.respondError(msg.ID, -32601, "method not supported by codex-bridge acp client")
	}
}

func (r *ACPRunner) handlePermission(ctx context.Context, sess *acpSession, msg acpMessage, req PromptSessionRequest) {
	allowID, rejectID := acpPermissionOptions(msg.Params)
	if r.cfg.Bridge.StrictWorkspace {
		// Strict mode needs no browser approval: the adapter and every command it
		// starts already inherit the kernel-enforced workspace boundary.
		_ = sess.client.respond(msg.ID, acpPermissionOutcome(allowID))
		return
	}
	if req.Approvals == nil {
		// No browser approval channel: cancel safely.
		_ = sess.client.respond(msg.ID, acpPermissionOutcome(""))
		return
	}
	payload := protocol.ApprovalRequestPayload{
		RequestID: fmt.Sprintf("acp_%d", time.Now().UnixNano()),
		Kind:      "session/request_permission",
		Command:   acpToolCallTitle(msg.Params),
		CWD:       sess.cwd,
		ThreadID:  sess.acpSessionID,
		RunID:     req.RunID,
		PromptID:  req.PromptID,
		Params:    msg.Params,
	}
	res, err := req.Approvals.RequestApproval(ctx, payload)
	var optionID string
	if err == nil {
		switch res.Decision {
		case "accept":
			optionID = allowID
		case "decline":
			optionID = rejectID
		}
	}
	_ = sess.client.respond(msg.ID, acpPermissionOutcome(optionID))
}

// CloseSession releases the resident adapter process for a sid.
func (r *ACPRunner) CloseSession(sid string) {
	r.mu.Lock()
	sess := r.sessions[sid]
	delete(r.sessions, sid)
	r.mu.Unlock()
	if sess != nil && sess.client != nil {
		sess.client.close()
	}
}

// Close releases every resident session.
func (r *ACPRunner) Close() {
	r.mu.Lock()
	sessions := make([]*acpSession, 0, len(r.sessions))
	for sid, sess := range r.sessions {
		sessions = append(sessions, sess)
		delete(r.sessions, sid)
	}
	r.mu.Unlock()
	for _, sess := range sessions {
		if sess.client != nil {
			sess.client.close()
		}
	}
}

func (r *ACPRunner) initialize(ctx context.Context, sess *acpSession) error {
	raw, err := sess.client.request(ctx, "initialize", map[string]any{
		"protocolVersion": acpProtocolVersion,
		"clientInfo":      map[string]string{"name": "codex-bridge", "version": "dev"},
		"clientCapabilities": map[string]any{
			"fs":       map[string]any{"readTextFile": false, "writeTextFile": false},
			"terminal": false,
		},
	})
	if err != nil {
		return fmt.Errorf("acp initialize: %w", err)
	}
	var response struct {
		ProtocolVersion int `json:"protocolVersion"`
	}
	if err := json.Unmarshal(raw, &response); err != nil || response.ProtocolVersion != acpProtocolVersion {
		return fmt.Errorf("ACP adapter did not negotiate protocol version %d", acpProtocolVersion)
	}
	sess.resumeMethod = acpResumeMethod(raw)
	return nil
}

func (r *ACPRunner) newSession(ctx context.Context, sess *acpSession) (string, error) {
	raw, err := sess.client.request(ctx, "session/new", map[string]any{
		"cwd":        sess.cwd,
		"mcpServers": acpSessionMCPServers(sess),
	})
	if err != nil {
		return "", fmt.Errorf("acp session/new: %w", err)
	}
	id := acpSessionID(raw)
	if id == "" {
		return "", errors.New("acp session/new did not return a sessionId")
	}
	return id, nil
}

func (r *ACPRunner) loadSession(ctx context.Context, sess *acpSession, sessionID string) error {
	_, err := sess.client.request(ctx, sess.resumeMethod, map[string]any{
		"sessionId":  sessionID,
		"cwd":        sess.cwd,
		"mcpServers": acpSessionMCPServers(sess),
	})
	if err != nil {
		return fmt.Errorf("acp %s: %w", sess.resumeMethod, err)
	}
	return nil
}

func acpSessionMCPServers(sess *acpSession) []acpMCPServer {
	if sess.assets.MCP == nil {
		return []acpMCPServer{}
	}
	return sess.assets.MCP
}

func (r *ACPRunner) handleFor(sess *acpSession) SessionHandle {
	handle := SessionHandle{ACPSessionID: sess.acpSessionID, NativeResumeID: sess.nativeResume}
	if sess.nativeResume != "" {
		handle.NativeResumeCommand = r.nativeResumeCommand(sess.nativeResume)
	}
	return handle
}

func (r *ACPRunner) resolveCWD(reqCWD string) string {
	cwd := r.cfg.Bridge.CWD
	if strings.TrimSpace(reqCWD) != "" {
		cwd = reqCWD
	}
	if cwd == "" {
		cwd = "."
	}
	if abs, err := filepath.Abs(expandHome(cwd)); err == nil {
		return abs
	}
	return expandHome(cwd)
}

// adapterCommand returns the configured adapter command and args for the
// selected CLI.
func (r *ACPRunner) adapterCommand() (string, []string, error) {
	if r.antigravityPath != "" {
		return r.antigravityPath, []string{"acp", "--sandbox"}, nil
	}
	if r.openCodePath != "" {
		return r.openCodePath, []string{"acp"}, nil
	}
	switch r.acpCLI() {
	case "codex":
		command := strings.TrimSpace(r.cfg.Bridge.ACP.CodexCommand)
		if command == "" {
			return "", nil, errors.New("bridge.acp.codex_command is not configured")
		}
		return command, append([]string(nil), r.cfg.Bridge.ACP.CodexArgs...), nil
	default: // claude
		command := strings.TrimSpace(r.cfg.Bridge.ACP.ClaudeCommand)
		if command == "" {
			return "", nil, errors.New("bridge.acp.claude_command is not configured")
		}
		return command, append([]string(nil), r.cfg.Bridge.ACP.ClaudeArgs...), nil
	}
}

func (r *ACPRunner) acpCLI() string {
	cli := strings.ToLower(strings.TrimSpace(r.cfg.Bridge.ACP.CLI))
	if cli == "codex" {
		return "codex"
	}
	return "claude"
}

func (r *ACPRunner) strictWorkspaceResumeOptions(acpSessionID string) strictWorkspaceCommandOptions {
	if !r.cfg.Bridge.StrictWorkspace || acpSessionID == "" || r.antigravityPath != "" || r.openCodePath != "" {
		return strictWorkspaceCommandOptions{}
	}
	cli, id := r.acpCLI(), acpSessionID
	if cli == "codex" {
		id = codexNativeResumeFromACP(acpSessionID)
	} else if !looksLikeUUID(id) {
		return strictWorkspaceCommandOptions{}
	}
	if !validNativeCLIIdentity(id) {
		return strictWorkspaceCommandOptions{}
	}
	return strictWorkspaceCommandOptions{resumeCLI: cli, resumeID: id}
}

// resolveNativeResumeID returns the underlying CLI's own session id used for a
// local resume command (target B), or "" when it cannot be honestly resolved.
func (r *ACPRunner) resolveNativeResumeID(acpSessionID, cwd string) string {
	if r.antigravityPath != "" || r.openCodePath != "" || !r.cfg.Bridge.ACP.PreferNativeResume {
		return ""
	}
	switch r.acpCLI() {
	case "codex":
		// Prefer the ACP-reported id if it looks like a usable native id;
		// otherwise fall back to scanning ~/.codex/sessions for the latest
		// rollout under this cwd.
		if id := codexNativeResumeFromACP(acpSessionID); id != "" {
			return id
		}
		return scanCodexSessionID(cwd)
	default: // claude
		if looksLikeUUID(acpSessionID) && validNativeCLIIdentity(acpSessionID) {
			return acpSessionID
		}
		return ""
	}
}

func (r *ACPRunner) nativeResumeCommand(nativeID string) string {
	if !validNativeCLIIdentity(nativeID) {
		return ""
	}
	switch r.acpCLI() {
	case "codex":
		return "codex resume " + nativeID
	default:
		return "claude --resume " + nativeID
	}
}

// ---- ACP payload parsing helpers ----

func acpResumeMethod(raw json.RawMessage) string {
	var out struct {
		AgentCapabilities struct {
			LoadSession         bool                      `json:"loadSession"`
			SessionCapabilities map[string]map[string]any `json:"sessionCapabilities"`
		} `json:"agentCapabilities"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return ""
	}
	if out.AgentCapabilities.SessionCapabilities["resume"] != nil {
		return "session/resume"
	}
	if out.AgentCapabilities.LoadSession || out.AgentCapabilities.SessionCapabilities["load"] != nil {
		return "session/load"
	}
	return ""
}

func acpSessionID(raw json.RawMessage) string {
	var out struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return ""
	}
	return out.SessionID
}

func acpStopReason(raw json.RawMessage) string {
	var out struct {
		StopReason string `json:"stopReason"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return ""
	}
	return strings.ToLower(out.StopReason)
}

// mapACPUpdate converts one SessionUpdate union value into a RunnerUpdate piece.
// It returns (text, tool, kind) where kind is "message_delta" or "tool" (or ""
// for updates we ignore). Tool calls are surfaced as RunnerToolEvent so the
// existing browser tool timeline keeps working.
func mapACPUpdate(raw json.RawMessage) (string, *RunnerToolEvent, string) {
	var head struct {
		SessionUpdate string `json:"sessionUpdate"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return "", nil, ""
	}
	switch head.SessionUpdate {
	case "agent_message_chunk":
		var u struct {
			Content acpContentBlock `json:"content"`
		}
		if err := json.Unmarshal(raw, &u); err != nil {
			return "", nil, ""
		}
		return u.Content.Text, nil, "message_delta"
	case "tool_call", "tool_call_update":
		tool := acpToolEvent(raw)
		if tool == nil {
			return "", nil, ""
		}
		return "", tool, "tool"
	default:
		// agent_thought_chunk, plan, available_commands_update, current_mode_update
		// are not surfaced as chat content in PR-1.
		return "", nil, ""
	}
}

type acpContentBlock struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

func acpToolEvent(raw json.RawMessage) *RunnerToolEvent {
	var u struct {
		ToolCallID string          `json:"toolCallId"`
		Name       string          `json:"name"`
		Kind       string          `json:"kind"`
		Title      string          `json:"title"`
		Status     string          `json:"status"`
		RawOutput  json.RawMessage `json:"rawOutput"`
		Content    []struct {
			Type    string `json:"type"`
			Content struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"content"`
	}
	if err := json.Unmarshal(raw, &u); err != nil {
		return nil
	}
	if u.ToolCallID == "" && u.Title == "" && u.Status == "" {
		return nil
	}
	tool := &RunnerToolEvent{ID: u.ToolCallID, Command: u.Title, Status: u.Status}
	if u.Kind == "execute" && u.Name == "run_command" {
		var output struct {
			ExitCode *int `json:"exit_code"`
		}
		if json.Unmarshal(u.RawOutput, &output) == nil {
			tool.ExitCode = output.ExitCode
		}
	}
	var out strings.Builder
	for _, c := range u.Content {
		out.WriteString(c.Content.Text)
	}
	tool.Output = out.String()
	return tool
}

func acpToolCallTitle(raw json.RawMessage) string {
	var u struct {
		ToolCall struct {
			Title string `json:"title"`
		} `json:"toolCall"`
	}
	if err := json.Unmarshal(raw, &u); err != nil {
		return ""
	}
	return u.ToolCall.Title
}

// The browser gives a decision for the current operation only.
func acpPermissionOptions(raw json.RawMessage) (allowID, rejectID string) {
	var u struct {
		Options []struct {
			OptionID string `json:"optionId"`
			Kind     string `json:"kind"`
		} `json:"options"`
	}
	if err := json.Unmarshal(raw, &u); err != nil {
		return "", ""
	}
	seen := make(map[string]struct{}, len(u.Options))
	for _, o := range u.Options {
		if strings.TrimSpace(o.OptionID) == "" {
			continue
		}
		if _, duplicate := seen[o.OptionID]; duplicate {
			return "", ""
		}
		seen[o.OptionID] = struct{}{}
		switch o.Kind {
		case "allow_once":
			if allowID == "" {
				allowID = o.OptionID
			}
		case "reject_once":
			if rejectID == "" {
				rejectID = o.OptionID
			}
		}
	}
	return allowID, rejectID
}

func acpPermissionOutcome(optionID string) map[string]any {
	if optionID == "" {
		return map[string]any{"outcome": map[string]any{"outcome": "cancelled"}}
	}
	return map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": optionID}}
}

// ---- native resume id resolution ----

func codexNativeResumeFromACP(acpSessionID string) string {
	// Codex ACP adapters may report the native thread id directly as the ACP
	// sessionId. We accept it when it looks like a codex thread/rollout id.
	id := strings.TrimSpace(acpSessionID)
	if !validNativeCLIIdentity(id) {
		return ""
	}
	if strings.HasPrefix(id, "thr_") || looksLikeUUID(id) {
		return id
	}
	return ""
}

func looksLikeUUID(s string) bool {
	s = strings.TrimSpace(s)
	if len(s) != 36 {
		return false
	}
	for i, r := range s {
		switch i {
		case 8, 13, 18, 23:
			if r != '-' {
				return false
			}
		default:
			isHex := (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')
			if !isHex {
				return false
			}
		}
	}
	return true
}

// claudeProjectDir maps an absolute cwd to ~/.claude/projects/<encoded-cwd>.
// Claude replaces each non-ASCII-alphanumeric UTF-16 unit with a dash.
func claudeProjectDir(cwd string) string {
	return claudeProjectDirForConfig(cwd, "")
}

func claudeProjectDirForConfig(cwd, configDir string) string {
	if cwd == "" {
		return ""
	}
	if strings.TrimSpace(configDir) == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		configDir = filepath.Join(home, ".claude")
	}
	var encoded strings.Builder
	encoded.Grow(len(cwd))
	for _, r := range cwd {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			encoded.WriteByte(byte(r))
		case r > '\uFFFF':
			encoded.WriteString("--")
		default:
			encoded.WriteByte('-')
		}
	}
	return filepath.Join(configDir, "projects", encoded.String())
}

// scanCodexSessionID returns the most recent codex rollout id under
// ~/.codex/sessions that matches the cwd, or "" when none is found. This is the
// degradation path used when the adapter does not report a usable native id.
func scanCodexSessionID(cwd string) string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	root := filepath.Join(home, ".codex", "sessions")
	type candidate struct {
		id      string
		modTime time.Time
	}
	var found []candidate
	_ = filepath.WalkDir(root, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		if d.IsDir() {
			return nil
		}
		name := d.Name()
		if !strings.HasSuffix(name, ".jsonl") {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		id := codexRolloutID(name)
		if id == "" {
			return nil
		}
		found = append(found, candidate{id: id, modTime: info.ModTime()})
		return nil
	})
	if len(found) == 0 {
		return ""
	}
	sort.Slice(found, func(i, j int) bool {
		return found[i].modTime.After(found[j].modTime)
	})
	return found[0].id
}

// codexRolloutID extracts the trailing UUID from a codex rollout filename like
// rollout-2026-05-31T12-00-00-<uuid>.jsonl.
func codexRolloutID(name string) string {
	base := strings.TrimSuffix(name, ".jsonl")
	if looksLikeUUID(base) {
		return base
	}
	if idx := strings.LastIndex(base, "-"); idx >= 0 && idx+1 < len(base) {
		// Try last 36 chars as a UUID.
		if len(base) >= 36 {
			tail := base[len(base)-36:]
			if looksLikeUUID(tail) {
				return tail
			}
		}
	}
	return ""
}

// Ensure ACPRunner satisfies SessionRunner at compile time.
var _ SessionRunner = (*ACPRunner)(nil)
