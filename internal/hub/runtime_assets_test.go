package hub

import (
	"context"
	"net/http"
	"testing"

	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestRuntimeAssetsAuthorizeVersionAndAcknowledgeLatestRevision(t *testing.T) {
	s, st, uid, agent := newOrchestrationTestServer(t)
	ctx := context.Background()
	other, err := st.UpsertUser(ctx, "unrelated", "secret")
	if err != nil {
		t.Fatal(err)
	}
	conn := testBridgeConn(agent, 4)
	conn.capabilities.RuntimeAssetSync = protocol.RuntimeAssetSyncVersion
	s.pool.RegisterAgent(conn)
	t.Cleanup(func() { s.pool.UnregisterAgent(agent, conn) })
	path := "/api/agents/" + agent + "/runtime-assets"
	initial := getJSON(t, s, uid, path, http.StatusOK)
	if initial["status"] != "unconfigured" {
		t.Fatalf("initial runtime assets %#v", initial)
	}
	getJSON(t, s, other.ID, path, http.StatusNotFound)
	assets := protocol.RuntimeAssets{MCPServers: []protocol.RuntimeMCPServer{{ID: "docs", URL: "https://docs.example.invalid/mcp", BearerEnv: "PROOFBUDDY_MCP_DOCS"}},
		Skills: []protocol.RuntimeSkill{{ID: "standards", Markdown: "---\nname: Standards\ndescription: Review agreed standards\n---\nUse the team's style guide."}}}
	input := map[string]any{"baseRevision": 0, "assets": assets}
	authedJSON(t, s, other.ID, http.MethodPut, path, input, http.StatusNotFound)
	first := authedJSON(t, s, uid, http.MethodPut, path, input, http.StatusOK)
	if first["status"] != "pending" || first["revision"] != float64(1) || len(conn.send) != 0 {
		t.Fatalf("first asset write = %#v, frames queued = %d", first, len(conn.send))
	}
	conn = testBridgeConn(agent, 4)
	conn.capabilities.RuntimeAssetSync = protocol.RuntimeAssetSyncVersion
	conn.capabilities.RuntimeMCPCredentialBinding = true
	s.pool.RegisterAgent(conn)
	endpoint, err := st.AgentByID(ctx, agent)
	if err != nil {
		t.Fatal(err)
	}
	s.syncRuntimeAssetsForRegisteredAgent(ctx, endpoint, false)
	if len(conn.send) != 1 {
		t.Fatalf("binding-capable Bridge received %d asset frames", len(conn.send))
	}
	frame := <-conn.send
	firstSync, err := protocol.Decode[protocol.RuntimeAssetsSyncPayload](frame)
	if err != nil || frame.Type != protocol.TypeRuntimeAssetsSync || firstSync.Digest != firstSync.Assets.Digest() {
		t.Fatalf("dispatch = %#v, %v", firstSync, err)
	}
	authedJSON(t, s, uid, http.MethodPut, path, input, http.StatusConflict)
	input["baseRevision"] = 1
	input["assets"] = protocol.RuntimeAssets{}
	second := authedJSON(t, s, uid, http.MethodPut, path, input, http.StatusOK)
	if second["revision"] != float64(2) || len(conn.send) != 1 {
		t.Fatalf("second asset write = %#v, frames queued = %d", second, len(conn.send))
	}
	frame = <-conn.send
	secondSync, err := protocol.Decode[protocol.RuntimeAssetsSyncPayload](frame)
	if err != nil || secondSync.Revision != 2 || len(secondSync.Assets.Skills) != 0 || len(secondSync.Assets.MCPServers) != 0 {
		t.Fatalf("clear dispatch = %#v, %v", secondSync, err)
	}
	s.handleBridgeEnvelope(ctx, agent, protocol.MustEnvelope(protocol.TypeRuntimeAssetsAck, "", protocol.RuntimeAssetsAckPayload{Revision: 1, Digest: firstSync.Digest}))
	s.handleBridgeEnvelope(ctx, "foreign-agent", protocol.MustEnvelope(protocol.TypeRuntimeAssetsAck, "", protocol.RuntimeAssetsAckPayload{Revision: 2, Digest: secondSync.Digest}))
	if view := getJSON(t, s, uid, path, http.StatusOK); view["status"] != "pending" || view["appliedRevision"] != float64(0) {
		t.Fatalf("foreign or stale receipt advanced an asset snapshot: %#v", view)
	}
	s.handleBridgeEnvelope(ctx, agent, protocol.MustEnvelope(protocol.TypeRuntimeAssetsAck, "", protocol.RuntimeAssetsAckPayload{Revision: 2, Digest: secondSync.Digest}))
	if view := getJSON(t, s, uid, path, http.StatusOK); view["status"] != "applied" || view["appliedRevision"] != float64(2) {
		t.Fatalf("matching Bridge receipt was not recorded: %#v", view)
	}
}
