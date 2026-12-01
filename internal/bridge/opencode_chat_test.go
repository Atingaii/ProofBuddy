package bridge

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestOpenCodeExposesOnlySupportedReviewRuntime(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("OPENCODE_CONFIG_CONTENT", "")
	path := filepath.Join(dir, "opencode")
	writeVersion := func(version string) {
		t.Helper()
		if err := os.WriteFile(path, []byte("#!/bin/sh\nprintf '%s\n' '"+version+"'\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	cfg := config.Default()
	writeVersion("opencode v2.4.2")
	if capability := BridgeCapabilities(&cfg).Chat[protocol.ChatRuntimeOpenCode]; capability.Available || capability.BrowserApproval {
		t.Fatalf("unverified release was advertised: %#v", capability)
	}
	writeVersion("opencode v2.4.3")
	if capability := BridgeCapabilities(&cfg).Chat[protocol.ChatRuntimeOpenCode]; !capability.Available || !capability.BrowserApproval || capability.ApprovalMode != "review-required" {
		t.Fatalf("verified release capability: %#v", capability)
	}
	cfg.Bridge.ApprovalPolicy = "never"
	cfg.Bridge.Sandbox = "danger-full-access"
	if capability := BridgeCapabilities(&cfg).Chat[protocol.ChatRuntimeOpenCode]; capability.Available || capability.BrowserApproval {
		t.Fatalf("incorrect auto-approval capability: %#v", capability)
	}
}

func TestOpenCodeEmbeddedPolicyPreservesProviderSettings(t *testing.T) {
	preset := `{"model":"test/model","agents":{"existing":{"mode":"primary"}}}`
	t.Setenv("OPENCODE_CONFIG_CONTENT", preset)
	env, err := openCodeReviewEnvironment("/managed/skills")
	if err != nil {
		t.Fatal(err)
	}
	var settings struct {
		DefaultAgent string                     `json:"default_agent"`
		Agents       map[string]json.RawMessage `json:"agents"`
		Model        string                     `json:"model"`
		Skills       []string                   `json:"skills"`
	}
	last := strings.TrimPrefix(env[len(env)-1], "OPENCODE_CONFIG_CONTENT=")
	if err := json.Unmarshal([]byte(last), &settings); err != nil || settings.DefaultAgent != openCodeReviewAgent || settings.Model != "test/model" || len(settings.Agents["existing"]) == 0 || len(settings.Agents[openCodeReviewAgent]) == 0 || len(settings.Skills) != 1 || settings.Skills[0] != "/managed/skills" {
		t.Fatalf("OpenCode process policy = %s, %v", last, err)
	}
	if os.Getenv("OPENCODE_CONFIG_CONTENT") != preset {
		t.Fatal("native process override changed the Bridge environment")
	}
	t.Setenv("OPENCODE_CONFIG_CONTENT", "not JSON")
	if _, err = openCodeReviewEnvironment(""); err == nil {
		t.Fatal("ambiguous OpenCode configuration passed")
	}
}
