package bridge

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestCollaborationTerminalPreparationFailureKeepsNativeBinding(t *testing.T) {
	const runID = "existing-collaboration-attempt"
	cwd := t.TempDir()
	receipt := &protocol.TaskNativeBinding{Runtime: "claude", Slot: "claude", SessionID: "previous-native-claude-session", CWD: cwd}
	payload := protocol.OrchestrationStartPayload{
		RunID: runID, CWD: cwd, Template: protocol.CollaborationTemplateThreeRuntimes, Mode: "collaboration", MaxTurns: 1,
		TaskGraph:     &protocol.TaskGraphPayload{Tasks: []protocol.TaskPayload{{Name: "integrate", Role: store.TaskRoleIntegrator, WorkerSlot: "claude", Runtime: "claude"}}},
		NativeBinding: receipt, Resume: true, VerificationMode: "unsupported-test-mode",
	}
	cfg := config.Default()
	m := NewOrchestrationManager(&cfg)
	t.Cleanup(m.CloseAll)
	out := make(chan protocol.Envelope, 16)
	m.AttachOut(out)
	m.run(context.Background(), payload)
	for len(out) > 0 {
		frame := <-out
		if frame.Type != protocol.TypeOrchestrationEvent {
			continue
		}
		event, err := protocol.Decode[protocol.OrchestrationEventPayload](frame)
		if err == nil && event.Kind == "run.error" {
			if event.RunEndData == nil || event.RunEndData.NativeBinding == nil || *event.RunEndData.NativeBinding != *receipt {
				t.Fatalf("early failure discarded the confirmed native context: %+v", event)
			}
			var restored orchestrationSessionState
			restored.restoreTaskBinding(receipt)
			if restored.claudeSessionIDsCopy()["claude"] != receipt.SessionID {
				t.Fatal("advertised default Claude session differs from the restored native context")
			}
			return
		}
	}
	t.Fatal("did not observe the expected preparation error")
}

func TestAgentVerifierReadsFrozenProjectInput(t *testing.T) {
	payload := protocol.OrchestrationStartPayload{TaskPrompt: "Continue the original run", ProjectTask: &protocol.ProjectTaskRef{TaskID: "verify-me", RequirementVersion: 2},
		ProjectInputContext: `{"requirementVersion":2,"specification":"The exact target must be verified","knowledge":[{"title":"Approved criterion"}]}`}
	prompt := composeAgentVerifierPrompt(payload)
	if !strings.Contains(prompt, payload.ProjectInputContext) || !strings.Contains(prompt, payload.TaskPrompt) {
		t.Fatal("independent verification missed the task or its frozen requirements")
	}
}

