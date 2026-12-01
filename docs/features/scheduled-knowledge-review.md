# 项目知识定时复核

## 目标与范围

项目所有者可在设置中明确启用定时复核。从曾批准的知识及其需求来源识别过期引用，
把可核对的记录放入 Inbox。审批界面提供原批准知识正文、来源需求修订和目标需求修订。
用户可提交自己确认的正文，或拒绝提案。

这一阶段仅比较项目库中已存的版本。模型改写、读取外部资料、Git Home 同步与
Skill 优化由[完整 Dreaming 边界](proofbuddy-multi-agent-workspace.md#51-远期条件性依赖的前端架构边界)
约束。手机专项延期。架构决策见 [ADR 047](../adr/047-scheduled-knowledge-review.md)。

## 复核计划

- Hub 通过 `scheduled-knowledge-review` rollout 允许对应账号访问，默认关闭。
  计划设置按项目归属检查。保存使用当前设置修订，首次启用从保存时间开始计时。
- 间隔使用 UTC 秒，限一天至三十天。只读扫描按项目、知识条目顺序分批执行。
  每批最多读取 32 条知识版本引用。循环每次最多处理 8 个项目各一批，
  以可继续的顺序跨项目轮转。项目和账号暂停均阻止下一批。
- 扫描回执记录计划修订、到期槽、进度和实际新增数量。重启后继续未完成批次，
  错过的时点合并记录。编辑间隔或禁用计划时结束已开始的扫描，
  已产生提案仍可审阅。归档项目可读历史。

## 来源与决定

- 提案记录项目、知识条目、已批准版本、原需求修订、扫描时的需求修订和首次发现的
  回执。只提出有同项目需求来源、未停用且没有未批准草案的已批准条目。
- 提案只占用自己的记录。批准时重新核对批准版本、草案与当前需求修订，接受用户
  显式提交的标题和正文。创建并批准同一知识条目的下一版，来源引用指向提案目标修订。
  批准和决定在同一事务提交。相同决定重放返回原记录，不同正文或相反决定发生冲突。
- 来源再次变化、有新草案或已批准版本改变时，旧提案保留在历史，待办隐藏已过时基线。
  对旧提案的批准返回冲突。新资料仅影响之后的检索与任务快照。

## HTTP 契约

`/api/me` 的 `features` 包含 `scheduled-knowledge-review` 时显示入口。以下接口
沿用项目 ID 和现有身份验证。能力关闭或项目不属于当前账号时返回 `404 NOT_FOUND`。
列表以现有项目页大小和不透明 `beforeId` 分页。

| 调用 | 输入和结果 |
| --- | --- |
| `GET /api/projects/{projectID}/knowledge-review/policy` | `{ policy }`。初始为禁用，修订为 1，间隔为 604800 秒 |
| `PUT /api/projects/{projectID}/knowledge-review/policy` | `{ enabled, intervalSeconds, expectedRevision }`。返回 `{ policy }`；保存冲突返回 `409 KNOWLEDGE_REVIEW_POLICY_CHANGED` |
| `GET /api/projects/{projectID}/knowledge-review/sweeps` | `{ sweeps, nextBeforeId }`，按最新回执排列 |
| `GET /api/projects/{projectID}/knowledge-review/proposals` | `{ proposals, nextBeforeId }`，包括历史决定 |
| `GET /api/projects/{projectID}/knowledge-review/proposals/{proposalID}` | `{ proposal, knowledge, sourceSpecification, targetSpecification }`，显示不可变的审阅来源 |
| `POST /api/projects/{projectID}/knowledge-review/proposals/{proposalID}/approve` | `{ title, body }`，返回 `{ proposal }`。并发变更返回 `409 KNOWLEDGE_REVIEW_STALE` |
| `POST /api/projects/{projectID}/knowledge-review/proposals/{proposalID}/reject` | `{}`，返回 `{ proposal }`。相反决定或批准内容不一致返回 `409 KNOWLEDGE_REVIEW_DECIDED` |

计划字段为 `enabled`、`revision`、`intervalSeconds`、`nextAt`。停止时 `nextAt`
为 0，扫描中保留原计划的下一时间槽。回执字段为 `id`、`policyRevision`、
`scheduledAt`、`startedAt`、`finishedAt`、`scanned`、`created`、`state`。
回执状态为 `scanning`、`completed` 或 `canceled`。

提案包含 `id`、`projectId`、`projectName`、`entryId`、`entryTitle`、`baseVersion`、`requirementId`、
`sourceVersion`、`targetVersion`、`sweepId`、`createdAt`、`current`、`state`、
`decidedAt` 和 `appliedVersion`。状态为 `pending`、`approved` 或 `rejected`。
决策前的 `decidedAt` 和未应用的 `appliedVersion` 为 0。
`GET /api/inbox` 增加 `knowledgeReviews`、`hasMoreKnowledgeReviews` 和
`knowledgeReviewsUnavailable`，显示仍可决定的待核对记录。

## 实施与退出验收

1. 在 Store 内验证归属、CAS、事务原子性、扫描轮转、重启、暂停和错过时点合并。
2. 验证 Hub 能力开关和 HTTP 隔离。桌面 Settings → Automation 管理计划，
   Inbox 展示待确认提案和决定入口。旧 Hub 隐藏相应能力。
3. 用隔离 Hub、SQLite 和重新构建的嵌入资源验收从过期引用、提案、审核到新批准版本
   的链路。核对旧任务快照和已验收交付仍保留原事实，并验证 Web 与 MCP 检索。
4. 停用 rollout 暂停扫描及新入口，保留计划和决定。旧二进制能继续读取原知识版本。
   撤回批准遵循现有知识审批。

## 审阅问答

**任务派发暂停时能处理已有提案吗？** 可以。暂停停止计划扫描，所有者仍可明确
审阅和决定已有提案；项目归档后只保留历史读取。

**知识版本变更时怎样追查原来的结论？** 提案和决定保留来源编号，已发送的任务
快照继续按原指令读取。
