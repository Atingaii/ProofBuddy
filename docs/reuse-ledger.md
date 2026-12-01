# ProofBuddy 参考项目与复用台账

设计输入为会话附件《Kervlo｜后端研发总计划与逐项需求实施手册》v1.0
（2026-11-29，SHA-256 `472c4b3911b8fb6af2ce1619bf0586e1c6c7df17330cad2b801fafb09677406f`）。
原件由项目所有者提供并保留于会话附件。ProofBuddy 的需求/执行/验收分离参考
KRV-012–017，Assistant 授权和人工决策参考 KRV-018–021，版本化上下文和学习提案
参考 KRV-022–025，故障及发布门槛参考 KRV-028–030。实施以
[ProofBuddy 路线图](features/proofbuddy-multi-agent-roadmap.md)为准。继续使用 Go、
SQLite、反向 WebSocket 和嵌入 UI。Kervlo 的 HTTP/SSE、PostgreSQL 与 River 组合
按实际需求重新评价。

九项采用机制参考。本轮按下列 SHA 核对许可、源码和测试样例，上游测试作为契约阅读。
直接依赖或移植前在对应设计补充固定版本、文件级许可、依赖、NOTICE、升级责任和
本地契约测试。当前项目根目录无通用许可证，新增分发许可由项目所有者决定。

