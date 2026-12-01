package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestMachineLinkStateIsScopedByHubAndAccount(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	const scope = "0102030405060708090a0b0c0d0e0f00"
	prepare := func(hub, dir, name, token, account string) linkOptions {
		t.Helper()
		options, err := prepareLinkOptions(hub, token, "review-required", filepath.Join(home, dir), name, "")
		if err != nil {
			t.Fatal(err)
		}
		if err := prepareMachineLink(&options, account); err != nil {
			t.Fatal(err)
		}
		return options
	}
	first := prepare("https://hub.example.test", "project-a", "first", "token-a", scope)
	second := prepare("https://HUB.example.test:443/", "project-b", "changed", "token-b", scope)
	if first.Service != second.Service || first.MIDPath != second.MIDPath || first.RunningLockPath != second.RunningLockPath {
		t.Fatal("directory, label, token or equivalent origin changed the installation identity")
	}
	differentUser := prepare("https://hub.example.test", "project-a", "first", "token-a", "0102030405060708090a0b0c0d0e0f01")
	differentHub := prepare("https://another.example.test", "project-a", "first", "token-a", scope)
	if first.Service == differentUser.Service || first.Service == differentHub.Service {
		t.Fatal("machine installation state was reused across users or Hub origins")
	}
	if err := prepareMachineLink(&first, "../../../local-file"); err == nil {
		t.Fatal("invalid scope was accepted")
	}
}

func TestMachineLinkLockAndRepairIdentity(t *testing.T) {
	state := t.TempDir()
	path := filepath.Join(state, "machine.lock")
	first, err := lockMachineLink(path, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := lockMachineLink(path, true); !errors.Is(err, errMachineLinkRunning) {
		t.Fatalf("second lock error = %v; want already running", err)
	}
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := lockMachineLink(path, true)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	opts := linkOptions{MIDPath: filepath.Join(state, "machine_id"), MachineID: "existing"}
	if err := os.WriteFile(opts.MIDPath, []byte("existing\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := checkMachineRepairIdentity(opts); err != nil {
		t.Fatal(err)
	}
	opts.MachineID = "another-machine"
	if err := checkMachineRepairIdentity(opts); err == nil {
		t.Fatal("a repair would replace a different local machine identity")
	}
}
