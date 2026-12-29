package bridge

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
	"gopkg.in/yaml.v3"
)

func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "proof-pipeline-hook" {
		if err := RunProofPipelineHook(os.Stdin, os.Stdout); err != nil {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "proof-compile" {
		os.Exit(RunProofCompiler(os.Args[2:]))
	}
	os.Exit(m.Run())
}

func TestClaudeProofCompileTimeoutRecovery(t *testing.T) {
	t.Setenv("CODEX_BRIDGE_RUNTIME_DIR", t.TempDir())
	dir := t.TempDir()
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	for name, script := range map[string]string{
		"coqc": `#!/bin/sh
if [ "$2" = Submission.v ]; then sleep 1; exit 17; fi
test "$2" = "fixed proof.v" && echo fixed
`,
		"claude": `#!/bin/sh
command -v coqc > launcher
coqc -q Submission.v 2> diagnostic
echo $? > status
coqc -q "fixed proof.v" > result
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}'
echo '{"type":"result","result":"done"}'
`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	cfg := config.Default()
	if err := yaml.Unmarshal([]byte("bridge:\n  proof_compile_timeout: 100ms\n"), &cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Bridge.ClaudePath = filepath.Join(dir, "claude")
	cfg.Bridge.CWD = dir
	cfg.Bridge.Sandbox = "danger-full-access"
	cfg.Bridge.ApprovalPolicy = "never"
	manager := NewOrchestrationManager(&cfg)
	defer manager.CloseAll()
	manager.AttachOut(make(chan protocol.Envelope, 64))
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, _, _, err := manager.runClaudeWithSession(ctx, protocol.OrchestrationStartPayload{RunID: "timeout-test", CWD: dir, Profile: "formal-proof"}, "turn", "implementer", "test", "", false)
	if err != nil {
		t.Fatal(err)
	}
	read := func(name string) string {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(data))
	}
	if read("status") != "124" || !strings.Contains(read("diagnostic"), "PROOF_COMPILE_TIMEOUT") || read("result") != "fixed" {
		t.Fatalf("exit=%s diagnostic=%q next=%q", read("status"), read("diagnostic"), read("result"))
	}
	if _, err := os.Stat(read("launcher")); !os.IsNotExist(err) {
		t.Fatalf("launcher not cleaned: %v", err)
	}
}

func TestProofCompileScopeAndToolResults(t *testing.T) {
	t.Setenv("CODEX_BRIDGE_RUNTIME_DIR", t.TempDir())
	dir := filepath.Join(t.TempDir(), "compiler's bin")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"coqc", "rocq", "lean"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(`#!/bin/sh
case "$*" in
  *slow*) sleep 0.35; echo finished;;
  bad*) echo "normal error" >&2; exit 23;;
  own124*) exit 124;;
  *) printf '%s\n' "$@"; cat;;
esac
`), 0700); err != nil {
			t.Fatal(err)
		}
	}
	path := dir + ":" + os.Getenv("PATH")
	t.Setenv("PATH", path)
	cfg := config.Default()
	for _, tc := range []struct {
		profile string
		limit   time.Duration
	}{
		{"formal-proof", 0}, {"default", time.Second}, {"", time.Second},
	} {
		cfg.Bridge.ProofCompileTimeout.Duration = tc.limit
		cmd := exec.Command("sh", "-c", "true")
		cleanup, err := configureProofWorker(cmd, &cfg, dir, tc.profile)
		if err != nil {
			t.Fatal(err)
		}
		cleanup()
		if cmd.Env != nil {
			t.Fatal("unrelated worker environment changed")
		}
	}
	cfg.Bridge.ProofCompileTimeout.Duration = 120 * time.Millisecond
	for _, tc := range []struct {
		cmd      string
		code     int
		out      string
		timedOut bool
	}{
		{"coqc bad", 23, "normal error", false},
		{"coqc own124", 124, "", false},
		{"coqc 'a b' '$x; :'", 0, "a b\n$x; :\ninput", false},
		{"rocq compile slow.v", 124, "", true},
		{"rocq repl slow", 0, "finished", false},
		{"lean slow.lean", 124, "", true},
		{"lean --server slow", 0, "finished", false},
		{"sleep .2; coqc ok", 0, "ok\ninput", false},
	} {
		t.Run(tc.cmd, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, "sh", "-c", tc.cmd)
			cmd.Stdin = strings.NewReader("input")
			cleanup, err := configureProofWorker(cmd, &cfg, dir, "formal-proof")
			if err != nil {
				t.Fatal(err)
			}
			defer cleanup()
			out, err := cmd.CombinedOutput()
			if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != tc.code || strings.Contains(string(out), "PROOF_COMPILE_TIMEOUT") != tc.timedOut || (!tc.timedOut && strings.TrimSpace(string(out)) != tc.out) {
				t.Fatalf("result %q, error %v", out, err)
			}
		})
	}
	if os.Getenv("PATH") != path {
		t.Fatal("parent PATH changed")
	}
}

