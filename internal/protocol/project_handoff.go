package protocol

import (
	"regexp"
	"strings"
)

const ProjectHandoffCheckVersion = 1

type ProjectHandoffStatus string

const (
	HandoffReady                 ProjectHandoffStatus = "ready"
	HandoffBusy                  ProjectHandoffStatus = "busy"
	HandoffOffline               ProjectHandoffStatus = "offline"
	HandoffUnsupported           ProjectHandoffStatus = "unsupported"
	HandoffTimedOut              ProjectHandoffStatus = "timed_out"
	HandoffWorkspaceUnavailable  ProjectHandoffStatus = "workspace_unavailable"
	HandoffRepositoryUnavailable ProjectHandoffStatus = "repository_unavailable"
	HandoffCommitUnavailable     ProjectHandoffStatus = "commit_unavailable"
	HandoffRepositoryMismatch    ProjectHandoffStatus = "repository_mismatch"
	HandoffTreeMismatch          ProjectHandoffStatus = "tree_mismatch"
)

type ProjectHandoffProbe struct {
	RequestID string `json:"requestId"`
	Directory string `json:"directory"`
	Commit    string `json:"commit"`
}

type ProjectHandoffProbeResult struct {
	RequestID  string               `json:"requestId"`
	Status     ProjectHandoffStatus `json:"status"`
	Repository string               `json:"repository,omitempty"`
	Commit     string               `json:"commit,omitempty"`
	Tree       string               `json:"tree,omitempty"`
}

var handoffGitHubRepository = regexp.MustCompile(`^github\.com/[a-z0-9-]{1,39}/[a-z0-9_.-]{1,100}$`)

func ValidHandoffRepository(identity string) bool {
	return handoffGitHubRepository.MatchString(identity) && !strings.HasSuffix(identity, "/.") && !strings.HasSuffix(identity, "/..")
}
