package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/tencent/codex-bridge/internal/config"
	"github.com/tencent/codex-bridge/internal/logger"
	"github.com/tencent/codex-bridge/internal/store"
	"golang.org/x/sys/unix"
	"golang.org/x/term"
	"gopkg.in/yaml.v3"
)

type hubSite struct {
	origin       string
	host         string
	port         int
	secure       bool
	mcp          string
	proxy        string
	registration config.RegistrationConfig
}

func parseSite(raw string, upstream int) (hubSite, error) {
	var site hubSite
	u, err := url.Parse(strings.TrimSuffix(raw, "/"))
	if err != nil || u.Host == "" || u.User != nil || u.Path != "" ||
		u.RawQuery != "" || u.ForceQuery || strings.ContainsAny(raw, "#[]") || strings.HasSuffix(u.Host, ":") {
		return site, errors.New("site must be an origin such as http://10.0.0.10:8080 or https://hub.example.org")
	}
	port := 80
	if u.Scheme == "https" {
		port = 443
	}
	if u.Port() != "" {
		port, err = strconv.Atoi(u.Port())
		if err != nil || port < 1 || port > 65535 || strconv.Itoa(port) != u.Port() {
			return site, errors.New("invalid site port")
		}
	}
	host := u.Hostname()
	site.origin = u.String()
	site.registration.RequireTurnstile = true
	site.host = "127.0.0.1"
	directives := ""
	switch u.Scheme {
	case "http":
		if host == "127.0.0.1" || host == "localhost" {
			if upstream != 0 && upstream != port {
				return site, errors.New("for local HTTP set the port in --site only")
			}
			site.port = port
			return site, nil
		}
		addr, err := netip.ParseAddr(host)
		if err != nil || !addr.Is4() || !addr.IsPrivate() {
			return site, errors.New("HTTP requires 127.0.0.1, localhost or a private IPv4 address; use HTTPS for public sites")
		}
		if upstream == 0 {
			site.host, site.port = host, port
			site.mcp = "http://127.0.0.1:" + strconv.Itoa(port)
			return site, nil
		}
		directives = "    bind " + host + "\n"
	case "https":
		if len(host) > 253 || !regexp.MustCompile(`^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$`).MatchString(host) {
			return site, errors.New("HTTPS requires a DNS name, e.g. https://hub.example.org")
		}
		site.secure = true
	default:
		return site, errors.New("site requires http:// or https://")
	}
	if upstream == 0 {
		upstream = 18089
	}
	if upstream < 1 || upstream > 65535 || upstream == port || (site.secure && upstream == 80) {
		return site, errors.New("choose a distinct --upstream-port between 1 and 65535")
	}
	site.port = upstream
	backend := "127.0.0.1:" + strconv.Itoa(upstream)
	if !site.secure {
		site.mcp = "http://" + backend
	} else {
		// The MCP SDK checks the Host of a loopback listener. Keep the browser
		// Host on all other routes for Origin checks and generated links.
		directives = fmt.Sprintf(`    reverse_proxy /mcp %s {
        header_up Host {upstream_hostport}
        flush_interval -1
    }
`, backend)
	}
	site.proxy = fmt.Sprintf(`%s {
%s    reverse_proxy %s {
        flush_interval -1
    }
    encode zstd gzip
    header X-Content-Type-Options nosniff
    header Referrer-Policy strict-origin-when-cross-origin
}
`, site.origin, directives, backend)
	return site, nil
}

