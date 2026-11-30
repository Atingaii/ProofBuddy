package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
)

const openCodeReviewAgent = "proofbuddy-bridge-review"

func openCodeChatCommand(cfg *config.Config) (string, error) {
	if approvalMode(cfg) != "review-required" {
		return "", errors.New("OpenCode chat requires a review-required Bridge")
	}
	command, err := exec.LookPath("opencode")
	if err != nil {
		return "", errors.New("OpenCode CLI is not available on this machine")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	version, err := exec.CommandContext(ctx, command, "--version").Output()
	value := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(string(version)), "opencode "), "v")
	if err != nil || !strings.HasPrefix(value, "2.") || !userInputVersionAtLeast(value, "2.4.3") {
		return "", errors.New("OpenCode ACP requires a verified version from V2.4.3 onwards in the V2 release line")
	}
	if _, err := openCodeReviewEnvironment(""); err != nil {
		return "", err
	}
	return command, nil
}

func openCodeReviewEnvironment(skillDir string) ([]string, error) {
	settings := map[string]json.RawMessage{}
	if content := os.Getenv("OPENCODE_CONFIG_CONTENT"); content != "" {
		if json.Unmarshal([]byte(content), &settings) != nil || settings == nil {
			return nil, errors.New("OpenCode process configuration must be a JSON object to enable browser review")
		}
	}
	agents := map[string]json.RawMessage{}
	if raw := settings["agents"]; len(raw) > 0 && (json.Unmarshal(raw, &agents) != nil || agents == nil) {
		return nil, errors.New("OpenCode process agent configuration must be a JSON object")
	}
	agents[openCodeReviewAgent] = json.RawMessage(`{"mode":"primary","permissions":[
		{"action":"*","resource":"*","effect":"ask"},
		{"action":"read","resource":"*","effect":"allow"},
		{"action":"subagent","resource":"*","effect":"deny"}
	]}`)
	settings["agents"], _ = json.Marshal(agents)
	settings["default_agent"], _ = json.Marshal(openCodeReviewAgent)
	if skillDir != "" {
		var paths []string
		if raw := settings["skills"]; len(raw) > 0 && json.Unmarshal(raw, &paths) != nil {
			return nil, errors.New("OpenCode process skill settings must be a list of sources")
		}
		settings["skills"], _ = json.Marshal(append(paths, skillDir))
	}
	raw, err := json.Marshal(settings)
	if err != nil {
		return nil, errors.New("OpenCode could not prepare the process-local review configuration")
	}
	return append(os.Environ(), "OPENCODE_CONFIG_CONTENT="+string(raw)), nil
}
