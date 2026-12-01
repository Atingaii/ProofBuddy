# 跨机器交付预检

## 目标

在桌面项目工作区选中一份已验收交付和另一台机器上的目标项目，检查两端本地
是否有同一仓库的该提交及其 tree。缺失对象、离线、旧端点和仓库不一致各自可辨认。

## 非目标

预检不会 fetch、checkout、传输源文件、创建运行、恢复模型会话或调度跨机进程。
它不验证某个远程分支是否包含提交，也不评估目标工作区是否适合执行或修改。
企业微信、CI 与终端集成沿用各自的授权边界。

## API 和数据

`POST /api/projects/{projectID}/tasks/{taskID}/deliveries/{deliveryID}/handoff-check`
接收 JSON `{ "targetProjectId": "prj_…" }`。源和目标目录由 Hub 从已存在的项目
取得，提交号来自已验收的交付。外部传入的路径、远程地址或提交号会被拒绝。
只有两个活跃项目及其机器均属于当前账号、目录仍在机器公布列表中且机器不同，
才向 Bridge 请求证据。不存在和越权统一返回 `404 NOT_FOUND`。同机器、归档、
目录撤回或未验收交付沿用项目的 `409` 冲突语义。

成功验证返回 `{ "status": "ready", "commit": "…", "tree": "…", "repository": "github.com/owner/repo" }`。
暂时或条件性不可用时返回 `200`，携带 `status` 和相关 `side`（`source` 或
`target`）。可用状态为 `offline`、`unsupported`、`busy`、`timed_out`、
`workspace_unavailable`、`repository_unavailable` 和 `commit_unavailable`。
`repository_mismatch` 与 `tree_mismatch` 表示双侧证据不一致，不含 `side`。
非 `ready` 结果不返回仓库、目录或对象证据。不新增表或持久化回执。
端点在探测途中换成旧版时返回 `unsupported`。客户端取消 HTTP 请求时 Hub 停止等待结果。

能力 `projectHandoffCheck: 1` 使用 `project_handoff_probe` 与
`project_handoff_probe_result` 帧。Hub 每次给当前连接发送唯一请求号、已绑定的目录
和完整提交号。Bridge 验证目录仍是其公布的规范路径与仓库根，只使用本地配置和
本地对象读操作。commit 与根 tree 的正文各限 32 MiB，流式计算的 Git 对象号必须与
请求或解析所得的对象号一致。部分克隆可能通过 `ready`，因为检查范围止于根 tree；
离线检出还取决于子树和文件对象。仓库身份采用 GitHub 的规范 `owner/repo`（忽略大小写），
支持标准 HTTPS、`ssh://git@github.com/` 和 `git@github.com:` 地址。其他地址及不唯一的
`origin` 返回 `repository_unavailable`。地址中的凭据不进入响应或日志。

## 实施与退出条件

1. 实现账号范围内的交付及项目目录查验、连接绑定和有界的 Git 探测。
2. 用隔离 Hub、SQLite、两台 Bridge 和临时仓库覆盖正常、越权、离线、不支持、
   缺少提交、不匹配和目录撤回。核对没有 Git 写入、网络 fetch 或任务派发。
3. 桌面使用显式的预检控件并根据状态显示结果。旧 Hub 和旧 Bridge 可继续使用原有
   的项目与交付流程。部署网站不会开启旧端点的预检能力。

## Reviewer Q&A

**提交号相同，为何还核验 `origin`？** 同一个 commit 可以在多个仓库中存在。
两端的 `origin` 和本地树共同构成这次检查的依据。

**预检成功是否可以直接派发？** 预检只证明检查当时的本地对象事实。派发需要独立
的权限与执行契约，且必须考虑预检之后目录、对象和连接可能变化。