func runInstance(cmd string, args []string) error {
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	dir := fs.String("dir", "", "private instance directory (default ~/.proofbuddy)")
	var site, admin, registration string
	var start, stdin bool
	var upstream int
	if cmd != "serve" {
		fs.StringVar(&site, "site", "http://127.0.0.1:8088", "browser origin, e.g. http://10.0.0.10:8080 (VPN) or https://hub.example.org")
		fs.IntVar(&upstream, "upstream-port", 0, "use a proxy for private HTTP, or override the HTTPS backend port (18089)")
		fs.StringVar(&registration, "registration", "closed", "self-registration: closed, trusted (private trial only), or path to private Turnstile YAML")
		fs.StringVar(&admin, "admin", "admin", "first administrator username")
		fs.BoolVar(&stdin, "password-stdin", false, "read one password line from a pipe")
		if cmd == "setup" {
			fs.BoolVar(&start, "start", false, "start the Hub in the foreground after setup")
		} else {
			start = true
			fs.Usage = func() {
				fmt.Fprintln(fs.Output(), "Usage: start [options] [port | private-IP:port | https://domain]\nFirst run creates an administrator. Omit the address to reuse saved settings.")
				fs.PrintDefaults()
			}
		}
	}
	// Allow both "start IP:port --dir ..." and "start --dir ... IP:port".
	if cmd == "start" && len(args) > 1 && !strings.HasPrefix(args[0], "-") {
		args = append(args[1:], args[0])
	}
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	specified := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { specified[f.Name] = true })
	if cmd == "start" && fs.NArg() == 1 && !specified["site"] {
		site = fs.Arg(0)
		if !strings.Contains(site, ":") {
			site = "127.0.0.1:" + site
		}
		if !strings.Contains(site, "://") {
			site = "http://" + site
		}
		specified["site"] = true
	} else if fs.NArg() != 0 {
		return errors.New("unexpected arguments; use --help")
	}
	if *dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		*dir = filepath.Join(home, ".proofbuddy")
	}
	root, err := filepath.Abs(*dir)
	if err != nil {
		return err
	}
	if strings.ContainsAny(root, "?\r\n") {
		return errors.New("invalid instance path")
	}
	if cmd == "serve" {
		return serveInstance(root)
	}
	if _, err := os.Lstat(root); err == nil {
		if cmd == "setup" {
			return fmt.Errorf("%s already exists; nothing changed. Use serve --dir to restart", root)
		}

		cfg, err := loadInstance(root)
		if err != nil {
			return err
		}
		if specified["site"] && strings.TrimSuffix(site, "/") != cfg.Automation.PublicURL ||
			specified["admin"] && admin != cfg.Auth.BootstrapUsername ||
			specified["upstream-port"] && (upstream != cfg.Gateway.Port || cfg.Gateway.Host != "127.0.0.1") {
			return fmt.Errorf("instance already configured for %s; use start without options or select another --dir", cfg.Automation.PublicURL)
		}
		if stdin || specified["registration"] {
			return errors.New("already initialized; omit --password-stdin and --registration to keep existing settings")
		}
		return serveLoaded(root, cfg)
	} else if !os.IsNotExist(err) {
		return err
	}
	spec, err := parseSite(site, upstream)
	if err != nil {
		return err
	}
	if !regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,64}$`).MatchString(admin) {
		return errors.New("admin name must use 1-64 letters, digits, dots, underscores or hyphens")
	}
	if err := spec.setRegistration(registration); err != nil {
		return err
	}
	listeners, err := listenHub(spec.host, spec.port)
	if err != nil {
		return err
	}
	for _, ln := range listeners {
		ln.Close()
	}
	password, err := readAdminPassword(stdin, true)
	if err != nil {
		return err
	}
	if err := createInstance(root, spec, admin, password); err != nil {
		return err
	}
	fmt.Printf("Created administrator %s in %s\n", admin, root)
	fmt.Println("Back up hub.yaml and hub.db together. Keep the JWT secret private.")
	if spec.mcp != "" {
		fmt.Println("Private HTTP: restrict access to your trusted LAN/VPN.")
	}
	if spec.proxy != "" {
		fmt.Println("Merge the generated Caddyfile into your proxy and validate before reloading:", filepath.Join(root, "Caddyfile"))
	}
	if specified["dir"] {
		fmt.Printf("Start again: %s start --dir %s\n", shellEnvQuote(os.Args[0]), shellEnvQuote(root))
	} else {
		fmt.Printf("Start again: %s start\n", shellEnvQuote(os.Args[0]))
	}
	if !start {
		fmt.Println("Site:", spec.origin)
		return nil
	}
	return serveInstance(root)
}

// Only bind the selected interface plus the local MCP endpoint. Never fall
// back to a wildcard if the requested interface is absent.
func listenHub(host string, port int) ([]net.Listener, error) {
	hosts := []string{"127.0.0.1"}
	if host != "127.0.0.1" {
		hosts = append(hosts, host)
	}
	var listeners []net.Listener
	for _, h := range hosts {
		addr := net.JoinHostPort(h, strconv.Itoa(port))
		ln, err := net.Listen("tcp4", addr)
		if err != nil {
			for _, open := range listeners {
				open.Close()
			}
			return nil, fmt.Errorf("%s unavailable; check the local IP and port: %w", addr, err)
		}
		listeners = append(listeners, ln)
	}
	return listeners, nil
}

func serveInstance(root string) error {
	cfg, err := loadInstance(root)
	if err != nil {
		return err
	}
	return serveLoaded(root, cfg)
}

func serveLoaded(root string, cfg *config.Config) error {
	// Lock the directory before migrations or recovery can touch a live Hub.
	lock, err := os.Open(root)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return fmt.Errorf("cannot lock instance (already running?): %w", err)
	}
	if err := logger.Init(cfg.Observability.LogLevel, cfg.Observability.LogFormat); err != nil {
		return err
	}
	defer logger.Sync()
	listeners, err := listenHub(cfg.Gateway.Host, cfg.Gateway.Port)
	if err != nil {
		return err
	}
	for _, ln := range listeners {
		defer ln.Close()
	}
	fmt.Printf("Site: %s\nHealth: http://127.0.0.1:%d/health\n", cfg.Automation.PublicURL, cfg.Gateway.Port)
	return runHub(cfg, listeners...)
}

func readAdminPassword(stdin, confirm bool) (string, error) {
	fd := int(os.Stdin.Fd())
	if stdin {
		if term.IsTerminal(fd) {
			return "", errors.New("pipe input to --password-stdin or omit the flag for a hidden prompt")
		}
		line, err := bufio.NewReader(io.LimitReader(os.Stdin, 75)).ReadString('\n')
		if err != nil && err != io.EOF {
			return "", err
		}
		return strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r"), nil
	}
	if !term.IsTerminal(fd) {
		return "", errors.New("use a terminal or pipe a password with --password-stdin")
	}
	prompt := func(msg string) ([]byte, error) {
		fmt.Fprint(os.Stderr, msg)
		b, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		return b, err
	}
	if !confirm {
		password, err := prompt("Administrator password: ")
		return string(password), err
	}
	a, err := prompt("Administrator password (12-72 bytes): ")
	if err != nil {
		return "", err
	}
	b, err := prompt("Confirm password: ")
	if err != nil {
		return "", err
	}
	if !bytes.Equal(a, b) {
		return "", errors.New("passwords do not match")
	}
	return string(a), nil
}

func createInstance(root string, site hubSite, admin, password string) error {
	if len(password) < 12 || len(password) > 72 || strings.TrimSpace(password) == "" || !utf8.ValidString(password) || strings.ContainsAny(password, "\x00\r\n") {
		return errors.New("password must be a nonblank UTF-8 line of 12-72 bytes")
	}
	if err := os.MkdirAll(filepath.Dir(root), 0700); err != nil {
		return err
	}
	if err := os.Mkdir(root, 0700); err != nil {
		return err
	}
	complete := false
	defer func() {
		if !complete {
			for _, name := range []string{"hub.db-wal", "hub.db-shm", "hub.db-journal", "hub.db", "Caddyfile", "hub.yaml"} {
				_ = os.Remove(filepath.Join(root, name))
			}
			_ = os.Remove(root)
		}
	}()
	db := filepath.Join(root, "hub.db")
	st, err := store.Open(db)
	if err != nil {
		return err
	}
	ctx := context.Background()
	if err = st.Migrate(ctx); err == nil {
		_, err = st.CreateUser(ctx, admin, password)
	}
	if err = errors.Join(err, st.Close()); err != nil {
		return err
	}
	if err = os.Chmod(db, 0600); err != nil {
		return err
	}
	if site.proxy != "" {
		if err = os.WriteFile(filepath.Join(root, "Caddyfile"), []byte(site.proxy), 0600); err != nil {
			return err
		}
	}
	secret := make([]byte, 32)
	if _, err = rand.Read(secret); err != nil {
		return err
	}
	data := fmt.Sprintf(`app:
  env: prod
  debug: false
