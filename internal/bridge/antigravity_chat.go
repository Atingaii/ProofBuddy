package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/providerprobe"
)

const antigravityACPMinimumVersion = "1.5.0"

func antigravityChatCommand(cfg *config.Config) (string, error) {
	if !cfg.Bridge.ACP.AntigravityEnabled || approvalMode(cfg) != "review-required" {
		return "", errors.New("Antigravity chat is not enabled in the machine's review-required configuration")
	}
	command, err := exec.LookPath("agy")
	if err != nil {
		return "", errors.New("Antigravity CLI (agy) is not available on this machine")
	}
	if !antigravityReviewPolicyConfigured() {
		return "", errors.New("Antigravity native settings must set toolPermission to request-review or strict")
	}
	return command, nil
}

func antigravityChatAvailable(cfg *config.Config) (bool, string) {
	command, err := antigravityChatCommand(cfg)
	if err != nil {
		return false, err.Error()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	output, err := bridgeCommand(ctx, command, "--version").Output()
	if err != nil || !userInputVersionAtLeast(strings.TrimSpace(string(output)), antigravityACPMinimumVersion) {
		return false, "Antigravity ACP requires a verified agy version of at least " + antigravityACPMinimumVersion
	}
	return true, ""
}

func antigravityOrchestrationCommand(cfg *config.Config) (string, error) {
	command, err := antigravityChatCommand(cfg)
	if err != nil {
		return "", err
	}
	if err := verifyAntigravityWorkerMCP(cfg.Bridge.HubURL); err != nil {
		return "", err
	}
	return command, nil
}

func verifyAntigravityWorkerMCP(hubURL string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(filepath.Join(home, ".gemini", "config", "mcp_config.json"))
	if errors.Is(err, os.ErrNotExist) || (err == nil && len(data) == 0) {
		return nil
	}
	var config struct {
		Servers map[string]struct {
			Disabled  bool   `json:"disabled"`
			ServerURL string `json:"serverUrl"`
		} `json:"mcpServers"`
	}
	if err != nil || json.Unmarshal(data, &config) != nil {
		return errors.New("managed Antigravity cannot verify its native MCP configuration")
	}
	hub, _ := url.Parse(hubURL)
	for name, server := range config.Servers {
		if server.Disabled {
			continue
		}
		remote, _ := url.Parse(server.ServerURL)
		sameHub := hub != nil && remote != nil && providerprobe.SameOrigin(hubURL, server.ServerURL) &&
			strings.TrimRight(remote.Path, "/") == strings.TrimRight(hub.Path, "/")+"/mcp"
		name = strings.ToLower(strings.TrimSpace(name))
		if sameHub || name == "proofbuddy" || name == "proofbridge" {
			return errors.New("managed Antigravity requires its local ProofBuddy MCP entry to be disabled")
		}
	}
	return nil
}

// Antigravity's machine-wide tool policy can override its per-session default
// mode. Do not offer browser review over an opaque auto-approval policy.
func antigravityReviewPolicyConfigured() bool {
	home, err := os.UserHomeDir()
	if err != nil {
		return false
	}
	data, err := os.ReadFile(filepath.Join(home, ".gemini", "antigravity-cli", "settings.json"))
	if err != nil {
		return false
	}
	var settings struct {
		ToolPermission string `json:"toolPermission"`
	}
	if err := json.Unmarshal(data, &settings); err != nil {
		return false
	}
	return settings.ToolPermission == "request-review" || settings.ToolPermission == "strict"
}
