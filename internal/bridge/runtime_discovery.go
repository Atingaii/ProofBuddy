package bridge

import (
	"os"
	"path/filepath"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

func discoverNativeRuntimes(cfg *config.Config) *protocol.RuntimeDiscovery {
	home, _ := os.UserHomeDir()
	candidates := []struct {
		provider string
		commands []string
	}{
		{"antigravity", []string{"agy"}},
		{"claude", []string{bridgeClaudePath(cfg)}},
		{"codebuddy", []string{"codebuddy"}},
		{"codex", []string{bridgeCodexPath(cfg)}},
		{"copilot", []string{"copilot"}},
		{"cursor", []string{"cursor-agent"}},
		{"gemini", []string{"gemini"}},
		{"grok", []string{"grok", "grok-build"}},
		{"opencode", []string{"opencode"}},
		{"pi", []string{"pi"}},
	}
	result := &protocol.RuntimeDiscovery{Version: protocol.RuntimeDiscoveryVersion, Detected: []string{}}
	for _, candidate := range candidates {
		for _, command := range candidate.commands {
			inUserBin := home != "" && filepath.Base(command) == command &&
				commandAvailable(filepath.Join(home, ".local", "bin", command))
			if commandAvailable(command) || inUserBin {
				result.Detected = append(result.Detected, candidate.provider)
				break
			}
		}
	}
	return result
}
