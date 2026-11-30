<p align="center">
  <a href="https://proofbridge.sparkon.cn">
    <img src="docs/assets/proofbuddy-hero.png" width="320" alt="ProofBuddy Q.E.D. mascot with a gold orbit" />
  </a>
</p>

<h1 align="center">ProofBuddy</h1>

<p align="center">
  <strong>Browser workspace and two-agent orchestration for native Codex CLI and Claude Code on your own machine.</strong>
</p>

<p align="center">
  <a href="https://proofbridge.sparkon.cn"><strong>Open ProofBuddy</strong></a> ·
  <a href="https://proofbridge.sparkon.cn/help">User guide</a> ·
  <a href="#get-started">Quick start</a> ·
  <a href="docs/deployment.md">Self-host</a> ·
  <a href="https://github.com/Atingaii/ProofBuddy/releases">Releases</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

Keep Codex CLI and Claude Code next to your repositories, compilers, and existing CLI logins, then check progress, respond to permission prompts, and continue the same conversation from any desktop or phone browser. When a task benefits from a second pass, put two agents on one run so they move through execution, integration, and independent review in the same workspace.

## Why ProofBuddy

- **Your machine, your native CLIs.** A lightweight reverse client (`Bridge`) runs where your code and toolchains already live. It connects outward to the Hub over WebSocket—no inbound ports and no cloud sandbox copy of your workspace.
- **Same conversation across devices.** 1:1 chat (`/`) reuses the selected session and native thread; orchestration (`/orchestrate`) keeps follow-up prompts inside the same run rather than silently starting fresh context.
- **Structured two-agent orchestration.** Pair `Claude + Codex`, `Codex + Codex`, or `Claude + Claude` in **Collaborate** mode (candidate execution, serial integration, and independent review) or **Debate** mode (claims tested against concrete counterexamples). On durable task-graph Bridges, independent Agent Verifiers adjudicate completion at each round's review boundary (unless already settled by a current independent reviewer final audit) or when an eligible worker/integrator turn submits a resolved completion candidate.
- **Evidence-first formal verification (opt-in).** Enable the **Formal proof** profile for projects using local proof assistants such as Coq/Rocq, Isabelle, or Lean to maintain a lightweight proof ledger and check real toolchain outcomes rather than verbal claims.
- **Terminal MCP, read-only shares, and usage views.** Dispatch and follow runs from Codex or Claude Code via Hub's built-in `/mcp` endpoint and pinned Skill, share sanitized read-only transcripts (`/share/<id>`), track cross-run token and reference-cost trends grouped by machine and run (`/orchestrate/usage`), and inspect single-run task, round, and model breakdowns (`/orchestrate/stats?run=<id>`, combining same-model participants and verifier calls per round in the UI while keeping per-participant accounting in the stats API).

## Typical workflows

| Workflow | Entry point | What happens |
| --- | --- | --- |
| **Single-agent coding** | `/` | Work with your local Codex session (or Claude Code / Codex via the optional ACP runner), inspect command output and browser approvals, and resume the same native thread later. |
| **Two-agent implementation & review** | `/orchestrate` (**Collaborate**) | Give two worker slots one goal. Durable task-graph Bridges run candidate passes, serial integration, and independent review (with optional upfront planning when enabled), invoking independent Agent Verifiers at the review boundary when needed or on eligible resolved completion candidates. |
| **Design & claim stress-testing** | `/orchestrate` (**Debate**) | Frame the two slots around falsifiable claims and counterexamples to stress-test high-risk assumptions, concurrency invariants, or specifications (sharing the same durable task-graph and independent verification flow on graph-capable Bridges). |
| **Formal-proof checking** | `/orchestrate` (**Formal proof**) | Execute proof tools installed on your Bridge machine, track open obligations in `.codex-bridge/proof-notes/<run-id>.md`, and require recorded checker evidence. |
| **Phone check-in & terminal dispatch** | Mobile browser · **Settings → Terminal & email** | Review approvals, send follow-ups, or answer native question cards (where Hub and Bridge versions support them) from a phone, or submit runs via `/mcp` with optional Hub SMTP reports. |

## Get started

Choose whether to connect your machine to an existing Hub or run the Hub yourself:

| | Connect to an existing Hub | Self-host a Hub |
| --- | --- | --- |
| **Best for** | Starting quickly with the hosted workspace or a lab/team Hub | Keeping accounts, SQLite history, model vault, and optional SMTP on your own server |
| **What you run** | Only `codex-bridge` (Bridge) on the machine holding your project | `codex-bridge hub` on a server + one or more Bridges on your machines |
| **Where code & CLI logins stay** | Your Bridge machine | Your Bridge machine |
| **Next step** | [Connect to an existing Hub](#connect-to-an-existing-hub) | [Self-host a Hub](#self-host-a-hub) |

### Connect to an existing Hub

Install and sign in to the Agent CLI you plan to use as the OS user running Bridge. The current source can link a machine before its Agent CLIs are set up. Older Bridge packages may still require both Codex CLI and Claude Code for linking.

1. Sign in to the [hosted workspace](https://proofbridge.sparkon.cn) (or your own Hub) and open **Settings → Add CLI Endpoint**.
2. Optionally set a machine name, choose a permission profile (**Review required** or **Auto execute**), and click **Add**.
3. In your project directory, run the generated **Install command** (installs `~/.local/bin/codex-bridge`), then run the **Link command** for your chosen profile. Once the endpoint shows online, start a chat on `/` or open **Orchestration** (`/orchestrate`).

On Linux, `link` creates a `systemd --user` service scoped to the current directory; on macOS (or Linux without user systemd) it falls back to `nohup` and must be restarted after reboot. To reconnect an existing machine without creating a duplicate endpoint, expand it in **Settings** and use **Generate repair command**.

Details on manual `connect`/`bridge` modes, environment capture, and troubleshooting live in [CLI install flow](docs/dev-workflow.md#cli-install-flow). For terminal MCP and Skill setup, expand **Settings → Terminal & email** and see [MCP and Skill access](docs/dev-workflow.md#mcp-and-skill-access).

### Self-host a Hub

One Go binary (`codex-bridge`) runs both modes: **Hub** serves the embedded web UI, `/mcp`, and SQLite persistence; **Bridge** connects outward from your execution machines.

- **Production HTTPS (systemd + Caddy):** [Deployment guide — Option E](docs/deployment.md#option-e--production-systemd--caddy)
- **Lab, intranet, or VPN server (`:8088` HTTP + loopback MCP):** [Lab deployment guide](docs/deployment-8088.md)
- **Portable Linux amd64 archive or Docker:** [Portable package](docs/deployment.md#option-c--portable-package) · [Docker](docs/deployment.md#option-d--docker)
- **Local smoke test without Codex/Claude (`echo` runner):** [Local smoke flow](docs/dev-workflow.md#local-smoke-flow)

## Architecture and permission boundaries

```text
Browser (desktop / mobile) ── HTTPS / WSS ──▶ Hub (embedded UI, SQLite, /mcp)
                                               ▲
                                         outbound WSS
                                               │
                                        Bridge (your machine)
                                          ├── Codex CLI / Claude Code
                                          └── Project workspace, native logins & sessions
```

- **Outbound-only transport:** Hub never dials your workstation; Bridge maintains the reverse WebSocket connection.
- **Bridge-local workspace, native logins, and session files:** Project workspaces, proof toolchains, native CLI logins, and native CLI session files stay on your Bridge machine. Optional custom provider API keys saved in **Settings → Model library** are encrypted at rest by Hub and materialized into mode-`0700` per-run/slot runtime homes on Bridge without editing global CLI settings.
- **Hub-stored conversation data, account isolation, and selective shares:** Hub's SQLite database stores accounts, endpoint metadata, usage records, saved chat message bodies, and orchestration prompts and persisted events. Normal user routes isolate each account to its own endpoints, sessions, runs, and shares, and personal MCP tokens remain account-scoped without granting admin access or bypassing Bridge execution permissions. Account owners may create revocable public `/share/<id>` links, which serve sanitized read-only Hub snapshots without contacting Bridge or exposing workspace paths or native resume details.
- **Restricted Hub admin read-only access:** Configured Hub administrators (`auth.bootstrap_username` and `auth.admin_usernames`) can open the dedicated `/admin/usage` interface for cross-account usage visibility and on-demand read-only viewing of Hub-saved chat message bodies, orchestration original prompts, and visible text events. Admin endpoints never expose Bridge workspaces, local files, native CLI logins or session files, or credentials, and never grant writable control over other accounts ([Authentication and user isolation](docs/architecture.md#authentication-and-user-isolation) · [Admin usage dashboard](docs/features/admin-usage-dashboard.md)).

| Permission profile | How to select | Execution boundary |
| --- | --- | --- |
| **Review required** (`review-required`) | Settings UI (default) | Forwards CLI permission requests from Codex chat, Codex orchestration, and Claude Code orchestration to the browser (Codex runs with `workspace-write` and `untrusted`; Claude orchestration bridges default permission prompts via a temporary MCP tool; narrow workspace command exceptions are documented in [CLI install flow](docs/dev-workflow.md#cli-install-flow)). |
| **Auto execute** (`auto-execute`) | Settings UI | Trusted-machine mode: Codex and Claude execute commands and edit files without browser approval prompts. |
| **Workspace-only** (`strict-workspace`) | Bridge CLI `--profile strict-workspace` / Hub API (Linux only) | No browser approvals; fail-closed Linux Landlock (ABI 3+) limits writes to the bound workspace and private runtime state, keeping system and exported `PATH` toolchains read-only. |

## Platforms and compatibility

| Surface | Supported targets | Notes |
| --- | --- | --- |
| **Web app** | Desktop and mobile browsers | Served at `https://proofbridge.sparkon.cn` or your own Hub. Also includes public `/help`, `/updates`, and `/blog/orchestration-design` pages. |
| **Bridge (`codex-bridge`)** | Linux (`amd64`, `arm64`, including WSL2) and macOS (`amd64`, `arm64`) | Downloaded via Hub `/install.sh` or [GitHub Releases](https://github.com/Atingaii/ProofBuddy/releases). Linux prefers `systemd --user`; macOS uses `nohup`. Landlock workspace isolation is Linux-only. |
| **Android** | Lightweight system-WebView client (`android/`) | Wraps the shared mobile web surface (`codex.sparkon.cn`) with its own signed APK build flow; not published to app stores. [Android release](docs/dev-workflow.md#android-release) |

Hosted instances, GitHub Releases, and `main` may run different revisions. Capabilities such as dynamic execution with live runtime instructions, native structured question cards (protocol v3, Codex CLI >= `0.147.0` / Claude Code >= `2.0.71`), and official-login Codex per-worker model and reasoning selection depend on the frontend build, Hub rollouts, and connected Bridge version. Check `/updates` on your Hub or the [frontend editions guide](docs/deployment.md#leading-and-experimental-websites).

## Documentation

| I want to… | Start here |
| --- | --- |
| Walk through the UI and prompt examples | [Hosted user guide](https://proofbridge.sparkon.cn/help) (or `/help` on your Hub) |
| Connect machines, pick profiles, or repair an endpoint | [CLI install flow](docs/dev-workflow.md#cli-install-flow) |
| Set up Codex / Claude Code MCP, Skill, and task emails | [MCP and Skill access](docs/dev-workflow.md#mcp-and-skill-access) |
| Deploy a Hub (HTTPS, portable package, Docker) | [Deployment guide](docs/deployment.md) |
| Deploy on a lab or VPN server on port `8088` | [Lab deployment guide](docs/deployment-8088.md) |
| Understand the wire protocol, continuity, and layout | [Architecture](docs/architecture.md) · [Code map](docs/code-map.md) |
| Look up environment variables and local dev commands | [Development workflow](docs/dev-workflow.md) |

## Build from source

Requires Go 1.25.7+, Node.js 22+, npm, and Make.

```bash
git clone https://github.com/Atingaii/ProofBuddy.git
cd ProofBuddy
make build-all
```

`make build-all` compiles the embedded frontend into `internal/web/static/` and writes `bin/codex-bridge`. Run `make test` and `make doc-lint` to verify changes. Read [AGENTS.md](AGENTS.md) before contributing, and report reproducible bugs in [GitHub Issues](https://github.com/Atingaii/ProofBuddy/issues).

## License

This repository currently has no project-level `LICENSE` file. Third-party dependencies retain their own licenses.
