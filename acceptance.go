package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/protocol"
	"github.com/tencent/codex-bridge/internal/store"
)

type instanceClient struct {
	base string
	http *http.Client
}

// Keep login cookies and response bodies in memory. Never log credentials or
// follow a redirect to a different service during acceptance.
func (c instanceClient) request(ctx context.Context, path string, body, out any) error {
	var input io.Reader
	method := http.MethodGet
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		input = bytes.NewReader(b)
		method = http.MethodPost
	}
	r, err := http.NewRequestWithContext(ctx, method, c.base+path, input)
	if err != nil {
		return err
	}
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(r)
	if err != nil {
		return fmt.Errorf("%s unavailable: %w", path, err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("%s returned HTTP %d", path, res.StatusCode)
	}
	if json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(out) != nil {
		return fmt.Errorf("invalid response from %s", path)
	}
	return nil
}

func runAcceptance(cmd string, args []string) error {
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	dir := fs.String("dir", "", "instance directory (default ~/.proofbuddy)")
	stdin := fs.Bool("password-stdin", false, "read administrator password from a pipe")
	endpoint := fs.String("endpoint", "", "expected Bridge name")
	var out string
	var hubOnly, echo bool
	if cmd == "pair" {
		fs.StringVar(&out, "out", "", "new private enrollment file for this Bridge")
	} else {
		fs.BoolVar(&echo, "echo", false, "create a test chat and verify a round trip on an echo Bridge")
		fs.BoolVar(&hubOnly, "hub-only", false, "check Hub and MCP without requiring a Bridge")
	}
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	*endpoint = strings.TrimSpace(*endpoint)
	if fs.NArg() != 0 || (hubOnly && (*endpoint != "" || echo)) || (!hubOnly && *endpoint == "") || len([]rune(*endpoint)) > 80 || cmd == "pair" && out == "" {
		fs.Usage()
		return errors.New("specify an endpoint name (1-80 characters) and the required options")
	}
	if *dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		*dir = filepath.Join(home, ".proofbuddy")
	}
	cfg, err := loadInstance(filepath.Clean(*dir))
	if err != nil {
		return err
	}
	base := fmt.Sprintf("http://127.0.0.1:%d", cfg.Gateway.Port)
	if cfg.Hub.CookieSecure {
		base = strings.TrimSuffix(cfg.Automation.PublicURL, "/")
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		return err
	}
	c := instanceClient{base, &http.Client{Timeout: 10 * time.Second, Jar: jar, CheckRedirect: noInstanceRedirect}}
	var health struct{ Status, Service string }
	if err = c.request(context.Background(), "/health", nil, &health); err != nil {
		return err
	}
	if health.Status != "ok" || health.Service != cfg.App.Name {
		return errors.New("Hub is not healthy")
	}
	if cmd == "verify" {
		if err := checkWebsite(strings.TrimSuffix(cfg.Automation.PublicURL, "/")); err != nil {
			return err
		}
	}
	password, err := readAdminPassword(*stdin, false)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var login struct{ User store.User }
	if err = c.request(ctx, "/api/login", map[string]string{"username": cfg.Auth.BootstrapUsername, "password": password}, &login); err != nil {
		return err
	}
	if !login.User.IsAdmin || login.User.ID == "" || login.User.Username != cfg.Auth.BootstrapUsername {
		return errors.New("administrator identity mismatch")
	}
	if cmd == "pair" {
		return c.pair(ctx, *endpoint, out)
	}
	return c.verify(ctx, cfg, login.User.ID, *endpoint, echo)
}

