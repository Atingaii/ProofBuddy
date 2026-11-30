# 交付知识候选

## 目标

用户可从已验收的交付起草一条供后续任务使用的项目知识。草稿和最终决定可追溯到交付、Git SHA、执行及验收来源。批准后的正文随下一条项目任务指令进入上下文。

## 首个切片

项目工作台列出该项目的候选及决定，支持编辑知识正文、批准和拒绝。随交付验收产生的候选只采用持久化的验证事实。模板正文使用 Git SHA 和指令、核验序号。项目列表可回查历史及旧需求下的候选。定时 Dreaming、Skill 改写和全局待办接入另行交付。

## 接口与数据

| 操作 | 接口 | 主要字段 |
| --- | --- | --- |
| 列出候选 | `GET /api/projects/{projectID}/knowledge-candidates` | `beforeId`，返回 `candidates` 和 `nextBeforeId` |
| 批准候选 | `POST /api/projects/{projectID}/knowledge-candidates/{deliveryID}/approve` | `title`、`body`，返回原候选及 `entryId` |
| 拒绝候选 | `POST /api/projects/{projectID}/knowledge-candidates/{deliveryID}/reject` | 空 JSON 对象，返回原候选 |

候选含交付、任务、原运行 ID、指令序号、需求版本、Git SHA、核验证据序号，以及 `pending`、`approved` 或 `rejected` 状态。归档项目继续提供只读历史。批准过期候选返回 `KNOWLEDGE_CANDIDATE_STALE`，复用已处理候选提交不同决定或不同批准文本返回 `KNOWLEDGE_CANDIDATE_DECIDED`。这两种 `409` 均附带当前 `candidate`，供桌面原地更新任何已加载页的候选。完全相同的重试返回原决定和原条目。持久化规则见 [ADR 045](../adr/045-delivery-knowledge-candidates.md)。

## 实施与验收

1. 复用项目和交付所有权检查，列出可核对来源。在 SQLite 中原子写入知识版本和决定，支持旧验收记录。
2. 用认证 HTTP 提供分页、批准和拒绝。通过原生 Swarm 在项目工作台接入操作，以及从候选回查交付。
3. 验证重复、并发、事务写失败、归档、过期和跨账号拒绝。对照搜索和任务快照确认只有已批准正文生效，撤回后停止带入新快照。
4. 在隔离 Hub 和嵌入生产包验证一轮交付到下一轮任务，确认原运行及已有快照都可回读。

## 审阅问答

**验收交付是否同时批准知识？** 验收只提供事实来源。所有者另行编辑并批准知识正文。

**已批准条目如何撤回？** 按项目知识的版本规则保存并批准停用版本。原验收回执和历史任务快照继续可读。
