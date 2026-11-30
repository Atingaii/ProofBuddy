package main

import (
	"path/filepath"
	"reflect"
	"testing"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestEnrollCLIUsesTheSelectedAccount(t *testing.T) {
	cfg := config.Default()
	cfg.Hub.DBPath = filepath.Join(t.TempDir(), "hub.db")
	ctx := t.Context()
	for _, args := range [][]string{nil, {"owner"}, {"--username", "owner", "unexpected"}} {
		if err := runEnroll(&cfg, args); err == nil {
			t.Fatalf("enroll accepted incomplete or unexpected arguments: %v", args)
		}
	}
	if err := runUser(&cfg, []string{"--username", "owner", "--password", "fixture-password"}); err != nil {
		t.Fatal(err)
	}
	const token = "fixture-local-enrollment"
	if err := runEnroll(&cfg, []string{"--username", "owner", "--token", token}); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(cfg.Hub.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	user, err := st.UserByUsername(ctx, "owner")
	if err != nil {
		t.Fatal(err)
	}
	enrollment, err := st.ConsumeEnrollTokenInfoWithMode(ctx, token, "fixture-machine", "")
	if err != nil || enrollment.UserID != user.ID {
		t.Fatalf("enrollment owner = %q, want %q (%v)", enrollment.UserID, user.ID, err)
	}
}

func TestIsQuotedEmptyPassword(t *testing.T) {
	tests := []struct {
		name  string
		value string
		want  bool
	}{
		{name: "double quoted empty", value: `""`, want: true},
		{name: "single quoted empty", value: `''`, want: true},
		{name: "space padded double quoted empty", value: `  ""  `, want: true},
		{name: "real password", value: `change-me-123`, want: false},
		{name: "empty password", value: ``, want: false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := isQuotedEmptyPassword(tt.value); got != tt.want {
				t.Fatalf("isQuotedEmptyPassword(%q) = %v, want %v", tt.value, got, tt.want)
			}
		})
	}
}

func TestNormalizeConnectArgsHandlesStrictWorkspaceBoolean(t *testing.T) {
	args := []string{
		"--hub", "https://hub.example",
		"--runner", "codex",
		"--sandbox", "workspace-write",
		"--approval-policy", "never",
		"--strict-workspace",
		"--cwd", "/repo",
		"--name", "strict-agent",
		"enr_test",
	}

	token, flagArgs, err := normalizeConnectArgs(args)
	if err != nil {
		t.Fatal(err)
	}
	if token != "enr_test" {
		t.Fatalf("token = %q, want enr_test", token)
	}
	wantFlags := args[:len(args)-1]
	if !reflect.DeepEqual(flagArgs, wantFlags) {
		t.Fatalf("flag args = %#v, want %#v", flagArgs, wantFlags)
	}
}
