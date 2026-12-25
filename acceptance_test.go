package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tencent/codex-bridge/internal/store"
)

func TestRegistrationSetup(t *testing.T) {
	lan, _ := parseSite("http://10.0.0.10:8080", 0)
	if lan.registration.Enabled || !lan.registration.RequireTurnstile {
		t.Fatal("registration must default closed")
	}
	if err := lan.setRegistration("trusted"); err != nil || !lan.registration.Enabled || lan.registration.RequireTurnstile {
		t.Fatal("trusted LAN trial not configured")
	}
	site, _ := parseSite("https://hub.example.org", 0)
	if site.setRegistration("trusted") == nil {
		t.Fatal("public registration without verification")
	}
	file := filepath.Join(t.TempDir(), "turnstile.yaml")
	for _, input := range []string{"turnstile_site_key: only", "turnstile_site_key: widget\nturnstile_secret: private\nturnstile_hostname: wrong.example.org", "malformed: [private"} {
		if err := os.WriteFile(file, []byte(input), 0600); err != nil {
			t.Fatal(err)
		}
		fresh, _ := parseSite(site.origin, 0)
		if err := fresh.setRegistration(file); err == nil || strings.Contains(err.Error(), "private]") {
			t.Fatal("unexpected Turnstile validation")
		}
	}
	if err := os.WriteFile(file, []byte("turnstile_site_key: widget\nturnstile_secret: mock-secret\nturnstile_hostname: hub.example.org\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := site.setRegistration(file); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(t.TempDir(), "hub")
	if err := createInstance(root, site, "owner", "mock password"); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadInstance(root)
	if err != nil || !cfg.Auth.Registration.Enabled || !cfg.Auth.Registration.RequireTurnstile || cfg.Auth.Registration.TurnstileSecret != "mock-secret" {
		t.Fatal("missing protected registration configuration")
	}
	if err := os.Chmod(file, 0644); err != nil {
		t.Fatal(err)
	}
	if site.setRegistration(file) == nil {
		t.Fatal("accepted public credentials file")
	}
}

func TestAcceptanceMatchesOnlySameOnlineEndpoint(t *testing.T) {
	agent := store.Agent{Name: "work", ID: "a", Online: true}
	online := []store.Agent{agent}
	if err := matchOnlineEndpoint("work", online, online); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]store.Agent{nil, {agent, agent}, {{Name: "work", ID: "b", Online: true}}, {{Name: "work", ID: "a"}}, {{Name: "other", ID: "a", Online: true}}} {
		if matchOnlineEndpoint("work", bad, online) == nil || matchOnlineEndpoint("work", online, bad) == nil {
			t.Fatal("false positive endpoint acceptance")
		}
	}
}

func TestPairDoesNotReplaceEnrollmentFile(t *testing.T) {
	requests := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method != "POST" || r.URL.Path != "/api/bridge-tokens" {
			t.Error("unexpected pairing request")
		}
		w.WriteHeader(201)
		_, _ = w.Write([]byte(`{"token":"mock-enrollment"}`))
	}))
	defer srv.Close()
	c := instanceClient{base: srv.URL, http: srv.Client()}
	file := filepath.Join(t.TempDir(), "pair")
	if err := c.pair(t.Context(), "work", file); err != nil {
		t.Fatal(err)
	}
	if c.pair(t.Context(), "work", file) == nil || requests != 1 {
		t.Fatal("issued duplicate token")
	}
	info, err := os.Stat(file)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("expected private token file")
	}
}

func TestWebsiteAcceptance(t *testing.T) {
	for _, tc := range []struct {
		asset string
		ok    bool
	}{{"export default 1", true}, {"", false}, {"<html>", false}} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/" {
				_, _ = w.Write([]byte(`<div id="root"></div><script src="/assets/a.js"></script>`))
				return
			}
			_, _ = w.Write([]byte(tc.asset))
		}))
		err := checkWebsite(srv.URL)
		srv.Close()
		if (err == nil) != tc.ok {
			t.Errorf("unexpected asset result %v", err)
		}
	}
}
