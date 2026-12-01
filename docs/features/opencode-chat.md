# OpenCode ACP 聊天

## 目标

让 Bridge 自动发现并提供经过验证的 OpenCode V2 单聊。新会话可显式选择该运行时，后续使用原来的会话与目录。使用本机 OpenCode 的提供方和身份设置。参见 [会话绑定 ADR](../adr/035-chat-runtime-binding.md) 与 [OpenCode ACP 协议](https://opencode.ai/docs/cli/acp/) 。

## 范围

- 仅在 Bridge 处于 `review-required`、可以确认本机 `opencode >= 2.4.3` 且同属 V2 时提供新运行时。被动发现支持其他版本的安装观测。
- 前端创建接口使用 `runtime: "opencode"`，用已有 `409 CHAT_RUNTIME_UNAVAILABLE` 表达降级。旧会话历史和统计保持可读。
- 进程在原生配置之外附加独立审批 Agent，启动或续接后必须成功选择该 Agent。命令、编辑与其它敏感工具经原生逐次审批；内嵌子 Agent 禁用。用户的 OpenCode 文件保留。用户文本通过普通 ACP 消息发送。
- `PromptResponse.usage` 使用来源 `opencode-acp-turn`。原生总量等于未缓存输入、可见输出、推理、缓存读和缓存写的合计。ProofBuddy 将推理计入输出一次。只有完整采集的字段与原生总量对账时，才把省略的可选字段识别为已核实的零值。历史记录缺失的分项仍保留未知。`usage_update` 属于本会话上下文／累计成本。见 [OpenCode V2.4.3 ACP 实现](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/cli-rs/crates/acp/src/translate.rs#L288-L300)。

## 实现与验收

1. 复用 ACP resident 会话、真实 `session/resume`、取消和一次性审批。拒绝未知或不兼容的适配器，保留历史 ID。
2. Bridge 报告实际 `chat.opencode` 能力。Hub 只接受显式运行时，并沿用已有 `remote_thread_id`。由 agy Swarm 扩展运行时选择与逐轮账本。
3. 使用发布的 Linux ARM64 OpenCode 和局域 HTTP 夹具验证原生传输、一次性拒绝、未写入文件、逐轮 Token 和跨进程续接。真实模型凭据使用用户自己的原生客户端设置。

## 审阅问答

**发现 CLI 是否已经能开始对话？** 使用 `chat.opencode` 的能力记录。模型鉴权错误会在原生调用中报告。

**模型默认从何处读取？** OpenCode 使用当前项目和用户已经配置的提供方。Bridge 额外选择当前会话的审批 Agent。