func TestAntigravityOrchestrationTaskResumeApprovalsAndUsage(t *testing.T) {
	const runtime = protocol.ChatRuntimeAntigravity
	const session = "saved-acp-reviewer-session"
	const execution = "run1:attempt-review"
	cwd := t.TempDir()
	bind := &protocol.TaskNativeBinding{CWD: cwd, Runtime: runtime, Slot: runtime, SessionID: session}
	task := protocol.TaskPayload{Name: "review", Role: store.TaskRoleReviewer, WorkerSlot: runtime, Runtime: runtime}
	payload := protocol.OrchestrationStartPayload{Template: protocol.CollaborationTemplateThreeRuntimes, RunID: execution, CWD: cwd, MaxTurns: 1, Mode: "collaboration", TaskGraph: &protocol.TaskGraphPayload{Tasks: []protocol.TaskPayload{task}}, NativeBinding: bind}
	if err := validateCollaborationTask(payload, runtime, cwd); err != nil {
		t.Fatal(err)
	}
	if err := validateCollaborationTask(payload, runtime, t.TempDir()); err == nil {
		t.Fatal("binding for another directory was accepted")
	}
	cfg := config.Default()
	cfg.Bridge.Sandbox = "workspace-write"
	cfg.Bridge.ApprovalPolicy = "untrusted"
	m := NewOrchestrationManager(&cfg)
	t.Cleanup(m.CloseAll)
	out := make(chan protocol.Envelope, 64)
	m.AttachOut(out)
	m.executions[execution] = orchestrationExecution{runID: "run1"}
	runner := NewACPRunner(&cfg)
	runner.antigravityPath = buildFakeACPAdapter(t)
	t.Cleanup(runner.Close)
	state := &orchestrationSessionState{ACPRunner: runner}
	state.restoreTaskBinding(bind)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	type result struct {
		content string
		tools   []RunnerToolEvent
		err     error
	}
	done := make(chan result, 1)
	go func() {
		content, tools, err := m.runRelayCLI(ctx, payload, "turn-review", task.Role, runtime, task.WorkerSlot, "Review the integrated changes", state)
		done <- result{content, tools, err}
	}()
	approved := false
	for {
		select {
		case env := <-out:
			if env.Type != protocol.TypeApprovalRequest {
				continue
			}
			request, err := protocol.Decode[protocol.ApprovalRequestPayload](env)
			if err != nil || request.RunID != "run1" || request.ExecutionID != execution || request.TurnID != "turn-review" || request.CWD != cwd {
				t.Fatalf("approval did not address the precise reviewer attempt: %#v, %v", request, err)
			}
			if !m.ApprovalResponse(protocol.ApprovalResponsePayload{RequestID: request.RequestID, Decision: "decline"}) {
				t.Fatal("decline did not reach the ACP callback")
			}
			approved = true
		case actual := <-done:
			if actual.err != nil || actual.content != "hello from acp" || len(actual.tools) != 1 || !approved {
				t.Fatalf("reviewer result = %#v, approval addressed = %t", actual, approved)
			}
			if next := state.taskBinding(payload, runtime, cwd); next == nil || *next != *bind {
				t.Fatalf("resumed lane returned inconsistent native identity: %#v", next)
			}
			usage := m.orchestrationUsageForTurn("turn-review", "", "", "")
			if !usage.Native || usage.Estimated || usage.CostKnown || usage.InputTokens != 10 || usage.CacheReadTokens != 20 || usage.OutputTokens != 8 || usage.ReasoningTokens != 3 {
				t.Fatalf("usage = %#v", usage)
			}
			return
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}

func TestAntigravityOrchestrationUsageDistinguishesMissingAndZero(t *testing.T) {
	zero := json.RawMessage(`{"source":"antigravity-acp-turn","inputTokens":0,"cachedReadTokens":0,"cachedWriteTokens":0,"outputTokens":0,"totalTokens":0}`)
	usage, ok := antigravityOrchestrationUsage(zero)
	if !ok || !usage.Native || usage.Estimated || usage.CostKnown {
		t.Fatalf("reported zero = %+v, %t", usage, ok)
	}
	partial := json.RawMessage(`{"source":"antigravity-acp-turn","inputTokens":10,"outputTokens":8,"thoughtTokens":3,"totalTokens":38}`)
	usage, ok = antigravityOrchestrationUsage(partial)
	if !ok || !usage.Estimated || usage.InputTokens != 10 || usage.ReasoningTokens != 3 {
		t.Fatalf("partial observation = %+v, %t", usage, ok)
	}
	if _, ok := antigravityOrchestrationUsage(json.RawMessage(`{"inputTokens":1000}`)); ok {
		t.Fatal("unattributed context counter was treated as consumption")
	}
}

func TestAntigravityWorkerMCPExcludesLocalProofBuddyEntry(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	configDir := filepath.Join(home, ".gemini", "config")
	if err := os.MkdirAll(configDir, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		content string
		allowed bool
	}{
		{"", true},
		{`{"mcpServers":{"proofbridge":{"disabled":true,"serverUrl":"https://hub.example/mcp"}}}`, true},
		{`{"mcpServers":{"tools":{"serverUrl":"https://other.example/mcp"}}}`, true},
		{`{"mcpServers":{"tools":{"serverUrl":"https://hub.example/mcp/"}}}`, false},
		{`{"mcpServers":{"proofbuddy":{"serverUrl":"https://another-hub.example/mcp"}}}`, false},
		{`{broken`, false},
	} {
		if err := os.WriteFile(filepath.Join(configDir, "mcp_config.json"), []byte(tc.content), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := verifyAntigravityWorkerMCP("https://hub.example"); (err == nil) != tc.allowed {
			t.Errorf("configuration %q allowed = %t, want %t (%v)", tc.content, err == nil, tc.allowed, err)
		}
	}
}
