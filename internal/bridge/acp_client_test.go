package bridge

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

// fakeACPAdapterSource is a minimal ACP adapter used to exercise the resident
// session flow end to end without a real CLI. It implements initialize,
// session/new, session/load, and session/prompt, streams an agent message and a
// tool call, raises one session/request_permission, and finishes with end_turn.
const fakeACPAdapterSource = `package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

func write(v map[string]any) {
	b, _ := json.Marshal(v)
	fmt.Println(string(b))
}

func main() {
	rejectNewSessionPath := ""
	resumeOnly := len(os.Args) == 2 && os.Args[1] == "resume-only"
	if len(os.Args) == 2 && !resumeOnly {
		rejectNewSessionPath = os.Args[1]
	}
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 64*1024), 8*1024*1024)
	for in.Scan() {
		var msg map[string]any
		if err := json.Unmarshal(in.Bytes(), &msg); err != nil {
			continue
		}
		method, _ := msg["method"].(string)
		id, hasID := msg["id"]
		switch method {
		case "initialize":
			capabilities := map[string]any{"loadSession": rejectNewSessionPath == "" && !resumeOnly}
			if resumeOnly {
				capabilities["sessionCapabilities"] = map[string]any{"resume": map[string]any{}}
			}
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"protocolVersion":   1,
				"agentCapabilities": capabilities,
			}})
		case "session/new":
			if rejectNewSessionPath != "" {
				if err := os.WriteFile(rejectNewSessionPath, []byte("session/new"), 0o600); err != nil {
					panic(err)
				}
			}
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"sessionId": "11111111-1111-1111-1111-111111111111",
			}})
		case "session/load", "session/resume":
			if (method == "session/resume") != resumeOnly {
				write(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{
					"code": -32601, "message": "incorrect resume method",
				}})
				continue
			}
			params, _ := msg["params"].(map[string]any)
			if !resumeOnly {
				// Exceed the client's live update buffer. History should neither
				// delay session/load nor enter the next assistant message.
				for i := 0; i < 160; i++ {
					write(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{
						"sessionId": params["sessionId"],
						"update": map[string]any{"sessionUpdate": "agent_message_chunk",
							"content": map[string]any{"type": "text", "text": "old assistant reply"}},
					}})
				}
			}
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
		case "session/prompt":
			params, _ := msg["params"].(map[string]any)
			sid, _ := params["sessionId"].(string)
			write(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{
				"sessionId": "other-native-session",
				"update": map[string]any{"sessionUpdate": "agent_message_chunk",
					"content": map[string]any{"type": "text", "text": "unrelated assistant reply"}},
			}})
			// Stream an agent message chunk.
			write(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{
				"sessionId": sid,
				"update": map[string]any{
					"sessionUpdate": "agent_message_chunk",
					"content":       map[string]any{"type": "text", "text": "hello from acp"},
				},
			}})
			// Ask for permission (reverse request).
			write(map[string]any{"jsonrpc": "2.0", "id": 9001, "method": "session/request_permission", "params": map[string]any{
				"sessionId": sid,
				"toolCall":  map[string]any{"title": "run dangerous"},
				"options": []map[string]any{
					{"optionId": "allow", "kind": "allow_once"},
					{"optionId": "deny", "kind": "reject_once"},
				},
			}})
			// Read the permission response from the client.
			if in.Scan() {
				var resp map[string]any
				_ = json.Unmarshal(in.Bytes(), &resp)
			}
			// Stream a tool call update.
			write(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{
				"sessionId": sid,
				"update": map[string]any{
					"sessionUpdate": "tool_call",
					"toolCallId":    "tc_1",
					"title":         "run dangerous",
					"status":        "completed",
				},
			}})
			// Complete the turn.
			write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{
				"stopReason": "end_turn", "usage": map[string]int{
					"inputTokens": 10, "cachedReadTokens": 20, "cachedWriteTokens": 0, "outputTokens": 8, "thoughtTokens": 3, "totalTokens": 38,
				},
			}})
		default:
			if hasID {
				write(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
			}
		}
	}
}
`

