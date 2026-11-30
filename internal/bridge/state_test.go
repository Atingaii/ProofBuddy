package bridge

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadMachineIDConcurrentFirstStart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state", "machine_id")
	const workers = 32
	type result struct {
		id  string
		err error
	}
	start := make(chan struct{})
	results := make(chan result, workers)
	for i := 0; i < workers; i++ {
		go func() {
			<-start
			id, err := loadMachineID(path)
			results <- result{id: id, err: err}
		}()
	}
	close(start)
	first := <-results
	if first.err != nil || !strings.HasPrefix(first.id, "mac_") {
		t.Errorf("first machine ID = %q, %v", first.id, first.err)
	}
	for i := 1; i < workers; i++ {
		got := <-results
		if got.err != nil || got.id != first.id {
			t.Errorf("concurrent machine ID = %q, %v; want %q", got.id, got.err, first.id)
		}
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != first.id+"\n" {
		t.Fatalf("stored machine ID = %q, %v; want %q", data, err, first.id+"\n")
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil || len(entries) != 1 || entries[0].Name() != "machine_id" {
		t.Fatalf("machine state directory = %v, %v", entries, err)
	}
	info, err := entries[0].Info()
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("machine ID file info = %v, %v; want mode 0600", info, err)
	}
}

func TestLoadMachineIDPreservesExistingState(t *testing.T) {
	for _, test := range []struct {
		name string
		data string
		want string
	}{
		{name: "legacy identity", data: "  legacy-123\n", want: "legacy-123"},
		{name: "empty state", data: "\n"},
	} {
		t.Run(test.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "machine_id")
			if err := os.WriteFile(path, []byte(test.data), 0o600); err != nil {
				t.Fatal(err)
			}
			id, err := loadMachineID(path)
			if id != test.want || (err == nil) != (test.want != "") {
				t.Errorf("loadMachineID = %q, %v; want %q", id, err, test.want)
			}
			data, err := os.ReadFile(path)
			if err != nil || string(data) != test.data {
				t.Errorf("existing machine ID changed to %q, %v", data, err)
			}
		})
	}
}
