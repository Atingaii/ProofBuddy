package bridge

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
)

func bridgeCommand(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = bridgeChildEnvironment(os.Environ())
	return cmd
}

func bridgeChildEnvironment(env []string) []string {
	filtered := make([]string, 0, len(env))
	for _, assignment := range env {
		name, _, _ := strings.Cut(assignment, "=")
		if strings.HasPrefix(name, "PROOFBUDDY_MCP_") {
			continue
		}
		switch name {
		case "BRIDGE_TOKEN", "BRIDGE_TOKEN_FILE", "JWT_SECRET", "HUB_PASSWORD", "ADMIN_PASSWORD",
			"TURNSTILE_SECRET", "SMTP_PASSWORD", "PROOFBRIDGE_MCP_TOKEN", "CODEX_BRIDGE_ENV_FILE":
			continue
		}
		filtered = append(filtered, assignment)
	}
	return filtered
}

func configureManagedCommand(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	cmd.SysProcAttr = managedCommandSysProcAttr()
	cmd.WaitDelay = 5 * time.Second
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return terminateProcessGroup(cmd.Process.Pid)
	}
}

type strictWorkspaceCommandOptions struct {
	profileDir string
	resumeCLI  string
	resumeID   string
}

func configureStrictWorkspaceCommand(cmd *exec.Cmd, cfg *config.Config, cwd string, options strictWorkspaceCommandOptions) error {
	if cmd == nil || cfg == nil || !cfg.Bridge.StrictWorkspace {
		return nil
	}
	if strings.TrimSpace(cwd) == "" {
		cwd = cmd.Dir
	}
	workspace, _, err := strictWorkspaceDirectory(cfg.Bridge.CWD, cwd)
	if err != nil {
		return err
	}
	profileEnv, err := strictWorkerProfileEnvironment(options.profileDir)
	if err != nil {
		return err
	}
	runtimeDir := strictRuntimeDirectory(workspace)
	privateStateHome, err := prepareStrictWorkspaceHome(runtimeDir)
	if err != nil {
		return err
	}
	if options.profileDir == "" && options.resumeID != "" {
		switch options.resumeCLI {
		case "codex":
			err = importStrictCodexTranscript(privateStateHome, options.resumeID)
		case "claude":
			err = copyStrictClaudeTranscript(filepath.Join(privateStateHome, ".claude"), cwd, options.resumeID)
		}
		if err != nil {
			return fmt.Errorf("restore strict workspace native session: %w", err)
		}
	}
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("locate Bridge sandbox launcher: %w", err)
	}
	target := cmd.Path
	if target == "" && len(cmd.Args) > 0 {
		target = cmd.Args[0]
	}
	if target == "" {
		return errors.New("strict workspace target command is empty")
	}
	if resolved, resolveErr := exec.LookPath(target); resolveErr == nil {
		target = resolved
	}
	if resolved, resolveErr := filepath.EvalSymlinks(target); resolveErr == nil {
		target = resolved
	}
	args := []string{exe, "sandbox-exec", "--workspace", workspace, "--runtime", runtimeDir}
	for _, path := range strictWorkspaceReadOnlyPaths(cfg, target) {
		args = append(args, "--read-only", path)
	}
	for _, path := range strictWorkspaceDevicePaths() {
		args = append(args, "--state", path)
	}
	for _, assignment := range profileEnv {
		_, path, _ := strings.Cut(assignment, "=")
		args = append(args, "--state", path)
	}
	args = append(args, "--", target)
	if len(cmd.Args) > 1 {
		args = append(args, cmd.Args[1:]...)
	}
	cmd.Path = exe
	cmd.Args = args
	replaceCommandEnv(cmd,
		"CODEX_HOME="+filepath.Join(privateStateHome, ".codex"),
		"CLAUDE_CONFIG_DIR="+filepath.Join(privateStateHome, ".claude"),
		"XDG_STATE_HOME="+filepath.Join(privateStateHome, ".local", "state"),
		"XDG_CACHE_HOME="+filepath.Join(privateStateHome, ".cache"),
		"TMPDIR="+filepath.Join(runtimeDir, "tmp"), "TMP="+filepath.Join(runtimeDir, "tmp"), "TEMP="+filepath.Join(runtimeDir, "tmp"),
	)
	replaceCommandEnv(cmd, profileEnv...)
	return nil
}