gateway:
  host: %q
  port: %d
hub:
  db_path: hub.db
  cookie_secure: %t
auth:
  jwt_secret: "%x"
  bootstrap_username: %q
  registration:
    enabled: %t
    require_turnstile: %t
    turnstile_site_key: %q
    turnstile_secret: %q
    turnstile_hostname: %q
automation:
  enabled: true
  public_url: %q
  mcp_url: %q
`, site.host, site.port, site.secure, secret, admin, site.registration.Enabled, site.registration.RequireTurnstile,
		site.registration.TurnstileSiteKey, site.registration.TurnstileSecret, site.registration.TurnstileHostname, site.origin, site.mcp)
	if err = os.WriteFile(filepath.Join(root, "hub.yaml"), []byte(data), 0600); err != nil {
		return err
	}
	complete = true
	return nil
}

func loadInstance(root string) (*config.Config, error) {
	for _, name := range []string{"", "hub.yaml", "hub.db"} {
		path := filepath.Join(root, name)
		info, err := os.Lstat(path)
		if err != nil {
			return nil, fmt.Errorf("incomplete instance, check --dir or restore from backup: %w", err)
		}
		valid := info.IsDir()
		if name != "" {
			valid = info.Mode().IsRegular() && info.Size() > 0
		}
		if !valid || info.Mode().Perm()&0077 != 0 {
			return nil, fmt.Errorf("expected private directory (0700) and regular files (0600): %s", path)
		}
	}
	data, err := os.ReadFile(filepath.Join(root, "hub.yaml"))
	if err != nil {
		return nil, err
	}
	// Only the instance file may supply credentials. Never fall back to dev examples or shell overrides.
	cfg := config.Default()
	cfg.Auth.JWTSecret = ""
	cfg.Auth.BootstrapUsername = ""
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if dec.Decode(&cfg) != nil || dec.Decode(new(any)) != io.EOF {
		return nil, errors.New("invalid hub.yaml; check field names and YAML syntax")
	}
	if cfg.Hub.DBPath != "hub.db" || cfg.Gateway.Port < 1 ||
		len(strings.TrimSpace(cfg.Auth.JWTSecret)) < 32 || strings.TrimSpace(cfg.Auth.BootstrapUsername) == "" {
		return nil, errors.New("invalid hub.yaml: restore the original database, listener, administrator and JWT secret")
	}
	// A loopback gateway on a private site denotes an existing Caddy install.
	upstream := 0
	if cfg.Gateway.Host == "127.0.0.1" {
		upstream = cfg.Gateway.Port
	}
	site, err := parseSite(cfg.Automation.PublicURL, upstream)
	if err != nil {
		return nil, err
	}
	if site.host != cfg.Gateway.Host || site.port != cfg.Gateway.Port || site.secure != cfg.Hub.CookieSecure || site.mcp != cfg.Automation.MCPURL {
		return nil, errors.New("hub.yaml cookie or MCP settings do not match the site")
	}
	if err := site.validateRegistration(cfg.Auth.Registration); err != nil {
		return nil, err
	}
	cfg.Hub.DBPath = filepath.Join(root, "hub.db")
	return &cfg, nil
}

func (s *hubSite) setRegistration(mode string) error {
	switch mode {
	case "closed":
		return nil
	case "trusted":
		s.registration = config.RegistrationConfig{Enabled: true}
	default:
		info, err := os.Lstat(mode)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 64<<10 {
			return errors.New("registration requires closed, trusted or a private Turnstile YAML file (0600)")
		}
		data, err := os.ReadFile(mode)
		if err != nil {
			return err
		}
		dec := yaml.NewDecoder(bytes.NewReader(data))
		dec.KnownFields(true)
		if dec.Decode(&s.registration) != nil || dec.Decode(new(any)) != io.EOF {
			return errors.New("invalid Turnstile file")
		}
		s.registration.Enabled = true
		s.registration.RequireTurnstile = true
	}
	return s.validateRegistration(s.registration)
}

func (s hubSite) validateRegistration(reg config.RegistrationConfig) error {
	if !reg.Enabled {
		return nil
	}
	if !reg.RequireTurnstile {
		if s.secure {
			return errors.New("HTTPS registration requires Turnstile; trusted is only for isolated private HTTP trials")
		}
		return nil
	}
	u, err := url.Parse(s.origin)
	if err != nil || strings.TrimSpace(reg.TurnstileSiteKey) == "" || strings.TrimSpace(reg.TurnstileSecret) == "" || !strings.EqualFold(reg.TurnstileHostname, u.Hostname()) {
		return errors.New("configure turnstile_site_key, turnstile_secret and turnstile_hostname matching the site")
	}
	return nil
}
