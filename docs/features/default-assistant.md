# 默认 Assistant 与项目协调

## 目标

用户在工作台拥有可恢复的默认 Assistant 对话，并从该对话读取授权项目。后续执行回到任务本身已有运行与需求版本。参见 [ADR 039](../adr/039-default-assistant-and-routing.md)。

## 接口与边界

- `GET /api/assistant` 读取已保存的会话绑定。查不到时 `assistant` 为 `null`。
  桌面只在成功读取明确的 `null` 后显示绑定表单。首次读取失败时可重试，刷新失败时保留已确认的会话。
- `POST /api/assistant` 接受 `agentId` 和可选 `runtime`。首次把账号与正常会话一起创建。重复同一选择返回原 `sid`，换目标返回冲突并保留原标识。
- MCP `proofbridge_list_projects` 和 `proofbridge_get_project` 复用已存在的账号授权与项目读视图。项目协调先读取这些实际对象和当前需求版本。
- 结构化路由建议与项目执行保留用户请求标识、原任务 ID、预期需求版本和实际 `runId`。后台协调按后续阶段提供。
- `GET /api/assistant/routes` 查看自己的建议。`POST /api/assistant/routes` 或 MCP `proofbridge_propose_project_route` 保存 `requestId`、`projectId`、`taskId`、`requirementVersion`、`prompt`。同一个请求重复提交返回原建议。
- `POST /api/assistant/routes/{routeID}/accept` 采用建议并调用正常的项目任务入口。用户指令、项目快照、可派发任务图和建议回执在同一事务提交，并记录原 `runId`。`POST /api/assistant/routes/{routeID}/reject` 关闭待处理建议。需求已修订时，采用操作返回项目版本冲突。

更换默认 Assistant 所在机器的桌面流程列入后续切片。显式更换会保留原有对话供查阅。

## 实现步骤与验收

1. 以事务创建默认绑定，检测竞争、换机器、降级和用户删除原会话后的状态。
2. 测 MCP 项目与 Web 同一所有者范围和相同项目 ID。
3. 由 agy Swarm 在工作台复用普通聊天，打开同一个会话并支持切回原工作视图。
4. 验证同一会话对两个授权项目提出建议，采纳和拒绝均可核对。重复采纳只返回原回执。
   [隔离环境验收](../reviews/proofbuddy-expansion-baseline.md)

## 审阅问答

**普通聊天是否会创建项目任务？** 项目操作使用可审阅的项目、任务和版本。普通聊天仍可在 Assistant 内讨论资料与需求。
