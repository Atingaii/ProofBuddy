package bridge

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestRuntimeAssetsPersistAtomicallyAndKeepLocalCredentialsOutOfFiles(t *testing.T) {
	cfg := config.Default()
	cfg.Bridge.MachineIDFile = filepath.Join(t.TempDir(), "machine-id")
	t.Setenv("PROOFBUDDY_MCP_TEAM", "fixture-local-value")
	t.Setenv("PROOFBUDDY_MCP_TEAM_URL", "https://example.invalid/mcp")
	assets := protocol.RuntimeAssets{
		MCPServers: []protocol.RuntimeMCPServer{{ID: "team", URL: "https://example.invalid/mcp", BearerEnv: "PROOFBUDDY_MCP_TEAM"}},
		Skills:     []protocol.RuntimeSkill{{ID: "team-guide", Markdown: "---\nname: Team guide\ndescription: Review style\n---\nKnown version one."}},
	}
	first := protocol.RuntimeAssetsSyncPayload{Revision: 1, Digest: assets.Digest(), Assets: assets}
	if err := applyRuntimeAssets(&cfg, first); err != nil {
		t.Fatal(err)
	}
	if err := applyRuntimeAssets(&cfg, first); err != nil {
		t.Fatalf("identical retry: %v", err)
	}
	active, err := loadNativeRuntimeAssets(&cfg)
	if err != nil || active.Revision != 1 || len(active.MCP) != 1 || active.MCP[0].Headers[0].Value != "Bearer fixture-local-value" {
		t.Fatalf("native consumer did not read its snapshot: %#v, %v", active, err)
	}
	skill, err := os.ReadFile(filepath.Join(active.Skills, "team-guide", "SKILL.md"))
	if err != nil || !strings.Contains(string(skill), "version one") {
		t.Fatalf("materialized skill = %q, %v", skill, err)
	}
	saved, err := os.ReadFile(filepath.Join(runtimeAssetsRoot(&cfg), "active.json"))
	if err != nil || strings.Contains(string(saved), "fixture-local-value") {
		t.Fatalf("credentials entered runtime asset JSON or read failed: %v", err)
	}
	changedEndpoint := protocol.RuntimeAssets{MCPServers: []protocol.RuntimeMCPServer{{
		ID: "team", URL: "https://example.invalid/other", BearerEnv: "PROOFBUDDY_MCP_TEAM",
	}}}
	if err := applyRuntimeAssets(&cfg, protocol.RuntimeAssetsSyncPayload{Revision: 2, Digest: changedEndpoint.Digest(), Assets: changedEndpoint}); err == nil {
		t.Fatal("credential binding accepted a different endpoint")
	}
	broken := protocol.RuntimeAssets{MCPServers: []protocol.RuntimeMCPServer{{ID: "new", URL: "https://example.invalid/mcp", BearerEnv: "PROOFBUDDY_MCP_UNSET"}}}
	if err := applyRuntimeAssets(&cfg, protocol.RuntimeAssetsSyncPayload{Revision: 2, Digest: broken.Digest(), Assets: broken}); err == nil {
		t.Fatal("invalid replacement was applied")
	}
	active, err = loadNativeRuntimeAssets(&cfg)
	if err != nil || active.Revision != 1 {
		t.Fatalf("failed update replaced the active revision: %#v, %v", active, err)
	}
	cleared := protocol.RuntimeAssets{}
	if err := applyRuntimeAssets(&cfg, protocol.RuntimeAssetsSyncPayload{Revision: 3, Digest: cleared.Digest(), Assets: cleared}); err != nil {
		t.Fatal(err)
	}
	if err := applyRuntimeAssets(&cfg, first); err == nil {
		t.Fatal("older revision was replayed over a removal")
	}
	active, err = loadNativeRuntimeAssets(&cfg)
	if err != nil || active.Revision != 3 || len(active.MCP) != 0 || active.Skills != "" {
		t.Fatalf("cleared snapshot = %#v, %v", active, err)
	}
}
