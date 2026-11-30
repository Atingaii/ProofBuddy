# 项目知识与任务上下文

## 目标

用户可维护有版本、可引用的项目知识，查看任务发给执行侧的具体资料。在原生会话续接时，只复用已有过成功派发的内容。设计见 [ADR 040](../adr/040-project-knowledge-and-context.md)。

## 范围与数据

- `GET /api/projects/{projectID}/knowledge` 列出知识。可用 `q` 检索当前已批准的标题和正文，使用 `beforeId` 翻页。无搜索条件的列表同时包含草案。
- MCP `proofbridge_search_project_knowledge` 复用同一检索。需提供 `projectId` 和 `query`。分页沿用 `beforeId`。
- `POST /api/projects/{projectID}/knowledge` 创建草案。`POST /api/projects/{projectID}/knowledge/{entryID}/versions` 以 `expectedVersion` 保存修订，可提交停用版本。`GET` 同一路径返回不可变历史，按 `beforeVersion` 翻页。
- `POST /api/projects/{projectID}/knowledge/{entryID}/approve` 审批 `version`，仅允许批准当前最新草案。现有批准版本持续有效直至新版本或停用正式批准。
- `GET /api/projects/{projectID}/tasks/{taskID}/context` 查看当前任务最近指令的快照，也可用 `promptSeq` 查历史。快照随指令入库并保留实际内容、哈希及范围。
- 新任务指令读取最多八条最新已批准项目知识。各条最多携带 1024 字节的 UTF-8 正文，尾部截断显式标注，额外项数随快照记载。审批良好的需求仍保留其既有的完整正文限额。项目归档后可读历史。
- 知识库存放人工确认的工程说明与有权限的资料引用。会话、工具调用和审批的权限继续由执行策略决定。文件上传、私有 Git 镜像、后台 Dreaming 调度及跨项目检索由后续切片处理。

## 实现与验收

1. 锁定知识草案版本、项目归属与可引用需求版本，以附加版本方式更新。
2. 接收项目指令时生成可回读的快照。按真实同槽位成功记录判断续接的新增、变更与停用内容。
3. 验证草案、搜索、并发版本冲突、批准、停用、归档、跨账号与跨项目引用拒绝。
4. 验证同一运行后续指令和多槽位的持久图接收准确版本；测试历史冻结、空库迁移和 UTF-8 字节预算。

## 审阅问答

**旧资料换版后从哪里追踪？** 版本历史保存全部修订。任务快照以原指令序号读取，包含当时发送给执行侧的内容与哈希。

**作者可以直接让后台任务采用草案吗？** 已批准版本才进入任务上下文，停用同样经过审批。正常的 Agent 工具审查仍生效。
