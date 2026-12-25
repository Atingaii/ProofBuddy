package main

import (
	"bytes"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/tencent/codex-bridge/internal/store"
)

func TestSetupSites(t *testing.T) {
	for _, tc := range []struct {
		url            string
		upstream, port int
		secure         bool
		mcp, proxy     string
	}{
		{"http://127.0.0.1:8088", 0, 8088, false, "", ""},
		{"http://localhost:8111/", 0, 8111, false, "", ""},
		{"http://10.0.0.10:8080", 0, 8080, false, "http://127.0.0.1:8080", ""},
		{"http://10.0.0.10:8080", 18089, 18089, false, "http://127.0.0.1:18089", "bind 10.0.0.10"},
		{"https://hub.example.org", 19191, 19191, true, "", "reverse_proxy 127.0.0.1:19191"},
	} {
		t.Run(tc.url, func(t *testing.T) {
			site, err := parseSite(tc.url, tc.upstream)
			if err != nil {
				t.Fatal(err)
			}
			if tc.secure {
				if !strings.Contains(site.proxy, "reverse_proxy /mcp 127.0.0.1:19191") || strings.Count(site.proxy, "header_up Host {upstream_hostport}") != 1 {
					t.Fatal("HTTPS MCP requires a dedicated upstream Host")
				}
			} else if strings.Contains(site.proxy, "header_up Host") {
				t.Fatal("unexpected HTTP proxy header override")
			}
			if site.port != tc.port || site.secure != tc.secure || site.mcp != tc.mcp || (site.proxy == "") != (tc.proxy == "") || !strings.Contains(site.proxy, tc.proxy) {
				t.Fatalf("unexpected site: %+v", site)
			}
		})
	}
	for _, raw := range []string{
		"", "10.0.0.1", "http://0.0.0.0", "http://hub.example.org", "http://8.8.8.8",
		"http://127.0.0.1:0", "http://10.0.0.1:65536", "https://example.org:65536",
		"https://example.org/path", "https://x@example.org", "https://example.org?#",
		"https://{env.HOST}", "https://*.example.org", "http://10.1.2.3\nother", "ftp://localhost",
	} {
		if _, err := parseSite(raw, 0); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
}

func TestSetupBusyPort(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	dir := filepath.Join(t.TempDir(), "unused")
	port := strconv.Itoa(listener.Addr().(*net.TCPAddr).Port)
	for _, args := range [][]string{
		{"--site", "http://" + listener.Addr().String()},
		{"--site", "https://hub.example.org", "--upstream-port", port},
	} {
		err := run(append([]string{"setup", "--dir", dir, "--password-stdin"}, args...))
		if err == nil || !strings.Contains(err.Error(), "unavailable") {
			t.Fatal("expected busy port to block setup before password input")
		}
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Fatal("unexpected files on port conflict")
		}
	}
}

func TestSetupInstance(t *testing.T) {
	const password = "example test only"
	root := filepath.Join(t.TempDir(), "hub")
	site, err := parseSite("http://192.168.1.5:8080", 18089)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", "short", strings.Repeat("x", 73), strings.Repeat(" ", 12)} {
		if createInstance(root, site, "operator", bad) == nil {
			t.Fatal("invalid password accepted")
		}
	}
	if err := createInstance(root, site, "operator", password); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_BRIDGE_ENV_FILE", filepath.Join(root, "missing"))
	t.Setenv("HUB_DB_PATH", "unused.db")
	t.Setenv("APP_HOST", "0.0.0.0")
	t.Setenv("JWT_SECRET", "ignore")
	cfg, err := loadInstance(root)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Gateway.Host != "127.0.0.1" || cfg.Gateway.Port != 18089 || cfg.Hub.DBPath != filepath.Join(root, "hub.db") || cfg.Auth.BootstrapUsername != "operator" || cfg.Auth.Registration.Enabled || len(cfg.Auth.JWTSecret) != 64 || cfg.Automation.MCPURL != site.mcp {
		t.Fatal("instance configuration mismatch")
	}
	if err := createInstance(root, site, "different", "different pass"); err == nil {
		t.Fatal("overwrote existing instance")
	}
	if err := run([]string{"setup", "--dir", root}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatal("expected rejection before prompting")
	}
	after, err := loadInstance(root)
	if err != nil || after.Auth.JWTSecret != cfg.Auth.JWTSecret {
		t.Fatal("secret changed")
	}
	for _, name := range []string{"hub.yaml", "hub.db", "Caddyfile"} {
		data, err := os.ReadFile(filepath.Join(root, name))
		if err != nil || bytes.Contains(data, []byte(password)) {
			t.Fatalf("missing file or plaintext password in %s", name)
		}
	}
	st, err := store.Open(cfg.Hub.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	_, err = st.AuthenticateUser(t.Context(), "operator", password)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "hub.yaml")
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{strings.Replace(string(original), cfg.Auth.JWTSecret, "", 1), strings.Replace(string(original), "cookie_secure: false", "cookie_secure: true", 1), string(original) + "unknown: 1\n"} {
		if err := os.WriteFile(path, []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadInstance(root); err == nil {
			t.Fatal("invalid configuration accepted")
		}
	}
	if err := os.WriteFile(path, original, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(cfg.Hub.DBPath); err != nil {
		t.Fatal(err)
	}
	if _, err := loadInstance(root); err == nil {
		t.Fatal("missing database accepted")
	}
}

func TestSetupDirectLAN(t *testing.T) {
	root := filepath.Join(t.TempDir(), "lan")
	site, err := parseSite("http://10.0.0.10:8080", 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := createInstance(root, site, "owner", "example test only"); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadInstance(root)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Gateway.Host != "10.0.0.10" || cfg.Gateway.Port != 8080 || cfg.Automation.MCPURL != "http://127.0.0.1:8080" || cfg.Hub.CookieSecure {
		t.Fatal("unexpected LAN policy")
	}
	if _, err := os.Stat(filepath.Join(root, "Caddyfile")); !os.IsNotExist(err) {
		t.Fatal("direct LAN must not require Caddy")
	}
	for _, args := range [][]string{
		{"start", "10.0.0.11:8080", "--dir", root},
		{"start", "--dir", root, "--admin", "other"},
		{"start", "--dir", root, "--upstream-port", "18089"},
	} {
		if err := run(args); err == nil || !strings.Contains(err.Error(), "already configured") {
			t.Fatalf("expected config conflict, got %v", err)
		}
	}
	path := filepath.Join(root, "hub.yaml")
	orig, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"0.0.0.0", "10.0.0.11", "127.0.0.1", "8.8.8.8"} {
		if err := os.WriteFile(path, bytes.Replace(orig, []byte("10.0.0.10"), []byte(host), 1), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadInstance(root); err == nil {
			t.Errorf("accepted unexpected listener %s", host)
		}
	}
}

func TestListenHubRollsBackFirstBind(t *testing.T) {
	occupied, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := occupied.Addr().(*net.TCPAddr)
	occupied.Close()
	// An invalid second address simulates a missing interface without publishing a port.
	if _, err := listenHub("invalid:host", addr.Port); err == nil {
		t.Fatal("expected failure")
	}
	again, err := net.Listen("tcp4", addr.String())
	if err != nil {
		t.Fatal(err)
	}
	again.Close()
}
