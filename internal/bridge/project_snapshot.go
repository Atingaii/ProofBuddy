package bridge

import (
	"context"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
)

var projectGitHeadPattern = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

type projectSourceSnapshot struct {
	head   string
	digest string
}

func verifyProjectSource(ctx context.Context, root string) projectSourceSnapshot {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	gitRead := func(args ...string) (string, error) {
		cmd := exec.CommandContext(ctx, "git", append([]string{"--no-optional-locks", "-c", "core.fsmonitor=false"}, args...)...)
		cmd.Dir = root
		data, err := cmd.Output()
		return strings.TrimSpace(string(data)), err
	}
	top, err := gitRead("rev-parse", "--show-toplevel")
	if err != nil {
		return projectSourceSnapshot{}
	}
	actual, err := filepath.EvalSymlinks(root)
	if err != nil || top != actual {
		return projectSourceSnapshot{}
	}
	head, err := gitRead("rev-parse", "--verify", "HEAD^{commit}")
	if err != nil || !projectGitHeadPattern.MatchString(head) {
		return projectSourceSnapshot{}
	}
	status, err := gitRead("status", "--porcelain=v1", "--untracked-files=normal")
	if err != nil || status != "" {
		return projectSourceSnapshot{}
	}
	return projectSourceSnapshot{head: head, digest: completionSourceDigest(ctx, root)}
}

func projectVerification(payload protocol.OrchestrationStartPayload, before, after projectSourceSnapshot, tools []RunnerToolEvent) *protocol.ProjectVerificationSnapshot {
	if payload.ProjectTask == nil || payload.PromptSeq <= 0 || before.head == "" || before.digest == "" || before != after {
		return nil
	}
	var commandIDs []string
	for _, tool := range coalesceRelayToolEvents(tools) {
		if tool.ID != "" && relayHasSuccessfulCommand([]RunnerToolEvent{tool}) {
			commandIDs = append(commandIDs, tool.ID)
			if len(commandIDs) == 16 {
				break
			}
		}
	}
	if len(commandIDs) == 0 {
		return nil
	}
	return &protocol.ProjectVerificationSnapshot{
		Task: *payload.ProjectTask, PromptSeq: payload.PromptSeq, GitHead: before.head,
		SourceDigest: before.digest, ReviewerCommandIDs: commandIDs,
	}
}