func buildFakeACPAdapter(t *testing.T) string {
	t.Helper()
	goBin := goToolPath()
	if goBin == "" {
		t.Skip("go toolchain not found for building fake ACP adapter")
	}
	dir := t.TempDir()
	src := filepath.Join(dir, "main.go")
	if err := os.WriteFile(src, []byte(fakeACPAdapterSource), 0o600); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "fake-acp")
	cmd := exec.Command(goBin, "build", "-o", bin, src)
	cmd.Env = append(os.Environ(), "GO111MODULE=off", "CGO_ENABLED=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build fake adapter: %v\n%s", err, out)
	}
	return bin
}

func goToolPath() string {
	for _, candidate := range []string{"/usr/local/go/bin/go", "go"} {
		if p, err := exec.LookPath(candidate); err == nil {
			return p
		}
	}
	return ""
}

type recordingApprovals struct {
	last     protocol.ApprovalRequestPayload
	decision string
}

func (r *recordingApprovals) RequestApproval(ctx context.Context, req protocol.ApprovalRequestPayload) (protocol.ApprovalResponsePayload, error) {
	r.last = req
	return protocol.ApprovalResponsePayload{RequestID: req.RequestID, Decision: r.decision}, nil
}

func TestACPRunnerEndToEndWithFakeAdapter(t *testing.T) {
	bin := buildFakeACPAdapter(t)

	cfg := config.Default()
	cfg.Bridge.Runner = "acp"
	cfg.Bridge.ACP.CLI = "claude"
	cfg.Bridge.ACP.ClaudeCommand = bin
	cfg.Bridge.ACP.ClaudeArgs = nil
	cfg.Bridge.ACP.PreferNativeResume = true
	cfg.Bridge.CWD = t.TempDir()

	r := NewACPRunner(&cfg)
	defer r.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	approvals := &recordingApprovals{decision: "accept"}
	firstTurn, endFirstTurn := context.WithCancel(ctx)
	defer endFirstTurn()
	handle, err := r.OpenSession(firstTurn, OpenSessionRequest{SID: "s1", CWD: cfg.Bridge.CWD, Approvals: approvals})
	if err != nil {
		t.Fatalf("OpenSession: %v", err)
	}
	if handle.ACPSessionID != "11111111-1111-1111-1111-111111111111" {
		t.Fatalf("acp session id = %q", handle.ACPSessionID)
	}
	// Claude reuses the ACP id as the native resume id.
	if handle.NativeResumeID != handle.ACPSessionID {
		t.Fatalf("native resume id = %q, want %q", handle.NativeResumeID, handle.ACPSessionID)
	}
	if handle.NativeResumeCommand != "claude --resume "+handle.ACPSessionID {
		t.Fatalf("native resume command = %q", handle.NativeResumeCommand)
	}

	var deltas strings.Builder
	var tools []RunnerToolEvent
	result, err := r.PromptSession(firstTurn, PromptSessionRequest{SID: "s1", Content: "hi", Approvals: approvals}, func(u RunnerUpdate) {
		deltas.WriteString(u.Delta)
		if u.Tool != nil {
			tools = append(tools, *u.Tool)
		}
	})
	if err != nil {
		t.Fatalf("PromptSession: %v", err)
	}
	if deltas.String() != "hello from acp" {
		t.Fatalf("streamed deltas = %q", deltas.String())
	}
	if result.Content != "hello from acp" {
		t.Fatalf("result content = %q", result.Content)
	}
	if len(tools) != 1 || tools[0].ID != "tc_1" || tools[0].Status != "completed" {
		t.Fatalf("tools = %#v", tools)
	}
	// The reverse permission request must have been routed to the approver.
	if approvals.last.Kind != "session/request_permission" {
		t.Fatalf("approval kind = %q", approvals.last.Kind)
	}
	if approvals.last.Command != "run dangerous" {
		t.Fatalf("approval command = %q", approvals.last.Command)
	}

	// Re-opening the same sid reuses the resident session (same process/id).
	client := r.sessions["s1"].client
	endFirstTurn()
	handle2, err := r.OpenSession(ctx, OpenSessionRequest{SID: "s1", CWD: cfg.Bridge.CWD, Approvals: approvals})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	if handle2.ACPSessionID != handle.ACPSessionID {
		t.Fatalf("reopen changed session id: %q -> %q", handle.ACPSessionID, handle2.ACPSessionID)
	}
	if r.sessions["s1"].client != client {
		t.Fatal("ending one turn replaced the resident process")
	}
	if second, err := r.PromptSession(ctx, PromptSessionRequest{SID: "s1", Content: "continue", Approvals: approvals}, func(u RunnerUpdate) {}); err != nil || second.Content != "hello from acp" {
		t.Fatalf("second prompt = %+v, %v", second, err)
	}

	r.CloseSession("s1")
	const originalID = "22222222-2222-2222-2222-222222222222"
	restored, err := r.OpenSession(ctx, OpenSessionRequest{SID: "s1", CWD: cfg.Bridge.CWD, RemoteThreadID: originalID})
	if err != nil || restored.ACPSessionID != originalID {
		t.Fatalf("restored ACP session = %q, err = %v; want %q", restored.ACPSessionID, err, originalID)
	}
	if next, err := r.PromptSession(ctx, PromptSessionRequest{SID: "s1", Content: "after load", Approvals: approvals}, func(u RunnerUpdate) {}); err != nil || next.Content != "hello from acp" {
		t.Fatalf("restored prompt included history: %+v, %v", next, err)
	}

	cfg.Bridge.ACP.ClaudeArgs = []string{"resume-only"}
	resumeRunner := NewACPRunner(&cfg)
	defer resumeRunner.Close()
	resumed, err := resumeRunner.OpenSession(ctx, OpenSessionRequest{SID: "resume", CWD: cfg.Bridge.CWD, RemoteThreadID: originalID})
	if err != nil || resumed.ACPSessionID != originalID {
		t.Fatalf("session/resume handle = %+v, %v", resumed, err)
	}
}

