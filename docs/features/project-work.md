# 项目、需求与任务

## 目标

从已连接机器选择常用项目，将需求保存为不可变版本，并与独立任务关联。需求修改时只重开受影响任务，已有版本与其交付记录仍可回看。参见 [ADR 037](../adr/037-project-work-and-revisions.md)。

## 首个切片

- 每个项目由当前账号拥有。机器必须属于同一账号，目录必须从服务器记录的该机器的已报告目录中选择。离线机器已有的记录可用。目录选择保存当时的路径，实际 Git 根身份由后续 Bridge 验证。
- 创建需求时同时保存版本 `1`。`title` 是稳定名称，`specification` 是版本正文。修订包含 `baseVersion`、`specification`、`reason` 和明确的 `affectedTaskIds`。同一基线的竞争请求只能接受一个修订。`[]` 表示保留所有任务的原版本。
- 新任务使用创建时的当前需求版本，也可省略需求 ID 创建独立维护任务。重开只更新命中的任务绑定。只有完成有来源的交付与验收才可标记为 `accepted`。此切片提供读取 `ready` 和 `needs_review` 状态的接口，后续接入交付门禁。
- 归档保留项目和历史，禁止新增需求、修订或任务。用户通过明确归档接口执行此操作。其它账号的项目及 ID 引用返回 `404`。

## HTTP 接口

| 操作 | 接口 | 请求主要字段 |
| --- | --- | --- |
| 列出项目 | `GET /api/projects` | `beforeId` 可选游标 |
| 创建项目 | `POST /api/projects` | `name`, `description`, `agentId`, `cwd` |
| 读取项目和项目内的需求、任务 | `GET /api/projects/{projectID}` | `requirementBeforeId`, `taskBeforeId` 可选游标 |
| 归档项目 | `POST /api/projects/{projectID}/archive` | 无请求参数 |
| 新建需求 | `POST /api/projects/{projectID}/requirements` | `title`, `specification` |
| 读取需求及版本历史 | `GET /api/projects/{projectID}/requirements/{requirementID}` | `beforeVersion` 可选游标 |
| 办理修订 | `POST /api/projects/{projectID}/requirements/{requirementID}/revisions` | `baseVersion`, `specification`, `reason`, `affectedTaskIds` |
| 新建任务 | `POST /api/projects/{projectID}/tasks` | `title`, `goal`, `requirementId`（可选） |
| 读取项目任务和绑定运行 | `GET /api/projects/{projectID}/tasks/{taskID}` | 无请求参数 |
| 启动或续接项目任务 | `POST /api/projects/{projectID}/tasks/{taskID}/runs` | `requirementVersion`, `prompt`, `template`, `maxTurns`, 可选 `restartNativeTasks`、`requestId` |
| 读取交付历史 | `GET /api/projects/{projectID}/tasks/{taskID}/deliveries` | `beforeId` 可选游标 |
| 提交已核查的交付 | `POST /api/projects/{projectID}/tasks/{taskID}/deliveries` | `head`, `requirementVersion` |
| 所有者验收指定交付 | `POST /api/projects/{projectID}/tasks/{taskID}/deliveries/{deliveryID}/accept` | 无请求参数 |

接受新指令需要 Bridge 上报 `projectTasks >= 2`。各条指令都保存对应版本的
[输入快照](project-knowledge.md)。已经接受并冻结的低版本任务仍可读取并按原载荷派发。
需要重建丢失的原生会话时，显式传入要恢复的任务节点，见 [ADR 042](../adr/042-native-lane-recovery-and-audit-input.md)。

桌面任务详情读取 `deliveryCandidate`。有可提交证据时返回 `gitHead`、`promptSeq`、
`requirementVersion`、`evidenceSeq`。其他情况返回 `null`。候选视图与提交门禁复用同一
审查校验。交付拒收和单 CLI 机器的工作器组合由后续切片处理。

## 从任务启动或继续

开始时冻结项目目录、任务与需求版本。首个运行和任务的关联在一个事务创建。后续执行使用原 `runId`，并把每次用户指令的事件序号和需求版本一并保存。需求在执行中修订时，已开始指令仍归旧版本。下一次任务级续接必须明确采用的新版本，普通编排续接遇到已改变的版本返回冲突。首个入口采用有界编排，任务在运行结束后仍需独立交付验收。

带 `requestId` 的提交返回 `receipt`，其中包含 `runId` 和 `promptSeq`。同一请求重试返回原回执和当前运行状态。复用同一键提交不同内容会返回 `PROJECT_TASK_REQUEST_CONFLICT`。浏览器用原版本和原参数核对超时请求。见 [ADR 043](../adr/043-project-task-submission-receipts.md)。

## 提交与验收

完成结构化独立审查的项目运行可以提交交付。Bridge 对照项目 Git 根，在审查前后采集相同的干净 `HEAD` 与源码摘要，并保留审查进程报告成功的真实命令。提交的 `head` 与需求版本必须匹配最新指令和 Bridge 证据。Hub 将证据、命令事件和显式选择的版本冻结到交付记录。只有所有者的验收操作可改变任务状态。

自动证据采集读取 HEAD 树、Git 索引和未追踪路径，然后在 Bridge 内比较文件字节和执行位。它不会调用仓库配置的内容转换程序。首版支持符合现有源码预算的普通 Git 文件。子模块、非常规文件和检出内容与 Git blob 不同的仓库不会生成自动交付证据。

后续指令、需求修订或同次运行的再次执行会改变验收资格。旧交付记录仍可读取，不能用来验收当前任务。验收针对指定 Git 提交，Hub 通过已持久化的实际审查记录判定。Git 推送、合并和工作目录清理属于独立操作。

## 数据和实现

1. SQLite 添加项目、需求、需求版本和项目任务。用事务写入修订与受影响任务；每个写操作需核验账号和未归档项目。
2. 用现有会话认证注册 HTTP 接口。Hub 只存目录引用，使用当前拥有机器的服务器记录匹配可选路径。
3. 记录要求的版本并复用现有编排运行、审批和源码证据。绑定执行与交付验收需要独立的事实记录，归档保留原引用。
4. agy Swarm 根据实际 HTTP 契约接入工作台。组件引用相同项目和需求 ID，在每条任务上显示其版本。

## 退出门槛

- 以认证 HTTP 创建项目、版本和两条任务，修订一个事项时只重开关联任务，读取原版本的正文与历史关联。
- 过期基线、并发修订、错误任务、越权机器、目录伪造和归档后写入均有判定，失败整笔回滚。
- 使用既有 SQLite 记录反复迁移。已有单聊、编排和机器 API 通过回归。
- 后续交付集成使用真实仓库和实际测试事件，证明过期证据和失败命令无法通过验收。
- 浏览器提交超时后以同一请求 ID 恢复回执。任务完成时只有当前审查证据可成为交付候选，需求修订会清除候选。

## 审阅问答

**一个任务是否等同于一个编排节点？** 项目任务保留业务身份。运行和持久任务图以后通过它关联，编排节点仍用于一次运行内的分工。

**如何确定影响范围？** 发出修订的所有者提交明确任务集合，逐项通过关系和版本检查。事务保存修订和重开结果。

**Hub 会在机器上枚举文件吗？** 接口只允许重用已报告路径。需要验证仓库或目录时使用授权 Bridge 后续协议。

**浏览器刷新后会重派任务吗？** 读取任务和回执是查询。带原请求 ID 的重试返回已接受的指令，独立的新指令使用新请求 ID。
