package hub

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tencent/codex-bridge/internal/bridge"
	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

func TestProjectHandoffThroughTwoBridges(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("Git is required for the handoff integration")
	}
	s, st, uid, _ := newOrchestrationTestServer(t)
	server := httptest.NewServer(s)
	t.Cleanup(server.Close)
	ctx := context.Background()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sourceDir, targetDir := filepath.Join(root, "source"), filepath.Join(root, "target")
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git(root, "init", "-q", sourceDir)
	if err := os.WriteFile(filepath.Join(sourceDir, "README.md"), []byte("# Reviewed project\n"), 0600); err != nil {
		t.Fatal(err)
	}
	git(sourceDir, "add", "README.md")
	git(sourceDir, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "Accepted version")
	commit := git(sourceDir, "rev-parse", "HEAD")
	tree := git(sourceDir, "rev-parse", "HEAD^{tree}")
	git(sourceDir, "remote", "add", "origin", "https://example-user:sample-value@github.com/Example/Project.git")
	git(root, "init", "-q", targetDir)
	git(targetDir, "remote", "add", "origin", "git@github.com:example/project.git")

	startBridge := func(name, dir string) (store.Project, func()) {
		t.Helper()
		cfg := config.Default()
		cfg.Bridge.HubURL, cfg.Bridge.Token, cfg.Bridge.Name = server.URL, store.NewToken("enr"), name
		cfg.Bridge.CWD, cfg.Bridge.MachineIDFile, cfg.Bridge.Runner = dir, filepath.Join(root, name+"-id"), "echo"
		if err := os.WriteFile(cfg.Bridge.MachineIDFile, []byte(name+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := st.CreateEnrollTokenForUser(ctx, cfg.Bridge.Token, uid, name, nil); err != nil {
			t.Fatal(err)
		}
		runCtx, cancel := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() {
			defer close(done)
			_ = bridge.NewClient(&cfg, "handoff-test").Run(runCtx)
		}()
		stop := func() {
			cancel()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Error("Bridge did not stop")
			}
		}
		t.Cleanup(stop)
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
			agents, err := st.ListAgentsForUser(ctx, uid, false)
			if err != nil {
				t.Fatal(err)
			}
			for _, agent := range agents {
				if agent.MachineID == name && s.pool.AgentOnline(agent.ID) {
					project, err := st.CreateProject(ctx, uid, store.Project{Name: name, AgentID: agent.ID, CWD: dir})
					if err != nil {
						t.Fatal(err)
					}
					return project, stop
				}
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatal("Bridge did not register")
		return store.Project{}, nil
	}
	source, _ := startBridge("handoff-source", sourceDir)
	target, stopTarget := startBridge("handoff-target", targetDir)
	task, err := st.CreateProjectTask(ctx, uid, store.ProjectTask{ProjectID: source.ID, Title: "Delivery", Goal: "Verify work"})
	if err != nil {
		t.Fatal(err)
	}
	// Seed the persisted receipt. The acceptance flow is exercised in the project work tests.
	receipts, err := sql.Open("sqlite", s.cfg.Hub.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = receipts.Close() })
	deliveryID := store.NewID("pdl")
	if _, err := receipts.Exec(`INSERT INTO project_task_deliveries
		(id, task_id, run_id, prompt_seq, requirement_version, evidence_seq, git_head, source_digest, commands_json, created_at, accepted_at)
		VALUES (?, ?, 'fixture-run', 1, 0, 2, ?, 'fixture', '[]', 1, 0)`, deliveryID, task.ID, commit); err != nil {
		t.Fatal(err)
	}
	path := "/api/projects/" + source.ID + "/tasks/" + task.ID + "/deliveries/" + deliveryID + "/handoff-check"
	check := func(userID, requestPath string, payload map[string]string, wantHTTP int) map[string]string {
		t.Helper()
		token, _, err := s.signer.Sign(userID)
		if err != nil {
			t.Fatal(err)
		}
		body, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+requestPath, bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: accessCookieName, Value: token})
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var result map[string]string
		if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != wantHTTP {
			t.Fatalf("status = %d, want %d: %#v", resp.StatusCode, wantHTTP, result)
		}
		return result
	}
	input := map[string]string{"targetProjectId": target.ID}
	if got := check(uid, path, input, http.StatusConflict); got["code"] != "PROJECT_DELIVERY_UNVERIFIED" {
		t.Fatalf("unaccepted delivery = %#v", got)
	}
	if _, err := receipts.Exec(`UPDATE project_task_deliveries SET accepted_at = 2 WHERE id = ?`, deliveryID); err != nil {
		t.Fatal(err)
	}
	other, err := st.UpsertUser(ctx, "handoff-peer", "test-secret")
	if err != nil {
		t.Fatal(err)
	}
	otherMachine, err := st.UpsertAgentForUser(ctx, other.ID, "Peer", "handoff-other", "", "", []string{targetDir})
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := st.CreateProject(ctx, other.ID, store.Project{Name: "Other", AgentID: otherMachine.ID, CWD: targetDir})
	if err != nil {
		t.Fatal(err)
	}
	check(other.ID, path, input, http.StatusNotFound)
	check(uid, path, map[string]string{"targetProjectId": foreign.ID}, http.StatusNotFound)
	check(uid, strings.Replace(path, task.ID, "ptk_missing", 1), input, http.StatusNotFound)
	check(uid, path, map[string]string{"targetProjectId": source.ID}, http.StatusConflict)
	check(uid, path, map[string]string{"targetProjectId": target.ID, "commit": commit}, http.StatusBadRequest)
	assertOutcome := func(status, side string) {
		t.Helper()
		got := check(uid, path, input, http.StatusOK)
		if got["status"] != status || got["side"] != side || got["repository"] != "" || got["commit"] != "" || got["tree"] != "" {
			t.Fatalf("handoff = %#v, want %s %s with no evidence", got, status, side)
		}
	}
	assertOutcome("commit_unavailable", "target")
	git(targetDir, "fetch", "-q", sourceDir, "HEAD")
	before := git(targetDir, "for-each-ref")
	beforeHEAD := git(targetDir, "symbolic-ref", "HEAD")
	if got := check(uid, path, input, http.StatusOK); got["status"] != "ready" || got["commit"] != commit || got["tree"] != tree || got["repository"] != "github.com/example/project" {
		t.Fatalf("verified handoff = %#v", got)
	}
	if after := git(targetDir, "for-each-ref"); after != before {
		t.Fatalf("target refs changed: %q -> %q", before, after)
	}
	if after := git(targetDir, "symbolic-ref", "HEAD"); after != beforeHEAD {
		t.Fatalf("target HEAD changed: %q -> %q", beforeHEAD, after)
	}
	git(targetDir, "remote", "set-url", "origin", "https://github.com/other/project.git")
	assertOutcome("repository_mismatch", "")
	git(targetDir, "config", "--add", "remote.origin.url", "https://github.com/example/project.git")
	assertOutcome("repository_unavailable", "target")

	stopTarget()
	for deadline := time.Now().Add(5 * time.Second); s.pool.AgentOnline(target.AgentID) && time.Now().Before(deadline); {
		time.Sleep(20 * time.Millisecond)
	}
	assertOutcome("offline", "target")
	old := testBridgeConn(target.AgentID, 8)
	s.pool.RegisterAgent(old)
	t.Cleanup(func() { s.pool.UnregisterAgent(target.AgentID, old) })
	assertOutcome("unsupported", "target")
	if len(old.send) != 0 {
		t.Fatal("legacy Bridge received an unsupported request")
	}
	for _, test := range []struct {
		name      string
		interrupt func(context.CancelFunc)
		wantBody  string
	}{
		{"target reconnects with an older version", func(context.CancelFunc) {
			s.pool.RegisterAgent(testBridgeConn(target.AgentID, 8))
		}, `{"status":"unsupported","side":"target"}`},
		{"client cancels the check", func(cancel context.CancelFunc) { cancel() }, ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			candidate := testBridgeConn(target.AgentID, 8)
			candidate.capabilities.ProjectHandoffCheck = protocol.ProjectHandoffCheckVersion
			s.pool.RegisterAgent(candidate)
			t.Cleanup(func() { s.pool.UnregisterAgent(target.AgentID, candidate) })
			ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			body := strings.NewReader(`{"targetProjectId":"` + target.ID + `"}`)
			req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, body)
			req.SetPathValue("projectID", source.ID)
			req.SetPathValue("taskID", task.ID)
			req.SetPathValue("deliveryID", deliveryID)
			rec := httptest.NewRecorder()
			done := make(chan struct{})
			go func() {
				defer close(done)
				s.handleProjectHandoffCheck(rec, req, uid)
			}()
			select {
			case <-candidate.send:
			case <-done:
				t.Fatalf("check completed before target probe: %s", rec.Body.String())
			case <-ctx.Done():
				t.Fatal("target probe did not start")
			}
			test.interrupt(cancel)
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatal("check did not return")
			}
			if body := strings.TrimSpace(rec.Body.String()); body != test.wantBody {
				t.Fatalf("handoff response = %q, want %q", body, test.wantBody)
			}
		})
	}
	if err := st.TouchAgentWorkingDirs(ctx, target.AgentID, []string{root}); err != nil {
		t.Fatal(err)
	}
	if got := check(uid, path, input, http.StatusConflict); got["code"] != "PROJECT_DIRECTORY_UNAVAILABLE" {
		t.Fatalf("withdrawn directory = %#v", got)
	}
	if scope, err := st.ProjectTaskExecution(ctx, uid, source.ID, task.ID); err != nil || scope.RunID != "" {
		t.Fatalf("handoff started work: %#v %v", scope, err)
	}
}

