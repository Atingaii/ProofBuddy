package bridge

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
)

func TestStrictChatChecksWorkspaceBeforeStagingImages(t *testing.T) {
	cfg := config.Default()
	cfg.Bridge.CWD = t.TempDir()
	cfg.Bridge.StrictWorkspace = true
	cfg.Bridge.Runner = "echo"
	m := NewSessionManager(&cfg)
	out := make(chan protocol.Envelope, 4)
	if err := m.Open("sid", "", t.TempDir(), out); err == nil {
		t.Fatal("opened a chat outside the bound workspace")
	}
	project := filepath.Join(cfg.Bridge.CWD, "project")
	if err := os.Mkdir(project, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := m.Open("sid", "", project, out); err != nil {
		t.Fatal(err)
	}
	if opened := <-out; opened.Type != protocol.TypeSessionOpened {
		t.Fatalf("expected session_opened, got %s", opened.Type)
	}
	if err := os.Remove(project); err != nil {
		t.Fatal(err)
	}
	m.Prompt(t.Context(), "sid", protocol.PromptPayload{RunID: "run", Content: "describe the image", Attachments: []protocol.AttachmentPayload{{
		Name: "image.png", MimeType: "image/png", Size: 4, Data: "dGVzdA==",
	}}}, out)
	failure := <-out
	payload, err := protocol.Decode[protocol.ErrorPayload](failure)
	if failure.Type != protocol.TypeError || err != nil || payload.Code != "WORKSPACE_UNAVAILABLE" || payload.RunID != "run" {
		t.Fatalf("unexpected chat response: %#v, %v", payload, err)
	}
	if _, err := os.Stat(filepath.Join(cfg.Bridge.CWD, ".codex-bridge")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unavailable run directory was still used to stage images: %v", err)
	}
}

func TestPreparePromptContentWritesImageAttachment(t *testing.T) {
	cfg := config.Default()
	cfg.Bridge.CWD = t.TempDir()
	m := NewSessionManager(&cfg)

	content, cleanup, err := m.preparePromptContent("sid", "describe it", []protocol.AttachmentPayload{
		{
			Name:     "../screen shot.png",
			MimeType: "image/png",
			Size:     4,
			Data:     base64.StdEncoding.EncodeToString([]byte("test")),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()

	if !strings.Contains(content, "describe it") || !strings.Contains(content, "Uploaded image files:") {
		t.Fatalf("content = %q", content)
	}
	var path string
	for _, line := range strings.Split(content, "\n") {
		if strings.HasPrefix(line, "- ") {
			path = strings.TrimSpace(strings.TrimPrefix(line, "- "))
			break
		}
	}
	if path == "" {
		t.Fatalf("missing attachment path in content: %q", content)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "test" {
		t.Fatalf("attachment data = %q", data)
	}
	if strings.Contains(path, "..") || !strings.HasSuffix(path, "screen-shot.png") {
		t.Fatalf("unsafe path = %q", path)
	}
}
