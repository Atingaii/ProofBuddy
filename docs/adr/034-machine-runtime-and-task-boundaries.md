# ADR 034 · 机器、运行时和任务边界

状态：计划基线。各节的具体协议、字段和迁移须按 [执行计划](../features/proofbuddy-multi-agent-roadmap.md) 验证。

## 现有系统

`link.go:prepareLinkOptions` 以工作目录生成服务实例和机器身份文件。
`link.go:resolveLinkCLIs` 要求同机既有 Codex 又有 Claude。
Bridge 有原生 runner、ACP 单聊与能力注册，Hub 有独立的资源所有权和编排任务图。
编排配对进入数据库、协议、调度、统计和 MCP。继续执行的两个已上线语义分别是
原生会话续接，以及同一运行下的独立任务图节点交接。

现有 SQLite 单连接、WebSocket、嵌入 UI、凭据和发布拓扑均已有使用和测试证据。
Kervlo 草案中的租户、PostgreSQL／River 和传输栈基于独立项目的部署假设。

## 两种迁移形态

| 形态 | 优点 | 代价 |
| --- | --- | --- |
| 建立独立新版 Hub 与 Bridge，双栈迁移 | 初期的数据模型和接口可以统一设计 | 并行维护权限、执行、原生会话迁移和线上发布。容易出现两套调度权威 |
| 沿现有 Hub 和 Bridge 增量协商 | 保留历史 ID、已装 Bridge 与稳定回退。现有 ACP、任务图、账本和 MCP 可作为可验证起点 | 需要逐节验证已部署的旧调用和新契约，以及过渡期间的状态投影 |

采用增量协商。用第三种真实运行时和超过两名参与者的一条端到端链路验证
边界。上线时以 Hub 与 Bridge 的协商能力共同决定用户可用操作。

## 职责与调用形态

- **机器连接**属于一个获授权的 Bridge 安装实例。机器、项目位置、运行时发现和
  认证分别产生状态。保留旧端点身份用于查询、续接及滚动迁移。
- **Bridge 运行时**负责探测、启动、恢复、取消与采集原生事实。协议字段只携带
  Hub 安排任务所需的能力与元数据。CLI 登录在执行用户的运行环境内。
- **Hub 任务与权限**负责授权、冻结执行绑定、派发、回放及持久任务状态。Web 与
  MCP 共享命令语义，Skill 读取同一能力面。
- **资源与执行身份**分开。Project 和 Task 可跨多次执行。Run、Attempt 和
  Turn 记录实际执行。原生 SessionBinding 属于获准机器、账号、运行时与目录。
  阶段角色按模板绑定到实际运行时，模型选项在启动时冻结并随事件记录实际值。
- **用量**按运行、参与者、回合和实际模型对账。上下文、消耗、配额和估价采用各自
  来源，缺失不写零。复用现有账本回填及幂等约束。

下面是调用形态的设计草图，方法名和字段由实际切片决定。

```text
Bridge registration -> machine capabilities -> derived eligible runtime instances
Hub task or chat request -> authorization -> execution binding -> dispatch attempt
Bridge attempt -> new session OR resume specified binding -> native events and usage
Hub event ingestion -> persisted state, evidence and usage -> Web and MCP read model
```

存量绑定与任务 ID 使用已验证兼容映射。原生续接不可用时保留旧上下文引用，
跨代次重建需要明确选择。独立任务图节点可以拥有自己的原生会话，
依赖证据、交付版本和运行 ID 明确记录其协作关系。

## 连续性和安全前置

ACP 第一步覆盖已有 ID 但不支持加载、选项与审批决定无法匹配的路径。拒绝、
超时和无法匹配的决定都遵循原生取消语义。现有 strict-workspace 的自动
许可仍依赖有效系统隔离与可识别的允许选项。

新提供方在加入正式支持前必须实测所声明能力。缺原生统计数据或恢复能力的
通用 ACP 使用明确的限制标识。新表、消息、公开命令、UI 和托管发布在各实际
切片中单独验收，数据库和线上设置按 [发布门禁](../features/proofbuddy-multi-agent-roadmap.md#pb-13--发布测试和回退) 处理。
