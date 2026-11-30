# Antigravity ACP 单聊

## 目标

同一 ProofBuddy Bridge 上按会话新增 Antigravity 聊天，保留原生上下文及原有
Codex 会话入口。采用 Antigravity 自带 `agy acp` 和现有 ACP 通道。
[ADR 035](../adr/035-chat-runtime-binding.md) · [官方 ACP 文档](https://antigravity.google/docs/cli/acp)

## 非目标

新适配器目前只接文字聊天。编排、浏览器内登录、用户挂载 MCP 服务器以及自定义
ACP Registry 适配器由相应验收切片交付。Bridge 端的原生权限和登录由机主配置。

## 数据与协议

- 机器配置 `bridge.acp.antigravity_enabled`（环境变量
  `BRIDGE_ACP_ANTIGRAVITY_ENABLED`），默认关闭。显式启用并以
  `review-required` 模式运行时，Bridge 校验 `agy >= 1.5.0`。
  安装与连接命令保持原有两步流程。实际 ACP 进程在用户开始此聊天的首个请求
  时启动，使用 `agy acp --sandbox` 并明确选择 ACP `default` 审批模式。
  机主还需通过 Antigravity 原生设置明确选择 `toolPermission` 为
  `request-review` 或 `strict`。缺失或使用自动放行策略时，仍可发现
  Antigravity，但 Bridge 不公布可启用浏览器审批的单聊能力。
  机主的原生权限规则仍然生效。Bridge 只转发原生请求发出的审批，
  原生策略允许的隔离工作区操作照常执行。
- `POST /api/sessions` 接受可选 `runtime: "antigravity"`。选用前校验
  账号可见的连接和当前能力。响应与历史查询公开 `runtime`；
  这是只在创建时写入的字段。未指定时延续当前默认 Runner。
- `open_session.runtime` 由 Hub 取自会话记录。发现列表中的
  `antigravity` 不作为此字段的执行授权。浏览器审批仍只选一次许可。
- 使用原有 `sessions.remote_thread_id`。ACP 在支持时通过 `session/resume`
  继续，兼容 `session/load`。失败保持 ID 并返回可读错误。

## 实施步骤

1. 落库会话绑定并守住请求和消息分发边界。
2. 使用原生 ACP 适配器，经实际环境验证恢复及认证失败路径。
3. 由 agy Swarm 根据连接能力加入新增会话的运行时选择和明确降级提示。

## 验收

- 发现 `agy` 但未启用时，新 Antigravity 聊天拒绝创建，默认聊天仍可用。
- 在启用的同一机器上分别创建默认与 Antigravity 聊天，选择落库。
- 原生同一进程重复提示，并在重启后的新进程按 ID 恢复。
- 老 Bridge 不执行明确选择 Antigravity 的会话。错误后仍可查看历史。
- 遇到浏览器审批没有匹配的一次授权时结束请求。未确认的用量保持未知。

原生权限策略与 ACP 客户端交互详见
[Antigravity 权限文档](https://antigravity.google/docs/cli-permissions)。

## Reviewer Q&A

**自动发现是否会启动 agent？** 被动发现只观察文件。通过机主明确开启适配器后，
连接才检查版本；真正运行由聊天首个提示触发。

**清除或切换机器的运行时会怎样？** 明确绑定的会话等待同一个运行时恢复，
已有历史可读取，选择其他平台通过新建会话产生新绑定。
