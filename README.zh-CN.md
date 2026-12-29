<p align="center">
  <img src="docs/assets/proofbuddy-hero.png" width="260" alt="带有金色轨道和 Q.E.D. 徽章的 ProofBridge 吉祥物" />
</p>

<h1 align="center">ProofBridge</h1>

<p align="center"><strong>在自有机器上运行本地编码与形式化证明代理，并通过浏览器持续调度。</strong></p>

<p align="center">
  <a href="#概述">概述</a> ·
  <a href="#架构与流程">架构与流程</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#快速部署">快速部署</a> ·
  <a href="#本地复现">本地复现</a> ·
  <a href="#双机部署">双机部署</a> ·
  <a href="#引用与许可">引用与许可</a> ·
  <a href="README.md">English</a>
</p>

ProofBridge 将可访问的 Go **Hub** 与私有 Go **Bridge** 打包在同一个可执行文件中。Hub 提供内嵌网页界面，并将账号、会话与编排运行记录保存在 SQLite 中。Bridge 运行在工作区主机上，通过出站 WebSocket 主动连接 Hub，在无需开放入站端口的前提下调用本地 CLI 代理与证明工具链。

在当前代码快照中，内嵌网页界面与 CLI 帮助文本仍显示历史名称 **ProofBuddy**。下文构建命令将可执行文件输出为 `bin/proofbridge`。

## 快速部署

**交给 Agent**。有联网构建环境时，只需把[部署技能 SKILL.md](deploy/proofbuddy-deploy/SKILL.md) 发给能执行终端命令的 Agent，告诉它“帮我把 ProofBuddy 部署到实验室，确认我的电脑能登录、工作机在线、MCP 可用”。密码只在受保护的终端或密码管理器中输入。

**自己启动**。在当前源码目录执行 `make build-all BINARY=bin/proofbuddy`，或直接解压离线包。以下三种场景选一种，地址换成自己的。

| 范围 | 命令 |
| --- | --- |
| 仅本机 | `./bin/proofbuddy start 8080` |
| 实验室内网直接访问 | `./bin/proofbuddy start 10.0.0.10:8080` |
| 公网 HTTPS | `./bin/proofbuddy start https://hub.example.org` |

首次按提示创建管理员，之后 `./bin/proofbuddy start` 即可重启。内网直接打开 http://10.0.0.10:8080，仅限受控内网或 VPN。公网需启用 DNS、证书和生成的反向代理配置。请保留 `~/.proofbuddy` 下的数据库和密钥。

`make hub-package` 在 `dist/` 下生成同系统、同架构离线包。[部署指南](docs/hub-setup.md)介绍注册、常驻、配对、MCP 验收及升级。旧部署继续使用原配置，下面的论文快照复现步骤可单独使用。

## 概述

ProofBridge 将远程控制面与工作区执行面解耦，确保源代码、本地证明助手与原生 CLI 凭据始终留在用户可控的机器上。

| 组件 | 运行位置 | 职责 |
| --- | --- | --- |
| **Hub**（`./bin/proofbridge hub`） | 可达服务器或本机回环 | 提供内嵌网页与 HTTP 和 WebSocket 接口，使用 `HttpOnly` JWT Cookie 鉴权，按账号隔离数据，并在单个 SQLite 文件中持久化状态。 |
| **Bridge**（`./bin/proofbridge bridge`） | 工作区主机 | 向 Hub 建立出站 WebSocket 连接，管理本地对话与编排进程，执行工作区校验，并将流式输出与审批请求回传至浏览器。 |

## 架构与流程

Hub 从不向工作区主机发起入站网络连接。Bridge 凭注册令牌向 `/api/agents/connect` 建立出站 WebSocket 连接。

```mermaid
flowchart LR
	Browser["浏览器界面"]
	Hub["ProofBridge Hub（Go 与内嵌前端）"]
	DB[("SQLite 数据库")]
	Bridge["ProofBridge Bridge（工作区主机）"]
	CLI["本地 Codex 与 Claude Code CLI"]
	Work["工作区文件与证明工具链"]

	Browser <-->|"HTTPS 与 WSS（/ws/chat、/ws/orchestrations）"| Hub
	Hub <--> DB
	Bridge -->|"出站 WSS（/api/agents/connect）"| Hub
	Bridge --> CLI
	CLI --> Work
```