func TestProofCompileCancelAndTimeoutStopGroup(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, cancelEarly := range []bool{false, true} {
		dir := t.TempDir()
		limit := "300ms"
		if cancelEarly {
			limit = "10s"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, exe, "proof-compile", limit, "/bin/sh", "-c", `trap '' TERM; (sleep 0.65; echo leaked > stale) & echo ready > started; wait`)
		cmd.Dir = dir
		var log bytes.Buffer
		cmd.Stderr = &log
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		for {
			if _, err := os.Stat(filepath.Join(dir, "started")); err == nil {
				break
			}
			if ctx.Err() != nil {
				t.Fatal("compiler never started")
			}
			time.Sleep(5 * time.Millisecond)
		}
		code := 124
		if cancelEarly {
			if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
				t.Fatal(err)
			}
			code = 143
		}
		err := cmd.Wait()
		if err == nil || cmd.ProcessState.ExitCode() != code || strings.Contains(log.String(), "PROOF_COMPILE_TIMEOUT") == cancelEarly {
			t.Fatalf("cancel=%v, got %v, output %q", cancelEarly, err, log.String())
		}
		time.Sleep(700 * time.Millisecond)
		if _, err := os.Stat(filepath.Join(dir, "stale")); !os.IsNotExist(err) {
			t.Fatal("compiler descendant survived")
		}
	}
}

func TestProofCompileProfileSwitchRetainsNativeIdentity(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("CLAUDE_CONFIG_DIR", dir)
	t.Setenv("CODEX_HOME", dir)
	t.Setenv("CODEX_BRIDGE_RUNTIME_DIR", t.TempDir())
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	cfg := config.Default()
	cfg.Bridge.CWD = dir
	cfg.Bridge.ClaudePath = filepath.Join(dir, "claude")
	cfg.Bridge.CodexPath = filepath.Join(dir, "codex")
	cfg.Bridge.ProofCompileTimeout.Duration = time.Second
	cfg.Bridge.Sandbox = "danger-full-access"
	cfg.Bridge.ApprovalPolicy = "never"
	for name, script := range map[string]string{
		"coqc": "#!/bin/sh\nexit 0\n",
		"claude": `#!/bin/sh
echo "$*" >> starts
while read -r input; do
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}'
  echo '{"type":"result","result":"done"}'
done
`,
		"codex": `#!/usr/bin/env python3
import sys,json
for line in sys.stdin:
    msg=json.loads(line)
    if "id" not in msg: continue
    if msg["method"]=="thread/resume": assert msg["params"]["threadId"]=="original"
    print(json.dumps({"id":msg["id"],"result":{"thread":{"id":"original"}}}),flush=True)
`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	m := NewOrchestrationManager(&cfg)
	defer m.CloseAll()
	m.AttachOut(make(chan protocol.Envelope, 128))
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	p := protocol.OrchestrationStartPayload{RunID: "switch", CWD: dir}
	id := stableOrchestrationSessionID(p.RunID, "claude")
	state := &orchestrationSessionState{ClaudeSessionID: id, NativeSession: m.nativeSession(p.RunID, dir)}
	transcript := claudeSessionFilePathForConfig(dir, id, dir)
	if err := os.MkdirAll(filepath.Dir(transcript), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(transcript, []byte(`{"sessionId":"`+id+`"}`), 0600); err != nil {
		t.Fatal(err)
	}
	for i, profile := range []string{"formal-proof", "formal-proof", "default", "formal-proof"} {
		p.Profile = profile
		state.ClaudeSessionStarted = i > 0
		if _, _, _, err := m.runClaudeInteractive(ctx, p, "turn", "implementer", "test", state); err != nil {
			t.Fatal(err)
		}
		s := state.NativeSession
		s.mu.Lock()
		cl := s.claudeSessionLocked("claude")
		cx, err := m.ensureCodexInteractiveSessionLocked(ctx, p, "codex", state, orchestrationWorkerRuntime{})
		s.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
		if cx.threadID != "original" || (i > 1 && cx.mode != "codex-interactive-resume") {
			t.Fatal("Codex lost native thread")
		}
		for _, cmd := range []*exec.Cmd{cl.cmd, cx.client.cmd} {
			path := commandEnvValues(cmd, "PATH")["PATH"]
			if strings.Contains(path, "proofbuddy-compile-") != (profile == "formal-proof") {
				t.Fatalf("wrong PATH for %s: %s", profile, path)
			}
		}
	}
	starts, err := os.ReadFile(filepath.Join(dir, "starts"))
	if err != nil || strings.Count(string(starts), "--resume "+id) != 2 || strings.Count(string(starts), "--session-id "+id) != 1 {
		t.Fatalf("Claude session continuity: %q, %v", starts, err)
	}
}
