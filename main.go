package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/tencent/codex-bridge/internal/bridge"
	"github.com/tencent/codex-bridge/internal/bridgeupdate"
	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/hub"
	"github.com/tencent/codex-bridge/internal/logger"
	"github.com/tencent/codex-bridge/internal/store"
)

var (
	Version                = "dev"
	BuildTime              = "unknown"
	BridgeReleasePublicKey = ""
	BridgeReleaseSequence  = "0"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "proof-pipeline-hook" {
		if err := bridge.RunProofPipelineHook(os.Stdin, os.Stdout); err != nil {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "proof-compile" {
		os.Exit(bridge.RunProofCompiler(os.Args[2:]))
	}
	if err := run(os.Args[1:]); err != nil {
		if errors.Is(err, bridge.ErrReleaseDrained) {
			os.Exit(bridgeupdate.DrainedExit)
		}
		_, _ = fmt.Fprintf(os.Stderr, "[fatal] %v\n", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	cmd := "hub"
	if len(args) > 0 {
		cmd = args[0]
		args = args[1:]
	}

	if cmd == "release-info" {
		return json.NewEncoder(os.Stdout).Encode(managedIdentity())
	}

	if cmd == "verify" || cmd == "pair" {
		return runAcceptance(cmd, args)
	}
	if cmd == "start" || cmd == "setup" || cmd == "serve" {
		return runInstance(cmd, args)
	}

	cfg, err := config.Load("configs")
	if err != nil {
		return err
	}
	if err := logger.Init(cfg.Observability.LogLevel, cfg.Observability.LogFormat); err != nil {
		return err
	}
	defer logger.Sync()

	switch cmd {
	case "hub":
		if len(args) > 0 {
			return errors.New("hub uses legacy configuration and takes no arguments; use serve --dir for setup instances")
		}
		return runHub(cfg)
	case "bridge":
		return bridge.NewClient(cfg, Version).Run(context.Background())
	case "claude-approval-mcp":
		return runClaudeApprovalMCP(args)
	case "sandbox-exec":
		return bridge.RunStrictWorkspaceSandbox(args)
	case "connect":
		return runConnect(cfg, args)
	case "managed-connect":
		if len(args) < 2 {
			return errors.New("managed worker needs its supervisor")
		}
		return runConnectMode(cfg, args[1:], args[0])
	case "link":
		return runLink(cfg, args)
	case "user":
		return runUser(cfg, args)
	case "enroll":
		return runEnroll(cfg, args)
	case "help", "-h", "--help":
		printUsage()
		return nil
	default:
		printUsage()
		return fmt.Errorf("unknown command %q", cmd)
	}
}

func runClaudeApprovalMCP(args []string) error {
	fs := flag.NewFlagSet("claude-approval-mcp", flag.ContinueOnError)
	socketPath := fs.String("socket", "", "parent Bridge approval socket")
	if err := fs.Parse(args); err != nil {
		return err
	}
	return bridge.RunClaudeApprovalMCPFromEnv(*socketPath)
}

func managedIdentity() bridgeupdate.Identity {
	seq, _ := strconv.ParseInt(BridgeReleaseSequence, 10, 64)
	return bridgeupdate.Identity{Sequence: seq, Version: Version, Platform: runtime.GOOS + "-" + runtime.GOARCH, PublicKey: BridgeReleasePublicKey}
}

func runConnect(cfg *config.Config, args []string) error { return runConnectMode(cfg, args, "") }

func runConnectMode(cfg *config.Config, args []string, instance string) error {
	fs := flag.NewFlagSet("connect", flag.ContinueOnError)
	updates := fs.Bool("managed-updates", true, "adopt signed releases when idle")
	hubURL := fs.String("hub", cfg.Bridge.HubURL, "hub URL")
	name := fs.String("name", "", "CLI endpoint name")
	cwd := fs.String("cwd", "", "workspace directory")
	runner := fs.String("runner", "codex", "runner: codex, codex-app-server, acp, echo")
	machineIDFile := fs.String("machine-id-file", cfg.Bridge.MachineIDFile, "machine id file")
	machineID := fs.String("machine-id", "", "existing machine id to write before connecting")
	sandbox := fs.String("sandbox", cfg.Bridge.Sandbox, "runner sandbox")
	approvalPolicy := fs.String("approval-policy", cfg.Bridge.ApprovalPolicy, "runner approval policy")
	fs.Var(&cfg.Bridge.ProofCompileTimeout, "proof-compile-timeout", "per-compiler timeout for formal proof workers (e.g. 5m, 0 disables)")
	strictWorkspace := fs.Bool("strict-workspace", cfg.Bridge.StrictWorkspace, "restrict managed CLI processes to the configured workspace")
	token, flagArgs, err := normalizeConnectArgs(args)
	if err != nil {
		return err
	}
	if err := fs.Parse(flagArgs); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		if token != "" || fs.NArg() > 1 {
			return errors.New("connect requires exactly one enroll token")
		}
		token = fs.Arg(0)
	}
	if token == "" {
		return errors.New("connect requires exactly one enroll token")
	}
	if *hubURL == "" {
		*hubURL = "https://sparkapi.tech"
	}
	if *cwd == "" {
		if wd, err := os.Getwd(); err == nil {
			*cwd = wd
		} else {
			*cwd = "."
		}
	}
	if *name == "" {
		host, _ := os.Hostname()
		base := filepath.Base(*cwd)
		if host != "" && base != "" && base != "." && base != string(filepath.Separator) {
			*name = host + "-" + base
		} else if host != "" {
			*name = host
		} else {
			*name = "codex-cli"
		}
	}
	if strings.TrimSpace(*machineID) != "" {
		if err := writeMachineID(*machineIDFile, *machineID); err != nil {
			return err
		}
	}
	cfg.Bridge.HubURL = *hubURL
	cfg.Bridge.Token = token
	cfg.Bridge.TokenFile = ""
	cfg.Bridge.Name = *name
	cfg.Bridge.CWD = *cwd
	cfg.Bridge.Runner = *runner
	cfg.Bridge.MachineIDFile = *machineIDFile
	cfg.Bridge.Sandbox = *sandbox
	cfg.Bridge.ApprovalPolicy = *approvalPolicy
	cfg.Bridge.StrictWorkspace = *strictWorkspace
	if cfg.Bridge.StrictWorkspace {
		if err := bridge.ValidateStrictWorkspaceSupport(); err != nil {
			return err
		}
	}
	if err := preflightRunner(cfg); err != nil {
		return err
	}
	client := bridge.NewClient(cfg, Version)
	if instance != "" {
		control := bridgeupdate.OpenChild()
		client.ConfigureManagedRelease(instance, control.Registered, control.Confirmed, control.Requests())
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		go func() {
			select {
			case <-control.Done():
				cancel()
			case <-ctx.Done():
			}
		}()
		return client.Run(ctx)
	}
	if *updates && BridgeReleasePublicKey != "" {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		err := bridgeupdate.Run(ctx, managedIdentity(), *hubURL, expandUserPath(*machineIDFile), *cwd, args)
		if errors.Is(err, context.Canceled) {
			return nil
		}
		return err
	}
	return client.Run(context.Background())
}

// preflightRunner verifies that an opt-in runner's external dependencies exist
// before the Bridge registers, so a missing ACP adapter fails fast with a
// helpful message instead of erroring on the first browser prompt.
func preflightRunner(cfg *config.Config) error {
	if strings.ToLower(strings.TrimSpace(cfg.Bridge.Runner)) != "acp" {
		return nil
	}
	cli := strings.ToLower(strings.TrimSpace(cfg.Bridge.ACP.CLI))
	command := cfg.Bridge.ACP.ClaudeCommand
	label := "Claude Code ACP adapter command"
	if cli == "codex" {
		command = cfg.Bridge.ACP.CodexCommand
		label = "Codex ACP adapter command"
	}
	command = strings.TrimSpace(command)
	if command == "" {
		return fmt.Errorf("%s is not configured for runner acp", label)
	}
	if _, err := lookPathWithLocalBin(command); err != nil {
		return fmt.Errorf("%s %q not found. Install it or run from a shell where `command -v %s` works. PATH=%s", label, command, command, os.Getenv("PATH"))
	}
	return nil
}

func writeMachineID(path, machineID string) error {
	machineID = strings.TrimSpace(machineID)
	if machineID == "" {
		return nil
	}
	path = expandUserPath(path)
	if path == "" {
		path = expandUserPath("~/.codex-bridge/machine_id")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(machineID+"\n"), 0o600)
}

func expandUserPath(path string) string {
	if path == "" || path[0] != '~' {
		return path
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return path
	}
	if path == "~" {
		return home
	}
	if strings.HasPrefix(path, "~/") {
		return filepath.Join(home, path[2:])
	}
	return path
}

func normalizeConnectArgs(args []string) (string, []string, error) {
	token := ""
	flagArgs := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "" {
			continue
		}
		if arg == "--" {
			if len(args)-i != 2 || token != "" {
				return "", nil, errors.New("connect requires exactly one enroll token")
			}
			token = args[i+1]
			break
		}
		if strings.HasPrefix(arg, "-") {
			flagArgs = append(flagArgs, arg)
			if strings.Contains(arg, "=") || isBoolConnectFlag(arg) {
				continue
			}
			if i+1 >= len(args) {
				return "", nil, fmt.Errorf("flag needs an argument: %s", arg)
			}
			i++
			flagArgs = append(flagArgs, args[i])
			continue
		}
		if token != "" {
			return "", nil, errors.New("connect requires exactly one enroll token")
		}
		token = arg
	}
	return token, flagArgs, nil
}

func isBoolConnectFlag(arg string) bool {
	return arg == "-h" || arg == "--help" || arg == "--strict-workspace" || arg == "--managed-updates"
}

func runHub(cfg *config.Config, listeners ...net.Listener) error {
	if len(cfg.Auth.JWTSecret) < 32 {
		return errors.New("auth.jwt_secret must be at least 32 bytes")
	}
	st, err := store.Open(cfg.Hub.DBPath)
	if err != nil {
		return err
	}
	defer st.Close()
	if err := st.Migrate(context.Background()); err != nil {
		return err
	}

	srv := hub.NewServer(cfg, st, hub.BuildInfo{Version: Version, BuildTime: BuildTime})
	return srv.Run(context.Background(), listeners...)
}

func runUser(cfg *config.Config, args []string) error {
	fs := flag.NewFlagSet("user", flag.ContinueOnError)
	username := fs.String("username", cfg.Auth.BootstrapUsername, "login username")
	password := fs.String("password", cfg.Auth.BootstrapPassword, "login password")
	if err := fs.Parse(args); err != nil {
		return err
	}
	userName := strings.TrimSpace(*username)
	passwordValue := *password
	if userName == "" || passwordValue == "" {
		return errors.New("user requires --username and --password")
	}
	if isQuotedEmptyPassword(passwordValue) {
		return errors.New("user --password looks like a quoted empty config value; provide the actual password")
	}

	st, err := store.Open(cfg.Hub.DBPath)
	if err != nil {
		return err
	}
	defer st.Close()
	if err := st.Migrate(context.Background()); err != nil {
		return err
	}
	user, err := st.UpsertUser(context.Background(), userName, passwordValue)
	if err != nil {
		return err
	}
	fmt.Printf("user ready: %s (%s)\n", user.Username, user.ID)
	return nil
}

func isQuotedEmptyPassword(value string) bool {
	trimmed := strings.TrimSpace(value)
	return trimmed == `""` || trimmed == `''`
}

func runEnroll(cfg *config.Config, args []string) error {
	fs := flag.NewFlagSet("enroll", flag.ContinueOnError)
	ttl := fs.Duration("ttl", 24*time.Hour, "token time-to-live")
	token := fs.String("token", "", "token value, generated when empty")
	if err := fs.Parse(args); err != nil {
		return err
	}

	st, err := store.Open(cfg.Hub.DBPath)
	if err != nil {
		return err
	}
	defer st.Close()
	if err := st.Migrate(context.Background()); err != nil {
		return err
	}
	value := *token
	if value == "" {
		value = store.NewToken("enr")
	}
	expiresAt := time.Now().Add(*ttl)
	if err := st.CreateEnrollToken(context.Background(), value, &expiresAt); err != nil {
		return err
	}
	fmt.Println(value)
	return nil
}

func printUsage() {
	fmt.Println(`ProofBuddy
Remote browser chat + multi-CLI orchestration for Codex/Claude CLIs on a private machine.

New Hub (isolated configuration):
  codex-bridge start 8080          Create or restart a local Hub on 127.0.0.1:8080
  codex-bridge start 10.0.0.10:8080  Serve directly on this private IP and loopback
  codex-bridge start               Restart using saved settings (first run: local 8088)
  codex-bridge setup --help        Configure a local, lab or HTTPS site
  codex-bridge serve               Start an existing setup directory
  codex-bridge pair --endpoint NAME --out FILE   Issue a private Bridge enrollment file
  codex-bridge verify --endpoint NAME            Check login, Bridge and MCP

Hub (legacy YAML/environment configuration):
  codex-bridge hub                 Run the public Hub server
  codex-bridge user --username u --password p   Create or update a login user
  codex-bridge enroll [--ttl 24h]  Mint an enroll token for a new endpoint

Endpoint (private machine):
  codex-bridge link <token>        Recommended. Start in the background (systemd with
                                   auto-restart on Linux; nohup otherwise). This is the
                                   command the Hub Settings page generates for you.
  codex-bridge connect <token>     Run the endpoint in the foreground. Used internally by
                                   ` + "`link`" + `; also handy for one-off runs or debugging.
  codex-bridge bridge              Run the endpoint from configs/<env>.yaml (advanced/dev).

Internal:
  codex-bridge claude-approval-mcp Claude permission-prompt MCP server (spawned by Bridge)

Legacy configuration is loaded from configs/${APP_ENV:-dev}.yaml, then environment variables.`)
}
