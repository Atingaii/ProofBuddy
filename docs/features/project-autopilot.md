# 项目自动化

## 目标

用户为已有项目任务安排重复工作，在工作台查看每次请求的时间、实际派发和阻塞原因。重启后从已记录的计划继续，保留已绑定的编排运行和各原生会话。

## 首个切片的边界

计划显式授权一个任务、当前需求版本和有界指令。界面支持启用、暂停、手动运行和查看每次结果。工作区内发生的审批、交付和停止仍使用任务原有路径。后台知识候选、团队、外部消息和复杂日历政策分别在后续切片实施。

## 接口与数据

| 操作 | 接口 | 主要字段 |
| --- | --- | --- |
| 查看项目计划 | `GET /api/projects/{projectID}/schedules` | `beforeId` |
| 创建计划 | `POST /api/projects/{projectID}/schedules` | `requestId`, `taskId`, `requirementVersion`, `prompt`, `maxTurns`, `intervalSeconds`, `enabled` |
| 更改计划 | `PATCH /api/projects/{projectID}/schedules/{scheduleID}` | `expectedRevision`, `requirementVersion`, `prompt`, `maxTurns`, `intervalSeconds`, `enabled` |
| 查看批次 | `GET /api/projects/{projectID}/schedules/{scheduleID}/occurrences` | `beforeId` |
| 请求立即运行 | `POST /api/projects/{projectID}/schedules/{scheduleID}/run-now` | `requestId`, `expectedRevision` |
| 取消待执行批次 | `POST /api/projects/{projectID}/schedules/{scheduleID}/occurrences/{occurrenceID}/cancel` | 以批次 ID 标识 |

计划编辑使用修订号避免覆盖另一处更改。按间隔到期只合并遗漏时间，批次保存登记时授权的修订。工作台显示待执行、退避、已接受、阻塞或已取消状态。已接受表示 Hub 接受了指令，实际运行和验收在同一运行和项目任务下读。详细持久化与恢复契约见 [ADR 044](../adr/044-project-automation-occurrences.md)。

创建计划和立即运行使用各自的 `requestId`。重试完全相同的请求返回原计划或批次。改动创建参数后复用原键返回 `PROJECT_SCHEDULE_REQUEST_CONFLICT`。新建计划首个响应为 `201`，重放为 `200`。暂停后的计划在显式启用前无法申请立即运行。

调度循环逐秒核对到期和待恢复批次。原运行仍在执行时，批次退避后再核对；临时派发错误使用有界重试。需求版本变化或可执行能力丢失会保存阻塞原因并暂停计划。已有动态运行缺少有界执行保证，创建或启用对应计划时返回 `PROJECT_SCHEDULE_UNBOUNDED_RUN`。

桌面在项目任务和需求视图中显示计划。已接受批次链接到原运行，并在链接旁显示对应的指令序号。归档项目保留计划和批次历史供查看。连接旧版 Hub 时，如果计划接口缺失，项目工作台仍可打开并提示当前服务不支持计划。

## 实施步骤

1. 在 `internal/store/` 添加计划、批次、授权关联和到期事务，验证补偿与竞争行为。
2. 在 `internal/hub/` 接入调度与 HTTP。正常项目任务入口负责目录、版本和执行验证，复用已接受指令回执。
3. 由 agy 原生 Swarm 实现桌面操作、批次历史和原运行链接。验证旧 Hub 缺少计划接口的显示。
4. 复跑异常关闭、机器离线、版本更新、暂停和用户隔离，在隔离 Hub 上验收实际部署包。

## 退出门槛

- 首次启用后才定时执行。暂停或取消待执行批次生效，已接受批次仍可查。
- 重启跨过多个周期后只补最近一次。中断在接受指令和更新批次之间时只恢复回执。
- 需求更新后能核对阻塞原因。用户明确更新计划授权后续接同一运行。
- 真实 Hub、SQLite 和可控 Bridge 证明定时入口派发了有界任务。独立原生客户端探针验证原生线程没有更换。

## 审阅问答

**计划会自动采用新的需求吗？** 用户批准的版本保留在计划里，变更后由用户复核并更新计划。

**停止计划如何影响正在运行的任务？** 暂停计划停止接受新的调度指令。运行页继续提供已有的停止操作。