// Probe the actual browser origin independently of the loopback login and
// MCP path. This client has no cookie jar or authorization header.
func checkWebsite(origin string) error {
	client := &http.Client{Timeout: 8 * time.Second, CheckRedirect: noInstanceRedirect}
	read := func(path string) ([]byte, error) {
		r, err := client.Get(origin + path)
		if err != nil {
			return nil, err
		}
		defer r.Body.Close()
		if r.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("website %s returned HTTP %d", path, r.StatusCode)
		}
		return io.ReadAll(io.LimitReader(r.Body, 1<<20))
	}
	html, err := read("/")
	if err != nil {
		return fmt.Errorf("browser origin unavailable: %w", err)
	}
	asset := regexp.MustCompile(`src="(/assets/[a-zA-Z0-9_.-]+\.js)"`).FindSubmatch(html)
	if len(asset) != 2 || !bytes.Contains(html, []byte(`id="root"`)) {
		return errors.New("expected the embedded Hub UI at the browser origin")
	}
	js, err := read(string(asset[1]))
	if err != nil || len(js) == 0 || bytes.HasPrefix(bytes.TrimSpace(js), []byte("<")) {
		return errors.New("Hub JavaScript asset is missing")
	}
	fmt.Println("OK website and JavaScript from this machine:", origin)
	return nil
}

func noInstanceRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func (c instanceClient) pair(ctx context.Context, name, out string) error {
	f, err := os.OpenFile(out, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	var result struct{ Token string }
	err = c.request(ctx, "/api/bridge-tokens", map[string]string{"name": name, "label": name, "permissionProfile": "review-required", "ttl": "24h"}, &result)
	if err == nil && result.Token == "" {
		err = errors.New("missing enrollment token")
	}
	if err == nil {
		_, err = fmt.Fprintln(f, result.Token)
	}
	if err = errors.Join(err, f.Close()); err != nil {
		_ = os.Remove(out)
		return err
	}
	fmt.Println("Private enrollment file created. Connect the intended Bridge, then run verify --endpoint with its name.")
	return nil
}

func (c instanceClient) verify(ctx context.Context, cfg *config.Config, uid, endpoint string, echo bool) error {
	var policy struct {
		RegistrationEnabled bool
		TurnstileSiteKey    string
	}
	if err := c.request(ctx, "/api/auth/config", nil, &policy); err != nil {
		return err
	}
	reg := cfg.Auth.Registration
	expectedKey := ""
	if reg.Enabled && reg.RequireTurnstile {
		expectedKey = reg.TurnstileSiteKey
	}
	if policy.RegistrationEnabled != reg.Enabled || policy.TurnstileSiteKey != expectedKey {
		return errors.New("registration policy mismatch")
	}
	fmt.Printf("OK Hub and administrator login, registration enabled=%t\n", policy.RegistrationEnabled)
	var access struct{ Token, MCPURL string }
	if err := c.request(ctx, "/api/automation/access", nil, &access); err != nil {
		return err
	}
	expected := cfg.Automation.MCPURL
	if expected == "" {
		expected = cfg.Automation.PublicURL
	}
	if access.Token == "" || access.MCPURL != strings.TrimSuffix(expected, "/")+"/mcp" {
		return errors.New("MCP token unavailable or unexpected MCP address; check personal settings")
	}
	httpClient := &http.Client{Transport: acceptanceTransport{access.Token}, Timeout: 12 * time.Second, CheckRedirect: noInstanceRedirect}
	client := mcp.NewClient(&mcp.Implementation{Name: "proofbuddy-verify", Version: Version}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: access.MCPURL, HTTPClient: httpClient}, nil)
	if err != nil {
		return errors.New("MCP initialization failed; check the configured MCP URL and proxy")
	}
	defer session.Close()
	var account struct{ User store.User }
	if err := acceptanceTool(ctx, session, "proofbridge_get_context", &account); err != nil {
		return err
	}
	if account.User.ID != uid {
		return errors.New("MCP account differs from the login account")
	}
	var listing struct{ Endpoints []store.Agent }
	if err := acceptanceTool(ctx, session, "proofbridge_list_endpoints", &listing); err != nil {
		return err
	}
	fmt.Println("OK MCP proofbridge_get_context and proofbridge_list_endpoints")
	if endpoint == "" {
		fmt.Println("Bridge check skipped (--hub-only)")
		return nil
	}
	var web struct {
		Agents []struct {
			store.Agent
			Capabilities *protocol.BridgeCapabilities
		}
	}
	if err := c.request(ctx, "/api/agents", nil, &web); err != nil {
		return err
	}
	var agents []store.Agent
	var targetID string
	for _, a := range web.Agents {
		agents = append(agents, a.Agent)
		if a.Online && a.Name == endpoint && a.Capabilities != nil && a.Capabilities.Runner == "echo" {
			targetID = a.ID
		}
	}
	if err := matchOnlineEndpoint(endpoint, agents, listing.Endpoints); err != nil {
		return err
	}
	fmt.Println("OK requested Bridge online in Hub and MCP")
	if echo {
		if targetID == "" {
			return errors.New("requested Bridge is not an echo runner; no chat created")
		}
		return c.echoRoundTrip(ctx, targetID)
	}
	return nil
}

