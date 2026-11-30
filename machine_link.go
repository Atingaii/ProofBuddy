package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

var errMachineLinkRunning = errors.New("machine connection already running")

func prepareMachineLink(opts *linkOptions, scope string) error {
	decoded, err := hex.DecodeString(scope)
	if err != nil || len(decoded) != 16 {
		return errors.New("link --machine-scope must be the value from the Hub's connection command")
	}
	hub, err := url.Parse(opts.HubURL)
	if err != nil || hub.Hostname() == "" || hub.User != nil || hub.Fragment != "" ||
		hub.RawQuery != "" || (hub.Scheme != "http" && hub.Scheme != "https") ||
		(hub.Path != "" && hub.Path != "/") {
		return errors.New("machine connection requires an HTTP or HTTPS Hub origin")
	}
	host := strings.ToLower(hub.Host)
	if (hub.Scheme == "https" && hub.Port() == "443") || (hub.Scheme == "http" && hub.Port() == "80") {
		host = strings.TrimSuffix(host, ":"+hub.Port())
	}
	digest := sha256.Sum256([]byte(hub.Scheme + "://" + host + "\x00" + hex.EncodeToString(decoded)))
	opts.MachineScope = scope
	opts.Hash = "machine-" + hex.EncodeToString(digest[:16])
	setLinkPaths(opts)
	return nil
}

func lockMachineLink(path string, nonblocking bool) (*os.File, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	mode := unix.LOCK_EX
	if nonblocking {
		mode |= unix.LOCK_NB
	}
	if err = unix.Flock(int(file.Fd()), mode); err == nil {
		return file, nil
	}
	_ = file.Close()
	if errors.Is(err, unix.EWOULDBLOCK) {
		return nil, errMachineLinkRunning
	}
	return nil, err
}

func checkMachineRepairIdentity(opts linkOptions) error {
	if opts.MachineID == "" {
		return nil
	}
	current, err := os.ReadFile(opts.MIDPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if strings.TrimSpace(string(current)) != opts.MachineID {
		return errors.New("local machine identity differs from the requested repair target")
	}
	return nil
}