在有轮次上限的协作运行中，Hub 将任务图保存在 SQLite 中，按顺序派发给 Bridge。同一用户任务的后续内部轮次复用已审查的规划而不重复规划，追问则通过 `POST /api/orchestrations/{runID}/prompts` 在同一个 `runID` 上延续上下文。

```mermaid
flowchart LR
	Submit["提交任务（POST /api/orchestrations）"]
	Plan["规划与规划审查"]
	Cand["依次执行候选 A、B"]
	Int["整合"]
	Rev["独立审查"]
	Gate{"核验结论"}
	Done["持久化运行结果"]
	Cont["继续追问（POST /api/orchestrations/runID/prompts）"]

	Submit --> Plan
	Plan --> Cand
	Cand --> Int
	Int --> Rev
	Rev --> Gate
	Gate -->|"需要下一轮"| Cand
	Gate -->|"运行结束"| Done
	Done -.->|"沿用同一 runID 与上下文"| Cont
	Cont -.-> Plan
```

协议帧格式、会话连续性规则与持久化结构见 [docs/architecture.md](docs/architecture.md)。

## 核心能力

本快照包含以下已实现能力。

| 模块 | 当前快照行为 |
| --- | --- |
| **单代理对话** | 浏览器通过 `/ws/chat` 复用 `sessions.id` 与持久化的 `remote_thread_id`。`BRIDGE_RUNNER` 支持用于离线检查的 `echo`、`codex`（`codex exec --json` 与 `codex exec resume`）、`codex-app-server`（支持网页审批的 `codex app-server`），以及 `acp`（面向 Claude Code 或 Codex 的常驻 Agent Client Protocol 适配器，可选提供本地续接命令）。 |
| **多代理编排** | `collaboration` 与 `debate` 模式支持在同一任务上组合 `claude-codex`、`codex-codex` 或 `claude-claude` 工作器槽位。持久化任务图依次编排规划、双候选实现、整合、独立审查与核验。追问通过 `POST /api/orchestrations/{runID}/prompts` 延续原 `runID`。 |
| **形式化证明工作流** | 可选启用的 `formal-proof` 编排配置围绕保持原命题不变、调用本地校验命令（如 Lean、Coq、Rocq 或 Isabelle）以及信任依赖审计（`#print axioms`、`Print Assumptions`、`thm_oracles`）组织证明编写、独立审计与辩论。离线 Coq 与 Isabelle 基准样例位于 [benchmarks/formal-proof](benchmarks/formal-proof/README.md)。 |
| **审批、隔离与实时输入** | 端点支持网页确认审批（`review-required`）、自动执行（`auto-execute`），以及 Linux 上默认拒绝的 Landlock 工作区隔离（`BRIDGE_STRICT_WORKSPACE=true`）。运行中的编排支持通过 WebSocket 发送排队或即时引导指令，并支持协商后的原生结构化提问。 |
| **账号隔离与可选 MCP** | Hub 在单个 SQLite 数据库中按用户隔离端点、对话会话、编排运行与加密模型预设。Hub 同时在 `/mcp` 提供可选的受鉴权 Streamable HTTP MCP 入口用于终端提交任务。浏览器对话与编排不依赖该入口。 |

在 Bridge 的 `connect` 命令末尾添加 `--proof-compile-timeout 1h`，即可为 `formal-proof` 工作器设置[单次编译超时](docs/features/proof-compile-timeout.md)。默认关闭。超时后编译器会返回失败提示，模型可以修改证明后重试。启用后，Claude Code 的 Bash 工具也会保留常见编译管道的失败状态。

## 本地复现

本流程从源码构建 `bin/proofbridge`，并使用 `echo` 运行器在单机上完成 Hub、Bridge 与浏览器端到端验证，不需要任何外部模型账号、API 密钥、邮件服务或公网域名。

### 环境要求

构建前请准备以下工具：

- Go 1.25.7 或更高版本
- Node.js 22 或更高版本，以及 `npm`
- GNU `make`
- `openssl` 与 `curl`（用于生成密钥与健康检查）

### 从源码构建

默认 `main` 分支即对应本论文版本，最新正式发布标签 `paper-v1.0` 固定了该发布快照。克隆 `paper-v1.0` 标签并构建内嵌网页前端与 Go 二进制文件：

```bash
git clone --branch paper-v1.0 https://github.com/Atingaii/ProofBuddy.git proofbridge
cd proofbridge
make build-all BINARY=bin/proofbridge
```

