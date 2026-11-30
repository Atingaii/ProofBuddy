package protocol

const (
	ChatUsageCodexAppServerTurn = "codex-app-server-turn"
	ChatUsageAntigravityACPTurn = "antigravity-acp-turn"
	ChatUsageOpenCodeACPTurn    = "opencode-acp-turn"
)

// CodexChatUsage is a turn-scoped snapshot. Input includes cached input and
// output includes reasoning. Missing counters are distinct from reported zero.
type CodexChatUsage struct {
	Source     string `json:"source,omitempty"`
	Model      string `json:"model,omitempty"`
	Input      *int64 `json:"inputTokens,omitempty"`
	Cached     *int64 `json:"cachedInputTokens,omitempty"`
	CacheWrite *int64 `json:"cacheWriteInputTokens,omitempty"`
	Output     *int64 `json:"outputTokens,omitempty"`
	Reasoning  *int64 `json:"reasoningOutputTokens,omitempty"`
}

// AntigravityChatUsage follows the native ACP prompt response. Here Input is
// already uncached and Output includes the reported Thought counter.
type AntigravityChatUsage struct {
	Source     string `json:"source,omitempty"`
	Input      *int64 `json:"inputTokens,omitempty"`
	CacheRead  *int64 `json:"cachedReadTokens,omitempty"`
	CacheWrite *int64 `json:"cachedWriteTokens,omitempty"`
	Output     *int64 `json:"outputTokens,omitempty"`
	Thought    *int64 `json:"thoughtTokens,omitempty"`
	Total      *int64 `json:"totalTokens,omitempty"`
}

// OpenCode reports uncached input and visible output separately from cache and
// reasoning for the prompt's model calls. Older Bridges only preserved three
// fields, so Breakdown records that all optional native fields were captured.
type OpenCodeChatUsage struct {
	Source     string `json:"source,omitempty"`
	Breakdown  bool   `json:"breakdown,omitempty"`
	Input      *int64 `json:"inputTokens,omitempty"`
	Output     *int64 `json:"outputTokens,omitempty"`
	CacheRead  *int64 `json:"cachedReadTokens,omitempty"`
	CacheWrite *int64 `json:"cachedWriteTokens,omitempty"`
	Thought    *int64 `json:"thoughtTokens,omitempty"`
	Total      *int64 `json:"totalTokens,omitempty"`
}

// Bound the counters before combining them so even the sum across a page of
// turns remains an exact JavaScript integer.
func ValidChatTurnCounter(value *int64) bool {
	return value != nil && *value >= 0 && *value <= (1<<53-1)/1024
}
