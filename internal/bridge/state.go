package bridge

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/tencent/codex-bridge/internal/store"
)

func loadMachineID(path string) (string, error) {
	path = expandHome(path)
	if path == "" {
		path = expandHome("~/.codex-bridge/machine_id")
	}
	id, err := readMachineID(path)
	if !errors.Is(err, os.ErrNotExist) {
		return id, err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	file, err := os.CreateTemp(dir, ".machine-id-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(file.Name())
	id = store.NewID("mac")
	_, err = file.WriteString(id + "\n")
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", err
	}
	// Publish the complete file without replacing the winner of another start.
	if err := os.Link(file.Name(), path); errors.Is(err, os.ErrExist) {
		return readMachineID(path)
	} else if err != nil {
		return "", err
	}
	return id, nil
}

func readMachineID(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(string(data))
	if id == "" {
		return "", fmt.Errorf("machine ID file %q is empty", path)
	}
	return id, nil
}

func loadToken(value, path string) (string, error) {
	if value != "" {
		return strings.TrimSpace(value), nil
	}
	if path != "" {
		data, err := os.ReadFile(expandHome(path))
		if err != nil {
			return "", err
		}
		value = strings.TrimSpace(string(data))
	}
	if value == "" {
		return "", errors.New("bridge token is required")
	}
	return value, nil
}

func expandHome(path string) string {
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