func TestProjectHandoffResponseBoundToBridgeConnection(t *testing.T) {
	s, _, _, agentID := newOrchestrationTestServer(t)
	conn := testBridgeConn(agentID, 2)
	s.pool.RegisterAgent(conn)
	commit, tree := strings.Repeat("a", 40), strings.Repeat("b", 40)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	completed := make(chan protocol.ProjectHandoffProbeResult, 1)
	directory := t.TempDir()
	go func() { completed <- s.probeProjectHandoff(ctx, conn, directory, commit) }()
	var env protocol.Envelope
	select {
	case env = <-conn.send:
	case <-ctx.Done():
		t.Fatal("probe not sent")
	}
	probe, err := protocol.Decode[protocol.ProjectHandoffProbe](env)
	if err != nil {
		t.Fatal(err)
	}
	reply := protocol.ProjectHandoffProbeResult{RequestID: probe.RequestID, Status: protocol.HandoffReady, Commit: commit, Tree: tree, Repository: "github.com/example/project"}
	replacement := testBridgeConn(agentID, 2)
	s.pool.RegisterAgent(replacement)
	s.receiveHandoffProbe(replacement, protocol.MustEnvelope(protocol.TypeProjectHandoffProbeResult, "", reply))
	s.receiveHandoffProbe(conn, protocol.MustEnvelope(protocol.TypeProjectHandoffProbeResult, "", reply))
	if got := <-completed; got.Status != protocol.HandoffOffline {
		t.Fatalf("disconnected probe = %#v", got)
	}
}
