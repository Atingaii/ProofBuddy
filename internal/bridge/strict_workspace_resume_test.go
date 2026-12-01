package bridge

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/tencent/codex-bridge/internal/config"
)

func TestStrictWorkspaceResumeImportsOnlyTheIdentifiedNativeTranscript(t *testing.T) {
	home := t.TempDir()
	workspace := t.TempDir()
	legacyCodex := t.TempDir()
	legacyClaude := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_BRIDGE_RUNTIME_DIR", filepath.Join(home, "runtime"))
	t.Setenv("CODEX_HOME", legacyCodex)
	t.Setenv("CLAUDE_CONFIG_DIR", legacyClaude)
	cfg := config.Default()
	cfg.Bridge.CWD = workspace
	cfg.Bridge.StrictWorkspace = true
	const codexID = "5fcf90d9-a440-4240-9114-bb29cfd095ee"
	const otherID = "c5a94818-28ff-4682-8f17-7e5eab27bb5d"
	const claudeID = "dad3215f-d191-46ce-b780-33c334332adf"
	rollout := func(id string) string {
		return filepath.Join("sessions", "2026", "12", "01", "rollout-2026-12-01T00-00-00-"+id+".jsonl")
	}
	write := func(path, content string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	read := func(path, expected string) {
		t.Helper()
		if got, err := os.ReadFile(path); err != nil || string(got) != expected {
			t.Fatalf("transcript at %s = %q (%v)", path, got, err)
		}
	}
	source := filepath.Join(legacyCodex, rollout(codexID))
	write(source, "original codex transcript\n")
	write(filepath.Join(legacyCodex, rollout(otherID)), "unrelated codex transcript\n")
	configure := func() *exec.Cmd {
		t.Helper()
		cmd := exec.Command("/bin/true")
		if err := configureStrictWorkspaceCommand(cmd, &cfg, workspace, strictWorkspaceCommandOptions{resumeCLI: "codex", resumeID: codexID}); err != nil {
			t.Fatal(err)
		}
		return cmd
	}
	cmd := configure()
	privateCodex := commandEnvValues(cmd, "CODEX_HOME")["CODEX_HOME"]
	if privateCodex == "" || privateCodex == legacyCodex {
		t.Fatalf("Codex selected the wrong state directory: %q", privateCodex)
	}
	private := filepath.Join(privateCodex, rollout(codexID))
	read(private, "original codex transcript\n")
	if _, err := os.Stat(filepath.Join(privateCodex, rollout(otherID))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unrelated Codex transcript entered private state: %v", err)
	}
	write(private, "newer private codex transcript\n")
	configure()
	read(private, "newer private codex transcript\n")
	read(source, "original codex transcript\n")

	legacyTranscript := claudeSessionFilePathForConfig(workspace, claudeID, legacyClaude)
	write(legacyTranscript, `{"sessionId":"`+claudeID+`"}`+"\n")
	manager := NewOrchestrationManager(&cfg)
	session := manager.nativeSession("strict-upgrade", workspace)
	session.mu.Lock()
	available, err := manager.claudeSessionAvailableForResumeLocked(session, orchestrationClaudeDefaultSlot, claudeID, orchestrationWorkerRuntime{})
	session.mu.Unlock()
	if err != nil || !available {
		t.Fatalf("stored Claude transcript unavailable after upgrade: %v", err)
	}
	info := manager.claudeNativeResumeInfoForSlot(orchestrationClaudeDefaultSlot, claudeID, workspace)
	if info == nil || !info.Visible || info.TranscriptPath == legacyTranscript {
		t.Fatalf("Claude verification and launch chose different homes: %+v", info)
	}
	read(info.TranscriptPath, `{"sessionId":"`+claudeID+`"}`+"\n")

	acp := NewACPRunner(&cfg)
	if got := acp.strictWorkspaceResumeOptions(claudeID); got.resumeCLI != "claude" || got.resumeID != claudeID {
		t.Fatalf("stored ACP Claude session is not passed to the strict launcher: %+v", got)
	}
	cfg.Bridge.ACP.CLI = "codex"
	if got := acp.strictWorkspaceResumeOptions(codexID); got.resumeCLI != "codex" || got.resumeID != codexID {
		t.Fatalf("stored ACP Codex session is not passed to the strict launcher: %+v", got)
	}
	if got := acp.strictWorkspaceResumeOptions("adapter-session-without-native-binding"); got.resumeID != "" {
		t.Fatalf("opaque ACP session was mistaken for a native transcript: %+v", got)
	}
}
