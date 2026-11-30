<p align="center">
  <a href="https://proofbridge.sparkon.cn"><img src="docs/assets/proofbuddy-hero.png" width="360" alt="ProofBuddy’s Q.E.D. mascot with a gold orbit" /></a>
</p>

<h1 align="center">ProofBuddy</h1>
<p align="center"><strong>Run Codex and Claude Code on your own machine. Guide them from your browser.</strong></p>

<p align="center">
  <a href="https://proofbridge.sparkon.cn"><strong>Open ProofBuddy</strong></a> ·
  <a href="https://proofbridge.sparkon.cn/help">User guide</a> ·
  <a href="docs/deployment.md">Self-host</a> ·
  <a href="https://github.com/Atingaii/ProofBuddy/releases">Releases</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

Start a coding task at your desk, check the agent's progress on your phone, and
send a follow-up in the same conversation. ProofBuddy connects to the tools and
project directories you already use. For work that benefits from a second pass,
give two agents one goal and follow their implementation, handoffs, and review.

## Connect your machine

Use the [hosted workspace](https://proofbridge.sparkon.cn) or sign in to your
own Hub. The Bridge installer runs on the machine that holds your project.

1. Install and sign in to Codex CLI and Claude Code as the OS user running Bridge.
   The guided installer checks for both CLIs.
2. In the workspace, open **Settings → Add CLI Endpoint**. Choose a permission
   profile and copy **Install and connect**.
3. Run the command in your project directory. Select the online endpoint in the
   browser, then start a chat or open **Orchestration**.

The guided setup installs Bridge and links the current directory. On Linux it
prefers `systemd --user`. For a previously connected machine, use **Repair
connection** to keep its endpoint identity.
[Installer, manual connection, and troubleshooting](docs/dev-workflow.md#cli-install-flow)

## What you can do

| Workflow | How it works |
| --- | --- |
| **Chat with one agent** | Ask Codex or Claude Code to work in a selected project. Review tool activity and resume the same native session when you return. |
| **Have two agents work through one task** | Pair Codex with Claude Code, or use two instances of the same CLI. Collaboration gives the workers implementation, integration, and review stages. Debate is available for proposals and objections. |
| **Work from your phone** | Use the browser to check progress, review approvals, and continue an existing run. Browser support for native questions and instructions during execution depends on your Hub and endpoint. |
| **Work on formal proofs** | Enable the formal-proof workflow to collect proof and build evidence from the project toolchain on your machine. Review the recorded verification outcome before relying on the result. |
| **Submit from a terminal** | Use the ProofBuddy Skill and personal MCP setup to submit and follow runs from Codex or Claude Code. Self-hosted Hubs can send completion and attention emails when SMTP is configured. |

For terminal setup, start under **Settings → Terminal & email** and copy the
prompt for your CLI. It includes the personal MCP configuration, pinned Skill
installer, and connection checks. [Terminal setup and notifications](docs/dev-workflow.md#mcp-and-skill-access)

## Self-hosting

The `codex-bridge` binary runs in two modes. **Hub** serves the web app and saves
accounts, conversations, and run history in SQLite. **Bridge** connects outward
over WebSocket and runs the CLIs against their local project files. Native CLI
login and session files live on the Bridge machine. Optional provider keys
saved in the Hub model library are encrypted at rest by the Hub.

```text
Browser <── HTTPS / WSS ──> Hub <── outbound WSS ── Bridge ──> Codex / Claude Code
                             │                               └── Project files
                           SQLite
```

- [Deploy a Hub behind HTTPS](docs/deployment.md#option-e--production-systemd--caddy)
- [Deploy on a lab network or VPN](docs/deployment-8088.md)
- [Run a local smoke test with the echo runner](docs/dev-workflow.md#local-smoke-flow)
- [Read the architecture and permission model](docs/architecture.md)

## Platforms and versions

| Surface | Where to start |
| --- | --- |
| **Browser** | Open the hosted workspace or your own Hub on desktop or mobile. |
| **Bridge** | Linux and macOS build and install targets are available for amd64 and arm64. WSL2 uses the Linux installer. [Installer behavior](docs/dev-workflow.md#cli-install-flow) |
| **Android** | The lightweight WebView client has its own APK build and release flow. [Android release](docs/dev-workflow.md#android-release) |

Published packages and hosted instances can run different revisions from `main`.
Check [release notes](https://github.com/Atingaii/ProofBuddy/releases) and the
[frontend edition guide](docs/deployment.md#leading-and-experimental-websites)
for the capabilities available in your setup.

## Development

Build from source with Go 1.25.7+, Node.js 22+, npm, and Make.

```bash
git clone https://github.com/Atingaii/ProofBuddy.git
cd ProofBuddy
make build-all
```

`make build-all` builds the embedded web UI and writes `bin/codex-bridge`.
For local setup and checks, see the [development workflow](docs/dev-workflow.md)
and [code map](docs/code-map.md). Read [AGENTS.md](AGENTS.md) before contributing
and use [GitHub Issues](https://github.com/Atingaii/ProofBuddy/issues) to report
reproducible problems.

## License

This repository currently has no project `LICENSE` file. Third-party components
retain their own licenses.
