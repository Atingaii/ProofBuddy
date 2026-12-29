<p align="center">
  <img src="docs/assets/proofbuddy-hero.png" width="260" alt="ProofBridge mascot with a gold orbit and Q.E.D. badge" />
</p>

<h1 align="center">ProofBridge</h1>

<p align="center"><strong>Run local coding and proof agents on your own machine, and guide them from a browser.</strong></p>

<p align="center">
  <a href="#overview">Overview</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#quick-deploy">Quick deploy</a> ·
  <a href="#local-walkthrough">Local walkthrough</a> ·
  <a href="#two-host-deployment">Two-host deployment</a> ·
  <a href="#citation-and-license">Citation and license</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

ProofBridge packages a reachable Go **Hub** and a private Go **Bridge** in one executable. The Hub serves the embedded web UI and stores accounts, conversations, and orchestration runs in SQLite. The Bridge runs on your workspace machine, dials outward to the Hub over WebSocket, and invokes local CLI agents and proof toolchains without exposing an inbound port.

In this snapshot, the embedded web UI and CLI help still render the historical name **ProofBuddy**. The build commands below compile the executable as `bin/proofbridge`.

## Quick deploy

With internet access and a build environment, give your terminal-capable agent just the [deployment skill](deploy/proofbuddy-deploy/SKILL.md). It fetches the public main branch. For offline use, include a matching bundle. To build manually, run `make build-all BINARY=bin/proofbuddy`. Choose one command and substitute your address.

| Scope | Command |
| --- | --- |
| Local only | `./bin/proofbuddy start 8080` |
| Direct LAN access | `./bin/proofbuddy start 10.0.0.10:8080` |
| Public HTTPS | `./bin/proofbuddy start https://hub.example.org` |

