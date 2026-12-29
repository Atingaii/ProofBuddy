package bridge

import (
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/tencent/codex-bridge/internal/bridge/profiles"
	"github.com/tencent/codex-bridge/internal/config"
)

func proofCompileLimit(cfg *config.Config, profile string) time.Duration {
	if cfg == nil || !profiles.IsFormal(profile) {
		return 0
	}
	return cfg.Bridge.ProofCompileTimeout.Duration
}

// Give only this worker its own compiler launchers. The native CLI still
// executes the original command and delivers its result to the same model.
func configureProofWorker(cmd *exec.Cmd, cfg *config.Config, cwd, profile string) (func(), error) {
	limit := proofCompileLimit(cfg, profile)
	if limit == 0 {
		return func() {}, configureStrictWorkspaceCommand(cmd, cfg, cwd)
	}
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	// Docker frequently mounts /tmp noexec. A shell silently skips
	// non-executable PATH entries, leaving the compiler unbounded.
	base := strictWorkspaceRuntimeBase()
	if err := os.MkdirAll(base, 0700); err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(base, "proofbuddy-compile-")
	if err != nil {
		return nil, err
	}
	cleanup := func() { _ = os.RemoveAll(dir) }
	if err := installProofLaunchers(dir, exe, limit); err != nil {
		cleanup()
		return nil, fmt.Errorf("prepare proof compiler timeout: %w", err)
	}
	path := commandEnvValues(cmd, "PATH")["PATH"]
	if path == "" {
		cleanup()
		return nil, fmt.Errorf("proof compiler timeout requires a worker PATH")
	}
	replaceCommandEnv(cmd, "PATH="+dir+string(os.PathListSeparator)+path)
	local := *cfg
	local.Bridge.StrictWorkspaceReadOnly = append(append([]string{}, cfg.Bridge.StrictWorkspaceReadOnly...), dir, exe)
	if err := configureStrictWorkspaceCommand(cmd, &local, cwd); err != nil {
		cleanup()
		return nil, err
	}
	return cleanup, nil
}

func proofShellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'" }

func installProofLaunchers(dir, exe string, limit time.Duration) error {
	if !filepath.IsAbs(dir) || strings.ContainsRune(dir, os.PathListSeparator) {
		return fmt.Errorf("invalid temporary PATH directory %q", dir)
	}
	for _, name := range []string{"coqc", "rocq", "lean"} {
		real, err := exec.LookPath(name)
		if err != nil {
			continue
		}
		// Resolve before prepending dir. Never re-parse the worker's command.
		script := "#!/bin/sh\n"
		switch name {
		case "rocq":
			script += "if [ \"$1\" != compile ]; then exec " + proofShellQuote(real) + " \"$@\"; fi\n"
		case "lean":
			// Do not put the language server or script execution on a compilation clock.
			script += "for arg do case \"$arg\" in --server|--worker|--run) exec " + proofShellQuote(real) + " \"$@\";; esac; done\n"
		}
		script += "exec " + proofShellQuote(exe) + " proof-compile " + limit.String() + " " + proofShellQuote(real) + " \"$@\"\n"
		launcher := filepath.Join(dir, name)
		if err := os.WriteFile(launcher, []byte(script), 0700); err != nil {
			return err
		}
		if _, err := exec.LookPath(launcher); err != nil {
			return fmt.Errorf("compiler launcher needs an executable Bridge runtime directory: %w", err)
		}
	}
	return nil
}

// RunProofCompiler is the internal launcher entry point. It must run before
// config loading: cwd belongs to the proof, and stdio belongs to the tool.
func RunProofCompiler(args []string) int {
	if len(args) < 2 || !filepath.IsAbs(args[1]) {
		return 125
	}
	limit, err := time.ParseDuration(args[0])
	if err != nil || limit <= 0 {
		return 125
	}
	cmd := exec.Command(args[1], args[2:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.SysProcAttr = managedCommandSysProcAttr()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(signals)
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 126
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	timer := time.NewTimer(limit)
	defer timer.Stop()
	select {
	case err := <-done:
		if err == nil {
			return 0
		}
		if cmd.ProcessState == nil {
			fmt.Fprintln(os.Stderr, err)
			return 125
		}
		if status, ok := cmd.ProcessState.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			return 128 + int(status.Signal())
		}
		return cmd.ProcessState.ExitCode()
	case s := <-signals:
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		<-done
		return 128 + int(s.(syscall.Signal))
	case <-timer.C:
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		<-done
		// head may already have closed the pipe. Do not let this last
		// diagnostic replace the timeout with SIGPIPE. The compiler is
		// already reaped and this dedicated launcher exits immediately.
		signal.Ignore(syscall.SIGPIPE)
		fmt.Fprintf(os.Stderr, "[PROOF_COMPILE_TIMEOUT] %s timed out after %s (exit 124). Verification incomplete. Inspect the last tactic or isolate a smaller goal and change strategy before retrying. This is not evidence of a counterexample.\n", filepath.Base(args[1]), limit)
		return 124
	}
}