如需直接使用快照内的网页文件，可用 Go 和 Make 运行 `make build BINARY=bin/proofbridge`。

### 本地启动 Hub 与 Bridge

在 `proofbridge` 检出目录中打开两个独立的 Bash 终端分别运行 Hub 与 Bridge。两个终端均先设置 `umask 077`，确保 `$PWD/.proofbridge` 下的数据库、机器标识与本地运行时文件仅当前系统用户可读写。请勿提交 `$PWD/.proofbridge`。

#### 1. 启动 Hub（终端 1）

配置回环 HTTP、私有 SQLite 路径以及随机生成的 64 个十六进制字符作为 `JWT_SECRET`。首次干净初始化时，通过 `read -rsp` 交互输入 `HUB_PASSWORD` 并创建 `admin` 账号，避免密码落入终端历史或进程参数。重复执行 `user --username admin` 会更新已有账号密码。

```bash
umask 077
mkdir -p "$PWD/.proofbridge/data"
export APP_HOST=127.0.0.1 APP_PORT=8088 HUB_COOKIE_SECURE=false
export HUB_DB_PATH="$PWD/.proofbridge/data/hub.db"
export JWT_SECRET="$(openssl rand -hex 32)"

# 仅首次干净初始化需要；重复执行会更新已有 admin 密码。
read -rsp "Admin password: " HUB_PASSWORD; printf '\n'
HUB_PASSWORD="$HUB_PASSWORD" ./bin/proofbridge user --username admin
unset HUB_PASSWORD

./bin/proofbridge hub
```

保持终端 1 运行。

#### 2. 检查 Hub 健康状态并签发归属当前账号的令牌

在终端 2（同样位于 `proofbridge` 检出目录）检查 Hub 健康接口：

```bash
curl -fsS http://127.0.0.1:8088/health
```

预期返回 `200 OK` 与包含 `"status":"ok"` 的 JSON。

接着在浏览器打开 `http://127.0.0.1:8088`，以 `admin` 登录。从对话侧栏打开 **设置**，在 **添加 CLI 端** 区域点击 **添加**，复制生成的 **Token** 值（以 `enr_` 开头）。该操作调用 `POST /api/bridge-tokens` 签发归属当前账号的注册令牌，不需要任何安装脚本或预编译安装包。

#### 3. 使用 echo 运行器启动 Bridge（终端 2）

在终端 2 中指定新的私有机器标识路径，在 `read -rsp` 提示处粘贴刚才复制的 **Token**，并以 `BRIDGE_RUNNER=echo` 启动 Bridge：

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

等待 Bridge 输出 `[bridge] connected`、Hub 输出 `bridge connected`。若希望重启 Bridge 时免去重新输入，可将令牌保存为权限 `0600` 的文件（例如 `$PWD/.proofbridge/bridge/token`），并用 `BRIDGE_TOKEN_FILE="$PWD/.proofbridge/bridge/token"` 替代 `BRIDGE_TOKEN`。

#### 4. 在浏览器中验证

回到 `http://127.0.0.1:8088` 并关闭 **设置**。

1. 刷新页面或等待端点状态变为 **在线**。
2. 选中已在线的端点，点击 **新会话**。
3. 输入 `hello` 并发送。
4. 会话恢复就绪后刷新页面，确认历史记录中有 `echo: hello`。

这条流程覆盖账号登录、Bridge 注册，以及将对话回复保存到 SQLite 的完整往返。

## 双机部署

将可达 Hub 与私有工作区主机分离部署时，请在两台主机上使用相同版本的 `paper-v1.0` 源码构建的 `bin/proofbridge`。

### Hub 主机

1. 将 SQLite 数据库（`HUB_DB_PATH`）与固定且不少于 32 字节的 `JWT_SECRET` 放在持久化私有路径中，确保重启后账号、历史记录与登录会话保持有效。
2. 保持 Hub 仅监听回环地址（`APP_HOST=127.0.0.1`、`APP_PORT=8088`），并设置 `HUB_COOKIE_SECURE=true`，让浏览器仅在 HTTPS 下携带登录 Cookie。
3. 仅在首次初始化时通过 `HUB_PASSWORD` 与 `./bin/proofbridge user --username admin` 创建管理员账号，然后启动 `./bin/proofbridge hub` 并确认 `curl -fsS http://127.0.0.1:8088/health` 正常。
4. 使用 Caddy 在 Hub 前端终结 HTTPS 并转发 WebSocket 连接。将域名（下文以占位符 `hub.example.org` 表示）解析到 Hub 主机，并按常规 HTTPS 证书签发要求开放 TCP 80 与 443 端口：

