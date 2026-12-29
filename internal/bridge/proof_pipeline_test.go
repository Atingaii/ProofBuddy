package bridge

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
)

func TestProofPipelineFeedback(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CODEX_BRIDGE_RUNTIME_DIR", dir)
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	for _, name := range []string{"coqc", "rocq", "lean", "make"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(`#!/bin/sh
case "$*" in
 *noisy*) seq 1 61; sleep 2;;
 *stall*) sleep 2;;
 *broken*) echo error >&2;exit 23;;
 *) echo success;;
esac
`), 0700); err != nil {
			t.Fatal(err)
		}
	}
	cfg := config.Default()
	cfg.Bridge.ProofCompileTimeout.Duration = 300 * time.Millisecond
	for _, tc := range []struct {
		line   string
		want   int
		output string
	}{
		{"timeout 0.10s coqc stall.v 2>&1 | head -60; echo EXIT:$?", 124, "EXIT:124"},
		{"timeout 300 coqc noisy.v 2>&1 | head -60; echo EXIT:$?", 124, "EXIT:124"},
		{"coqc stall.v 2>&1 | tail -10", 124, "[PROOF_COMPILE_TIMEOUT]"},
		{"coqc broken.v | head; echo EXIT:$?", 23, "EXIT:23"},
		{"coqc broken.v 2>&1 | tee trace.log | tail -10", 23, "error"},
		{"coqc good.v 2>&1 | head; echo EXIT:$?", 0, "EXIT:0"},
		{"coqc good.v | head; echo EXIT:$?; ", 0, "success"},
		{"time timeout --kill-after=1s 4s make broken 2>&1 | tail -50; echo \"MAKE_EXIT:${PIPESTATUS[0]}\"", 23, "MAKE_EXIT:23"},
		{"set -o pipefail; coqc broken.v | tail; echo \"EXIT:$?\"", 23, "EXIT:23"},
		{"printf '前置\\n'; rocq compile broken.v 2>&1 | head -n 40", 23, "前置"},
		{"cat <<'END' >/dev/null\nuntouched | x\nEND\nlean broken.lean | tail -5", 23, "error"},
		{"timeout 0.1s coqc stall.v 2>&1 | grep Error | tail; echo EXIT:$?", 124, "EXIT:124"},
		{"coqc broken.v 2>&1 | grep nothing | tail; echo DONE", 23, "23"},
		{"set -e; timeout 0.1s coqc stall.v 2>&1 | head; echo EXIT:$?", 124, "EXIT:124"},
		{"set -e; coqc broken.v | tail; echo EXIT:$?; echo still-running", 0, "still-running"},
		{"coqc broken.v | head; echo EXIT:$?; test $? = 0 && echo survived", 0, "survived"},
		{"set -euo pipefail; coqc broken.v 2>&1 | head; echo EXIT:$?; echo after", 23, "error"},
		{"set -e; coqc broken.v; echo EXIT:$?; echo after", 23, "error"},
		{"coqc broken.v | head; echo EXIT: $? ;", 23, "EXIT: 23"},
		{"coqc broken.v | head; echo EXIT:$? ;", 23, "EXIT:23"},
		{"coqc broken.v; echo RC:$?", 23, "RC:23"},
		{"coqc broken.v | tail -5; echo DONE", 23, "error"},
		{"cd . && coqc broken.v 2>&1 | head -60", 23, "error"},
		{"timeout 0.1s coqc stall.v | head; echo OK", 124, "124"},
		{"timeout 0.1s coqc stall.v | head; echo EXIT:$?; echo followup", 0, "EXIT:124"},
		{"coqc broken.v | head; echo EXIT:$?; touch still-ran; test -f still-ran", 0, "EXIT:23"},
		{"echo A; coqc broken.v | head; echo EXIT:$?; coqc good.v | head; echo EXIT:$?", 0, "EXIT:23"},
		{"printf 'ok' | head; echo $?; make broken | tail; echo RC:$?", 23, "RC:23"},
	} {
		t.Run(tc.line, func(t *testing.T) {
			line := proofPipelineCommand(tc.line)
			cmd := exec.Command("bash", "--noprofile", "--norc", "-c", line)
			cmd.Dir = dir
			cleanup, err := configureProofWorker(cmd, &cfg, dir, "formal-proof")
			if err != nil {
				t.Fatal(err)
			}
			defer cleanup()
			out, err := cmd.CombinedOutput()
			if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != tc.want || !strings.Contains(string(out), tc.output) {
				t.Fatalf("%s\n%v out=%s, want %d containing %s", line, err, out, tc.want, tc.output)
			}
		})
	}
}

