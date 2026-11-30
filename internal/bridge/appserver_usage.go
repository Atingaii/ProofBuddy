package bridge

import (
	"encoding/json"

	"github.com/tencent/codex-bridge/internal/protocol"
)

type appServerUsageAccumulator struct {
	previous protocol.CodexChatUsage
	sum      protocol.CodexChatUsage
	observed bool
}

func (a *appServerUsageAccumulator) observe(payload any) json.RawMessage {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil
	}
	var update struct {
		Total protocol.CodexChatUsage `json:"total"`
		Last  protocol.CodexChatUsage `json:"last"`
	}
	if json.Unmarshal(raw, &update) != nil {
		return nil
	}
	last, current, previous := update.Last, update.Total, a.previous
	if last.Input == nil && last.Cached == nil && last.CacheWrite == nil && last.Output == nil && last.Reasoning == nil {
		return nil
	}
	if codexCounterReset(previous.Input, current.Input) ||
		codexCounterReset(previous.Cached, current.Cached) ||
		codexCounterReset(previous.CacheWrite, current.CacheWrite) ||
		codexCounterReset(previous.Output, current.Output) ||
		codexCounterReset(previous.Reasoning, current.Reasoning) {
		previous = protocol.CodexChatUsage{}
	}
	a.sum.Source = protocol.ChatUsageCodexAppServerTurn
	a.sum.Input = a.counter(a.sum.Input, last.Input, previous.Input, current.Input)
	a.sum.Cached = a.counter(a.sum.Cached, last.Cached, previous.Cached, current.Cached)
	a.sum.CacheWrite = a.counter(a.sum.CacheWrite, last.CacheWrite, previous.CacheWrite, current.CacheWrite)
	a.sum.Output = a.counter(a.sum.Output, last.Output, previous.Output, current.Output)
	a.sum.Reasoning = a.counter(a.sum.Reasoning, last.Reasoning, previous.Reasoning, current.Reasoning)
	a.previous = current
	a.observed = true
	result, _ := json.Marshal(a.sum)
	return result
}

func codexCounterReset(previous, current *int64) bool {
	return protocol.ValidChatTurnCounter(previous) && protocol.ValidChatTurnCounter(current) && *current < *previous
}

func (a *appServerUsageAccumulator) counter(sum, last, previous, current *int64) *int64 {
	if !a.observed {
		// Opening or resuming a thread can replay older cumulative usage. A
		// fresh accumulator only starts with this turn's first increment.
		if protocol.ValidChatTurnCounter(last) {
			return last
		}
		return nil
	}
	if sum == nil {
		return nil
	}
	delta := last
	if protocol.ValidChatTurnCounter(previous) && protocol.ValidChatTurnCounter(current) {
		difference := *current - *previous
		delta = &difference
	}
	if !protocol.ValidChatTurnCounter(delta) {
		return nil
	}
	total := *sum + *delta
	if !protocol.ValidChatTurnCounter(&total) {
		return nil
	}
	return &total
}
