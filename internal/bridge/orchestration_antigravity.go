package bridge

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

func validateCollaborationTask(payload protocol.OrchestrationStartPayload, runtime, cwd string) error {
	if payload.Template == "" && payload.NativeBinding == nil {
		return nil
	}
	if (payload.Template != protocol.CollaborationTemplateThreeRuntimes && !(payload.Template == "" && payload.ProjectTask != nil)) || payload.TaskGraph == nil || len(payload.TaskGraph.Tasks) != 1 {
		return errors.New("unsupported collaboration template or invalid durable task dispatch")
	}
	task := payload.TaskGraph.Tasks[0]
	if payload.Template != "" && (payload.Mode != "collaboration" || normalizeOrchestrationProfile(payload.Profile) != "default" || payload.MaxTurns != 1) {
		return errors.New("this collaboration template requires a single durable task in the default profile")
	}
	if runtime == "" || task.Runtime != runtime || (payload.Template != "" && (task.Name == "review") != (runtime == protocol.ChatRuntimeAntigravity)) || (runtime == protocol.ChatRuntimeAntigravity && task.Role != store.TaskRoleReviewer) {
		return errors.New("task runtime and role do not match the collaboration template")
	}
	if binding := payload.NativeBinding; binding != nil {
		if binding.Runtime != runtime || binding.Slot != task.WorkerSlot || binding.CWD != cwd || strings.TrimSpace(binding.SessionID) == "" {
			return errors.New("stored native session does not match the runtime, slot and directory of this task")
		}
	}
	return nil
}

func (state *orchestrationSessionState) restoreTaskBinding(binding *protocol.TaskNativeBinding) {
	switch binding.Runtime {
	case "codex":
		state.setCodexThreadID(binding.Slot, binding.SessionID)
	case "claude":
		if state.ClaudeSessionIDs == nil {
			state.ClaudeSessionIDs = map[string]string{}
		}
		slot := normalizeClaudeWorkerSlot(binding.Slot)
		state.ClaudeSessionIDs[slot] = binding.SessionID
		if slot == orchestrationClaudeDefaultSlot {
			state.ClaudeSessionID = binding.SessionID
		}
		state.setClaudeStarted(slot, true)
	case protocol.ChatRuntimeAntigravity:
		state.ACPSessionID = binding.SessionID
	}
}

func (state orchestrationSessionState) taskBinding(payload protocol.OrchestrationStartPayload, runtime, cwd string) *protocol.TaskNativeBinding {
	if (payload.Template != protocol.CollaborationTemplateThreeRuntimes && payload.ProjectTask == nil) || payload.TaskGraph == nil || len(payload.TaskGraph.Tasks) != 1 {
		return nil
	}
	slot := payload.TaskGraph.Tasks[0].WorkerSlot
	var sessionID string
	switch runtime {
	case "codex":
		sessionID = state.codexThreadID(slot)
	case "claude":
		if state.claudeStarted(slot) {
			sessionID = state.claudeSessionID(slot)
		}
	case protocol.ChatRuntimeAntigravity:
		sessionID = state.ACPSessionID
	}
	if sessionID == "" {
		return nil
	}
	return &protocol.TaskNativeBinding{Runtime: runtime, Slot: slot, SessionID: sessionID, CWD: cwd}
}

func (state orchestrationSessionState) taskBindingEndData(payload protocol.OrchestrationStartPayload, runtime, cwd string) *protocol.RunEndData {
	if binding := state.taskBinding(payload, runtime, cwd); binding != nil {
		return &protocol.RunEndData{NativeBinding: binding}
	}
	return nil
}

func (m *OrchestrationManager) runAntigravityTask(ctx context.Context, payload protocol.OrchestrationStartPayload, turnID, role, prompt string, state *orchestrationSessionState) (string, []RunnerToolEvent, error) {
	const cli = protocol.ChatRuntimeAntigravity
	if state == nil || state.ACPRunner == nil {
		return "", nil, errors.New("Antigravity requires a supported durable collaboration task")
	}
	cwd := m.cwd(payload)
	approvals := orchestrationApprovalRequester{manager: m, runID: payload.RunID, turnID: turnID, role: role, cli: cli, cwd: cwd}
	handle, err := state.ACPRunner.OpenSession(ctx, OpenSessionRequest{SID: payload.RunID, CWD: cwd, RemoteThreadID: state.ACPSessionID, Approvals: approvals})
	if err != nil {
		return "", nil, err
	}
	state.ACPSessionID = handle.ACPSessionID
	tools := []RunnerToolEvent{}
	toolStarts := map[string]time.Time{}
	result, err := state.ACPRunner.PromptSession(ctx, PromptSessionRequest{SID: payload.RunID, Content: prompt, RunID: payload.RunID, PromptID: turnID, Approvals: approvals}, func(update RunnerUpdate) {
		if update.Notice != nil {
			m.emit(payload.RunID, runnerNoticeOrchestrationEvent(turnID, role, cli, update.Notice))
		}
		if content := firstNonEmpty(update.Delta, update.Content); content != "" {
			m.emit(payload.RunID, protocol.OrchestrationEventPayload{Kind: "turn.delta", TurnID: turnID, Role: role, CLI: cli, Content: content})
		}
		if update.Tool != nil {
			stampToolTiming(update.Tool, toolStarts)
			m.emitTool(payload.RunID, turnID, role, cli, update.Tool)
			tools = append(tools, *update.Tool)
		}
	})
	if len(result.Usage) > 0 {
		m.recordNativeUsage(turnID, cli, "", result.Usage)
	}
	if err != nil && ctx.Err() == nil {
		// The transport can fail after the provider has accepted the prompt.
		// Keep its native ID and leave resubmission to an explicit action.
		err = fmt.Errorf("Antigravity prompt ended without a confirmed result: %w", err)
	}
	return strings.TrimSpace(result.Content), tools, err
}
