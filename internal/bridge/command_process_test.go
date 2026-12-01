package bridge

import "testing"

func TestBridgeCommandKeepsOnlyChildCredentials(t *testing.T) {
	t.Setenv("PROOFBUDDY_MCP_TEST", "fixture-value")
	t.Setenv("PROOFBUDDY_MCP_TEST_URL", "https://example.test/mcp")
	t.Setenv("BRIDGE_TOKEN", "fixture-link-token")
	t.Setenv("JWT_SECRET", "fixture-hub-signing-key")
	t.Setenv("SMTP_PASSWORD", "fixture-mail-password")
	t.Setenv("CODEX_BRIDGE_ENV_FILE", "fixture-env-path")
	t.Setenv("OPENAI_API_KEY", "fixture-provider-credential")
	cmd := bridgeCommand(t.Context(), "/bin/sh", "-c", `
		test -z "${PROOFBUDDY_MCP_TEST+x}${PROOFBUDDY_MCP_TEST_URL+x}${BRIDGE_TOKEN+x}${JWT_SECRET+x}${SMTP_PASSWORD+x}${CODEX_BRIDGE_ENV_FILE+x}" &&
		test "$OPENAI_API_KEY" = fixture-provider-credential`)
	if err := cmd.Run(); err != nil {
		t.Fatalf("child process received the wrong scope of environment: %v", err)
	}
}