| 项目与快照 | 吸收的机制 | ProofBuddy 验收 |
| --- | --- | --- |
| [T3 Code](https://github.com/pingdotgg/t3code/tree/bede1303c571f486c3bb3e095d9631ca7053c574) | 依机器管理提供方实例，原生能力与 ACP 注册分开，结构化流式和恢复 | PB-02/03 用同一能力目录选择可用模型、继续原生会话和处理审批差异 |
| [Multica](https://github.com/multica-ai/multica/tree/78fb71705eb2b5f3fa74e0babb25f7dacb17e8a1) · [运行时](https://multica.ai/docs/daemon-runtimes) | 守护进程发现本机工具、运行时绑定、离线后核对、同一任务交付 | PB-01/02/06/08 仅装一个 CLI 仍可接入，断线不盲派，旧任务及交付可追溯 |
| [Orca](https://github.com/stablyai/orca/tree/ca70120ed0656aafc47b80dd852794f9f8a0b035) · [编排](https://orca.dev/docs/cli/orchestration) | 工作区隔离、任务与派发独立标识、决策点、差异与移动接手 | PB-06/07/09 重试与旧结果分离，审查基于指定提交，手机可处理待办 |
| [Eta](https://github.com/0xfe-project/eta/tree/b699c98a29d110cd6f4180c77aa1ce3fca77aece) | 主动连接机器、可查看的 DAG、独立审查、按需 Supervisor | PB-06/07/10 在依赖未满足时阻塞，返工回原执行通道，按预算提醒 |
| [SourceWeft](https://github.com/SourceWeft/SourceWeft/tree/53b2523788b0d77e34cb41370c3c1758efedf5a9) | Assistant 决策与 Worker 回报、来源可溯的知识、任务恢复、MCP 与 Skill | PB-05/10/11 同一权限视图，幂等决策，知识更新保留来源与批准过程 |
| [Runner](https://github.com/yicheng47/runner/tree/928fae538b95d1cb7393bf4eb1e7f7acdae80fe0) | 项目目录关联、可复用角色与 Crew、按角色独立状态、结果回到任务 | PB-07/09 模板可复用、可中止指定执行，工作进展投影到原任务 |
| [Paseo](https://github.com/getpaseo/paseo/tree/eadd7c21bb69196c94e5e907699901193540f501) | 机器 daemon、一套任务跨客户端、Agent 在其原生环境运行 | PB-01/03/09 进程不随浏览器页面切换停止，桌面与手机可续同一任务 |
| [Herdr](https://github.com/herdrdev/herdr/tree/e8d7d9705a7a2c89cef4dd42079379f05685af87) | 工作、阻塞、空闲可见，进程生命周期与界面分离，可查询接口 | PB-05/06/09 用户能定位阻塞者和下一步，断线后状态与实际进程一致 |
| [CodeG](https://github.com/nobug-project/codeg/tree/3a4e96220027fee1280cfedf02cae84f8c6f0b75) · [用量](https://docs.codeg.app/guide/token-usage) | 原生计数按工具、轮次、模型和缓存归一，用量与上下文占用分开 | PB-03/04 用真实样本核对重复计数和缺失计量，单聊与协作都可查 |

## 源码、测试与复用判断

| 上游 | 固定快照中的实现和验证 | 兼容与许可判断 |
| --- | --- | --- |
| T3 Code | 续跑服务调用提供方继续会话，测试检查并发、身份和上下文约束。用这些案例约束既有原生绑定与旧事件处理。[实现](https://github.com/pingdotgg/t3code/blob/bede1303c571f486c3bb3e095d9631ca7053c574/apps/server/src/orchestration-v2/ProviderContinuationService.ts) · [测试](https://github.com/pingdotgg/t3code/blob/bede1303c571f486c3bb3e095d9631ca7053c574/apps/server/src/orchestration-v2/ProviderContinuationService.test.ts) | MIT。保留 Go 协议和现有运行时管理，复用会话契约。 |
| Multica | 守护进程对账与退避测试区分发现、重试和状态发布，对照 PB-02/06 的 Bridge 心跳与恢复。[实现](https://github.com/multica-ai/multica/blob/78fb71705eb2b5f3fa74e0babb25f7dacb17e8a1/server/internal/daemon/reconcile.go) · [测试](https://github.com/multica-ai/multica/blob/78fb71705eb2b5f3fa74e0babb25f7dacb17e8a1/server/internal/daemon/agents_refresh_test.go) | [Multica License](https://github.com/multica-ai/multica/blob/78fb71705eb2b5f3fa74e0babb25f7dacb17e8a1/LICENSE)有附加条款。Go `internal` 包不能作为外部模块直接导入。采用设计参考。 |
| Orca | 进程预留与重试复用已绑定会话，测试校验预留 token。复用语义于既有派发代次和租约，工作树隔离按跨机验收试点。[实现](https://github.com/stablyai/orca/blob/ca70120ed0656aafc47b80dd852794f9f8a0b035/src/main/runtime/agent-session/records/agent-session-record-store.ts) · [测试](https://github.com/stablyai/orca/blob/ca70120ed0656aafc47b80dd852794f9f8a0b035/src/main/runtime/agent-session/records/agent-session-record-store.test.ts) | MIT。进程预留对应不同宿主，保留 ProofBuddy 项目归属和回执。 |
| Eta | Supervisor 和图测试区分进入审查、真正完成和依赖释出。先扩展既有 Task Graph 的验收证据。[实现](https://github.com/0xfe-project/eta/blob/b699c98a29d110cd6f4180c77aa1ce3fca77aece/apps/eta/src/captain/supervisor.ts) · [测试](https://github.com/0xfe-project/eta/blob/b699c98a29d110cd6f4180c77aa1ce3fca77aece/apps/eta/test/task-graph.test.ts) | MIT。TS 运行架构的迁移成本高，保留现有 Assistant 和 reviewer 槽位。 |
| SourceWeft | 数据库测试演示执行槽位与人工输入的优先级，检索测试检查来源范围。采用预算、来源过滤与审批的契约。[派发实现](https://github.com/SourceWeft/SourceWeft/blob/53b2523788b0d77e34cb41370c3c1758efedf5a9/apps/backend/src/modules/assistants/dispatch.ts) · [派发测试](https://github.com/SourceWeft/SourceWeft/blob/53b2523788b0d77e34cb41370c3c1758efedf5a9/apps/backend/src/modules/assistants/dispatch.database.test.ts) · [检索测试](https://github.com/SourceWeft/SourceWeft/blob/53b2523788b0d77e34cb41370c3c1758efedf5a9/packages/builtin-retrieval/tests/retrieval-failures.test.ts) | 常规目录 Apache-2.0。`enterprise/` 另有条款。优先使用既有 Go scheduler、SQLite 和 MCP。 |
| Runner | 任务报告根据成员生命周期投影进度。对应 ProofBuddy 的按角色状态、带证据结果和原任务入口。[进程模型](https://github.com/yicheng47/runner/blob/928fae538b95d1cb7393bf4eb1e7f7acdae80fe0/docs/arch/process-model.md) · [报告](https://github.com/yicheng47/runner/blob/928fae538b95d1cb7393bf4eb1e7f7acdae80fe0/crates/runner-daemon/src/ops/mission/report.rs) · [测试](https://github.com/yicheng47/runner/blob/928fae538b95d1cb7393bf4eb1e7f7acdae80fe0/crates/runner-daemon/src/ops/mission/report/tests.rs) | MIT。保留 Go Bridge 的进程管理。 |
| Paseo | 原生提供方注册与可导入历史分开，测试检查过滤和分页。适合后续显式历史导入与能力协商。[实现](https://github.com/getpaseo/paseo/blob/eadd7c21bb69196c94e5e907699901193540f501/packages/server/src/server/agent/import-sessions.ts) · [测试](https://github.com/getpaseo/paseo/blob/eadd7c21bb69196c94e5e907699901193540f501/packages/server/src/server/agent/import-sessions.test.ts) | 项目代码 Apache-2.0，第三方组件保留各自许可。按提供方验证会话可移植性。 |
| Herdr | 终端会话和 pane API 以显式目标操作，测试覆盖机器本地用户的工作树和状态反馈。仅用于后续终端范围设计。[实现](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/app/api/panes.rs) · [测试](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/client/shell/tests/agents_worktrees_notifications.rs) | Apache-2.0。远程终端需另验身份、授权和互斥。 |
| CodeG | 原生 ACP 用量进入独立统计，报表测试校验本地日期与聚合。对照 ProofBuddy 逐轮用量、未知数据和上下文占用的显示。[用量采集](https://github.com/nobug-project/codeg/blob/3a4e96220027fee1280cfedf02cae84f8c6f0b75/src-tauri/src/acp/reported_usage.rs) · [测试](https://github.com/nobug-project/codeg/blob/3a4e96220027fee1280cfedf02cae84f8c6f0b75/src/lib/token-usage.test.ts) | Apache-2.0。Rust 存储服务与 Go 边界不同，复用归一规则和实测口径。 |

协议和 SDK 优先直接复用。当前 Go 依赖已有
[MCP Go SDK](https://github.com/modelcontextprotocol/go-sdk)。运行时实现优先使用
[ACP 原生规范](https://agentclientprotocol.com/protocol/v1/prompt-turn)和
[Codex app-server 协议](https://github.com/openai/codex/tree/main/codex-rs/app-server)。
启用新能力前记录提供方的版本窗口与实测结果。

受控知识演进参考[记忆组件](https://www.anthropic.com/research/components-of-agent-memory)
和 [Home Repo Pattern](https://www.aihero.dev/the-home-repo-pattern)。优先使用现有知识
版本、检索与决策记录，验证来源定位与回退，再按单独授权评估 Git Home 写入及模型预算。
