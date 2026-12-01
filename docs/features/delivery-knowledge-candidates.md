# 交付知识候选

## 目标

用户可从已验收的交付起草一条供后续任务使用的项目知识。草稿和最终决定可追溯到交付、Git SHA、执行及验收来源。批准后的正文随下一条项目任务指令进入上下文。

## 范围

项目工作台列出该项目的候选及决定，支持编辑知识正文、批准和拒绝。随交付验收产生的候选只采用持久化的验证事实。模板正文使用 Git SHA 和指令、核验序号。项目列表可回查历史及旧需求下的候选。定时 Dreaming、Skill 改写和全局待办接入另行交付。

## 接口与数据

| 操作 | 接口 | 主要字段 |
| --- | --- | --- |
| 列出候选 | `GET /api/projects/{projectID}/knowledge-candidates` | `beforeId`，返回 `candidates` 和 `nextBeforeId` |
| 批准候选 | `POST /api/projects/{projectID}/knowledge-candidates/{deliveryID}/approve` | `title`、`body`，返回 `{ candidate }`，其中 `candidate.entryId` 标识知识条目 |
| 拒绝候选 | `POST /api/projects/{projectID}/knowledge-candidates/{deliveryID}/reject` | 空 JSON 对象，返回 `{ candidate }`。旧需求的待处理候选可以拒绝 |

候选含交付、任务、原运行 ID、指令序号、需求版本、Git SHA、核验证据序号，以及 `pending`、`approved` 或 `rejected` 状态。`internal/store/project_knowledge_candidates.go:ListProjectKnowledgeCandidates` 按验收时间和交付标识倒序读取，`beforeId` 绑定同一项目内的已验收交付。归档项目继续提供只读历史。批准过期候选返回 `KNOWLEDGE_CANDIDATE_STALE`，复用已处理候选提交不同决定或不同批准文本返回 `KNOWLEDGE_CANDIDATE_DECIDED`。这两种 `409` 均附带当前 `candidate`，供桌面原地更新任何已加载页的候选。完全相同的重试返回原决定和原条目。持久化规则见 [ADR 045](../adr/045-delivery-knowledge-candidates.md)。

批准的标题或正文无效时返回 `400 BAD_KNOWLEDGE`，无效 JSON 请求返回 `400 BAD_REQUEST`。写入归档项目返回 `409 PROJECT_ARCHIVED`，请求其他账号或项目的候选返回 `404 NOT_FOUND`。入口见 `internal/hub/project_knowledge_candidates.go:handleApproveProjectKnowledgeCandidate` 和 `internal/hub/project_knowledge_candidates.go:handleRejectProjectKnowledgeCandidate`。

桌面只在响应验证通过后显示决定。遇到无法核对的成功响应（含空列表附带非空 `nextBeforeId` 的异常分页）时保留原请求或保持当前列表，用户可核对或重试；登出或切换账号会推进清理代际，显式忽略会移除该条待重试记录，迟到的不确定提交结果不会向 `sessionStorage` 回写已清理的草稿。冲突返回已决定的候选时立即关闭修改入口，返回过期候选时保留同一候选的未保存草稿供查看。后台首屏刷新合并到已加载列表，旧页的草稿与分页位置可以继续使用；当新增候选跨过整页或手动刷新时，旧游标的加载更多请求会被忽略，保留的编辑草稿、待重试或提交中条目按倒序暂存并在后续翻页到达时无重复归位。

## 实施步骤

1. 复用项目和交付所有权检查，列出可核对来源。在 SQLite 中原子写入知识版本和决定，支持旧验收记录。
2. 用认证 HTTP 提供分页、批准和拒绝，在项目工作台接入操作和交付来源链接。

## 退出门槛

- 覆盖重复、并发、事务写失败、归档、过期和跨账号拒绝。
- 在隔离 Hub 与嵌入生产包上验收一轮交付至下一轮任务。批准正文进入任务快照，撤回后新快照移除正文，原运行及历史快照可回读。

## 审阅问答

**验收交付是否同时批准知识？** 验收只提供事实来源。所有者另行编辑并批准知识正文。

**已批准条目如何撤回？** 按项目知识的版本规则保存并批准停用版本。原验收回执和历史任务快照继续可读。
