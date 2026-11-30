package hub

import (
	"context"
	"strings"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

const (
	defaultAssistantMessageBytes = 4 << 20
	maxAssistantBufferBytes      = 64 << 20
	maxAssistantBufferedSessions = 1024
	assistantTruncationNotice    = "\n\n[transcript truncated]"
)

type assistantBuffer struct {
	agentID   string
	runID     string
	promptID  string
	content   strings.Builder
	truncated bool
	lateStart bool
}

func (s *Server) assistantMessageLimit() int64 {
	if limit := s.cfg.Hub.MaxAssistantMessageBytes; limit > 0 {
		return limit
	}
	return defaultAssistantMessageBytes
}

func (s *Server) startAssistantBuffer(agentID, sid string, run store.Run) {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	if previous := s.buffers[sid]; previous != nil {
		s.dropAssistantBuffer(sid, previous)
	}
	if len(s.buffers) < maxAssistantBufferedSessions {
		s.buffers[sid] = &assistantBuffer{agentID: agentID, runID: run.ID, promptID: run.PromptID}
	}
}

func (s *Server) acceptAssistantUpdate(ctx context.Context, agentID, sid string, payload protocol.SessionUpdatePayload) bool {
	if payload.RunID == "" && payload.PromptID == "" {
		return false
	}
	part := payload.Delta
	if part == "" {
		part = payload.Content
	}
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	buffer := s.buffers[sid]
	if buffer == nil || !matchesChatTurn(payload, buffer.runID, buffer.promptID) {
		active, err := s.store.ActiveRunBySession(ctx, sid)
		if err != nil || !matchesChatTurn(payload, active.ID, active.PromptID) {
			return false
		}
		if part == "" {
			return true
		}
		if buffer != nil {
			s.dropAssistantBuffer(sid, buffer)
		}
		if len(s.buffers) >= maxAssistantBufferedSessions {
			return true
		}
		buffer = &assistantBuffer{agentID: agentID, runID: active.ID, promptID: active.PromptID, lateStart: payload.Delta != ""}
		s.buffers[sid] = buffer
	}
	if part == "" {
		return true
	}
	if payload.Delta == "" {
		s.bufferBytes -= int64(buffer.content.Len())
		buffer.content.Reset()
		buffer.truncated = false
		buffer.lateStart = false
	}
	if buffer.truncated {
		return true
	}
	remaining := min(s.assistantMessageLimit()-int64(buffer.content.Len()), maxAssistantBufferBytes-s.bufferBytes)
	accepted := protocol.ClipUTF8(part, int(remaining))
	buffer.truncated = len(accepted) < len(part)
	buffer.content.WriteString(accepted)
	s.bufferBytes += int64(len(accepted))
	return true
}

func matchesChatTurn(payload protocol.SessionUpdatePayload, runID, promptID string) bool {
	return (payload.RunID == "" || payload.RunID == runID) && (payload.PromptID == "" || payload.PromptID == promptID)
}

func (s *Server) consumeAssistantBuffer(sid, runID string) (string, bool) {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	buffer := s.buffers[sid]
	if buffer == nil || buffer.runID != runID {
		return "", false
	}
	s.dropAssistantBuffer(sid, buffer)
	return buffer.content.String(), buffer.truncated || buffer.lateStart
}

func (s *Server) currentAssistantBuffer(sid, runID string) string {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	if buffer := s.buffers[sid]; buffer != nil && buffer.runID == runID {
		return buffer.content.String()
	}
	return ""
}

func (s *Server) clearAssistantBuffer(sid, runID string) {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	if buffer := s.buffers[sid]; buffer != nil && (runID == "" || buffer.runID == runID) {
		s.dropAssistantBuffer(sid, buffer)
	}
}

func (s *Server) clearAssistantBuffersForAgent(agentID string) {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	for sid, buffer := range s.buffers {
		if buffer.agentID == agentID {
			s.dropAssistantBuffer(sid, buffer)
		}
	}
}

// dropAssistantBuffer requires buffersMu.
func (s *Server) dropAssistantBuffer(sid string, buffer *assistantBuffer) {
	s.bufferBytes -= int64(buffer.content.Len())
	delete(s.buffers, sid)
}
