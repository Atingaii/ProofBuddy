package bridge

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestProjectVerificationBindsARealCleanGitCommit(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git unavailable")
	}
	ctx := context.Background()
	root := t.TempDir()
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = root
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q")
	git("config", "user.email", "fixture@example.invalid")
	git("config", "user.name", "Fixture")
	file := filepath.Join(root, "README.md")
	if err := os.WriteFile(file, []byte("# Initial\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	git("add", "README.md")
	git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "Initial")
	before := verifyProjectSource(ctx, root)
	if before.head == "" || before.digest == "" {
		t.Fatalf("clean repository snapshot = %+v", before)
	}
	payload := protocol.OrchestrationStartPayload{ProjectTask: &protocol.ProjectTaskRef{TaskID: "ptk", RequirementVersion: 3}, PromptSeq: 8}
	zero, failed := 0, 1
	tools := []RunnerToolEvent{{ID: "failed", Command: "check-fails", Status: "completed", ExitCode: &failed},
		{ID: "actual", Command: "test -f README.md", Status: "completed", ExitCode: &zero}}
	snapshot := projectVerification(payload, before, verifyProjectSource(ctx, root), tools)
	if snapshot == nil || snapshot.GitHead != before.head || len(snapshot.ReviewerCommandIDs) != 1 || snapshot.ReviewerCommandIDs[0] != "actual" || snapshot.PromptSeq != 8 {
		t.Fatalf("project verification = %+v", snapshot)
	}
	if err := os.WriteFile(file, []byte("# Changed\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if actual := projectVerification(payload, before, verifyProjectSource(ctx, root), tools); actual != nil {
		t.Fatalf("changed content retained prior verification: %+v", actual)
	}
	git("add", "README.md")
	if err := os.WriteFile(file, []byte("# Initial\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if actual := verifyProjectSource(ctx, root); actual != (projectSourceSnapshot{}) {
		t.Fatalf("staged differences produced project evidence: %+v", actual)
	}
	git("add", "README.md")
	if err := os.WriteFile(filepath.Join(root, "untracked.txt"), []byte("untracked notes"), 0o600); err != nil {
		t.Fatal(err)
	}
	if actual := verifyProjectSource(ctx, root); actual != (projectSourceSnapshot{}) {
		t.Fatalf("untracked files produced project evidence: %+v", actual)
	}
	if err := os.Remove(filepath.Join(root, "untracked.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(file, 0o700); err != nil {
		t.Fatal(err)
	}
	if actual := verifyProjectSource(ctx, root); actual != (projectSourceSnapshot{}) {
		t.Fatalf("an executable-bit change produced project evidence: %+v", actual)
	}
}
