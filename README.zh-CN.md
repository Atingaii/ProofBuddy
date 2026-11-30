<p align="center">
  <a href="https://proofbridge.sparkon.cn">
    <img src="docs/assets/proofbuddy-hero.png" width="320" alt="带有金色轨道和 Q.E.D. 字样的 ProofBuddy 吉祥物" />
  </a>
</p>

<h1 align="center">ProofBuddy</h1>

<p align="center">
  <strong>面向本机原生 Codex CLI 与 Claude Code 的浏览器工作台与双 Agent 编排工具。</strong>
</p>

<p align="center">
  <a href="https://proofbridge.sparkon.cn"><strong>打开 ProofBuddy</strong></a> ·
  <a href="https://proofbridge.sparkon.cn/help">使用指南</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/deployment.md">自建部署</a> ·
  <a href="https://github.com/Atingaii/ProofBuddy/releases">版本发布</a> ·
  <a href="README.md">English</a>
</p>

让 Codex CLI 和 Claude Code 继续留在你的工作站或服务器上，直接访问本地代码库、编译工具链与已有 CLI 登录；离开电脑后，用桌面或手机浏览器查看进展、处理权限审批并沿用同一会话继续交代。需要第二双眼睛时，把同一任务交给两个 Agent，在同一工作区内按执行、整合、审查逐步推进。

## 为什么用 ProofBuddy

- **代码与原生 CLI 留在自己的机器上。** 轻量反向客户端（`Bridge`）运行在存放项目与工具链的机器上，主动通过 WebSocket 连接 Hub——无需开放入站端口，也不必把项目拷贝到云端沙箱。
- **跨设备延续同一上下文。** 单 CLI 对话（`/`）复用所选会话与原生 thread；编排运行（`/orchestrate`）将后续补充留在同一运行中，不会静默开启新上下文。
- **双 Agent 按执行、整合、审查推进。** 支持 `Claude + Codex`、`Codex + Codex` 或 `Claude + Claude` 组合：在**协作**模式中依次完成候选执行、串行整合与独立审查；在**辩论**模式中用具体反例检验方案主张。在启用持久化任务图的 Bridge 上，每轮审查结束时（若当前独立审查尚未直接产出有效最终审计结论），或当符合条件的执行/整合节点提交已解决的完成候选时，会触发独立 Agent Verifier 核验是否可结单。
- **可选的证据优先形式化验证。** 启用**形式化证明**配置后，可直接调用本机已安装的 Coq/Rocq、Isabelle、Lean 等工具链，在项目中维护轻量证明记录，并依据真实核验结果而不是口头判断收尾。
- **终端 MCP、只读分享与用量统计。** 通过 Hub 内置 `/mcp` 入口与固定版本的 Skill，在 Codex 或 Claude Code 终端里提交与跟进编排运行；支持生成脱敏只读分享链接（`/share/<id>`），在 `/orchestrate/usage` 按机器与运行查看跨运行趋势和汇总，并在单运行统计页 `/orchestrate/stats?run=<id>` 按任务、轮次与实际模型查看明细（页面按轮次合并同模型参与者与核验用量，底层统计接口同时保留按参与者粒度的记账）。

## 典型使用场景

| 使用场景 | 页面入口 | 工作方式 |
| --- | --- | --- |
| **单 Agent 编码与排查** | `/` | 在已连接的项目目录中驱动本机 Codex 会话（或通过可选 ACP runner 使用 Claude Code / Codex），实时查看命令输出、在网页处理权限审批，回来后继续同一原生会话。 |
| **双 Agent 实现与审查** | `/orchestrate`（**协作**） | 为两个工作器槽位设定同一目标。启用持久化任务图的 Bridge 会按候选执行、串行整合与独立审查推进（开启规划工作区时先完成规划与计划审查），并在需要时于审查边界或符合条件的已解决完成候选处触发独立 Verifier 核验。 |
| **方案辩论与反例检验** | `/orchestrate`（**辩论**） | 让两个槽位围绕可证伪方案与反例质疑高风险假设、并发语义或规格边界（在支持任务图的 Bridge 上复用同一持久化任务图与独立核验流程）。 |
| **形式化证明与核验** | `/orchestrate`（**形式化证明**） | 在执行机上运行本机证明助手，用 `.codex-bridge/proof-notes/<run-id>.md` 记录未解决义务与阻塞点，并核查记录中的命令与核验结论。 |
| **手机接手与终端提交** | 手机浏览器 · **设置 → 终端与邮件** | 外出时通过浏览器处理审批、追加指令或回答原生问题卡（取决于 Hub 与端点能力）；也可经 `/mcp` 在终端提交任务，并在自建 Hub 配置 SMTP 后接收完成或待处理邮件。 |

## 快速开始

