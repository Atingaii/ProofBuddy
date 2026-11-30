package hub

import "strings"

const (
	defaultAssistantMessageBytes = 4 << 20
	maxAssistantBufferBytes      = 64 << 20
	maxAssistantBufferedSessions = 1024
	assistantTruncationNotice    = "\n\n[truncated by hub]"
)

type assistantBuffer struct {
	agentID   string
	content   strings.Builder
	truncated bool
}

func (s *Server) assistantMessageLimit() int64 {
	if limit := s.cfg.Hub.MaxAssistantMessageBytes; limit > 0 {
		return limit
	}
	return defaultAssistantMessageBytes
}

func (s *Server) appendAssistantDelta(agentID, sid, delta, content string) {
	part := delta
	if part == "" {
		part = content
	}
	if part == "" {
		return
	}
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	buffer := s.buffers[sid]
	if buffer == nil {
		if len(s.buffers) >= maxAssistantBufferedSessions || s.bufferBytes >= maxAssistantBufferBytes {
			return
		}
		buffer = &assistantBuffer{agentID: agentID}
		s.buffers[sid] = buffer
	} else if delta == "" {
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

func (s *Server) consumeAssistantBuffer(sid string) string {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	buffer := s.buffers[sid]
	if buffer == nil {
		return ""
	}
	s.dropAssistantBuffer(sid, buffer)
	if buffer.truncated {
		return buffer.content.String() + assistantTruncationNotice
	}
	return buffer.content.String()
}

func (s *Server) currentAssistantBuffer(sid string) string {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	if buffer := s.buffers[sid]; buffer != nil {
		return buffer.content.String()
	}
	return ""
}

func (s *Server) clearAssistantBuffer(sid string) {
	s.buffersMu.Lock()
	defer s.buffersMu.Unlock()
	if buffer := s.buffers[sid]; buffer != nil {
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
