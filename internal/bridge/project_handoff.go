package bridge

import (
	"bytes"
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

const maxHandoffObjectBytes = 32 * 1024 * 1024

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
	if !verifyHandoffObject(ctx, directory, probe.Commit, "commit") {
		return handoffProbeStatus(ctx, result)
	}
	tree := strings.TrimSuffix(readGit("rev-parse", "--verify", "--end-of-options", probe.Commit+"^{tree}"), "\n")
	if len(tree) != len(probe.Commit) || !projectGitHeadPattern.MatchString(tree) || !verifyHandoffObject(ctx, directory, tree, "tree") {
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

type localGitOutput struct {
	buffer bytes.Buffer
	limit  int
}

func (output *localGitOutput) Write(data []byte) (int, error) {
	if output.buffer.Len()+len(data) > output.limit {
		return 0, errors.New("local Git output exceeded the limit")
	}
	return output.buffer.Write(data)
}

func readHandoffGit(ctx context.Context, directory string, args ...string) string {
	output, _ := readLocalGit(ctx, directory, args...)
	return output
}

func readLocalGit(ctx context.Context, directory string, args ...string) (string, error) {
	return readBoundedLocalGit(ctx, directory, 4096, args...)
}

func readBoundedLocalGit(ctx context.Context, directory string, limit int, args ...string) (string, error) {
	cmd := localGitCommand(ctx, directory, args...)
	output := localGitOutput{limit: limit}
	cmd.Stdout = &output
	if err := cmd.Run(); err != nil {
		return "", err
	}
	return output.buffer.String(), nil
}

func verifyHandoffObject(ctx context.Context, directory, objectID, objectType string) bool {
	sizeText := readHandoffGit(ctx, directory, "cat-file", "-s", objectID)
	size, err := strconv.ParseInt(strings.TrimSuffix(sizeText, "\n"), 10, 64)
	if err != nil || size < 0 || size > maxHandoffObjectBytes {
		return false
	}
	digest := gitObjectHasher(objectID, objectType, size)
	cmd := localGitCommand(ctx, directory, "cat-file", objectType, objectID)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return false
	}
	if err := cmd.Start(); err != nil {
		_ = stdout.Close()
		return false
	}
	written, readErr := io.Copy(digest, io.LimitReader(stdout, size+1))
	_ = stdout.Close()
	if err := cmd.Wait(); err != nil || readErr != nil || written != size {
		return false
	}
	return hex.EncodeToString(digest.Sum(nil)) == objectID
}

func gitObjectHasher(objectID, objectType string, size int64) hash.Hash {
	var digest hash.Hash = sha256.New()
	if len(objectID) == sha1.Size*2 {
		digest = sha1.New() // Git SHA-1 object identity.
	}
	_, _ = fmt.Fprintf(digest, "%s %d\x00", objectType, size)
	return digest
}

func localGitCommand(ctx context.Context, directory string, args ...string) *exec.Cmd {
	cmd := bridgeCommand(ctx, "git", append([]string{"--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false"}, args...)...)
	cmd.Dir = directory
	cmd.WaitDelay = 250 * time.Millisecond
	cmd.Env = slices.DeleteFunc(cmd.Env, func(value string) bool { return strings.HasPrefix(value, "GIT_") })
	cmd.Env = append(cmd.Env, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull,
		"GIT_ALLOW_PROTOCOL=", "GIT_NO_LAZY_FETCH=1", "GIT_NO_REPLACE_OBJECTS=1", "GIT_TERMINAL_PROMPT=0")
	return cmd
}

func handoffGitHubIdentity(remote string) string {
	authority, scpPath, scp := strings.Cut(remote, ":")
	user, host, _ := strings.Cut(authority, "@")
	var path string
	if scp && user == "git" && strings.EqualFold(host, "github.com") {
		path = scpPath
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
