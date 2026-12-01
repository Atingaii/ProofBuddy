# 项目派发监督

## 目标

用户可在 Assistant 查看并暂停账号的项目计划派发。暂停跨服务重启保留，正在执行的任务仍可查看。恢复后计划沿用原任务、运行和需求授权。

## 范围与接口

| 操作 | 接口 | 数据 |
| --- | --- | --- |
| 读取项目派发策略 | `GET /api/assistant/dispatch-policy` | 返回 `{ policy: { paused, revision } }` |
| 暂停或恢复项目派发 | `PATCH /api/assistant/dispatch-policy` | 提交 `paused`、`expectedRevision`，返回 `{ policy: { paused, revision } }` |

第一次读取的 `policy` 为 `{paused: false, revision: 1}`。只在状态改变时递增修订号。旧修订更新返回 `409 PROJECT_DISPATCH_POLICY_CHANGED`，同修订写入已有状态返回当前策略。缺少 `paused` 或有效修订返回 `400 BAD_PROJECT_DISPATCH_POLICY`。入口见 `internal/hub/project_dispatch_policy.go:handleSetProjectDispatchPolicy`，存储见 `internal/store/project_dispatch_policy.go:SetProjectDispatchPolicy`。

暂停期间，新计划批次停止产生，已有未接受的批次保持排队。新 `run-now` 请求返回 `PROJECT_DISPATCH_PAUSED`。相同的既有 `run-now` 请求继续返回原批次。已有指令回执继续核对，已接受工作在原运行中处理。恢复后，已有批次保留原标识，遗漏周期按项目计划规则合并。详情见 [ADR 046](../adr/046-workspace-project-dispatch-policy.md)。

首个切片只管项目计划。普通对话、手动任务提交、Assistant 建议和活跃运行继续使用现有入口。将已存在的阻塞原因聚合到待办、配置其他自主等级和模型预算属于后续监督工作。

## 实施步骤

1. 以账号持久化策略，用修订号保护同时打开的页面。
2. 把策略接入到期、手动批次登记和派发选择。暂停时核对已经接受的指令回执。
3. 在 Assistant 接入状态和操作，并在项目计划处提示暂停范围。

## 退出门槛

验证并发暂停、账号隔离、进程重启、请求重放、恢复时合并遗漏周期，以及原运行与原生槽位续接。

后端验收已在隔离的 ARM64 Hub、SQLite 和受控 Bridge 上执行。暂停跨进程重启保留，暂停期间到期扫描不推进计划，恢复后一次合并派发的批次和任务回执一致。Go 集成测试另覆盖已接受回执恢复、同请求重放和丢失回执时禁止重新派发。编译后的 Hub 使用嵌入静态包验收了 Assistant 暂停、计划页 `409` 提示、另一账号维持原策略，以及恢复后在同一任务运行追加指令。

## 回退至旧版 Hub

引入工作区策略之前的 Hub 按每个计划的 `enabled` 字段派发。保留升级后的 SQLite 回退时，先在支持工作区策略的 Hub 中逐个停用暂停账号的已启用计划，记录计划 ID，并确认停用结果。随后启动旧版本。再次升级后，根据当前需求和所有者意图恢复此前停用的计划和工作区策略。

隔离验证从 `ffeeb0d` 编译旧 Hub 并创建计划，使用旧 schema 的已验收交付样本升级。新版从原交付 ID 生成一个知识候选。直接回退时旧 Hub 按仍启用的计划登记了到期批次。按上述步骤停用计划后再次回退，未产生新批次或派发。再次升级仍可读取原知识批准回执及工作区暂停状态。

## 审阅问答

**如何停止已经接受的任务？** 运行页继续提供原生停止入口。派发策略控制后续计划批次。

**暂停期间又改了任务需求怎么办？** 恢复派发时仍会核对计划中的授权版本。过期批次保持原运行记录，并按计划的版本冲突规则阻塞。
