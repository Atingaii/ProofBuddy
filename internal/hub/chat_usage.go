package hub

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/serverutil"
	"github.com/tencent/codex-bridge/internal/store"
)

const (
	chatUsageComplete    = "complete"
	chatUsagePartial     = "partial"
	chatUsageUnavailable = "unavailable"
)

type chatUsageTokens struct {
	Input         *int64 `json:"inputTokens"`
	InputUncached *int64 `json:"inputUncachedTokens"`
	CacheRead     *int64 `json:"cacheReadTokens"`
	CacheWrite    *int64 `json:"cacheWriteTokens"`
	Output        *int64 `json:"outputTokens"`
	Reasoning     *int64 `json:"reasoningTokens"`
	Total         *int64 `json:"totalTokens"`
}

type chatUsageTurn struct {
	RunID      string          `json:"runId"`
	PromptID   string          `json:"promptId"`
	Status     string          `json:"status"`
	CreatedAt  int64           `json:"createdAt"`
	FinishedAt int64           `json:"finishedAt"`
	Model      *string         `json:"model"`
	Source     *string         `json:"source"`
	UsageState string          `json:"usageState"`
	Tokens     chatUsageTokens `json:"tokens"`
}

type chatUsageSummary struct {
	TurnCount        int             `json:"turnCount"`
	UnknownTurnCount int             `json:"unknownTurnCount"`
	PartialTurnCount int             `json:"partialTurnCount"`
	KnownTokens      chatUsageTokens `json:"knownTokens"`
}

type chatUsagePage struct {
	Turns      []chatUsageTurn  `json:"turns"`
	Summary    chatUsageSummary `json:"summary"`
	NextCursor string           `json:"nextCursor"`
}

type chatUsageCursor struct {
	Version   int    `json:"v"`
	SessionID string `json:"sid"`
	CreatedAt int64  `json:"at"`
	RunID     string `json:"id"`
}

func (s *Server) handleChatUsage(w http.ResponseWriter, r *http.Request, uid string) {
	ctx, cancel := context.WithTimeout(r.Context(), orchestrationStatsTimeout)
	defer cancel()
	r = r.WithContext(ctx)
	sid := r.PathValue("sid")
	if _, err := s.store.SessionByID(ctx, sid, uid); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			serverutil.WriteError(w, http.StatusNotFound, "NOT_FOUND", "session not found")
		} else {
			writeUsageReadError(w, r, "failed to load chat session")
		}
		return
	}
	query := r.URL.Query()
	limit := 100
	if query.Has("limit") {
		parsed, err := strconv.Atoi(query.Get("limit"))
		if err != nil || parsed < 1 || parsed > 200 {
			serverutil.WriteError(w, http.StatusBadRequest, "INVALID_LIMIT", "limit must be between 1 and 200")
			return
		}
		limit = parsed
	}
	cursor := chatUsageCursor{Version: 1, SessionID: sid, CreatedAt: math.MaxInt64}
	if value := query.Get("cursor"); value != "" {
		var err error
		cursor, err = decodeChatUsageCursor(sid, value)
		if err != nil {
			serverutil.WriteError(w, http.StatusBadRequest, "INVALID_CURSOR", err.Error())
			return
		}
	}
	runs, err := s.store.ListChatUsageRuns(ctx, sid, cursor.CreatedAt, cursor.RunID, limit+1)
	if err != nil {
		writeUsageReadError(w, r, "failed to load chat statistics")
		return
	}
	page := chatUsagePage{Turns: make([]chatUsageTurn, 0, min(limit, len(runs)))}
	if len(runs) > limit {
		runs = runs[:limit]
		last := runs[len(runs)-1]
		raw, _ := json.Marshal(chatUsageCursor{Version: 1, SessionID: sid, CreatedAt: last.CreatedAt, RunID: last.ID})
		page.NextCursor = base64.RawURLEncoding.EncodeToString(raw)
	}
	for _, run := range runs {
		turn := projectChatUsage(run)
		page.Turns = append(page.Turns, turn)
		page.Summary.add(turn)
	}
	serverutil.WriteJSON(w, http.StatusOK, page)
}

