package bridge

import (
	"context"
	"encoding/hex"
	"io"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
)

var projectGitHeadPattern = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

type projectSourceSnapshot struct {
	head   string
	digest string
}

type gitWorktreeBlob struct {
	id         string
	executable bool
}

const maxGitVerificationListingBytes = 2 << 20

func verifyProjectSource(ctx context.Context, root string) projectSourceSnapshot {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	gitRead := func(args ...string) (string, error) {
		data, err := readLocalGit(ctx, root, args...)
		return strings.TrimSpace(data), err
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
	if !verifyRawGitWorktree(ctx, root, head) {
		return projectSourceSnapshot{}
	}
	return projectSourceSnapshot{head: head, digest: completionSourceDigest(ctx, root)}
}

func verifyRawGitWorktree(ctx context.Context, directory, head string) bool {
	// These Git commands read object metadata and paths without applying
	// working-tree conversions or refreshing the index from file contents.
	tree, err := readBoundedLocalGit(ctx, directory, maxGitVerificationListingBytes, "ls-tree", "-r", "-z", "--full-tree", head)
	if err != nil {
		return false
	}
	index, err := readBoundedLocalGit(ctx, directory, maxGitVerificationListingBytes, "ls-files", "--stage", "-z", "--")
	if err != nil {
		return false
	}
	tracked, ok := parseGitWorktreeBlobs(tree, len(head), false)
	indexed, indexOK := parseGitWorktreeBlobs(index, len(head), true)
	if !ok || !indexOK || !maps.Equal(tracked, indexed) {
		return false
	}
	if untracked, err := readLocalGit(ctx, directory, "ls-files", "--others", "--exclude-standard", "-z", "--"); err != nil || untracked != "" {
		return false
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		return false
	}
	defer root.Close()
	remaining := int64(maxVerificationSourceBytes)
	for path, blob := range tracked {
		if ctx.Err() != nil || !matchesGitWorktreeBlob(root, path, blob, &remaining) {
			return false
		}
	}
	current, err := readLocalGit(ctx, directory, "rev-parse", "--verify", "HEAD^{commit}")
	return err == nil && strings.TrimSpace(current) == head
}

func parseGitWorktreeBlobs(listing string, objectIDLength int, fromIndex bool) (map[string]gitWorktreeBlob, bool) {
	blobs := make(map[string]gitWorktreeBlob)
	for listing != "" {
		record, tail, ok := strings.Cut(listing, "\x00")
		if !ok || len(blobs) >= maxVerificationSourceFiles {
			return nil, false
		}
		listing = tail
		metadata, path, ok := strings.Cut(record, "\t")
		if !ok || !filepath.IsLocal(path) || path == "." {
			return nil, false
		}
		fields := strings.Fields(metadata)
		if len(fields) != 3 || (fields[0] != "100644" && fields[0] != "100755") {
			return nil, false
		}
		id := fields[2]
		if fromIndex {
			if fields[2] != "0" {
				return nil, false
			}
			id = fields[1]
		} else if fields[1] != "blob" {
			return nil, false
		}
		if len(id) != objectIDLength || !projectGitHeadPattern.MatchString(id) {
			return nil, false
		}
		if _, duplicate := blobs[path]; duplicate {
			return nil, false
		}
		blobs[path] = gitWorktreeBlob{id: id, executable: fields[0] == "100755"}
	}
	return blobs, true
}

func matchesGitWorktreeBlob(root *os.Root, path string, blob gitWorktreeBlob, remaining *int64) bool {
	info, err := root.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > *remaining || (info.Mode()&0o100 != 0) != blob.executable {
		return false
	}
	file, err := root.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return false
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) || opened.Size() != info.Size() {
		return false
	}
	digest := gitObjectHasher(blob.id, "blob", info.Size())
	n, err := io.Copy(digest, io.LimitReader(file, info.Size()+1))
	*remaining -= n
	return err == nil && n == info.Size() && hex.EncodeToString(digest.Sum(nil)) == blob.id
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