func matchOnlineEndpoint(name string, lists ...[]store.Agent) error {
	id := ""
	for _, list := range lists {
		found := ""
		for _, a := range list {
			if a.Online && a.Name == name && a.ID != "" {
				if found != "" {
					return errors.New("multiple online Bridges share this name; choose a unique name")
				}
				found = a.ID
			}
		}
		if found == "" || id != "" && found != id {
			return errors.New("requested Bridge offline, missing or inconsistent between Hub and MCP")
		}
		id = found
	}
	return nil
}

type acceptanceTransport struct{ token string }

func (t acceptanceTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	r := req.Clone(req.Context())
	r.Header.Set("Authorization", "Bearer "+t.token)
	return http.DefaultTransport.RoundTrip(r)
}

func acceptanceTool(ctx context.Context, s *mcp.ClientSession, name string, out any) error {
	res, err := s.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: map[string]any{}})
	if err != nil || res.IsError || res.StructuredContent == nil {
		return fmt.Errorf("MCP %s failed", name)
	}
	raw, err := json.Marshal(res.StructuredContent)
	if err != nil || json.Unmarshal(raw, out) != nil {
		return fmt.Errorf("unexpected MCP result from %s", name)
	}
	return nil
}

// echoRoundTrip is opt-in because it leaves a visible test conversation.
func (c instanceClient) echoRoundTrip(ctx context.Context, id string) error {
	var result struct{ Session struct{ ID string } }
	if err := c.request(ctx, "/api/sessions", map[string]string{"agentId": id, "title": "ProofBuddy deployment check"}, &result); err != nil {
		return err
	}
	sid := result.Session.ID
	if sid == "" {
		return errors.New("test session missing")
	}
	u, err := url.Parse(c.base)
	if err != nil {
		return err
	}
	if u.Scheme == "https" {
		u.Scheme = "wss"
	} else {
		u.Scheme = "ws"
	}
	u.Path = "/ws/chat"
	u.RawQuery = url.Values{"sid": {sid}}.Encode()
	dialer := websocket.Dialer{Jar: c.http.Jar, HandshakeTimeout: 6 * time.Second}
	ws, _, err := dialer.DialContext(ctx, u.String(), http.Header{"Origin": {c.base}})
	if err != nil {
		return fmt.Errorf("chat WebSocket unavailable: %w", err)
	}
	defer ws.Close()
	ws.SetReadLimit(1 << 20)
	deadline := time.Now().Add(8 * time.Second)
	_ = ws.SetReadDeadline(deadline)
	_ = ws.SetWriteDeadline(deadline)
	marker := store.NewID("ping")
	if err := ws.WriteJSON(protocol.MustEnvelope(protocol.TypePrompt, sid, protocol.PromptPayload{Content: marker})); err != nil {
		return err
	}
	for {
		var frame protocol.Envelope
		if err := ws.ReadJSON(&frame); err != nil {
			return errors.New("echo completion not received")
		}
		if frame.Type != protocol.TypePromptComplete || frame.Sid != sid {
			continue
		}
		done, err := protocol.Decode[protocol.PromptCompletePayload](frame)
		if err != nil || done.Content != "echo: "+marker {
			return errors.New("unexpected echo response")
		}
		fmt.Println("OK WebSocket echo round trip on the selected Bridge")
		return nil
	}
}