func decodeChatUsageCursor(sid, value string) (chatUsageCursor, error) {
	var cursor chatUsageCursor
	if len(value) <= 512 {
		raw, err := base64.RawURLEncoding.DecodeString(value)
		if err == nil && json.Unmarshal(raw, &cursor) == nil && cursor.Version == 1 &&
			cursor.SessionID == sid && cursor.CreatedAt > 0 && cursor.RunID != "" {
			return cursor, nil
		}
	}
	return chatUsageCursor{}, errors.New("invalid cursor for this chat")
}

func projectChatUsage(run store.Run) chatUsageTurn {
	turn := chatUsageTurn{
		RunID: run.ID, PromptID: run.PromptID, Status: run.Status,
		CreatedAt: run.CreatedAt, FinishedAt: run.FinishedAt, UsageState: chatUsageUnavailable,
	}
	var provenance struct {
		Source  string `json:"source"`
		Model   string `json:"model"`
		Partial bool   `json:"partial"`
	}
	raw := []byte(run.UsageJSON)
	if json.Unmarshal(raw, &provenance) != nil {
		return turn
	}
	var consistent bool
	switch provenance.Source {
	case protocol.ChatUsageCodexAppServerTurn:
		var native protocol.CodexChatUsage
		if json.Unmarshal(raw, &native) == nil {
			turn.Tokens = codexChatTokens(native)
			consistent = true
		}
	case protocol.ChatUsageAntigravityACPTurn:
		var native protocol.AntigravityChatUsage
		if json.Unmarshal(raw, &native) == nil {
			turn.Tokens, consistent = antigravityChatTokens(native)
		}
	case protocol.ChatUsageOpenCodeACPTurn:
		var native protocol.OpenCodeChatUsage
		if json.Unmarshal(raw, &native) == nil {
			turn.Tokens, consistent = openCodeChatTokens(native)
		}
	default:
		return turn
	}
	turn.Source = &provenance.Source
	if model := strings.TrimSpace(provenance.Model); model != "" && len(model) <= 256 {
		turn.Model = &model
	}
	tokens := turn.Tokens
	if tokens.Input != nil || tokens.InputUncached != nil || tokens.CacheRead != nil || tokens.CacheWrite != nil ||
		tokens.Output != nil || tokens.Reasoning != nil || tokens.Total != nil {
		turn.UsageState = chatUsagePartial
	}
	if consistent && run.Status == store.RunSucceeded && !provenance.Partial && tokens.Total != nil && tokens.InputUncached != nil &&
		tokens.CacheRead != nil && tokens.CacheWrite != nil && tokens.Output != nil && tokens.Reasoning != nil {
		turn.UsageState = chatUsageComplete
	}
	return turn
}

func codexChatTokens(native protocol.CodexChatUsage) chatUsageTokens {
	tokens := chatUsageTokens{
		Input:      reportedChatCounter(native.Input),
		CacheRead:  reportedChatCounter(native.Cached),
		CacheWrite: reportedChatCounter(native.CacheWrite),
		Output:     reportedChatCounter(native.Output),
		Reasoning:  reportedChatCounter(native.Reasoning),
	}
	if tokens.Input != nil && tokens.CacheRead != nil {
		if *tokens.CacheRead > *tokens.Input {
			tokens.CacheRead = nil
		} else {
			uncached := *tokens.Input - *tokens.CacheRead
			tokens.InputUncached = &uncached
		}
	}
	tokens.Total = sumChatCounters(tokens.Input, tokens.CacheWrite, tokens.Output)
	tokens.keepReasoningWithinOutput()
	return tokens
}

