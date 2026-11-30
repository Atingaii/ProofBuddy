<p align="center">
  <a href="https://proofbridge.sparkon.cn"><img src="docs/assets/proofbuddy-hero.png" width="360" alt="带有金色轨道和 Q.E.D. 字样的 ProofBuddy 吉祥物" /></a>
</p>

<h1 align="center">ProofBuddy</h1>
<p align="center"><strong>让 Codex 和 Claude Code 在自己的机器上工作，在浏览器里随时接手。</strong></p>

<p align="center">
  <a href="https://proofbridge.sparkon.cn"><strong>打开 ProofBuddy</strong></a> ·
  <a href="https://proofbridge.sparkon.cn/help">使用指南</a> ·
  <a href="docs/deployment.md">自建部署</a> ·
  <a href="https://github.com/Atingaii/ProofBuddy/releases">版本发布</a> ·
  <a href="README.md">English</a>
</p>

在电脑前发起编码任务，离开后用手机查看进度，需要时回到原会话继续交代。
ProofBuddy 连接你已经在用的 CLI 和项目目录。需要第二双眼睛时，把同一个目标交给
两个 Agent，看它们如何执行、交接、整合和审查。

## 连接你的机器

登录[在线工作台](https://proofbridge.sparkon.cn)或自建 Hub。Bridge 安装在存放项目的执行机器上。

1. 在执行机器上安装并登录 Codex CLI 和 Claude Code。用将来运行 Bridge 的系统账号操作，引导安装会检查这两个 CLI。
2. 在工作台打开 **设置 → 添加 CLI 端**，选择权限配置，复制 **安装并连接** 命令。
3. 在项目目录运行命令。回到浏览器，选择已上线的端点，然后新建会话或打开 **编排**。

引导命令会安装 Bridge 并绑定当前目录。Linux 优先使用 `systemd --user`。
已连接过的机器可用 **修复连接** 保留原端点身份。
[安装方式、手动连接和排障](docs/dev-workflow.md#cli-install-flow)

## 能做什么

| 使用场景 | 工作方式 |
| --- | --- |
| **和一个 Agent 对话** | 让 Codex 或 Claude Code 在选定项目中工作。查看工具活动，回来后沿用原生会话继续。 |
| **让两个 Agent 完成同一项任务** | 可组合 Codex 与 Claude Code，也可用同一种 CLI 的两个实例。协作模式安排执行、整合和审查，辩论模式用于比较提案和反驳。 |
| **从手机接手** | 在浏览器看进度、处理审批、继续已有任务。运行中追加指令和回答原生问题取决于 Hub 与端点的能力。 |
| **开展形式化证明** | 启用形式化证明工作流，在执行机器上用项目工具链收集构建和验证证据，再查看记录中的核验结果。 |
| **从终端发起任务** | 通过个人 MCP 和 ProofBuddy Skill，在 Codex 或 Claude Code 中提交任务、跟进结果。自建 Hub 配置 SMTP 后，可在完成或需要处理时发邮件。 |

从终端接入时，打开 **设置 → 终端与邮件**，复制对应 CLI 的提示词。提示词包含个人
MCP 配置、固定版本的 Skill 安装器和连通性检查。[终端接入和通知](docs/dev-workflow.md#mcp-and-skill-access)

## 自建部署

`codex-bridge` 二进制有两种运行模式。**Hub** 提供网页，把账号、会话和任务历史
保存在 SQLite。**Bridge** 主动通过 WebSocket 连接 Hub，在执行机器上运行 CLI 和
访问项目文件。CLI 的原生登录状态与会话文件保存在执行机器上。在模型库中主动保存的
供应商密钥由 Hub 加密存储。

```text
浏览器 <── HTTPS / WSS ──> Hub <── 出站 WSS ── Bridge ──> Codex / Claude Code
                            │                            └── 项目文件
                          SQLite
```

- [通过 HTTPS 部署 Hub](docs/deployment.md#option-e--production-systemd--caddy)
- [在实验室网络或 VPN 内部署](docs/deployment-8088.md)
- [用 echo runner 在本机验证连接](docs/dev-workflow.md#local-smoke-flow)
- [架构和权限边界](docs/architecture.md)

## 平台与版本

| 使用端 | 从哪里开始 |
| --- | --- |
| **浏览器** | 在电脑或手机打开在线工作台，也可使用自己的 Hub。 |
| **Bridge** | 支持构建和安装 Linux、macOS 的 amd64 和 arm64 版本。WSL2 使用 Linux 安装方式。[安装行为](docs/dev-workflow.md#cli-install-flow) |
| **Android** | 轻量 WebView 客户端有独立的 APK 构建和发布流程。[Android 发布](docs/dev-workflow.md#android-release) |

已发布的安装包、在线实例与 `main` 的版本可能不同。通过[发布记录](https://github.com/Atingaii/ProofBuddy/releases)
和[前端版本说明](docs/deployment.md#leading-and-experimental-websites)核对当前环境支持的功能。

## 开发

从源码构建需要 Go 1.25.7+、Node.js 22+、npm 和 Make。

```bash
git clone https://github.com/Atingaii/ProofBuddy.git
cd ProofBuddy
make build-all
```

`make build-all` 会构建内嵌网页并生成 `bin/codex-bridge`。本地配置和检查看
[开发流程](docs/dev-workflow.md)与[代码地图](docs/code-map.md)。贡献前请阅读
[AGENTS.md](AGENTS.md)，可复现的问题可提交到 [GitHub Issues](https://github.com/Atingaii/ProofBuddy/issues)。

## 许可证

仓库目前没有项目级 `LICENSE` 文件。第三方组件沿用各自的许可证。
