# MCP 与 Skill 同步

## 目标与范围

工作台保存指定机器的 MCP 与 Skill 声明；机器在线时应用，离线时保留最新期望版本。用户知道哪些机器已准备好配置，最终使用的原生会话仍可正常续接。首个适配器为 OpenCode ACP。参见 [ADR 038](../adr/038-runtime-asset-sync.md)。

仅接受用户明确保存的 HTTP MCP 和 Markdown Skill。安装程序、插件、任意文件包和身份凭据迁移留给各运行时的现有机制。

## 契约

- `GET /api/agents/{agentID}/runtime-assets` 返回 `revision`、`assets: { mcpServers, skills }`、已确认的 `appliedRevision` 和 `status`。
- `PUT /api/agents/{agentID}/runtime-assets` 要求 `baseRevision` 与完整 `assets` 清单。修改会创建新版本。冲突返回 `409`。拥有的离线机器可以保存配置。
- Bridge 注册报告 `runtimeAssetSync: 1`。`runtime_assets_sync` 按版本派发，`runtime_assets_ack` 留下摘要和应用结果。首次配置、重复应用、停用及重连均走同一协议。
- Bridge 通过 `runtimeMcpCredentialBinding` 报告本地地址校验。Hub 对旧 Bridge 保留无凭据配置同步，带凭据的修订等待升级后的 Bridge 接收。
- MCP 条目含 `id`、`url`、可选 `bearerEnv`。认证引用使用机器上专用于 MCP 的 `PROOFBUDDY_MCP_*` 变量。Skill 条目含 `id`、`markdown`，按 `<id>/SKILL.md` 落盘。两个运行时对象都以 ASCII ID 限定磁盘路径和原生命名。
- Skill 使用包含 `name`、`description` 及正文的标准 Markdown front matter。受管 MCP 使用 `proofbuddy-` 前缀在 OpenCode 会话里注册。参考 [OpenCode MCP](https://opencode.ai/docs/cli/acp/#mcp-servers) 和 [Skill 配置](https://opencode.ai/docs/skills/#sources)。

## 实现步骤与验收

1. Hub 按所有者和机器保存带版本清单，测试并发编辑、跨账号拒绝和过期回执。
2. Bridge 原子保存清单及 Markdown 文件。重复同步同一摘要返回既有回执。读取时只暴露实际支持的运行时。
3. OpenCode 用 ACP 接收 HTTP MCP 并从受管路径发现 Skill。使用原生 OpenCode 派发同一会话的两轮请求，验证更新后的数据可读、失败时保留有效版本、取消与审批不改变。
4. agy Swarm 实现工作台的编辑、同步和状态展示，使用真实 Hub 与客户端验收桌面及手机。

## 审阅问答

**凭据在何处？** `bearerEnv` 由 Bridge 进程读取。例如引用 `PROOFBUDDY_MCP_TEAM` 时，机器需要同时设置 `PROOFBUDDY_MCP_TEAM_URL` 为该 MCP 的完整地址。使用 HTTPS，或该机器的本地环回 HTTP 地址。Bridge 只在地址精确匹配时添加凭据。升级 Bridge 前可先在它的本地服务环境配置此绑定。绑定缺失或不匹配会拒绝该套认证配置。Hub 配置、日志和回执不包含本地环境变量值。

Bridge 启动原生 CLI、ACP 和本地辅助进程时会移除 MCP 及 ProofBuddy 服务凭据环境变量。OpenCode 仍通过显式 ACP 配置接收对应服务的认证请求头。此边界限制环境继承，同一操作系统账号下的进程隔离仍由部署环境负责。

**任务运行中更新会怎样？** 当前轮次用启动时的快照。适配器在下一次打开同一会话时核验版本。
