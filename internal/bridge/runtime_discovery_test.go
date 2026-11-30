package bridge

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestNativeRuntimeDiscoveryIsPassive(t *testing.T) {
	home := t.TempDir()
	path := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", path)
	userBin := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(userBin, 0o700); err != nil {
		t.Fatal(err)
	}

	marker := filepath.Join(home, "was-executed")
	fixture := []byte("#!/bin/sh\nprintf executed > \"" + marker + "\"\n")
	cfg := config.Default()
	cfg.Bridge.CodexPath = filepath.Join(home, "custom-codex")
	cfg.Bridge.ClaudePath = filepath.Join(home, "missing-claude")
	assertDiscovery := func(want []string) {
		t.Helper()
		got := discoverNativeRuntimes(&cfg)
		if got.Version != 1 || !reflect.DeepEqual(got.Detected, want) {
			t.Fatalf("discovered = %+v, want %v", got, want)
		}
	}
	assertDiscovery([]string{})

	for _, name := range []string{
		filepath.Join(path, "agy"),
		filepath.Join(path, "grok"),
		filepath.Join(userBin, "grok-build"),
		filepath.Join(userBin, "pi"),
		cfg.Bridge.CodexPath,
	} {
		if err := os.WriteFile(name, fixture, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(path, "opencode"), fixture, 0o600); err != nil {
		t.Fatal(err)
	}
	assertDiscovery([]string{"antigravity", "codex", "grok", "pi"})
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("discovery ran an executable, stat error = %v", err)
	}

	if err := os.Remove(filepath.Join(path, "agy")); err != nil {
		t.Fatal(err)
	}
	assertDiscovery([]string{"codex", "grok", "pi"})
}

func TestRuntimeDiscoveryKeepsEmptyResultDistinctFromLegacyBridge(t *testing.T) {
	raw, err := json.Marshal(protocol.BridgeCapabilities{
		RuntimeDiscovery: &protocol.RuntimeDiscovery{Version: 1, Detected: []string{}},
	})
	if err != nil || !strings.Contains(string(raw), `"runtimeDiscovery":{"version":1,"detected":[]}`) {
		t.Fatalf("empty inventory = %s, err = %v", raw, err)
	}
	var legacy protocol.BridgeCapabilities
	if err := json.Unmarshal([]byte(`{"runner":"echo"}`), &legacy); err != nil || legacy.RuntimeDiscovery != nil {
		t.Fatalf("legacy bridge inventory = %+v, err = %v", legacy.RuntimeDiscovery, err)
	}
}
