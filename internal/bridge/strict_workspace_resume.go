package bridge

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/tencent/codex-bridge/internal/config"
)

const maxImportedNativeTranscript = 256 << 20

func strictRuntimeDirectory(workspace string) string {
	return filepath.Join(strictWorkspaceRuntimeBase(), strictWorkspaceID(workspace))
}

func importStrictCodexTranscript(privateHome, threadID string) error {
	legacyHome := firstNonEmptyEnv("CODEX_HOME", "CODEX_CONFIG_HOME")
	if legacyHome == "" || !validNativeCLIIdentity(threadID) {
		return nil
	}
	destination, err := os.OpenRoot(filepath.Join(privateHome, ".codex"))
	if err != nil {
		return err
	}
	defer destination.Close()
	if path, err := strictCodexTranscriptPath(destination, threadID); err != nil || path != "" {
		return err
	}
	source, err := os.OpenRoot(expandHome(legacyHome))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer source.Close()
	path, err := strictCodexTranscriptPath(source, threadID)
	if err != nil || path == "" {
		return err
	}
	return copyNativeTranscriptIfMissing(source, destination, filepath.FromSlash(path))
}

func strictCodexTranscriptPath(root *os.Root, threadID string) (string, error) {
	for _, dir := range []string{"sessions", "archived_sessions"} {
		var found string
		err := fs.WalkDir(root.FS(), dir, func(path string, entry fs.DirEntry, err error) error {
			if path == dir && errors.Is(err, fs.ErrNotExist) {
				return fs.SkipAll
			}
			if err != nil {
				return err
			}
			if entry.Type().IsRegular() && matchesCodexTranscript(entry.Name(), threadID) {
				found = path
				return fs.SkipAll
			}
			return nil
		})
		if err != nil || found != "" {
			return found, err
		}
	}
	return "", nil
}

func matchesCodexTranscript(name, threadID string) bool {
	if filepath.Ext(name) != ".jsonl" {
		return false
	}
	return codexRolloutID(name) == threadID || (strings.HasPrefix(threadID, "thr_") &&
		(name == threadID+".jsonl" || strings.HasSuffix(name, "-"+threadID+".jsonl")))
}

func strictClaudeConfigDirectory(cfg *config.Config, cwd string) (string, error) {
	workspace, _, err := strictWorkspaceDirectory(cfg.Bridge.CWD, cwd)
	if err != nil {
		return "", err
	}
	return filepath.Join(strictRuntimeDirectory(workspace), "home", ".claude"), nil
}

func importStrictClaudeTranscript(cfg *config.Config, cwd, sessionID string) (string, error) {
	privateConfigDir, err := strictClaudeConfigDirectory(cfg, cwd)
	if err != nil {
		return "", err
	}
	if firstNonEmptyEnv("CLAUDE_CONFIG_DIR", "CLAUDE_HOME") == "" || !validNativeCLIIdentity(sessionID) {
		return privateConfigDir, nil
	}
	if _, err := prepareStrictWorkspaceHome(filepath.Dir(filepath.Dir(privateConfigDir))); err != nil {
		return "", err
	}
	return privateConfigDir, copyStrictClaudeTranscript(privateConfigDir, cwd, sessionID)
}

func copyStrictClaudeTranscript(privateConfigDir, cwd, sessionID string) error {
	legacyConfigDir := firstNonEmptyEnv("CLAUDE_CONFIG_DIR", "CLAUDE_HOME")
	if legacyConfigDir == "" || !validNativeCLIIdentity(sessionID) {
		return nil
	}
	source, err := os.OpenRoot(expandHome(legacyConfigDir))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer source.Close()
	destination, err := os.OpenRoot(privateConfigDir)
	if err != nil {
		return err
	}
	defer destination.Close()
	path := filepath.Join(claudeProjectDirForConfig(cwd, "."), sessionID+".jsonl")
	return copyNativeTranscriptIfMissing(source, destination, path)
}

func copyNativeTranscriptIfMissing(source, destination *os.Root, path string) error {
	if _, err := destination.Stat(path); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	info, err := source.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > maxImportedNativeTranscript {
		return errors.New("legacy native transcript is not a regular file within the import limit")
	}
	file, err := source.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil {
		return err
	}
	if !opened.Mode().IsRegular() || !os.SameFile(info, opened) || opened.Size() != info.Size() {
		return errors.New("legacy native transcript changed during import")
	}
	return installRootFile(destination, path, io.NewSectionReader(file, 0, info.Size()), 0o600, false)
}
