package bridge

import "testing"

func TestHandoffGitHubIdentity(t *testing.T) {
	const repo = "github.com/example/project"
	for _, test := range []struct {
		remote string
		want   string
	}{
		{"https://example-user:sample-value@GitHub.com:443/Example/Project.git", repo},
		{"ssh://git@GITHUB.COM:22/Example/Project.git", repo},
		{"git@GitHub.com:Example/Project.git", repo},
		{"GIT@github.com:Example/Project.git", ""},
		{"ssh://GIT@github.com/Example/Project.git", ""},
		{"ssh://git:sample-value@github.com/Example/Project.git", ""},
		{"ssh://git@github.com:2222/Example/Project.git", ""},
		{"https://github.com/Example/Project%2Egit", ""},
		{"https://github.com/Example/Project.git?tail=1", ""},
		{"https://github.com/Example/Project.git#tail", ""},
		{"https://github.com/Example/..", ""},
	} {
		if got := handoffGitHubIdentity(test.remote); got != test.want {
			t.Errorf("handoffGitHubIdentity(%q) = %q, want %q", test.remote, got, test.want)
		}
	}
}