```caddyfile
hub.example.org {
	reverse_proxy 127.0.0.1:8088
}
```

5. 验证 `curl -fsS https://hub.example.org/health`，在浏览器打开 `https://hub.example.org` 并登录，从 **设置 → 添加 CLI 端 → 添加** 复制 **Token** 值供工作区主机使用。该流程同样通过 HTTPS 调用 `POST /api/bridge-tokens` 签发归属当前账号的令牌，不依赖任何安装脚本。

### 工作区主机（Bridge）

1. 使用运行 Bridge 的同一系统账号安装并登录 Codex CLI（`codex`）。若计划在多代理编排中使用 Claude Code，在同一账号下安装并登录 Claude Code（`claude`）。
2. 将注册令牌写入权限为 `0600` 的文件（例如 `$HOME/.proofbridge/token`），指定持久化的 `BRIDGE_MACHINE_ID_FILE`，设置工作区路径 `BRIDGE_CWD`，并将 `BRIDGE_HUB_URL` 指向 HTTPS Hub 地址：

```bash
BRIDGE_HUB_URL=https://hub.example.org \
BRIDGE_RUNNER=codex \
BRIDGE_CWD=/path/to/workspace \
BRIDGE_MACHINE_ID_FILE="$HOME/.proofbridge/machine_id" \
BRIDGE_TOKEN_FILE="$HOME/.proofbridge/token" \
./bin/proofbridge bridge
```

Bridge 会自动将 `https://` 转换为 `wss://.../api/agents/connect`。工作区主机仅需访问 Hub 主机的出站 HTTPS 与 WSS 连接，无需开放任何入站端口。

如需在没有模型账号的情况下验证 HTTPS 部署，可设置 `BRIDGE_RUNNER=echo`，再按本地流程验证对话。只要工作区主机的 `PATH` 中已安装并登录 `claude`，Bridge 便会在多代理编排（`claude-codex` 与 `claude-claude`）中直接提供 Claude Code。若要在单代理对话中使用 Claude Code，可配置 `BRIDGE_RUNNER=acp`、`BRIDGE_ACP_CLI=claude` 并安装对应 ACP 适配器。

仓库内文档提供更多配置和验证说明。

- [架构说明](docs/architecture.md)
- [配置参考](docs/deployment.md#configuration-reference)
- [环境变量说明](docs/dev-workflow.md#environment-variables)
- [部署验证步骤](docs/deployment.md#verifying-a-deployment)

## 引用与许可

### 快照与来源溯源

- **固定实现快照（建议引用）。** [`0e2e351187a525025ab8278a0fc5b8bf532851f6`](https://github.com/Atingaii/ProofBuddy/tree/0e2e351187a525025ab8278a0fc5b8bf532851f6)，`main` 分支上已修正提交作者信息的固定实现提交。
- **原始来源提交。** `9e538062e705119480b8db72abeb991a4ae770e0`，其 Git 树内容与 `0e2e351187a525025ab8278a0fc5b8bf532851f6` 完全一致。
- **最新正式发布（Latest Release）。** [`paper-v1.0`](https://github.com/Atingaii/ProofBuddy/releases/tag/paper-v1.0)（对应提交 [`c0f0c2316e30aca5381fde78e1ce1ed57f2de0e0`](https://github.com/Atingaii/ProofBuddy/tree/c0f0c2316e30aca5381fde78e1ce1ed57f2de0e0)），已设为本仓库的 **Latest** Release，打包了该固定实现快照与配套文档。

```bibtex
@software{proofbridge_paper_v1_0,
	title = {ProofBridge},
	version = {paper-v1.0},
	url = {https://github.com/Atingaii/ProofBuddy/tree/0e2e351187a525025ab8278a0fc5b8bf532851f6},
	note = {Fixed implementation snapshot 0e2e351187a525025ab8278a0fc5b8bf532851f6 (source provenance tree 9e538062e705119480b8db72abeb991a4ae770e0); release tag at https://github.com/Atingaii/ProofBuddy/releases/tag/paper-v1.0}
}
```

### 许可说明

当前代码快照未包含项目级 `LICENSE` 文件。第三方依赖与组件沿用各自的许可证。