Set the administrator password at the hidden prompt. Restart with `./bin/proofbuddy start`. For a trusted LAN or VPN open http://10.0.0.10:8080 directly. HTTPS needs DNS, TLS and a reverse proxy.
Keep the database and key in `~/.proofbuddy` together. Use `make hub-package` for a native archive in `dist/`. See [installation and verification](docs/deployment.md#new-hub-installation). Existing deployments keep their configuration. The paper-v1.0 walkthrough is separate.

## Overview

ProofBridge separates remote control from workspace execution so your source files, local proof assistants, and native CLI credentials stay on the machine you control.

| Component | Where it runs | Responsibility |
| --- | --- | --- |
| **Hub** (`./bin/proofbridge hub`) | Reachable server or loopback host | Serves the embedded web UI and HTTP and WebSocket API, authenticates users with `HttpOnly` JWT cookies, isolates data per account, and persists state in one SQLite database. |
| **Bridge** (`./bin/proofbridge bridge`) | Workspace machine | Opens an outbound WebSocket to the Hub, manages local chat and orchestration processes, runs workspace checks, and streams output and approval prompts back to the browser. |

## Architecture

The Hub never initiates a network connection into the workspace host. The Bridge authenticates with an enrollment token and opens an outbound WebSocket to `/api/agents/connect`.

```mermaid
flowchart LR
	Browser["Browser UI"]
	Hub["ProofBridge Hub (Go + Embedded UI)"]
	DB[("SQLite Database")]
	Bridge["ProofBridge Bridge (Workspace Host)"]
	CLI["Local Codex and Claude Code CLIs"]
	Work["Workspace Files and Proof Toolchains"]

	Browser <-->|"HTTPS and WSS (/ws/chat, /ws/orchestrations)"| Hub
	Hub <--> DB
	Bridge -->|"Outbound WSS (/api/agents/connect)"| Hub
	Bridge --> CLI
	CLI --> Work
```

In a bounded collaboration run, the Hub stores a task graph in SQLite and dispatches stages in order to the Bridge. Internal rounds reuse the reviewed plan without repeating planning, and follow-up prompts stay on the same `runID` through `POST /api/orchestrations/{runID}/prompts`.

```mermaid
flowchart LR
	Submit["Submit Task (POST /api/orchestrations)"]
	Plan["Plan and Plan Review"]
	Cand["Candidate A, then candidate B"]
	Int["Integrate"]
	Rev["Independent review"]
	Gate{"Verifier Verdict"}
	Done["Persisted Run Output"]
	Cont["Follow-Up (POST /api/orchestrations/runID/prompts)"]

	Submit --> Plan
	Plan --> Cand
	Cand --> Int
	Int --> Rev
	Rev --> Gate
	Gate -->|"Needs another round"| Cand
	Gate -->|"Run ends"| Done
	Done -.->|"Same runID and context"| Cont
	Cont -.-> Plan
```

For protocol frames, session continuity rules, and storage schemas, see [docs/architecture.md](docs/architecture.md).

## Capabilities

This snapshot implements the capabilities below.

| Area | Behavior in this snapshot |
| --- | --- |
| **Single-agent chat** | Browser chat over `/ws/chat` reuses `sessions.id` and persisted `remote_thread_id`. Supported `BRIDGE_RUNNER` modes are `echo` for offline checks, `codex` (`codex exec --json` and `codex exec resume`), `codex-app-server` (`codex app-server` with browser approvals), and `acp` (resident Agent Client Protocol adapter for Claude Code or Codex, with optional local resume command). |
| **Multi-agent orchestration** | `collaboration` and `debate` runs pair `claude-codex`, `codex-codex`, or `claude-claude` worker slots on one task. Durable task graphs schedule planning, two candidates, integration, independent review, and verification. Follow-up prompts continue the same `runID` via `POST /api/orchestrations/{runID}/prompts`. |
| **Formal-proof workflow** | The opt-in `formal-proof` orchestration profile structures proof authoring, independent audit, and debate around unchanged theorem statements, local checker commands (such as Lean, Coq, Rocq, or Isabelle), and dependency checks (`#print axioms`, `Print Assumptions`, `thm_oracles`). Offline Coq and Isabelle fixtures live in [benchmarks/formal-proof](benchmarks/formal-proof/README.md). |
| **Approvals and isolation** | Endpoints support browser approval (`review-required`), automatic execution (`auto-execute`), and fail-closed Linux Landlock workspace isolation (`BRIDGE_STRICT_WORKSPACE=true`). Active orchestration runs support queued or steering live input and negotiated native structured questions over the run WebSocket. |
| **Account isolation and MCP** | Hub isolates endpoints, sessions, runs, and encrypted model presets per user in one SQLite database. Hub also exposes an optional authenticated Streamable HTTP MCP endpoint at `/mcp` for terminal submissions. Browser chat and orchestration do not require it. |

Append `--proof-compile-timeout 1h` to the Bridge `connect` command to [limit each proof compiler invocation](docs/features/proof-compile-timeout.md) in formal-proof workers. This also protects common compiler pipelines in Claude Code’s Bash tool. The default is off.

## Local walkthrough

This walkthrough builds `bin/proofbridge` from source and verifies the Hub, Bridge, and browser UI locally using the `echo` runner. No external model accounts, API keys, mail servers, or public domains are required.

### Prerequisites

Install these tools before building:

- Go 1.25.7 or newer
- Node.js 22 or newer, with `npm`
- GNU `make`
- `openssl` and `curl` (for secret generation and the health check)

### Build from source

The default `main` branch hosts this paper artifact, and the latest release tag `paper-v1.0` pins the release snapshot. Clone the `paper-v1.0` tag and build the embedded web UI together with the Go binary:

```bash
git clone --branch paper-v1.0 https://github.com/Atingaii/ProofBuddy.git proofbridge
cd proofbridge
make build-all BINARY=bin/proofbridge
```

To build with the checked-in web UI, run `make build BINARY=bin/proofbridge`. This option requires Go and Make.

### Run Hub and Bridge locally

Run the Hub and Bridge commands in two separate Bash terminals inside the `proofbridge` checkout directory. Both terminals set `umask 077` so the runtime directory at `$PWD/.proofbridge` remains private to your local user. Do not commit `$PWD/.proofbridge`.

#### 1. Start the Hub (Terminal 1)

Configure loopback HTTP, a private SQLite path, and a fresh 64-character `JWT_SECRET`. On a first clean run, create the `admin` account with `HUB_PASSWORD` read interactively so the password stays out of shell history and process arguments. Running `user --username admin` again updates the existing account password.

```bash
umask 077
mkdir -p "$PWD/.proofbridge/data"
export APP_HOST=127.0.0.1 APP_PORT=8088 HUB_COOKIE_SECURE=false
export HUB_DB_PATH="$PWD/.proofbridge/data/hub.db"
export JWT_SECRET="$(openssl rand -hex 32)"

# First clean run only. Re-running updates the existing admin password.
read -rsp "Admin password: " HUB_PASSWORD; printf '\n'
HUB_PASSWORD="$HUB_PASSWORD" ./bin/proofbridge user --username admin
unset HUB_PASSWORD

./bin/proofbridge hub
```

Leave Terminal 1 running.

#### 2. Check Hub health and mint an account-owned token

In Terminal 2 (still in the `proofbridge` checkout directory), probe the Hub health endpoint:

```bash
curl -fsS http://127.0.0.1:8088/health
```

Expect a `200 OK` JSON response containing `"status":"ok"`.

Next, open `http://127.0.0.1:8088` in a browser and sign in as `admin`. Open **Settings** from the chat sidebar. In **Add CLI Endpoint**, click **Add** and copy the **Token** value (starting with `enr_`). This action calls `POST /api/bridge-tokens`, creates an enrollment token owned by your signed-in account, and needs no installer binaries.

#### 3. Start the Bridge with the echo runner (Terminal 2)

In Terminal 2, create a fresh private machine ID path, paste the copied **Token** at the `read -rsp` prompt, and start Bridge with `BRIDGE_RUNNER=echo`:

```bash
umask 077
mkdir -p "$PWD/.proofbridge/bridge"
read -rsp "Bridge enroll token: " BRIDGE_TOKEN; printf '\n'

BRIDGE_HUB_URL=http://127.0.0.1:8088 \
BRIDGE_RUNNER=echo \
BRIDGE_MACHINE_ID_FILE="$PWD/.proofbridge/bridge/machine_id" \
BRIDGE_TOKEN="$BRIDGE_TOKEN" \
./bin/proofbridge bridge
```

Wait until Bridge logs `[bridge] connected` and Hub logs `bridge connected`. To reuse the token across Bridge restarts without re-entering it, store the token in a mode-`0600` file (such as `$PWD/.proofbridge/bridge/token`) and pass `BRIDGE_TOKEN_FILE="$PWD/.proofbridge/bridge/token"` instead of `BRIDGE_TOKEN`.

#### 4. Verify in the browser UI

Return to `http://127.0.0.1:8088` and close **Settings**.

1. Reload the page or wait until the endpoint appears as **online**.
2. Select the online endpoint and click **New Session**.
3. Enter `hello` and send the message.
4. Once the session returns to **Ready**, reload the page and confirm the saved reply is `echo: hello`.

This check exercises login, Bridge enrollment, and a chat round trip with the reply saved in SQLite.

## Two-host deployment

To separate the reachable Hub from a private workspace machine, build and deploy the same `paper-v1.0` revision of `bin/proofbridge` on both hosts.

### Hub host

1. Store the SQLite file (`HUB_DB_PATH`) and a fixed 32-byte or longer `JWT_SECRET` in persistent private storage so user accounts, history, and login cookies survive restarts.
2. Bind Hub to loopback (`APP_HOST=127.0.0.1`, `APP_PORT=8088`) and set `HUB_COOKIE_SECURE=true` so browsers send the session cookie only over HTTPS.
3. On initial setup only, create the `admin` account with `HUB_PASSWORD` and `./bin/proofbridge user --username admin`, then start `./bin/proofbridge hub` and confirm `curl -fsS http://127.0.0.1:8088/health`.
4. Put Caddy in front of Hub to terminate HTTPS and proxy WebSocket upgrades. Point your DNS record (shown here as the placeholder `hub.example.org`) at the Hub host and keep TCP ports 80 and 443 open for normal ACME certificate issuance and HTTPS traffic:

```caddyfile
hub.example.org {
	reverse_proxy 127.0.0.1:8088
}
```

5. Check `curl -fsS https://hub.example.org/health`, sign in at `https://hub.example.org`, copy a **Token** from **Settings → Add CLI Endpoint → Add** for the workspace host. This uses the same account-owned `POST /api/bridge-tokens` enrollment flow over HTTPS and needs no installer binaries.

### Workspace host (Bridge)

1. Install and sign in to Codex CLI (`codex`) as the OS user that will run Bridge. If you plan to use Claude Code in multi-agent orchestration, install and sign in to Claude Code (`claude`) under the same user.
2. Save the enroll token in a mode-`0600` file (for example, `$HOME/.proofbridge/token`), choose a persistent `BRIDGE_MACHINE_ID_FILE`, set `BRIDGE_CWD` to the workspace directory, and point `BRIDGE_HUB_URL` at the HTTPS Hub origin:

```bash
BRIDGE_HUB_URL=https://hub.example.org \
BRIDGE_RUNNER=codex \
BRIDGE_CWD=/path/to/workspace \
BRIDGE_MACHINE_ID_FILE="$HOME/.proofbridge/machine_id" \
BRIDGE_TOKEN_FILE="$HOME/.proofbridge/token" \
./bin/proofbridge bridge
```

Bridge automatically upgrades `https://` to `wss://.../api/agents/connect`. The workspace machine needs outbound HTTPS and WSS access to the Hub host and no inbound listening port.

To verify the HTTPS deployment without a model account, use `BRIDGE_RUNNER=echo` and repeat the chat check. When `claude` is installed and authenticated on `PATH`, Bridge exposes Claude Code in multi-agent orchestration (`claude-codex` and `claude-claude`) alongside Codex. To use Claude Code in single-agent chat, set `BRIDGE_RUNNER=acp` with `BRIDGE_ACP_CLI=claude` and an installed ACP adapter.

See the repository reference for additional configuration and operational checks.

- [Architecture](docs/architecture.md)
- [Configuration reference](docs/deployment.md#configuration-reference)
- [Environment variables](docs/dev-workflow.md#environment-variables)
- [Deployment verification](docs/deployment.md#verifying-a-deployment)

## Citation and license

### Snapshot and provenance

- **Fixed implementation snapshot (for citation).** [`0e2e351187a525025ab8278a0fc5b8bf532851f6`](https://github.com/Atingaii/ProofBuddy/tree/0e2e351187a525025ab8278a0fc5b8bf532851f6), the author-corrected implementation commit on `main`.
- **Source provenance.** `9e538062e705119480b8db72abeb991a4ae770e0`, the original commit whose Git tree matches `0e2e351187a525025ab8278a0fc5b8bf532851f6` identically.
- **Latest release.** [`paper-v1.0`](https://github.com/Atingaii/ProofBuddy/releases/tag/paper-v1.0) (published as the repository's **Latest** release at [`c0f0c2316e30aca5381fde78e1ce1ed57f2de0e0`](https://github.com/Atingaii/ProofBuddy/tree/c0f0c2316e30aca5381fde78e1ce1ed57f2de0e0)), packaging the fixed implementation snapshot together with the paper documentation.

```bibtex
@software{proofbridge_paper_v1_0,
	title = {ProofBridge},
	version = {paper-v1.0},
	url = {https://github.com/Atingaii/ProofBuddy/tree/0e2e351187a525025ab8278a0fc5b8bf532851f6},
	note = {Fixed implementation snapshot 0e2e351187a525025ab8278a0fc5b8bf532851f6 (source provenance tree 9e538062e705119480b8db72abeb991a4ae770e0); release tag at https://github.com/Atingaii/ProofBuddy/releases/tag/paper-v1.0}
}
```

### License

This snapshot has no project-wide `LICENSE` file. Third-party dependencies and components retain their own licenses.
