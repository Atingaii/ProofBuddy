package hub

import (
	"context"
	"strings"

	"github.com/tencent/codex-bridge/internal/protocol"
)

const (
	defaultAssistantMessageBytes = 4 << 20
	maxAssistantBufferBytes      = 64 << 20
	maxAssistantBufferedSessions = 1024
	assistantTruncationNotice    = "\n\n[truncated by hub]"
)

type assistantBuffer struct {
	agentID   string
	runID     string
	content   strings.Builder
	truncated bool
}

func (s *Server) assistantMessageLimit() int64 {
	if limit := s.cfg.Hub.MaxAssistantMessageBytes; limit > 0 {
		return limit
	}
	return defaultAssistantMessageBytes
}

func (s *Server) appendAssistantDelta(ctx context.Context, agentID, sid string, payload protocol.SessionUpdatePayload) {
	part := payload.Delta
	if part == "" {
		part = payload.Content
	}
	if part == "" {
		return
	}
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	buffer := s.buffers[sid]
	if buffer == nil || (payload.RunID != "" && buffer.runID != payload.RunID) {
		active, err := s.store.ActiveRunBySession(ctx, sid)
		if err != nil || (payload.RunID != "" && active.ID != payload.RunID) || (payload.PromptID != "" && active.PromptID != payload.PromptID) {
			return
		}
		if buffer != nil {
			s.dropAssistantBuffer(sid, buffer)
		}
		if len(s.buffers) >= maxAssistantBufferedSessions || s.bufferBytes >= maxAssistantBufferBytes {
			return
		}
		buffer = &assistantBuffer{agentID: agentID, runID: active.ID}
		s.buffers[sid] = buffer
	} else if payload.Delta == "" {
		s.bufferBytes -= int64(buffer.content.Len())
		buffer.content.Reset()
		buffer.truncated = false
	}
	remaining := min(s.assistantMessageLimit()-int64(buffer.content.Len()), maxAssistantBufferBytes-s.bufferBytes)
	accepted := min(int64(len(part)), remaining)
	if accepted < int64(len(part)) {
		buffer.truncated = true
	}
	if accepted > 0 {
		buffer.content.WriteString(part[:accepted])
		s.bufferBytes += accepted
	}
}

func (s *Server) consumeAssistantBuffer(sid, runID string) (string, bool) {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	buffer := s.buffers[sid]
	if buffer == nil || buffer.runID != runID {
		return "", false
	}
	s.dropAssistantBuffer(sid, buffer)
	return buffer.content.String(), buffer.truncated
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
