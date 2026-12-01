package bridge

import (
	"bytes"
	"context"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

func (c *Client) handleProjectHandoffProbe(ctx context.Context, env protocol.Envelope, out chan<- protocol.Envelope) {
	probe, err := protocol.Decode[protocol.ProjectHandoffProbe](env)
	if err != nil || env.Sid != "" || probe.RequestID == "" || len(probe.RequestID) > 128 || !projectGitHeadPattern.MatchString(probe.Commit) {
		return
	}
	if !c.handoffProbeMu.TryLock() {
		send(out, protocol.MustEnvelope(protocol.TypeProjectHandoffProbeResult, "", protocol.ProjectHandoffProbeResult{RequestID: probe.RequestID, Status: protocol.HandoffBusy}))
		return
	}
	go func() {
		defer c.handoffProbeMu.Unlock()
		result := probeProjectHandoff(ctx, c.cfg, probe)
		send(out, protocol.MustEnvelope(protocol.TypeProjectHandoffProbeResult, "", result))
	}()
}

func probeProjectHandoff(ctx context.Context, cfg *config.Config, probe protocol.ProjectHandoffProbe) protocol.ProjectHandoffProbeResult {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	result := protocol.ProjectHandoffProbeResult{RequestID: probe.RequestID, Status: protocol.HandoffWorkspaceUnavailable}
	if !filepath.IsAbs(probe.Directory) || len(probe.Directory) > 4096 {
		return result
	}
	_, directory, err := strictWorkspaceDirectory(cfg.Bridge.CWD, probe.Directory)
	if err != nil || directory != probe.Directory || !slices.Contains(DiscoverWorkingDirs(cfg), directory) {
		return result
	}

	readGit := func(args ...string) string {
		return readHandoffGit(ctx, directory, args...)
	}
	result.Status = protocol.HandoffRepositoryUnavailable
	if top := strings.TrimSuffix(readGit("rev-parse", "--show-toplevel"), "\n"); top != directory {
		return handoffProbeStatus(ctx, result)
	}
	remote, ok := strings.CutSuffix(readGit("config", "--local", "--no-includes", "--null", "--get-all", "remote.origin.url"), "\x00")
	if !ok || strings.ContainsRune(remote, 0) {
		return handoffProbeStatus(ctx, result)
	}
	repository := handoffGitHubIdentity(remote)
	if repository == "" {
		return result
	}

	result.Status = protocol.HandoffCommitUnavailable
	if readGit("cat-file", "-t", probe.Commit) != "commit\n" {
		return handoffProbeStatus(ctx, result)
	}
	tree := strings.TrimSuffix(readGit("rev-parse", "--verify", "--end-of-options", probe.Commit+"^{tree}"), "\n")
	if len(tree) != len(probe.Commit) || !projectGitHeadPattern.MatchString(tree) || readGit("cat-file", "-t", tree) != "tree\n" {
		return handoffProbeStatus(ctx, result)
	}
	return protocol.ProjectHandoffProbeResult{
		RequestID: probe.RequestID, Status: protocol.HandoffReady,
		Repository: repository, Commit: probe.Commit, Tree: tree,
	}
}

func handoffProbeStatus(ctx context.Context, result protocol.ProjectHandoffProbeResult) protocol.ProjectHandoffProbeResult {
	if ctx.Err() != nil {
		result.Status = protocol.HandoffTimedOut
	}
	return result
}

type handoffGitOutput struct{ buffer bytes.Buffer }

func (output *handoffGitOutput) Write(data []byte) (int, error) {
	if output.buffer.Len()+len(data) > 4096 {
		return 0, errors.New("Git handoff output exceeded the limit")
	}
	return output.buffer.Write(data)
}

func readHandoffGit(ctx context.Context, directory string, args ...string) string {
	cmd := exec.CommandContext(ctx, "git", append([]string{"--no-optional-locks", "-c", "core.fsmonitor=false"}, args...)...)
	cmd.Dir = directory
	cmd.WaitDelay = 250 * time.Millisecond
	cmd.Env = slices.DeleteFunc(os.Environ(), func(value string) bool { return strings.HasPrefix(value, "GIT_") })
	cmd.Env = append(cmd.Env, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull,
		"GIT_ALLOW_PROTOCOL=", "GIT_NO_LAZY_FETCH=1", "GIT_NO_REPLACE_OBJECTS=1", "GIT_TERMINAL_PROMPT=0")
	var output handoffGitOutput
	cmd.Stdout = &output
	if err := cmd.Run(); err != nil {
		return ""
	}
	return output.buffer.String()
}

func handoffGitHubIdentity(remote string) string {
	var path string
	if strings.HasPrefix(strings.ToLower(remote), "git@github.com:") {
		path = remote[len("git@github.com:"):]
	} else {
		address, err := url.Parse(remote)
		if err != nil || !strings.EqualFold(address.Hostname(), "github.com") || address.RawQuery != "" || address.ForceQuery || address.Fragment != "" || address.EscapedPath() != address.Path {
			return ""
		}
		switch address.Scheme {
		case "https":
			if port := address.Port(); port != "" && port != "443" {
				return ""
			}
		case "ssh":
			_, hasPassword := address.User.Password()
			if port := address.Port(); (port != "" && port != "22") || address.User.Username() != "git" || hasPassword {
				return ""
			}
		default:
			return ""
		}
		path = strings.TrimPrefix(address.Path, "/")
	}
	identity := "github.com/" + strings.TrimSuffix(strings.ToLower(path), ".git")
	if !protocol.ValidHandoffRepository(identity) {
		return ""
	}
	return identity
}
