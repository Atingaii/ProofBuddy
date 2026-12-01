package bridge

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestDiscoveredAntigravityNeedsNativeReviewPolicy(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", home)
	bin := filepath.Join(home, "agy")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\nprintf '1.5.20\\n'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	settings := filepath.Join(home, ".gemini", "antigravity-cli", "settings.json")
	if err := os.MkdirAll(filepath.Dir(settings), 0o700); err != nil {
		t.Fatal(err)
	}
	cfg := config.Default()
	cfg.Bridge.ACP.AntigravityEnabled = true
	for _, tc := range []struct {
		permission string
		want       bool
	}{
		{"", false},
		{"always-proceed", false},
		{"proceed-in-sandbox", false},
		{"request-review", true},
		{"strict", true},
	} {
		if err := os.WriteFile(settings, []byte(`{"toolPermission":"`+tc.permission+`"}`), 0o600); err != nil {
			t.Fatal(err)
		}
		caps := BridgeCapabilities(&cfg)
		got := caps.Chat[protocol.ChatRuntimeAntigravity]
		if got.Available != tc.want || got.BrowserApproval != tc.want || (got.Reason == "") != tc.want {
			t.Errorf("toolPermission %q reported capability %+v", tc.permission, got)
		}
		if len(caps.RuntimeDiscovery.Detected) != 1 || caps.RuntimeDiscovery.Detected[0] != protocol.ChatRuntimeAntigravity {
			t.Fatalf("installed runtime was lost from discovery: %+v", caps.RuntimeDiscovery)
		}
	}
}