func TestACPRunnerPreservesExistingSessionWithoutLoadCapability(t *testing.T) {
	bin := buildFakeACPAdapter(t)
	cwd := t.TempDir()
	unexpectedNewSession := filepath.Join(cwd, "unexpected-new-session")
	cfg := config.Default()
	cfg.Bridge.ACP.CLI = "claude"
	cfg.Bridge.ACP.ClaudeCommand = bin
	cfg.Bridge.ACP.ClaudeArgs = []string{unexpectedNewSession}
	r := NewACPRunner(&cfg)
	defer r.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req := OpenSessionRequest{SID: "s1", CWD: cwd, RemoteThreadID: "stored-session-id"}
	if _, err := r.OpenSession(ctx, req); err == nil || !strings.Contains(err.Error(), "session/load") {
		t.Fatalf("OpenSession error = %v, want unavailable session/load", err)
	}
	if _, err := os.Stat(unexpectedNewSession); !os.IsNotExist(err) {
		t.Fatalf("adapter attempted to replace saved session, stat error = %v", err)
	}
}

func TestACPRunnerPromptSessionWithoutOpen(t *testing.T) {
	cfg := config.Default()
	cfg.Bridge.Runner = "acp"
	r := NewACPRunner(&cfg)
	defer r.Close()
	_, err := r.PromptSession(context.Background(), PromptSessionRequest{SID: "missing", Content: "x"}, func(RunnerUpdate) {})
	if err == nil {
		t.Fatal("expected error prompting an unopened session")
	}
}