func antigravityChatTokens(native protocol.AntigravityChatUsage) (chatUsageTokens, bool) {
	tokens := chatUsageTokens{
		InputUncached: reportedChatCounter(native.Input),
		CacheRead:     reportedChatCounter(native.CacheRead),
		CacheWrite:    reportedChatCounter(native.CacheWrite),
		Output:        reportedChatCounter(native.Output),
		Reasoning:     reportedChatCounter(native.Thought),
		Total:         reportedChatCounter(native.Total),
	}
	tokens.Input = sumChatCounters(tokens.InputUncached, tokens.CacheRead)
	tokens.keepReasoningWithinOutput()
	total := sumChatCounters(tokens.Input, tokens.CacheWrite, tokens.Output)
	if tokens.Total == nil {
		tokens.Total = total
	}
	return tokens, total != nil && *total == *tokens.Total
}

func openCodeChatTokens(native protocol.OpenCodeChatUsage) (chatUsageTokens, bool) {
	input, output, total := reportedChatCounter(native.Input), reportedChatCounter(native.Output), reportedChatCounter(native.Total)
	if !native.Breakdown {
		return chatUsageTokens{Input: input, Output: output, Total: total}, false
	}
	tokens := chatUsageTokens{
		InputUncached: input,
		CacheRead:     reportedChatCounter(native.CacheRead),
		CacheWrite:    reportedChatCounter(native.CacheWrite),
		Reasoning:     reportedChatCounter(native.Thought),
		Total:         total,
	}
	// OpenCode omits zero optional buckets. Recover those zeros only when the
	// native total independently reconciles all reported components.
	var zero int64
	cacheRead, cacheWrite, reasoning := tokens.CacheRead, tokens.CacheWrite, tokens.Reasoning
	if native.CacheRead == nil {
		cacheRead = &zero
	}
	if native.CacheWrite == nil {
		cacheWrite = &zero
	}
	if native.Thought == nil {
		reasoning = &zero
	}
	sum := sumChatCounters(input, output, cacheRead, cacheWrite, reasoning)
	consistent := total != nil && sum != nil && *total == *sum
	if consistent {
		tokens.CacheRead, tokens.CacheWrite, tokens.Reasoning = cacheRead, cacheWrite, reasoning
	}
	tokens.Input = sumChatCounters(input, tokens.CacheRead)
	tokens.Output = sumChatCounters(output, tokens.Reasoning)
	return tokens, consistent
}

func (tokens *chatUsageTokens) keepReasoningWithinOutput() {
	if tokens.Reasoning != nil && tokens.Output != nil && *tokens.Reasoning > *tokens.Output {
		tokens.Reasoning = nil
	}
}

func sumChatCounters(values ...*int64) *int64 {
	total := int64(0)
	for _, value := range values {
		if value == nil {
			return nil
		}
		total += *value
	}
	return &total
}

func reportedChatCounter(value *int64) *int64 {
	if protocol.ValidChatTurnCounter(value) {
		return value
	}
	return nil
}

func (s *chatUsageSummary) add(turn chatUsageTurn) {
	s.TurnCount++
	switch turn.UsageState {
	case chatUsageUnavailable:
		s.UnknownTurnCount++
	case chatUsagePartial:
		s.PartialTurnCount++
	}
	addKnownChatCounter(&s.KnownTokens.Input, turn.Tokens.Input)
	addKnownChatCounter(&s.KnownTokens.InputUncached, turn.Tokens.InputUncached)
	addKnownChatCounter(&s.KnownTokens.CacheRead, turn.Tokens.CacheRead)
	addKnownChatCounter(&s.KnownTokens.CacheWrite, turn.Tokens.CacheWrite)
	addKnownChatCounter(&s.KnownTokens.Output, turn.Tokens.Output)
	addKnownChatCounter(&s.KnownTokens.Reasoning, turn.Tokens.Reasoning)
	addKnownChatCounter(&s.KnownTokens.Total, turn.Tokens.Total)
}

func addKnownChatCounter(total **int64, value *int64) {
	if value == nil {
		return
	}
	if *total == nil {
		*total = new(int64)
	}
	**total += *value
}
