# ProofBuddy 参考项目与复用台账

本表记录这轮设计参考的仓库快照和要验证的机制。九项均采用机制参考，未引入
上游源码、视觉素材或运行依赖。实际直接依赖或移植需要在对应节补充固定版本、
许可证、依赖、NOTICE、更新方式和本地契约测试。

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

官方 [ACP 规范](https://agentclientprotocol.com/protocol/v1/prompt-turn) 与
[MCP Go SDK](https://github.com/modelcontextprotocol/go-sdk) 是协议入口。原生适配
版本窗口和兼容证据按提供方分别记录。Multica 的许可须按拟用版本单独核对，
当前计划只借鉴机制。任何分发权、授权或支持声明均以实际审查和测试为准。