根据使用方式选择接入已有 Hub 或自行部署 Hub：

| | 接入已有 Hub | 自建 Hub |
| --- | --- | --- |
| **适合场景** | 通过在线工作台或团队/实验室 Hub 快速开始 | 希望将账号、SQLite 历史、模型库与可选 SMTP 保留在自有服务器 |
| **需要运行什么** | 仅在存放项目的机器上运行 `codex-bridge`（Bridge） | 在服务器运行 `codex-bridge hub`，并在执行机运行一个或多个 Bridge |
| **代码与 CLI 登录位置** | 你的执行机（Bridge） | 你的执行机（Bridge） |
| **入口** | [接入已有 Hub](#接入已有-hub) | [自建 Hub](#自建-hub) |

### 接入已有 Hub

以运行 Bridge 的系统账号安装并登录你要使用的 Agent CLI。当前源码支持先连接机器，再配置原生 CLI。旧版 Bridge 仍可能要求同时安装 Codex CLI 和 Claude Code 才能连接。

1. 登录[在线工作台](https://proofbridge.sparkon.cn)（或你的 Hub 地址），打开 **设置 → 添加 CLI 端**。
2. 按需填写机器名称，选择权限策略（**需要确认**或**无需授权**），点击 **添加**。
3. 在项目目录先运行生成的 **安装命令**（将二进制安装到 `~/.local/bin/codex-bridge`），再运行对应策略的 **链接命令**。等待端点显示在线后，即可在 `/` 新建会话或前往 **编排**（`/orchestrate`）。

在 Linux 上，`link` 会为当前工作目录创建 `systemd --user` 用户服务；在 macOS（或无用户级 systemd 的 Linux）上会回退到 `nohup`，重启机器后需手动拉起。重连已有机器时，可在 **设置** 中展开对应端点并点击 **生成修复命令**，以保留原有端点身份。

手动 `connect` / `bridge` 模式、环境变量捕获与排障见[CLI 安装与连接流程](docs/dev-workflow.md#cli-install-flow)。如需在终端通过 MCP 与 Skill 提交任务，展开 **设置 → 终端与邮件** 并参考[终端接入与邮件通知](docs/dev-workflow.md#mcp-and-skill-access)。

### 自建 Hub

单个 Go 二进制（`codex-bridge`）同时承担两种模式：**Hub** 提供内嵌网页、`/mcp` 与 SQLite 持久化；**Bridge** 从执行机主动出站连接 Hub。

- **生产 HTTPS 部署（systemd + Caddy）：** [部署指南 — Option E](docs/deployment.md#option-e--production-systemd--caddy)
- **实验室、内网或 VPN 服务器（`8088` HTTP + 回环 MCP）：** [实验室部署手册](docs/deployment-8088.md)
- **Linux amd64 便携包或 Docker：** [便携包部署](docs/deployment.md#option-c--portable-package) · [Docker 部署](docs/deployment.md#option-d--docker)
- **本机无模型连通性验证（`echo` runner）：** [本地冒烟流程](docs/dev-workflow.md#local-smoke-flow)

## 架构与权限边界

```text
浏览器（桌面 / 手机） ── HTTPS / WSS ──▶ Hub（内嵌 UI、SQLite、/mcp）
                                          ▲
                                     出站 WSS
                                          │
                                   Bridge（你的执行机）
                                     ├── Codex CLI / Claude Code
                                     └── 项目工作区、原生登录与会话文件
```

- **仅出站连接：** Hub 从不主动连接执行机，由 Bridge 维持反向 WebSocket。
- **留在 Bridge 上的本地状态：** 项目工作区、证明工具链、原生 CLI 登录与原生会话文件均留在执行机上。用户在 **设置 → 模型库** 中主动保存的第三方提供商 API Key 由 Hub 静态加密存储，下发后仅在 Bridge 上展开到 `0700` 权限的按运行/按工作器槽位隔离目录，不改写全局 CLI 配置。
- **Hub 保存的对话数据、账号隔离与选择性公开分享：** Hub 的 SQLite 数据库保存账号、端点元数据、用量记录、已保存的聊天消息正文以及编排原始提示与持久化事件。普通用户接口将各账号隔离在自己名下的端点、会话、编排运行与分享范围内；个人 MCP Token 同样仅限当前账号，不授予管理员权限，也不会绕过 Bridge 的执行权限策略。账号所有者可按需创建可撤销的公开链接 `/share/<id>`，对外仅提供 Hub 上的脱敏只读快照，不连接 Bridge，也不暴露工作区路径或原生恢复信息。
- **受限的 Hub 管理员只读访问：** 已配置的 Hub 管理员（`auth.bootstrap_username` 与 `auth.admin_usernames`）可通过专用 `/admin/usage` 界面跨账户只读查看用量汇总，并按需查看 Hub 中已保存的聊天正文、编排原始提示及可见事件文本；管理员接口不会暴露 Bridge 上的工作区、本地文件、原生 CLI 登录/会话文件或凭据，也不能操作其他账号的端点或写入接口（见[认证与用户隔离](docs/architecture.md#authentication-and-user-isolation) · [管理员用量看板](docs/features/admin-usage-dashboard.md)）。

| 权限策略 | 选择方式 | 执行边界 |
| --- | --- | --- |
| **需要确认**（`review-required`） | 设置界面（默认） | 将 Codex 聊天以及 Codex、Claude Code 两种 CLI 编排产生的权限请求转发到浏览器审批（Codex 以 `workspace-write` 与 `untrusted` 策略运行，Claude 编排通过临时 MCP 工具桥接默认权限请求；少量工作区命令例外见[CLI 安装与连接流程](docs/dev-workflow.md#cli-install-flow)）。 |
| **无需授权**（`auto-execute`） | 设置界面 | 可信机器模式：Codex 与 Claude 不再弹浏览器审批，可直接修改文件并执行命令。 |
| **仅工作区隔离**（`strict-workspace`） | Bridge CLI `--profile strict-workspace` / Hub API（仅 Linux） | 无需浏览器审批；通过 fail-closed Linux Landlock（ABI 3+）将写入限制在绑定工作区与私有运行目录内，系统与导出的 `PATH` 工具链保持只读。 |

## 平台与版本说明

| 使用端 | 支持平台与入口 | 说明 |
| --- | --- | --- |
| **Web 应用** | 桌面与手机浏览器 | 通过 `https://proofbridge.sparkon.cn` 或自建 Hub 访问；同时提供公开的 `/help`、`/updates` 与 `/blog/orchestration-design` 页面。 |
| **Bridge（`codex-bridge`）** | Linux（`amd64`、`arm64`，含 WSL2）与 macOS（`amd64`、`arm64`） | 通过 Hub `/install.sh` 或 [GitHub Releases](https://github.com/Atingaii/ProofBuddy/releases) 获取。Linux 优先使用 `systemd --user`，macOS 使用 `nohup`；Landlock 隔离仅支持 Linux。 |
| **Android** | 轻量系统 WebView 客户端（`android/`） | 承载共享手机站点（`codex.sparkon.cn`），拥有独立的签名 APK 构建流程，未上架应用商店。[Android 发布说明](docs/dev-workflow.md#android-release) |

在线站点、GitHub Releases 与 `main` 分支可能处于不同修订版本。动态执行与运行中追加指令、原生结构化问题卡（v3 协议，要求 Codex CLI >= `0.147.0` / Claude Code >= `2.0.71`），以及官方登录下的 Codex 工作器运行参数选择，均取决于前端构建版本、Hub 灰度开关和已连接 Bridge 的能力。可在 Hub 的 `/updates` 页面或[前端版本说明](docs/deployment.md#leading-and-experimental-websites)中核对当前环境。

## 文档导航

| 我想了解… | 查看文档 |
| --- | --- |
| 界面流程与可复制示例 | [在线使用指南](https://proofbridge.sparkon.cn/help)（或自建 Hub 的 `/help`） |
| 接入执行机、权限策略与修复连接 | [CLI 安装与连接流程](docs/dev-workflow.md#cli-install-flow) |
| 配置 Codex / Claude Code 的 MCP、Skill 与任务邮件 | [MCP 与 Skill 接入](docs/dev-workflow.md#mcp-and-skill-access) |
| 部署 Hub（HTTPS、便携包、Docker） | [部署指南](docs/deployment.md) |
| 在实验室或 VPN 服务器部署 `8088` 端口 | [实验室部署手册](docs/deployment-8088.md) |
| 协议帧、会话连续性与代码结构 | [架构说明](docs/architecture.md) · [代码地图](docs/code-map.md) |
| 环境变量总表与本地开发流程 | [开发工作流](docs/dev-workflow.md) |

## 从源码构建

构建环境要求 Go 1.25.7+、Node.js 22+、npm 和 Make。

```bash
git clone https://github.com/Atingaii/ProofBuddy.git
cd ProofBuddy
make build-all
```

`make build-all` 会先构建内嵌前端到 `internal/web/static/`，再编译输出 `bin/codex-bridge`。改动后可运行 `make test` 与 `make doc-lint` 验证。参与贡献前请先阅读 [AGENTS.md](AGENTS.md)，可复现的问题请提交到 [GitHub Issues](https://github.com/Atingaii/ProofBuddy/issues)。

## 许可证

本仓库目前尚未包含项目级 `LICENSE` 文件。第三方依赖沿用各自的许可证。