func strictWorkerProfileEnvironment(profileDir string) ([]string, error) {
	if profileDir == "" {
		return nil, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	home, err = canonicalDirectory(home)
	if err != nil {
		return nil, err
	}
	profileDir, err = canonicalDirectory(profileDir)
	if err != nil {
		return nil, err
	}
	profileRoot := filepath.Join(home, ".codex-bridge", "orchestration-profiles")
	if profileDir == profileRoot || !strictPathWithin(profileRoot, profileDir) {
		return nil, errors.New("strict workspace worker profile is outside Bridge-owned state")
	}
	var env []string
	for _, cli := range []struct{ directory, key string }{{"codex", "CODEX_HOME"}, {"claude", "CLAUDE_CONFIG_DIR"}} {
		path := filepath.Join(profileDir, cli.directory)
		dir, err := canonicalDirectory(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || dir != path {
			return nil, fmt.Errorf("strict workspace worker profile %s is unavailable", cli.directory)
		}
		env = append(env, cli.key+"="+dir)
	}
	if len(env) == 0 {
		return nil, errors.New("strict workspace worker profile has no private CLI state")
	}
	return env, nil
}

func strictWorkspaceDirectory(bound, cwd string) (string, string, error) {
	workspace, err := canonicalDirectory(bound)
	if err != nil {
		return "", "", fmt.Errorf("strict workspace root: %w", err)
	}
	if strings.TrimSpace(cwd) == "" {
		cwd = workspace
	}
	directory, err := canonicalDirectory(cwd)
	if err != nil {
		return "", "", fmt.Errorf("strict workspace command directory: %w", err)
	}
	if !strictPathWithin(workspace, directory) {
		return "", "", fmt.Errorf("strict workspace rejected command directory %q outside bound workspace %q", directory, workspace)
	}
	return workspace, directory, nil
}

func commandEnvValues(cmd *exec.Cmd, keys ...string) map[string]string {
	values := make(map[string]string, len(keys))
	if cmd == nil {
		return values
	}
	env := cmd.Env
	if env == nil {
		env = os.Environ()
	}
	for _, value := range env {
		key, value, ok := strings.Cut(value, "=")
		if !ok {
			continue
		}
		for _, want := range keys {
			if key == want && value != "" {
				values[key] = value
			}
		}
	}
	return values
}

func canonicalDirectory(path string) (string, error) {
	path = expandHome(strings.TrimSpace(path))
	if path == "" {
		path = "."
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(real)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%s is not a directory", real)
	}
	return filepath.Clean(real), nil
}

func strictPathWithin(root, candidate string) bool {
	rel, err := filepath.Rel(root, candidate)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func appendCommandEnv(cmd *exec.Cmd, values ...string) {
	if cmd == nil {
		return
	}
	if cmd.Env == nil {
		cmd.Env = os.Environ()
	}
	cmd.Env = append(cmd.Env, values...)
}

// replaceCommandEnv is intentionally strict-mode-only. Existing runners use
// appendCommandEnv and retain their historical environment ordering.
func replaceCommandEnv(cmd *exec.Cmd, values ...string) {
	if cmd == nil {
		return
	}
	env := cmd.Env
	if env == nil {
		env = os.Environ()
	}
	overrides := make(map[string]string, len(values))
	order := make([]string, 0, len(values))
	for _, value := range values {
		key, _, ok := strings.Cut(value, "=")
		if !ok || key == "" {
			continue
		}
		if _, exists := overrides[key]; !exists {
			order = append(order, key)
		}
		overrides[key] = value
	}
	merged := make([]string, 0, len(env)+len(overrides))
	for _, value := range env {
		key, _, ok := strings.Cut(value, "=")
		if ok {
			if _, replaced := overrides[key]; replaced {
				continue
			}
		}
		merged = append(merged, value)
	}
	for _, key := range order {
		merged = append(merged, overrides[key])
	}
	cmd.Env = merged
}

func terminateProcessGroup(pid int) error {
	if pid <= 0 {
		return nil
	}
	pgid, err := syscall.Getpgid(pid)
	if err != nil {
		pgid = pid
	}
	return terminateKnownProcessGroup(pgid)
}

func terminateKnownProcessGroup(pgid int) error {
	if pgid <= 1 {
		return nil
	}
	if err := syscall.Kill(-pgid, syscall.SIGTERM); errors.Is(err, syscall.ESRCH) {
		return nil
	} else if err != nil {
		return err
	}
	time.Sleep(250 * time.Millisecond)
	if err := syscall.Kill(-pgid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}