func TestProofPipelineUnrelatedCommandsUnchanged(t *testing.T) {
	for _, line := range []string{
		"echo coqc | head", "printf 'coqc stall | head; echo EXIT:$?'",
		"cat <<'EOF'\ncoqc -q Submission.v | head\nEOF", "grep coqc foo | head",
		"timeout 30 echo coqc | head; echo EXIT:$?", "timeout 30 sleep 1 | head",
		"coqc x | head || echo retry", "coqc x | head && echo next",
		"! coqc x | head", "coqc x | head &", "coqc x | head; exit 0",
		"coqc x | head; echo 'EXIT:$?'", "coqc x | head; echo \"$(date)\"",
		"coqc x | head; rc=${PIPESTATUS[0]}; exit \"$rc\"",
		"coqc x | head; echo EXIT:$? >log", "cat x | coqc", "coqc x | head; echo DONE &",
		"lean --server | head", "lean --worker | tail", "timeout 300 lean --run Foo.lean | head", "rocq repl | head", "lake env printenv | head", "coqc -q Submission.v",
		"sh -c 'coqc a.v | head'", "coqc x | head; echo \"",
		"if coqc bad | head; then echo ok; fi", "timeout nonsense coqc | tail",
		"coqc x | sed -e 's/abc/def/'", "tail -20 log", "make check >log 2>&1",
	} {
		if got := proofPipelineCommand(line); got != line {
			t.Errorf("unexpected change: %q => %q", line, got)
		}
	}
}

func TestProofPipelineHookProtocol(t *testing.T) {
	for _, tc := range []struct {
		event, tool, line string
		change            bool
	}{
		{"PreToolUse", "Bash", "coqc example.v | head", true},
		{"PreToolUse", "Bash", "printf success", false},
		{"PreToolUse", "Read", "coqc example.v | head", false},
		{"PostToolUse", "Bash", "coqc example.v | head", false},
	} {
		input := map[string]any{"command": tc.line, "timeout": float64(9876), "description": "keep", "run_in_background": false}
		raw, _ := json.Marshal(map[string]any{"tool_name": tc.tool, "tool_input": input, "hook_event_name": tc.event})
		var out strings.Builder
		if err := RunProofPipelineHook(strings.NewReader(string(raw)), &out); err != nil {
			t.Fatal(err)
		}
		var response map[string]any
		if err := json.Unmarshal([]byte(out.String()), &response); err != nil {
			t.Fatal(err)
		}
		expected := map[string]any{}
		if tc.change {
			input["command"] = proofPipelineCommand(tc.line)
			expected["hookSpecificOutput"] = map[string]any{"hookEventName": tc.event, "updatedInput": input}
			if proofPipelineCommand(input["command"].(string)) != input["command"] {
				t.Fatal("not idempotent")
			}
		}
		if !reflect.DeepEqual(response, expected) {
			t.Fatalf("unexpected hook output %s", out.String())
		}
	}
}

func TestProofPipelineHookActivation(t *testing.T) {
	t.Setenv("CODEX_BRIDGE_RUNTIME_DIR", t.TempDir())
	cfg := config.Default()
	for _, tc := range []struct {
		profile string
		d       time.Duration
		want    bool
	}{
		{"formal-proof", 0, false}, {"default", time.Second, false}, {"formal-proof", time.Hour, true},
	} {
		cfg.Bridge.ProofCompileTimeout.Duration = tc.d
		cmd := exec.Command("claude", "--permission-mode", "default", "--resume", "session-id", "prompt")
		original := append([]string(nil), cmd.Args...)
		cleanup, err := configureClaudeProofWorker(cmd, &cfg, "", tc.profile)
		if err != nil {
			t.Fatal(err)
		}
		cleanup()
		if tc.want {
			if len(cmd.Args) != len(original)+2 || cmd.Args[1] != "--settings" || !strings.Contains(cmd.Args[2], "PreToolUse") || !strings.Contains(cmd.Args[2], "proof-pipeline-hook") {
				t.Fatal(cmd.Args)
			}
			if !reflect.DeepEqual(cmd.Args[3:], original[1:]) {
				t.Fatal("approval or resume flags changed")
			}
		} else if !reflect.DeepEqual(cmd.Args, original) {
			t.Fatal(cmd.Args)
		}
	}
}
