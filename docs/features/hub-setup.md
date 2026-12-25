# First-run Hub setup

## Goals
A single binary should prepare a private Hub directory, create its administrator
once and print the next startup and proxy steps. Derive the listeners,
browser origin, MCP base and cookie mode from one site address. Support local
HTTP, direct private IPv4 HTTP on a trusted LAN/VPN and public HTTPS behind Caddy.

## Non-goals
No remote deployment, DNS or firewall changes, automatic service installation,
Bridge launch, account migration or password reset. Preserve existing commands
and the paper release instructions.

## Data and protocol
Reuse the existing SQLite migrations, user creation and Hub configuration keys.
No schema, API, session, or wire changes. Keep a private hub.yaml and hub.db
together. Read the administrator password only during setup. Use an exclusive
new directory and refuse to replace existing data, including incomplete setups.

## Implementation
1. Validate the site and administrator, prompt privately or accept piped input.
2. Create the database and administrator, then the optional Caddy site snippet
   and the private hub.yaml configuration. Clean up on ordinary setup failure.
3. Serve using the selected instance only, independent of shell overrides and
   working directory. Keep the legacy loader for existing deployments.
4. Link the operator guide from the main deployment paths.

## Exit gates
Exercise configuration for all three topologies, invalid input, repeated setup,
login with administrator rights, cookie flags, restart and missing state.
Build the host binary, run Go tests and document checks. Use loopback and a local isolated container network.

## Reviewer Q&A
- Why a separate serve command? The legacy hub command honors process overrides
  and example configuration. An instance must use the selected database and key.
- Why refuse a second setup? The legacy user command can replace a password.
  Starting an existing instance should never need new credentials.
- Why generate a snippet? Operators can merge one site without replacing other
  sites on an existing proxy.

## Direct LAN startup

- `start IP:port` combines setup and foreground serving. Repeat startup uses the
  stored instance and rejects conflicting site or administrator arguments.
- Bind only the chosen private IPv4 and 127.0.0.1 on the same port. Keep the
  MCP template on loopback. Both listeners share one HTTP server and Hub state.
  If either bind fails, close both. Never bind a wildcard as fallback.
- Explicit upstream ports retain private Caddy mode. Existing proxy instances
  keep their loopback gateway and HTTPS behavior remains unchanged.
- Verify from a second local container with no published ports, check loopback
  MCP and administrator login, restart, port conflicts and old proxy configs.

## Agent deployment and acceptance

The shareable deployment skill collects only missing decisions. Require login,
keep self-registration closed by default, and require Turnstile for HTTPS
registration. Allow explicit trusted trial registration on local/private HTTP.
Never request passwords or service secrets in chat.

Use the existing authenticated API for pairing by explicit request. Save a
new account-owned enrollment token to a new private file. Check the configured
instance with an administrator login, auth policy and the two read-only MCP
tools. Match the requested machine across HTTP and MCP. Loading personal access
may issue the first token but never rotate a revoked token. No remote changes
during local development. Test failure on absent machines, private file conflicts,
registration policy, and a real isolated Bridge connection. Client-side reachability
requires a separate check on the intended network.
