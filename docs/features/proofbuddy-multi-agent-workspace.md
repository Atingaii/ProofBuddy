# ProofBuddy 多平台、多 Agent 工作台前端体验重构方案

> **状态**：设计规划稿（Planning Baseline v1.0 · 2026-11-30）— 仅定义前端信息架构、交互体验、逐轮用量可视化口径、拟议契约与验收门禁；尚未进入代码实现，不构成已发布承诺。
>
> **基线与并行协作边界**：本文档由前端体验设计分支产出，对应总计划 [proofbuddy-multi-agent-roadmap.md](proofbuddy-multi-agent-roadmap.md) 的 `PB-09` 及相关交互切片，供负责后端、总计划与集成的并行分支对照核对。现状审计基线锚定 Git `HEAD (9e53806)`，并同步对齐并行工作区中已落地的 `PB-00 / PB-01 / PB-02` 首批变更（[ADR-034](../adr/034-machine-runtime-and-task-boundaries.md)、[native-runtime-discovery.md](native-runtime-discovery.md)）。所有新增/扩展 API、事件信封与状态字段均明确标注 `(拟议，待后端结构核对)`。
>
> **视觉与品牌原则**：复用 T3 Code、Multica、Orca、Eta、Runner、Paseo、Herdr、CodeG、SourceWeft 一手文档中的交互与信息架构原理；视觉层面严格保持 ProofBuddy 原创的高对比极简编辑风（`frontend/src/styles/theme.css` 的浅/深中性色阶、`Inter` + `JetBrains Mono`、`tabular-nums`、Tailwind/Radix 与中英双语体系），不照搬第三方皮肤、品牌或非授权源码。

---

## 1. 目标与边界

### 1.1 目标（Goals）

1. **统一割裂的双工作台壳层**：将当前相互独立卸载/重连的 1:1 对话页（`frontend/src/app/pages/Workspace.tsx:Workspace`，路由 `/`）与多 Agent 编排页（`frontend/src/app/pages/OrchestrationWorkspace.tsx:OrchestrationWorkspace`，路由 `/orchestrate`）收敛进统一应用壳，同时 100% 保留既有 URL、历史会话/运行与连续性契约。
2. **建立清晰的 7 层用户心智模型**：彻底消除当前界面将远端机器直接称为“Agent”的歧义，清晰区分 **机器（Machine）**、**运行时与提供方（Runtime & Provider）**、**项目目录（Workspace/Project）**、**对话线程（Thread）**、**运行（Run）**、**任务（Task）** 与 **工作器槽位（Agent Slot）**，并严格对齐 [GLOSSARY.md](../../GLOSSARY.md)。
3. **两命令连接机器与诚实自动发现**：提供“安装/安全更新 + 授权绑定”两条命令即可完成机器接入与实时上线反馈；基于 `PB-01` 首批解除 `link.go:resolveLinkCLIs` 双 CLI 硬门槛及 `PB-02` `runtimeDiscovery` v1 被动发现，进一步完善机器级注册与预装原生 CLI / ACP 适配器的完整能力探测，并将“已检测 / 版本兼容 / 认证状态 / 沙箱支持 / 可调度”与细粒度能力矩阵严格拆开。
4. **桌面、手机浏览器与 Android 单 WebView 体验一致**：支持桌面三栏自适应（含 `1024–1279px` 自动防挤压）与手机端全高抽屉 + 底部轻导航，修复当前 `390×400`（软键盘弹起）与 `844×390`（横屏）下 `TakeoverHint` 和自动展开提问面板压垮主阅读区的问题，全场景硬保障 `≥ 120 CSS px` 主时间线可视高度与 `≥ 48px` 触控热区，兼容 `android/` 单系统 WebView 宿主。
5. **跨运行统一干预（Action Inbox）与双轨安全隔离**：汇聚所有活跃机器、1:1 对话与多 Agent 协作中的权限审批、原生结构化提问（v3）、断线/丢失恢复提示与形式化证明审计失败；审批与结构化提问保持协议与视觉双轨分离；补齐审批卡片的回执锁定与防过期/防重放保护。
6. **逐轮真实 Token 消耗与独立上下文窗口可视化**：将 1:1 对话与多 Agent 协作统一纳入逐轮（Per-Turn）与协作轮（Per-Round）分析，彻底清除现有代码把未知/缺失用量强转 `0` 或显示 `$0.00*` 的缺陷，物理分离 **消耗（流量/计费）** 与 **上下文占用（单次调用水位）**。
7. **MCP / Skill 随进度诚实跟进与渐进演进**：将个人 MCP（20 个 `proofbridge_*` 工具）、GitHub 固定版本 Skill 分发、邮件完成通知及历史配置快照从拥挤的 `SettingsModal` 升级为清晰的设置页与 Run Inspector 面板；按 `S0 → S4` 垂直切片演进，任何未有真实后端能力的模块不上线假界面。

### 1.2 显式非目标与硬约束（Explicit Non-Goals & Technical Guardrails）

- **单模块与存储基线不变**：继续建立在既有单 Go 二进制 Hub + 单连接 SQLite（`internal/store/store.go:45`）+ 反向 WebSocket Bridge（`docs/adr/001-lightweight-reverse-bridge.md`）基线上；不在本设计阶段引入微服务、Redis、独立消息队列或外部中继/端口转发/SSH 隧道。
- **旧 API 与历史数据在迁移期持续可用**：完整保留 `/api/agents*`、`/api/sessions*`、`/ws/chat`、`/api/orchestrations*`、`/ws/orchestrations`、`/api/cli-config/*`、`/api/automation/*`、`/mcp`、`/install.sh` 及全部既有历史会话与编排运行记录，不要求一次性数据迁移或推倒重来。
- **对话与编排连续性守卫（R8）**：禁止任何续发消息路径静默新建 `sid`、静默新建 `runID` 或调用 `--last`。Chat 续发必须复用 `sessions.id` 与 `remote_thread_id`；Orchestration 追问必须调用 `POST /api/orchestrations/{runID}/prompts`；原生会话缺失或无法恢复时必须显式进入 `recovery_required` 由用户授权处理，绝不静默重开空白上下文。
- **未知用量绝不冒充零**：所有原子 Token 与费用字段区分实测 `0` 与未知 `null`，未知项在图表中使用斜纹占位柱 / `connectNulls={false}` 断线，在表格与卡片中显示 `—` 与下界横幅（`≥`），严禁渲染假 `0` 或 `$0.00*`。
- **不假定上下文占用 = 消耗**：禁止把多步工具调用累加的 Turn 输入 Token 当作上下文窗口占用，也禁止将两者绘制在同一纵轴；缺单调用快照时显式标 `未知`。
- **不自动批准不支持审批的提供方**：当机器处于 `review-required` 策略时，任何 `interactiveApproval !== 'supported'` 的运行时（例如 `codex-exec` 降级模式或未验证权限回调的 ACP 适配器）必须 fail-closed 禁选并提示原因，严禁伪造审批开关或静默放行。
- **不假定任意 ACP 与现有 MCP 兼容**：ProofBuddy 当前 20 工具 MCP 与托管防递归隔离（`internal/bridge/automation_worker_isolation.go:isolateAutomationEntrypoint`）仅在 Codex 与 Claude Code 验证通过；任意第三方 ACP 适配器默认标记 `mcpCompatibility: unsupported | unknown`，不提供伪造的 MCP/Skill 注入。
- **不把假后端变成正式交付**：未完成真实后端落库与契约测试的能力（如上层业务 Requirement/Task 看板、原生历史会话导入、企业企微接入、自主协调与 Dreaming）严格由 Hub `/api/me` 能力声明（`internal/rollout/rollout.go:Evaluator`）门控隐藏，绝不交付 mock 在线、mock 审批、mock 恢复或 mock 看板。
- **本规划阶段变更范围**：仅产出本文档，不修改源码、README 或其他文档，不提交、不推送、不部署；后续实施遵守 `AGENTS.md` R9（网站部署默认仅更新前端与本机 Hub，涉及私网 Bridge 升级的能力明确标注生效边界与旧端优雅降级策略）。

---

## 2. 信息架构方案对比、选择与参考工具原理

### 2.1 现有界面基线诊断

当前 ProofBuddy 前端（`frontend/src/app/App.tsx:App`）存在四类结构性摩擦：

1. **双壳割裂与重复维护**：`/` 渲染 `Workspace.tsx`（1:1 Chat），`/orchestrate*` 渲染 `OrchestrationWorkspace.tsx`（多 Agent 协作）。两页切换会完整卸载组件并断开活跃 WS；各自重复轮询 `/api/agents`（`Workspace.tsx` 与 `OrchestrationWorkspace.tsx`），重复挂载宽度仅 `max-w-md` 的 `SettingsModal`（`frontend/src/app/components/Settings.tsx:SettingsModal`）来挤进机器连接、预设库、MCP、Skill 与邮件设置。
2. **干预分散、无全局待办**：权限审批（`frontend/src/app/components/chat/ApprovalCard.tsx:ApprovalCard`）与原生结构化提问 v3（`frontend/src/app/components/UserInputCard.tsx:UserInputCard`）只停留在当前选中的单一会话/运行内；同时监控多台机器或后台编排时，无法第一时间发现某个后台运行已被审批阻塞。
3. **手机端与窄桌面空间冲突**：`1024–1279px` 桌面同时打开左右栏会挤压中间阅读区（`frontend/src/app/components/OrchestrationSidebarLayout.tsx:useOrchestrationSidebarLayout`）；手机横屏或键盘弹起时，1:1 Chat 顶部固定展开 `TakeoverHint` 会把阅读区压缩至约 `72px`，而 Orchestration 自动展开 `max-h-[46vh]` 提问面板会把 `.phone-transcript` 压至 `0–20px`，破坏 [android-mobile-redesign.md](android-mobile-redesign.md) 约定的 `≥ 120 CSS px` 阅读底线。
4. **真实数据边界约束**：现有 Hub SQLite（`internal/store/store.go`、`internal/store/automation.go`）持久化了 `agents`、`sessions`、`messages`、`runs`、`cli_config_presets`、`orchestration_runs`、`orchestration_events`、`orchestration_messages`、`orchestration_task_graphs/tasks/attempts` 与 `automation_*`，**尚不存在** Kervlo 总计划中的 `projects`、`requirements`、`deliveries`、`squads`、`knowledge` 或 `standing_assistant` 表。

### 2.2 两种候选信息架构对比

| 评估维度 | 方案 A：任务主视图 / 工作台优先（Task / Mission-Control First，参考 Multica / Eta / 附件 Kervlo §0.1） | 方案 B：会话与线程优先工作台（Session / Thread-First Workspace，参考 T3 Code / Paseo / CodeG + ProofBuddy 现网基线） |
| --- | --- | --- |
| **一级导航骨架** | `Chat（常驻助手）` / `Work（需求与任务看板）` / `Projects` / `Inbox` / `Team` / `Machines` / `Autopilot`（7 个并列主入口） | **统一工作台**（左栏：机器/目录 → 统一线程与协作流）+ **全局待办收件箱（Inbox）** + **右侧上下文抽屉（Inspector：配置 / 证明与计划 / 用量 / 文件与证据 / 执行链）** + **机器与运行时（Machines）** + **用量分析（Usage）** |
| **与 ProofBuddy 现网基线贴合度** | **低**。现网无 Requirement / Business Task / Standing Assistant 表；强行以“任务看板”为默认首页会迫使 1:1 长单聊与形式化证明用户先建需求/建任务，或导致大量空壳与假数据页面。 | **极高**。100% 精准映射现有 `agents`、`sessions`、`orchestration_runs`、`orchestration_messages`、`orchestration_task_graphs`、`OrchestrationProofProgress`、MCP/邮件与用量账本，立即消除 `/` 与 `/orchestrate` 双壳割裂。 |
| **长单聊、多 Agent 与形式化证明体验** | 多层下钻（Project → Requirement → Task → Lane → Run）增加高频追问与形式化证明反复迭代的点击阻力。 | 主画布始终留给实时对话流与协作时间线；形式化证明义务清单、分支图与审计命令作为 Inspector 页签按需展开，不干扰普通编码会话。 |
| **手机浏览器 & Android WebView 可用性** | **较弱**。多列看板与三级下钻难以在 `390×844` 与 `390×400` 下保持 1–2 步直达审批与续发指令，且多视图切换易增加单 WebView 内存占用。 | **极佳**。自然映射为“主时间线画布 + 单槽吸顶干预条 + 底部 4 项轻切换（会话 / 待办 / 检查器 / 机器）”，复用 `MobileSurface` 常驻挂载不丢草稿。 |
| **路由兼容与迁移连续性（R8）** | **高风险**。重构路由心智容易打破既有 `/`、`/orchestrate/runs/:runId` 书签及 MCP 生成的结果链接，也易诱发前端用 Mock 撑起看板。 | **零破坏**。完整保留 `/`、`/orchestrate`、`/orchestrate/runs/:runId`、`/orchestrate/stats`、`/orchestrate/usage`、`/admin/*`、`/share/*`、`/help`、`/updates`、`/blog/orchestration-design`（`frontend/src/app/App.tsx:App`），旧 API 与历史数据即插即用。 |
| **面向远期条件演进（企微 / 自主协调 / 业务 Task / PG）** | 终态视图齐全，但当前过渡期成本与误导风险过高。 | **支持平滑 `B → B+` 演进**：左栏 `Machine → 目录` 天然演进为 `Project`；`Inbox` 天然承接未来企微摄入、验收门禁与 Dreaming Diff 提案；待后端具备真实 `requirements/tasks` API 后，在左栏与“线程与运行”平级挂载 `工作 / Work` 视图，点任务即打开同一 Thread/Run 主画布，**无需重写主壳**。 |

### 2.3 选型结论：**采用方案 B（S0–S2）→ B+ 任务感知工作台渐进收敛（S3–S4）**

选择 **方案 B → B+ 渐进收敛** 的核心理由：

1. **贴合核心高频任务**：ProofBuddy 的核心产品定位是“从任意浏览器远程驾驭私网机器上的原生 CLI 进行长单聊、多 Agent 协作与形式化证明”。让“对话流 / 协作时间线 + 审批与续发输入”始终占据主视口，直接缩短阅读与干预路径。
2. **严格遵守零假后端纪律**：S0–S2 全部建立在真实 Go Hub/SQLite + Bridge 能力之上；当父级后端总计划逐步落地真实 `projects / requirements / tasks / inbox / runtime probe` 接口后，前端按能力开关无痛升级至 B+，既不阻塞前期重构，也不与 Kervlo 终态产生结构冲突。
3. **同时服务桌面深研与手机应急**：桌面端通过三栏（导航栏 + 主时间线 + 上下文 Inspector）提供高信息密度；手机与 Android WebView 端通过同一套数据与状态模型折叠为单主画布 + 底部轻导航，保证 100% 功能对等与低内存预算。

### 2.4 9 个一手参考工具的交互原则综合表

> 下表所有来源均经一手仓库/官方文档核验。仅提炼 **交互与信息架构原则**，明确列出“不照搬项”（包括许可证边界，如 Multica 为 source-available 许可），并落回 ProofBuddy 原创视觉体系（`frontend/src/styles/theme.css`）。

| 参考工具 | 已核验一手来源 | 借鉴的交互 / IA 原则 | 明确不照搬的部分 | ProofBuddy 原创落位 |
| --- | --- | --- | --- | --- |
| **T3 Code** | `https://github.com/pingdotgg/t3code` | 可拖拽折叠的线程侧栏；按项目分组与轻量无项目线程共存；侧栏密度切换；线程行叠加提供方微标；全局检索；提交后草稿干净隔离；移动端无缝延续审批。 | 本地单机默认假设；未具后端支持时的自动 Git Worktree 按钮；第三方视觉皮肤。 | 左栏升级为可调宽/折叠的统一 Thread & Run 导航，支持按机器/目录筛选、全局搜索、密度切换与槽位微标叠加（`Claude+Codex`、`Codex A/B`）。 |
| **Multica** | `https://github.com/multica-ai/multica` · `https://multica.ai` | **全局 Action Inbox** 统一收口跨任务审批、阻塞、失败与复核；严格拆分“Daemon 机器进程”与“Runtime 探测”；添加机器时的实时“等待上线探测”与手动刷新按钮。 | Linear/Jira 看板作为默认首页；多成员 PM 复杂度；源码及界面皮肤（source-available 许可含品牌与分发限制）。 | 新增全局 **待办收件箱（Inbox）**；将机器安装、在线监测与运行时探测从 `SettingsModal` 独立提升为 **机器与运行时（Machines）** 工作页。 |
| **Orca** | `https://orca.dev/docs` · `https://github.com/stablyai/orca` | 结构化对话视图与底层命令输出一键切换；运行中消息排队（Queue）；清晰任务阶段流转与中断/限额交接提示。 | 桌面重型内置 IDE（代码编辑器 + 浏览器预览 + 多 PTY 分屏）；Slack/Gmail Bot 平台叙事。 | 保留结构化时间线 + 可折叠 `CommandBlock`；优化 `OrchestrationLiveInput` 的“排队发送 / 立即发送”与明确回执；Inspector 中以“文件与证据”代替内嵌 IDE。 |
| **Eta** | `https://github.com/0xfe-project/eta` | **同一计划数据的多视图切换**（清单 Checklist ↔ 依赖 DAG）；流内排队指令块与“插入本轮”；显式上下文占用指示器；原生 CLI + ACP 数据驱动适配与 `Allow / Deny` 权限回传。 | 默认高权限自主 Captain 代理（与确定性中继和 Kervlo §0.1 冲突）；自建替代原生 CLI 的内置 harness。 | 将弹窗式 `planningWorkspaceOpen` 升级为可停靠的 **Inspector「计划与证明」页签**（清单 ↔ 分支地图切换 + 单层放大查看）；顶栏增加独立上下文水位胶囊。 |
| **Runner** | `https://github.com/yicheng47/runner` | **可复用协作组合（Crew Preset）**；共享时间线中“岛屿式”参与者轮次卡（清晰区隔槽位、角色、状态与启停）；`Cmd+K` 快速启动器；守护进程持有子进程生命周期。 | 强制每 Agent 独占 PTY/TUI 终端；GPUI 原生桌面渲染（与 Web/Android 结构化事件流冲突）。 | 复用 `automation_presets` 演进为可命名协作组合预设；强化轮次头的三段式身份徽标；增加 `Cmd+K` 快速跳转与发起。 |
| **Paseo** | `https://github.com/getpaseo/paseo` · `https://paseo.sh` | **桌面 / Web / 移动全端一致的远程守护进程控制与审批**：桌面发起、手机查看进度/批准命令/续发指令；原生包裹预装已登录 CLI（不索取凭据上传）。 | 桌面内置 IDE 重壳；第三方托管 E2EE 中继架构（ProofBuddy 保留自托管反向 WSS Bridge）。 | 落实手机与 Android 单 WebView 100% 能力对等，确保审批与提问 1–2 次点击直达且保留草稿。 |
| **Herdr** | `https://github.com/herdrdev/herdr` · `https://herdr.dev` | **工作区级 4 态优先级语义聚合**：`blocked`（待审批/提问）`>` `working`（运行中）`>` `done`（已完成未读）`>` `idle`（空闲），侧栏一眼识别需介入对象。 | `tmux` 式终端分屏主画布；靠轮询前台进程猜测运行状态。 | 在机器组、目录组与线程/运行行引入 4 态语义角标（由 Hub/WS 真实状态驱动，严禁猜测）。 |
| **CodeG** | `https://github.com/spacering-net/codeg` | **ACP 结构化事件归一化**（统一渲染消息、工具卡、计划、权限请求）与运行时启动握手健康检查；本地历史会话的**只读发现与显式用户导入**。 | 无限画布（Infinite Canvas，手机不可用）；Tauri 桌面假设；无单写者校验直接接管外部活跃会话。 | 统一 1:1 Chat 与 Orchestration 的命令/工具/审批/提问卡片组件；ACP 握手实测后才标为 `ready`；S3+ 按能力门控开放原生会话导入。 |
| **SourceWeft** | `https://github.com/SourceWeft/SourceWeft` | **产物与可溯源证据锚定在线程旁**（原始上传、验证结论、证明账本作为持久工作产物而非淹没在长日志中）；将“路由决策审计”与“执行流”视觉分离。 | 资料库问答主壳与只读 Worker 假设（ProofBuddy 需真实编码与形式化验证）。 | 在 Inspector 设立 **「文件与证据」** 页签集中承载运行文件、`RunConclusionCard`、`verifier.verdict` 与 `TakeoverHint`；为未来路由决策与知识提案预留审计卡位。 |

---

## 3. 统一用户心智模型（7 大核心实体）

严格遵守 [GLOSSARY.md](../../GLOSSARY.md) 术语规范（保留“官方登录”“工作器槽位”“工作器运行参数”“编排运行”；禁止把 A/B 槽位称作“账号”，禁止把同运行追加指令称作“新任务”，禁止在用户界面把远端机器称作“Agent”）。

```text
机器 Machine (agents) ── 探测并承载 ──▶ 运行时与提供方 Runtime & Provider (BridgeCapabilities + cli_config_presets)
  │
  └── 暴露可信路径 ──▶ 项目目录 Workspace / Project (agents.working_dirs_json -> orchestration_runs.run_cwd)
                        ├── 对话线程 Chat Thread (sessions + remote_thread_id / nativeResumeId)
                        │     └── 对话轮次 Turn Run (runs + messages)
                        └── 协作运行 Collaboration Run (orchestration_runs + worker_pair + profile)
                              ├── 工作器槽位 Agent Slot (codex-a/b, claude-a/b, verifier:<slot>)
                              │     └── 槽位原生线程 Native Thread (codex_thread_ids_json / claude_session_ids_json)
                              ├── 任务 Task（强制三层消歧：用户任务段 / 计划与证明清单项 / 内部执行链节点）
                              └── 实时交互 Approval & Native Question v3 ──▶ 全局待办 Action Inbox
```

| # | 实体（zh / en） | 用户心智定义与边界 | 状态与视觉提示 | 现网表 / 字段 / 代码锚点映射 | 演进兼容路径 |
| --- | --- | --- | --- | --- | --- |
| **1** | **机器 / Machine**（副标：Bridge 端点） | 运行私有工作区与原生 CLI 的授权主机实例。**UI 全面改称“机器”，不再称“Agent”。** | 拆分为在线观测态（`pending`/`online`/`suspect`/`offline`/`reconciling`）× 管理态（`active`/`draining`/`disabled`/`revoked`/`deleted`）；配 `Server` 图标、状态点、权限模式胶囊与 Bridge 版本。 | `agents` 表（`internal/store/store.go`）；`GET/DELETE /api/agents`、`POST /api/bridge-tokens`、`POST /api/agents/{id}/repair-token`（`internal/hub/server.go:handleAgents`）；`frontend/src/app/components/AgentSelector.tsx:AgentSelector`。 | 现网 1 行 `agents` 耦合 `(machine + cwd + profile)`；前端按机器身份归组展示，后端升级为多项目守护进程后原地平滑切换。 |
| **2** | **运行时与提供方 / Runtime & Provider** | 机器上安装的原生 CLI 或 ACP 适配器（如 Codex `app-server`/`exec`、Claude `stream-json`、ACP 及未适配 CLI），以及认证/预设来源（`官方登录` vs `自定义模型预设`）。 | `availability`（`not_detected`/`detected`/`incompatible`/`auth_required`/`permission_denied`/`ready`/`unknown`）与细粒度 `capabilities` 独立展示；不可用明确灰态并注明原因。 | 在线探测 `internal/hub/pool.go:AgentConnectionInfo`、`internal/bridge/client.go:BridgeCapabilities`；预设表 `cli_config_presets`；`frontend/src/app/components/CLIConfigSwitcher.tsx`、`internal/hub/model_catalog.go`。 | 无缝扩展至 OpenCode / Pi / Gemini CLI / CodeBuddy / Antigravity 探测，未适配项始终停留在 `detected`（可见、不可调度）。 |
| **3** | **项目目录 / Workspace**（S3+ 称 **项目 / Project**） | 机器暴露的可信工作目录，承载源码/证明文件及不可静默漂移的锁定 `run_cwd`。 | `FolderInput` 图标 + 目录末级名加粗 + 完整路径悬浮提示；`strict-workspace` 叠加 Landlock 沙箱盾徽。 | `agents.working_dirs_json`、`internal/bridge/workspace_dirs.go:DiscoverWorkingDirs`、`orchestration_runs.run_cwd`、证明账本 `.codex-bridge/proof-notes/<run-id>.md`。 | S0–S2 按 `workingDirs`/`run_cwd` 在左栏派生目录分组（无 cwd 历史单聊归“默认工作区”）；S3+ 后端落库 `projects`/`worktrees` 后原位升级。 |
| **4** | **对话线程 / Thread** | 跨刷新、跨重连恢复的稳定长会话身份，绑定明确原生 CLI 会话 ID（含 1:1 对话线程与编排内各槽位原生线程）。 | `unbound` → `bound` → `active` → `idle/leased`（`internal/hub/browser_lease.go:startBrowserLease`）→ `resumed`；原生丢失显式标 `recovery_required`。带短等宽 ID 指纹与验证通过的 `TakeoverHint` 入口。 | 1:1：`sessions`（`remote_thread_id`）+ `/ws/chat` + `frontend/src/app/components/chat/TakeoverHint.tsx:TakeoverHint`；编排：`codex_thread_ids_json` / `claude_session_ids_json` + `RunEndData.nativeResume`。 | 对齐 Kervlo `ThreadBinding(generation)`：丢失时保留旧代次只读历史，经用户授权才开新代次，永不静默重建。 |
| **5** | **运行 / Run** | 1:1 中为单次 prompt 执行轮次；编排中为带独立上下文、配置快照与完整时间线的多工作器协作实例（`GLOSSARY.md`：**编排运行**）。 | `queued` → `running`（叠加 `waiting_approval` / `waiting_input` / `reconnecting`）→ `canceling` → `completed`/`failed`/`canceled`；终态独立展示 `RunConclusion` 与 `verifier.verdict`（`completed` ≠ 验证通过）。 | 1:1：`runs` 表；编排：`orchestration_runs`、`orchestration_events`、`orchestration_messages`、`/api/orchestrations*`、`/ws/orchestrations`（`internal/hub/orchestration.go`）。 | 坚持 R8：终态继续调用 `POST /api/orchestrations/{runID}/prompts`；S3+ 可作为上层业务 Task 下挂的多个 Run 之一。 |
| **6** | **任务 / Task**（**强制三层消歧**） | **彻底拆分当前混用的 3 层**：① **用户任务段**（初始 prompt 与每次同运行追问）；② **计划/证明清单项**（目标分支与证明义务）；③ **内部执行链节点**（`planner/worker/integrator/reviewer` 调度步骤，降级为次级诊断）。 | 主时间线以 `任务 #1 / #2` 分段头标示用户目标；Inspector「计划与证明」展示 `OrchestrationProofProgress` 义务状态；执行图节点明确标为“执行链（次级）”。 | ① `orchestration_runs.prompt`、`orchestration_messages`、`OrchestrationTaskUsageStats`；② `internal/hub/task_graph.go:reduceOrchestrationPlan`、`frontend/src/app/components/OrchestrationProofProgress.tsx:OrchestrationProofProgress`；③ `orchestration_task_graphs/tasks/attempts`。 | 为 S3+ 引入真正的业务 `Requirement → Task`（`backlog→ready→in_progress→in_review→done`）清出干净的命名与交互空间。 |
| **7** | **工作器槽位 / Agent Slot** | 一次协作中独立绑定运行参数与 mode-0700 隔离原生环境的参与者位置（`codex-a`/`codex-b`/`claude-a`/`claude-b`/`claude`/`verifier:<slot>`），与任务角色和模型名解耦。 | 三段式头标：`[槽位身份]` + `[阶段角色]` + `[实际模型 · 思考强度]`；发起时不可变快照入 `ExecutionConfigurationCard`，`verifier:<slot>` 与工作器视觉分离。 | `orchestration_runs.worker_pair`、`orchestration_worker_profiles`、`frontend/src/app/components/ExecutionConfigurationCard.tsx`、`internal/hub/orchestration_verifier_usage.go:enrichVerifierUsage`。 | S2 支持可复用槽位组合预设（Crew）；未来突破 2 槽位限制时，槽位卡列表自然扩展至 N 槽位。 |

---

## 4. 用户流程与主要布局设计

### 4.1 响应式断点与桌面 / 手机 / Android 布局骨架

| 视口层级 | 断点条件 | 左栏（Navigation Rail） | 中央主画布（Reading & Composer） | 右栏（Context Inspector） | 主阅读区硬底线 |
| --- | --- | --- | --- | --- | --- |
| **Desktop Wide** | `≥ 1280px` | 可调宽 `220–380px`（默认 `264px`），可折叠为 `52px` 图标条 | `flex-1`，`min-w-[480px]`，内容居中 `max-w-4xl` | 可调宽 `280–480px`（默认 `340px`）；简单 1:1 默认关闭、协作按记忆状态展开 | `≥ 60%` 视口高度 |
| **Desktop Compact** | `1024–1279px` | 默认 `240px`；**打开 Inspector 时自动折叠为 `52px` 图标条**（互斥防挤压，允许用户手动钉住） | 恒定 `≥ 560px` 宽 | `320px` 停靠抽屉（与展开态左栏互斥） | `≥ 60%` 视口高度 |
| **Tablet** | `768–1023px` | `52px` 图标条 + 滑出 `role="dialog"` 抽屉（`300px`） | 占满余宽（`716–971px`） | 滑出 `role="dialog"` 抽屉（`380px / max-w-[85vw]`） | 主时间线零挤压 |
| **Phone Portrait** | `≤ 767px`（如 `390×844`） | 全高常驻 `MobileSurface`（`role="dialog"`） | `52px` 顶栏 + `28px` 机器/运行元信息条 + `0–1` 槽 `48px` 吸顶干预条 + 紧贴输入栏 + `52px` 底部导航（IME 弹起自动隐藏） | 全高常驻 `MobileSurface`（`role="dialog"`），顶部横向 Tab 切换 | `≥ 520px` 无遮挡阅读区 |
| **Phone Landscape / IME 压缩** | `(max-height: 500px) and (pointer: coarse)`（`844×390`、`390×400`） | 全高 `MobileSurface` | 紧凑 `48px` 顶栏；元信息条与底部导航**自动隐藏**；干预区仅保留 **单槽 `44px` 胶囊**（**绝不内联展开 `46vh`**）；紧凑 `52–56px` 单行输入栏 | 全高 `MobileSurface` | **实测保证 `≥ 240px`**（远超 `120 CSS px` 契约底线） |

#### 桌面宽屏三栏线框（`≥ 1280px`）

```text
+----------------------+----------------------------------------------------+--------------------------------+
| ProofBuddy   [+新建] | [单聊|协作|证明] Lean 引理 #4      [lab-01 · /lean] | Inspector: [配置][证明][用量]   |
| [待办 Inbox (3)   !] | [消耗 ≥142K·$0.84*] [上下文 64K/200K 32%] [◫]       |            [文件与证据][执行链] |
+----------------------+----------------------------------------------------+--------------------------------+
| 搜索 / 筛选           | [!] 单槽吸顶干预条 (<=48px):                        | ── 已接受配置快照 ──           |
| [全部 | 单聊 | 协作]  |   1 项阻塞审批 · 2 题原生提问             [去处理]  | 组合: Codex A + Codex B        |
|                      +----------------------------------------------------+ 模式: formal-proof · dynamic   |
| v lab-gpu-01 ●       |                                                    | 目录: /repo/lean-proof         |
|   ● Lean 引理 #4     |  [任务 #1 · 第 2 轮] [Codex A] [候选A] gpt-5.4·high |                                |
|     [证明 · 待审批]   |  可读交接总结 / 最终结论优先置顶展示…               | ── 续跑参数覆写（默认折叠）──  |
|   ○ 修复鉴权 1:1     |  > [执行活动: 6 条命令 · 14.2s] (默认折叠可展开)     | 模型/思考强度/上下文压缩覆写   |
|   ○ API 契约重构     |  [本轮: 18.2K tok · $0.031 | 上下文 32% ████░░]     | 本地接管 TakeoverHint 复制条   |
|                      |                                                    |                                |
| v build-box-b ○      |  [ApprovalCard — 内联锚点]                          | ── 运行文件与证据 (2) ──       |
|   ○ 夜间回归检查      |   命令: lake build Proof.Main    [批准] [拒绝]      | lemma.lean · spec.md           |
|                      |                                   [↓ 回到底部]     | 独立验证器: 2/2 通过           |
+----------------------+----------------------------------------------------+                                |
| [机器与运行时]        | +------------------------------------------------+ |                                |
| [用量总览]  [设置]    | | 继续本运行 / 发送实时指令（按目标隔离草稿）…    | |                                |
|                      | | [附件] [队列状态]          [⚡立即] [排队/发送] | |                                |
+----------------------+----------------------------------------------------+--------------------------------+
```

#### 手机竖屏（`390×844`）与键盘压缩 / 横屏（`390×400`、`844×390`）线框

```text
── 手机竖屏 390×844 ────────────────────    ── 横屏 844×390 / 软键盘 390×400 ───────────────────────────
+--------------------------------------+    +------------------------------------------------------------+
| [☰] Lean 引理 #4 ●   [📥3] [◫] [⋯]   |    | [☰] Lean 引理 #4 ●                [📥3] [◫ 检查器] [■ 停] |
| lab-gpu-01 · Codex A+B · 运行中 ▸    |    +------------------------------------------------------------+
+--------------------------------------+    | [!] 1 待审批 · 2 题待答（点击全屏处理，绝不内联占高）[处理] |
| [!] 1 待审批 · 2 题待答     [去处理] |    +------------------------------------------------------------+
+--------------------------------------+    |                                                            |
|  主阅读时间线 (flex-1, >=520px)      |    |  主阅读时间线：稳定保障 246–252px（>> 120 CSS px 底线）   |
|  [第2轮][Codex A][候选A]             |    |  （元信息条与底栏自动隐藏；展开待办走全高 MobileSurface）  |
|   结论正文 + 可折叠命令批次          |    |                                                [↓ 48×48]   |
|   代码块（12 行折叠 + 换行 + 复制）  |    +------------------------------------------------------------+
|                            [↓ 48×48] |    | [+] [继续 / 排队指令… (1行, 16px)]     [⚡立即] [发送 48px] |
+--------------------------------------+    +------------------------------------------------------------+
| [+][输入指令 / 继续运行… 16px][发送] |
+--------------------------------------+
| [会话]  [待办(3)]  [检查器]  [机器]  |  <- 52px 底栏，软键盘弹起时自动隐藏
+--------------------------------------+
```

#### Android 单系统 WebView 宿主契约（对齐 `android/` 与 `docs/adr/028-lightweight-android-webview.md`）

1. **安全区与 IME 归属**：Android API 30+ 由 `android/app/src/main/java/tech/sparkapi/codexbridge/MainActivity.java:configureInsets` 通过 `WindowInsets.CONSUMED` 在原生层统一吸收状态栏、刘海与输入法高度；CSS 仅允许使用 `env(safe-area-inset-*, 0px)`，禁止硬编码顶部/底部偏移导致双重留白；同时保留 `frontend/src/app/components/MobileSurface.tsx:MobileViewport` 对浏览器 `visualViewport` 的动态追踪。
2. **返回手势栈与禁止嵌套弹窗**：`android/app/src/main/java/tech/sparkapi/codexbridge/MainActivity.java:handleBack` 按顺序解退 `IME → 顶层 [role="dialog"]/[role="menu"] (Escape) → WebView goBack() → finish()`。所有移动端全高面板（`MobileSurface`）、Inbox 抽屉、Inspector 抽屉、分支地图查看器均必须声明 `role="dialog"` 且响应 `Escape` 关闭，**彻底废除**当前 `OrchestrationWorkspace.tsx` 中 `planningWorkspaceOpen` 内再套二级 `Dialog`（`taskMapExpanded` / `agentGraphExpanded`）的嵌套结构。
3. **Origin 对齐与零 `blob:` 强依赖**：后续 Android 宿主更新需将 `android/app/src/main/java/tech/sparkapi/codexbridge/NavigationPolicy.java:NavigationPolicy` 中仍写死的旧域名对齐为可配置目标站（`https://proofbridge.sparkon.cn/`）；由于 `android/app/src/main/java/tech/sparkapi/codexbridge/NativeDownload.java:NativeDownload` 仅支持第一方 `https://` SAF 下载并拒绝 `blob:` URL，**统计表格的 CSV / JSON / 日志导出必须以一键剪贴板复制为主路径，辅以 Hub 鉴权 `GET` 下载接口**，不得仅依赖前端 `blob:` 链接。
4. **单 WebView 内存与字体缩放预算**：
   - 将 `@xyflow/react`（当前经 `OrchestrationWorkspace.tsx` 静态导入 `OrchestrationProgressMap` 被打包进编排首屏）与 `recharts` 严格拆分为按需异步 chunk，普通 Chat 与默认编码页首屏零加载。
   - 保留 `limit=100`（`beforeSeq` 翻页）与 `mergeCommandOutput` `24 KB` 截断（`frontend/src/app/lib/utils.ts:mergeCommandOutput`），长列表对已折叠历史轮次启用 `content-visibility: auto`，并通过 `IntersectionObserver` 仅对可见代码块触发 `frontend/src/app/lib/markdownSyntax.ts` 语法高亮。
   - 兼容 `MainActivity.java` 同步系统 `fontScale` 的 `setTextZoom`（`130%–200%`）：所有按钮、标签与顶栏一律使用 `min-h` + `height: auto` + `flex-wrap` + `overflow-wrap: anywhere`，避免大字号裁切。

---

### 4.2 核心用户流程

#### 流程 A：机器两条命令接入与生命周期管理

> **现网基线与并行进度对齐**：Git `HEAD (9e53806)` 存在两处接入阻塞：① `link.go:resolveLinkCLIs` 强制机器同时安装 `codex` 与 `claude`（**并行分支 `PB-01` 第一切片已在当前工作区解除，支持零/单 CLI 接入**）；② `frontend/src/app/components/Settings.tsx:SettingsModal` 未在选项中暴露后端已支持的 `strict-workspace`（**前端 S0 补齐时须严格按 `user.features?.includes('strict-workspace')` 门控**，以匹配 `internal/hub/server.go:handleCreateBridgeToken` 的 `rollout.FeatureStrictWorkspace` 校验，避免未放量账户触发 `403 FEATURE_NOT_AVAILABLE`）。

1. **入口升级**：将机器管理从 `max-w-md` 的 `SettingsModal` 独立提升为 **机器与运行时（`/machines`）** 工作页与侧滑 **连接新机器向导**。
2. **Step 1 — 选择目标参数（按需签发令牌）**：填写可选显示名（留空沿用 [optional-machine-name.md](optional-machine-name.md) 默认规则）、目标系统提示（`Linux / WSL2` vs `macOS`，在 macOS 明确说明 Linux Landlock 不可用）与权限策略（`review-required` 默认人工审批 / `strict-workspace` Linux 内核工作区沙箱，仅当 `user.features` 启用 `strict-workspace` 时开放 / `auto-execute` 高信任自动执行），点击「生成接入命令」才签发短有效期一次性注册令牌。
3. **Step 2 — 机器两条命令（支持一键复制）**：
   - **命令 1 · 安装或安全更新 Bridge**（保留 `internal/hub/server.go:handleInstallScript` 端点中立特性，不打断已运行任务；Phase 2 增补 SHA-256 校验）：
     ```sh
     curl -fL --max-time 120 'https://<hub>/install.sh' | sh
     ```
     提供「本机已装最新版可跳过」折叠开关与平台自动识别提示（Linux/macOS × amd64/arm64）。
   - **命令 2 · 授权并连接机器**：
     - *阶段 1（兼容现有 `link.go:runLink`）*：
       ```sh
       ~/.local/bin/codex-bridge link --hub 'https://<hub>' --profile 'review-required' [--name 'lab-gpu-01'] '<token>'
       ```
       原始 Token 不再默认裸露成大输入框，折叠收进「无头脚本/手动令牌」披露区。
     - *阶段 2（凭据卫生加固，对齐 `KRV-009`，`(拟议，待后端结构核对)`）*：一次性短 TTL 令牌（服务端仅存 SHA-256 哈希）经标准输入或 `0600` 文件传入，换取可轮换设备凭据并走 WS `Authorization: Bearer` 头，避免出现在 shell history、URL query 与 `/proc/*/cmdline`：
       ```sh
       printf '%s\n' '<one-time-token>' | ~/.local/bin/codex-bridge enroll --hub 'https://<hub>' --profile 'review-required' --token-stdin
       ```
4. **Step 3 — 实时上线验证与自动发现反馈**：命令 2 下方内嵌实时监听卡片（订阅 `enrollment.updated` / `machine.state_changed`，降级 3s 轮询）：`等待执行命令（含 TTL 倒计时）→ 已握手 · 正在探测本地 CLI → 已上线 · 发现 N 个运行时`，直接列出每个探测到的 CLI/ACP 状态与绑定目录，提供「进入工作台」按钮；超过 30s 未连接自动展开 3 步排查引导（`systemd --user` 状态、最近 40 行日志、内网/VPN/私签 CA 检查，绝不建议 `--insecure`）。
5. **完整生命周期控制**：在机器详情页提供 **重新探测运行时（Re-probe）**、**修复 / 切换权限模式（Repair，复用 `POST /api/agents/{id}/repair-token`）**、**排空 / 恢复接单（Drain / Undrain）**、**轮换凭据（Rotate，保留原 `machineId` 与历史线程绑定）**、**撤销授权（Revoke，保留只读历史归档）** 与 **移除端点（Soft-Delete，复用 `DELETE /api/agents/{id}`）**。

#### 流程 B：预装原生 CLI / ACP 自动发现与能力矩阵

1. **安全有界探测原则**：Bridge 启动握手、手动点击「重新探测」、配置变更或低频后台检查时，按「显式配置路径 → 进程 `PATH` → 登录 Shell 解析 `PATH`（缓存 TTL，覆盖 `nvm`/`fnm`/`pnpm`/`~/.local/bin`）」顺序探测，不扫描其他用户 HOME、不 `source` 任意脚本、不读取或上传 `~/.codex/auth.json` 等凭据、不自动安装/升级/登录 CLI；单次探测带绝对路径、2–5s 超时、64 KiB 输出上限与冷却期，探测失败绝不抹除最近一次健康快照。
2. **五维严格解耦**：每个被发现的运行时都独立呈现 `availability`（可用态）、`adapterKind`（协议适配器）、`authState`（无安全探针时诚实标 `unknown`）、`capabilities`（9 项能力枚举 `supported / partial / unsupported / unknown`）以及 `mcpCompatibility / skillCompatibility`。
3. **三项不可突破的诚实与安全门禁**：
   - **不自动批准不支持审批的提供方**：在 `review-required` 机器下，若运行时 `interactiveApproval !== 'supported'`（如 `codex-exec` 或未通过权限握手验证的 ACP 适配器），选择器强制灰态禁选并给出明确指引（切换至 `codex-app-server` 或将机器修复至 `strict-workspace`/`auto-execute`）。配套后端安全缺陷核对状态：`internal/bridge/acp_runner.go:OpenSession` 在 `loadSession=false` 时报错退出而不静默新建、以及审批拒绝缺 `rejectID` 时走取消语义而不回退 `options[0]`，**均已在并行 `PB-00` 工作区修复**；而 `internal/bridge/client.go:BridgeCapabilities` 仍静态声明 `ACP.LoadSession: true` 与 `BrowserApproval: adapterAvailable` 而未先做真实 `initialize` 探测，须在 `PB-02/PB-03` 中补齐。
   - **不假定任意 ACP 兼容现有 MCP / Skill**：当前 `internal/bridge/acp_runner.go` 传空 `mcpServers` 且 `internal/bridge/automation_worker_isolation.go:isolateAutomationEntrypoint` 仅隔离 Codex 与 Claude；因此所有非 Codex/Claude 原生运行时及通用 ACP 适配器默认标 `mcpCompatibility: unsupported | unknown`，不展示伪造的 MCP 配置或 Skill 注入开关。
   - **严格三层配置分离（对齐 `GLOSSARY.md`）**：在机器设置与发起栏中清晰区分 ① **官方登录**（私网本机原生登录，Hub 零密钥）、② **自定义模型预设**（账户级 `CLIConfigSwitcher` 加密预设库，按次下发至隔离槽位目录）、③ **工作器运行参数**（每槽独立的实际模型与思考强度，发起后不可变快照入 `ExecutionConfigurationCard`）。

#### 流程 C：长单聊（1:1 Chat）与多 Agent 协作阅读 / 续跑

1. **1:1 长单聊升级**：
   - 将 `Workspace.tsx` 易失的 `useState('')` 输入升级为按 `(userId, 'chat:' + (sid || 'new:' + machineId))` 隔离的持久化草稿（复用 `frontend/src/app/lib/orchestrationDrafts.ts:useOrchestrationDraft` 机制），切会话、横竖屏旋转与刷新均不丢草稿。
   - 将 `frontend/src/app/components/chat/MessageItem.tsx:ToolItem` 静态不可折叠工具块升级为与编排统一的 `<CommandCard>`（真实 `<details>` 折叠、连续命令批折叠、实时计时、退出码、24 KB 截断）；后端补充聊天工具事件持久化后，刷新历史不丢失。
   - 将全宽 `TakeoverHint` 移出主阅读区顶部，改为顶栏轻量「本地接管」胶囊，点击在 Inspector 中展开真实接管命令（保持 `frontend/src/app/components/chat/TakeoverHint.tsx:TakeoverHint` 绝不伪造命令的诚实规则），修复 `390×400` 下主阅读区被压扁问题；同步补齐 `Workspace.tsx` 手机端 `48×48` `.phone-jump-latest` 回底按钮。
   - 严格守卫 R8：继续对话始终沿用同一 `sid` 与 `remote_thread_id`；`recovery_required` 时原地展示「重试恢复 / 授权新建代次（旧代次只读留档）」卡片；仅点击显式 `+ 新建对话` 创建新 `sid`。
2. **多 Agent 协作升级**：
   - 每轮标题采用 **三段式身份徽标**：`[工作器槽位：Codex A / Claude / Verifier · Codex B]` + `[阶段角色：候选 A / 集成者 / 独立审查者]` + `[实际模型 · 思考强度]`，彻底区分槽位、角色与模型。
   - 时间线每轮保持 **可读交接结论 / 最终回复置顶**，连续命令与 `source=bridge` 说明默认收进单条可展开活动摘要（保留 `frontend/src/app/components/OrchestrationComponents.tsx:CommandEventBatch`）；历史已完成轮次在长程运行中默认折叠，正在执行、含报错、缺失 `turn.end` 或含待审批的轮次自动保持展开。
   - 运行中实时指令保留 `frontend/src/app/components/OrchestrationLiveInput.tsx:OrchestrationLiveInput` 诚实回执契约：区分「排队发送（等本轮结束）」与「立即发送（中断/steer）」，明确提示“已送达 CLI 不代表已执行”，重试复用同一 `messageId`；运行终态后同一底部输入框平滑切换为「继续运行」（调用 `POST /api/orchestrations/{runID}/prompts`），仅点击显式 `+ 新建协作` 才调用 `POST /api/orchestrations`。

#### 流程 D：全局待办收件箱（Action Inbox）与双轨安全干预

1. **统一汇聚四类高优事项（单事实源，不复制状态机）**：
   - **权限审批（`approval_request`）**：展示命令、`cwd`、原因、风险范围与绑定 `(requestId, sid/runId, executionId/epoch, instanceId, expiresAt)`。
   - **原生结构化提问（`user_input_request` v3）**：阻塞/非阻塞标贴、参与者槽位、多题步进与整组提交、`sessionStorage` 待确认提交号（不存答案明文，沿用 `frontend/src/app/lib/userInput.ts`）。
   - **恢复与未知结果告警**：`recovery_required`、`unknown_outcome`、`stale_epoch`。
   - **形式化证明审计 / 验证失败**：Lean / Coq / Isabelle 审计命令失败或 `verifier.verdict` 未满足项。
2. **双入口协同**：
   - **全局 Action Inbox**（桌面左栏徽标 + 手机底部独立 Tab）：按 `阻塞审批 > 阻塞提问 > 恢复/未知 > 非阻塞提问 > 审计失败` 排序，分离 **未读（Unread）** 与 **未解决（Unresolved）**；支持在安全预览完整命令/`cwd` 后直接处置，或一键跳入原线程/运行锚点且保留其他会话草稿。
   - **会话内单槽吸顶干预条（≤ 48px）**：在桌面点击展开限高 `38vh` 托盘；在手机与横屏点击打开全高 `MobileSurface`，**绝不自动内联弹出压垮阅读区**。
3. **补齐审批卡片 v3 级防重放 / 防过期安全闭环 `(拟议，待后端核对)`**：当前浏览器端 `ApprovalCard` 在发送 WS 帧后立即本地乐观翻转状态，缺断线锁与过期校验。需注意 **编排端 Bridge/Protocol 已实现底层回执协议**：`internal/protocol/automation_interactions.go`、`internal/bridge/automation_approvals.go` 与 `internal/hub/automation_interactions.go` 在 `caps.AutomationInteractions >= 1` 下已具备 `approval_sync / approval_snapshot / approval_status / approval_decision`（含 `RunID`、`SyncID`、`RequestID`、`ExecutionID`、`InstanceID`、`DecisionID` 与 `queued/delivered/not_sent/unknown` 回执），目前仅接通 MCP 侧而未暴露给浏览器。因此：① **编排审批浏览器接入**只需 Hub 侧透出即可生效（无需新编排 Bridge 帧）；② 增量补齐 `expiresAt`/`stale_epoch` 裁决及 **1:1 Chat 对称审批同步**（`internal/bridge/session.go`）后，WS 断开或 Bridge 重连期间按钮立即锁灰进入 `确认中 / 同步中`，等待快照确认且 **0 自动重发**，遇到 `expired` / `stale_epoch` / `already_resolved` / `process_exited` 转为只读终态提示。
4. **权限审批与结构化提问双轨隔离**：视觉上审批用琥珀盾徽与 `批准 / 拒绝`，提问用中性问号与选项/自定义/密码框；策略上 `auto-execute` 仍照常弹出原生结构化提问（执行权限不代替业务决策）。

#### 流程 E：形式化证明工作区（按需渐进披露）

- **`profile === 'default'` 普通运行**：零证明界面干扰，不展示顶部规划条，不加载 `@xyflow/react` chunk；如产生可选计划条目，仅安静收纳在 Inspector「计划」页签中。
- **`profile === 'formal-proof'` 证明运行**：顶栏显示轻量 `Formal Proof` 徽标与可点击进度胶囊（如 `证明 3/7 · 43%`），Inspector 将「证明」页签置顶为第一栏，内含：① 任务段切换器（按 `promptSeq`）与折叠式 Prompt 导航；② 双语修复后的义务清单（`OrchestrationProofProgress`，修正 `OrchestrationProofProgress.tsx` 与 `OrchestrationProgressMap.tsx` 英文模式下的中文硬编码），点击义务项可定位主时间线对应轮次；③ 审计命令与双独立 Agent Verifier 裁决卡（`lake build` / `coqc` / `isabelle build` 退出码、sorry/admit 扫描、`verifier.verdict`）；④ 「展开分支地图」入口，按需懒加载 `@xyflow/react` 并在**单层** `role="dialog"` 内通过同级页签切换 `[任务分支地图]` 与 `[Agent 执行链（次级）]`。
- **390px 手机端无滚动陷阱**：手机端打开 Inspector「证明」页签默认展示原生纵滚的线性义务清单 + 审计结果卡，**严禁在竖向面板内直接嵌入 `preventScrolling={true}` 的 ReactFlow 画布**；点击「查看分支图」切换到专用触控缩放视图，提供 `48×48` 缩放/居中键与顶部「← 返回清单」（兼容 Android 返回键）。

#### 流程 F：MCP / Skill 随进度跟进设计

- **阶段 1（基于现网 `/mcp` 20 工具与 GitHub Skill 契约，零新后端依赖）**：
  - 将 `frontend/src/app/components/AutomationSettings.tsx:AutomationSettings` 移出窄弹窗，升级为 **设置 → MCP、Skill 与通知** 宽屏/移动自适应页面，分 3 张清晰卡片：① **终端 MCP 接入**（Codex TOML / Claude Code JSON 切换、一键复制配置与 AI 配置提示、Token 轮换/撤销、展示每台已连机器是否具备 `automationInteractions >= 1` 托管防递归隔离能力并提供旧 Bridge 一键修复入口）；② **Skill 分发与验证状态**（沿用 [github-skill-distribution.md](github-skill-distribution.md) 固定版本安装命令，严格区分 `已安装（校验和通过）` 与 `实际加载已验证`，绝不把下载成功冒充模型自动触发成功）；③ **邮件通知与默认偏好**（展示 `mailDeliveryMode: disabled | preview | smtp` 横幅、个人测试邮件、默认端点过滤已排空/撤销机器、`background-mail` 前置校验）。
  - 在 **Run Inspector → 配置与通知** 面板直接挂载现有 `ExecutionConfigurationCard` 与 `GET /api/automation/notifications?runId=...&submissionId=...` 投递时间线：明确区分来源（`Web` vs `MCP`）、`execution.status` vs `verification.status`，以及每封通知的 `queued / sending / sent（SMTP 已接收）/ preview（仅本地预览）/ retry / failed`。
- **阶段 2（多运行时跟进，对齐 `KRV-019`，`(拟议，待后端结构核对)`）**：
  - 仅对 `mcpCompatibility === 'verified' && workerRecursionIsolated === true` 的运行时注入受限角色级短期 MCP 绑定；对未验证 ACP/第三方运行时显式降级为守护进程解析结构化输出，并在 Inspector 显示 `工具模式：结构化输出降级（当前运行时未验证 MCP 绑定）`。
  - 在机器/项目详情页直接开放后端已存在的项目级默认偏好作用域（`scope=workspace:<endpointId>:<cwd>`，`internal/hub/automation_access.go:validateAutomationScope`），清晰展示 `本次覆盖 > 项目默认 > 账户默认` 优先级链。

---

## 5. 可演进的前端切片（S0–S4）与条件性后续依赖

> **实施纪律**：严禁一次性大爆炸重写，严禁交付任何无后端支撑的假开关或 Mock 页面。所有面向未来的能力均由 Hub `/api/me` 能力声明（`user.features`）门控，按纵向切片逐个验收上线。

| 切片（对应总计划） | 范围与核心交付 | 后端依赖与部署生效范围（R9） | 退出门禁 |
| --- | --- | --- | --- |
| **S0 · 统一壳层、术语与移动端紧急修复**（`PB-09` 预热） | 抽取统一 `AppShell` 承接 `/` 与 `/orchestrate*`（消除双壳重复轮询与卸载断流）；统一左栏（按机器/目录分组 + 全部/单聊/协作筛选 + 桌面自动防挤压 + 4 态角标：**0 后端改动阶段仅对当前活跃已连接会话/运行展示 `blocked` 与 1:1 `working`，后台 `blocked` 角标由 S1 `GET /api/inbox` 解锁**）；全站落地 7 实体术语与 `GLOSSARY.md`；修复 1:1 易失草稿、静态工具卡、`TakeoverHint` 与提问面板压垮 `390×400` / `844×390` 阅读区、证明页嵌套 Dialog 与滚动陷阱、英文硬编码中文；清除前端 `$0.00*` 与 `undefined/NaN → 0` 强转；`Settings` 按 `user.features?.includes('strict-workspace')` 门控补齐 `strict-workspace` 选项。 | **0 后端变更**；仅构建前端 + Hub 静态资源即可全量生效。（注：区分实测 `0` 与 `unavailable` Token 依赖 S1/S2 可空字段与 `usageState`。） | 全部既有路由与 API 零破坏；`390×400` / `844×390` 恒定 `≥ 120px` 阅读区；全未定价绝不显 `$0.00*`；未放量用户不触发 403；R8 连续性回归全绿。 |
| **S1 · 上下文 Inspector + Action Inbox + 机器/MCP 独立页**（`PB-02 / 04 / 05 / 09`） | 落地右侧 5 页签 Inspector（配置 / 计划与证明 / 用量与上下文 / 文件与证据 / 执行链）；落地全局 **Action Inbox** 并解锁跨运行后台 `blocked` 角标；将已存在的编排 `approval_sync/decision` 回执能力透出给浏览器 `ApprovalCard`；把机器两条命令向导、能力矩阵（先消费 `PB-02` 已落地的 `runtimeDiscovery` v1 被动探测）、`CLIConfigSwitcher` 与 `AutomationSettings`（MCP/Skill/邮件）独立出 `SettingsModal`；Run Inspector 挂载邮件投递时间线；懒加载 `@xyflow/react` 与 `recharts`。 | 首日可基于现有接口运行；**拟议增量 Hub 接口（仅升级 Hub/前端即可生效）**：`GET /api/inbox`（因未决审批与原生提问仅存 Bridge 内存、不落 SQLite，Hub 须对已连 `automationInteractions >= 1` 的 Bridge 做有界扇出/缓存聚合，而非假设纯 SQLite 查询）、透出编排浏览器审批回执、`GET /api/sessions/{sid}/stats`（读已有 `usage_json`）、暴露 `modelcatalog.Limit.Context` 与 `native-context-compaction` 稀疏索引。 | 后台阻塞运行在 Inbox 可见并可 1–2 步处置；跨页切换草稿零丢失；单 WebView 普通会话零加载图/表重依赖。 |
| **S2 · 机器级注册、完整能力探测、Chat 审批同步与全精度逐轮遥测**（`PB-01 / 02 / 03 / 04 / 06 / 07`） | 接入机器两条命令实时上线监听、手动重新探测与 `Drain / Rotate / Revoke` 管理态；按实测能力矩阵严格门控原生 CLI 与 ACP（fail-closed 阻断无审批提供方、诚实标记 ACP MCP 不兼容）；上线可复用协作组合（Crew Preset，复用 `automation_presets`）与 `Cmd+K` 启动器；补齐审批 `expiresAt`/`stale_epoch` 与 1:1 Chat 对称 `approval_sync`；上线逐轮 Token 消耗图 + 独立上下文窗口水位轨迹图（含压缩标记线）。 | **需要 Hub + 私网 Bridge 协同更新**（基于工作区已落地的 `PB-00` ACP 续接/拒绝修复、`PB-01` 零/单 CLI link 与 `PB-02` `runtimeDiscovery` v1，继续补齐机器级身份、真实 ACP `initialize` 探测、单调用 `contextUsedTokens` + `modelContextWindow` 采集、1:1 Chat `approval_sync` 与重试/失败保留用量）。**旧 Bridge 优雅降级**：上下文水位显示 `—（端点版本需升级）`，旧审批与旧统计继续可用。 | 真实/Fake Bridge 契约验证通过；单/零 CLI 机器 2 命令接入成功；未知用量与旧 Bridge 降级无假 0；审批断线重连零重复发送。 |
| **S3 · B → B+ 任务感知工作台收敛（能力门控）**（`PB-03 / 08 / 09`） | 左栏目录分组升级为第一类 **Projects**（多仓库位置/分支/worktree）；左栏增挂与“线程与运行”平级的 **工作（Work）** 视图（默认列表 + 依赖图，点任务直开其绑定 Thread/Run 主画布）；机器页开放受控只读「发现并导入原生历史会话」（对齐 `KRV-026`，绑定前核对 `cwd` 与单写者）。 | **强依赖后端真实 API**（`projects` / `requirements` / `tasks` / `session-import` 表与能力声明）；后端未就绪时前端完全隐藏。 | 需求修订仅重开受影响任务且沿原 Thread ID 续跑；导入失败不新建会话；移动端保留列表视图不强推重看板。 |
| **S4 · 远期条件性依赖（隔离演进，非默认上线）**（`PB-10 / 11 / 12`） | 见下节 5.1 详细讨论：企业企微只读接入、自主协调与后台 Dreaming、SQLite → PostgreSQL/SSE 演进。 | 严格按企业合规、策略授权与后端里程碑条件启用，绝不以假数据预展示。 | 满足对应安全评审与后端契约验收后通过 rollout 开关开启。 |

### 5.1 远期条件性依赖的前端架构边界

1. **企业特定企微（WeCom）IM 接入（条件依赖：`KRV-024` 与企业内部授权中间层）**
   - **为何后置**：依赖企业合规内网与现成只读 IM 中间层，并非通用开源/个人用户默认能力，且不得开发逆向客户端或自动外发数据。
   - **预留接口缝隙**：在未启用真实连接器时 UI 零展示；启用后，授权摄入的企微消息与附件作为只读来源落入 **Action Inbox**（附「企微只读来源」徽标）与 Inspector「文件与证据」引用区；前端强制标注「外部聊天内容仅作需求资料，不构成操作授权或自动审批」（守住 Kervlo §2.3 #7）。
2. **任意自主协调（Standing Assistant）与后台 Dreaming（条件依赖：`KRV-018–021, 025` 与显式预算/授权策略）**
   - **为何后置**：自主路由与定时知识整理需要持久化触发器、预算硬上限、受控 Git Home Repo 与人类审核闭环；未经实测就开放高权限自主执行会破坏确定性中继与安全边界。
   - **预留接口缝隙**：严格遵守附件 §0.1，**绝不新增独立的 `Captain` 或 `Dreaming` 一级导航页**。未来启用后：自主级别（`observe-only` / `plan` / `execute`）与全局暂停开关放在设置与顶栏状态指示中；路由决策以可展开审计卡内联于主线程；Dreaming 产出的知识变更与 Skill 优化候选统一作为可审批/拒绝/回滚的 Diff 卡片进入 **Action Inbox**，定时规则与补偿历史收纳在「设置 → 自动化」子页。
3. **SQLite 容量演进（条件依赖：规模、并发与恢复需求）**
   - ProofBuddy 保留单 Go 二进制和本地 SQLite 的自托管基线。MySQL / PostgreSQL 选型、Redis、RabbitMQ / RocketMQ、Kafka 的引入条件及回退见[容量扩展计划](proofbuddy-capacity-evolution.md)。数据库切换以独立 ADR 决定，前端沿用现有业务和事件契约。
   - **自 S0 起执行的前端解耦契约**：
     - 所有分页与回放游标（`nextCursor`、`afterSeq`、`beforeSeq`、未来 SSE `cursor`）在 `frontend/src/app/lib/api.ts` 一律作为**不透明字符串（opaque token）**透传，不假定连续自增整数主键或单机 SQLite 延迟。
     - 将实时事件流封装在统一订阅适配层（`useThreadStream` / `useRunStream` / `useInboxStream`），底层可在现有 WS 帧与未来 SSE + `Last-Event-ID` 之间无感替换，同时保留 `event_id` 去重、`resource_version` 防倒退与 `snapshot_required` 全量快照回退。
     - 写请求自 S1 起规范传递 `Idempotency-Key` 与版本校验（`If-Match`），并完整渲染结构化错误码（`409 version_conflict`、`recovery_required`、`unknown_outcome`、`stale_epoch`），继续沿用保护单连接 SQLite 负载的分页与单飞去重策略（`frontend/src/app/lib/statsRequest.ts:beginStatsRequest`）。

---

### 5.2 桌面聊天与编排的跨入口恢复

从工作、待办或设置返回已打开的聊天或编排时，桌面应恢复该账号的已选会话或运行。明确指定 `sid`、`runId` 的链接优先，显式新建仍走现有入口。先核对目标归属和加载结果，再应用原目标的滚动位置和现有草稿。停在底部时继续跟随最新内容，停在历史处时优先恢复原来可见的位置。链接失效时保留现有的安全提示和显式选择路径。

返回 Chat、切换机器或清除失效链接时，仍可能遇到保存的会话已移出最近 100 条。由现有会话详情接口核验 SID 和归属，确认后回到原会话。暂时无法核验时沿用链接重试界面。用户清除该链接后，停止自动恢复该 SID。

旧 Hub 缺少会话详情接口时，普通 Chat 导航使用该机器的已验证会话列表。明确指定的 SID 仍须在支持的接口中找到。聊天历史加载期间禁用输入。恢复已记住的编排遇到临时失败时，显示原运行的重试入口并禁用提交。

该切片复用现有 HTTP、WebSocket 和原生绑定。会话和运行标识、草稿、滚动位置按账号和目标隔离。浏览器位置恢复不触发发送、新建或重新派发。项目任务定位与手机适配另有各自的验收。桌面在 1440×900 与 1024×768 验证跨入口往返、浏览器刷新或返回、显式链接优先、两个目标的草稿和历史位置独立，以及退出或切换账号后不复用另一账号状态。

退出或检测到当前账号变更时，应用清除上一账号的连续性状态并将当前地址替换为首页。首次登录仍可打开用户明确访问的链接，目标须通过当前账号核验。离开 Chat 后完成的列表读取不再写回浏览器地址、会话记录或滚动位置。

**为什么把位置按目标保存？** 同一账号可以同时维护多条会话。恢复依据已加载的原目标，把草稿和历史位置带回正确的执行通道。

---

## 6. API / 事件需求与状态矩阵（拟议，待后端结构核对）

### 6.1 完整保留的现有基线接口（迁移期零破坏）

- **认证与能力**：`GET /api/me`（携带 `user.features` 与 `nativeUserInputProtocolVersion`）、登录/注册/退出。
- **端点与安装**：`GET /api/agents`、`DELETE /api/agents/{agentID}`、`POST /api/bridge-tokens`、`POST /api/agents/{agentID}/repair-token`、`GET /install.sh`、`GET /downloads/codex-bridge-{os}-{arch}`、`GET /api/agents/connect`。
- **1:1 对话**：`GET/POST/DELETE /api/sessions*`、`GET /api/sessions/{sid}/messages`、`GET /api/sessions/{sid}/runs`、`WSS /ws/chat?sid=...`。
- **多 Agent 编排**：`GET/POST/PATCH/DELETE /api/orchestrations*`、`GET/POST /api/orchestrations/{runID}/prompts`（同时承担终态追问、运行中动态实时指令与投递记录查询；底层持久化在 `orchestration_messages` 表）、`POST /api/orchestrations/{runID}/cancel`、`POST /api/orchestrations/{runID}/usage-sync`、`POST /api/orchestrations/{runID}/share`、`GET /api/orchestrations/{runID}/events`、`GET /api/orchestrations/{runID}/progress`、`GET /api/orchestrations/{runID}/stats`、`GET /api/usage/overview`、`WSS /ws/orchestrations?runId=...`。
- **模型预设与官方目录**：`/api/cli-config/presets*`、`/api/agents/{agentID}/cli-config/*`、`/api/agents/{agentID}/cli-config/official-models`。
- **个人 MCP / Skill / 通知与分享**：`/mcp`、`/api/automation/*`、`/skills/*`、`/api/shares/*`、`/api/public/shares/*`、`/api/admin/*`。

### 6.2 拟议新增 / 增量 HTTP 接口 `(拟议，待后端结构核对)`

| 方法与路径 `(拟议)` | 目标切片 | 用途与关键字段（均保持向后兼容） | 写契约 / 错误码 |
| --- | --- | --- | --- |
| `GET /api/inbox` | S1 | 聚合当前用户跨机器、1:1 对话与编排运行的待处置项：`items[]`（`id`, `kind`: `approval\|native_question\|recovery\|audit_failure\|notification`, `priority`, `unread`, `resolved`, `machineId`, `threadOrRunId`, `surface`, `summary`, `expiresAt?`, `executionEpoch?`, `instanceId?`）、`counts`。*实现注意*：因未决审批与原生提问驻留 Bridge 内存（不落 SQLite），Hub 需对在线 Bridge（`automationInteractions >= 1`）做有界扇出/短期缓存聚合。 | Cursor 分页；严禁越权跨用户返回。 |
| `POST /api/inbox/{id}/ack-read` | S1 | 仅标记已读，不改变审批/问题业务解决态（分离 Unread 与 Unresolved）。 | `Idempotency-Key` |
| `GET /api/sessions/{sid}/stats` | S1 | 1:1 Chat 只读逐轮消耗与上下文统计，返回与编排同构的 `{ summary, usageState, unknownTurnCount, contextLatest, compactionEvents, turns[] }`（基于既有 `runs.usage_json` / `messages.usage_json` 投影）。 | 20s 服务端超时保护；未知字段返回 `null`。 |
| `GET /api/orchestrations/{runID}/stats` *(增量)* | S1–S2 | 保留所有旧字段，增量追加 `usageState`、`unknownTurnCount`、`partialTurnCount`、`knownCostCallCount`、`contextLatestBySlot`、`compactionEvents[]`、`turns[]`。 | 需将 `native-context-compaction` 纳入稀疏索引谓词。 |
| `GET /api/usage/overview` *(增量)* | S1–S2 | 保留无 `limit` 与 `limit=1` 游标分页；新增 `surface=orchestration\|chat\|all`、`groupBy=machine\|project`；停止丢弃全未知用量的 Run，新增 `usageState`、`unknownRunCount`。 | 不透明 `cursor`；不破坏旧消费者。 |
| `POST /api/machines/enrollments` | S2 | 签发两命令接入包：`{ enrollmentId, expiresAt, permissionProfile, installCommand, enrollCommand, legacyLinkCommand, permissionProfiles[], status }`；token 不入 URL query。 | `201 Created`；`Idempotency-Key`。 |
| `GET /api/machines/enrollments/{id}` | S2 | 实时接入监听轮询兜底：`status: pending\|consumed\|probing\|ready\|expired\|revoked`、`machineId?`、`discoveredRuntimeCount?`。 | 只读本人签发记录。 |
| `GET /api/machines` & `GET /api/machines/{id}` | S2 | 机器 → 目录 → 已发现运行时统一读模型（兼容聚合历史 `agents` 行）：`livenessState`、`adminState`、`permissionProfile`、`activeRunCount`、`projects[]`、`runtimes: DiscoveredRuntime[]`。 | 离线仍保留最近一次成功探测快照。 |
| `POST /api/machines/{id}/runtimes/refresh` | S2 | 触发 Bridge 有界重新探测，返回 `202 Accepted { probeId, status: "queued" }`；冷却防抖，失败不抹除健康事实。 | `429` 冷却保护、`machine_offline`。 |
| `POST /api/machines/{id}/drain` / `undrain` / `rotate-credential` / `revoke` | S2 | 管理态流转（不覆盖在线观测态）；`rotate-credential` 绑定原 `machineId` 保连续性。 | `Idempotency-Key` + `If-Match`（`409 version_conflict`）。 |
| `POST /api/threads/{sid}/recovery` & `POST /api/orchestrations/{runID}/recovery` | S2 | 原生会话缺失（`native_thread_missing` / `recovery_required`）时由用户显式选择 `retry_resume` 或 `start_new_generation`（保留旧代次只读）。 | 禁止隐式新建；返回新代次号。 |
| `GET /api/approvals/{id}` & `POST /api/approvals/{id}/respond` | S2 | 统一审批查询与幂等响应（替代仅靠乐观 WS 帧）：强制校验 `submissionId`、`executionEpoch`、`instanceId`、`expiresAt`。 | `approval_expired`、`stale_epoch`、`already_resolved`、`policy_denied`。 |

> **拟议 `DiscoveredRuntime` 关键结构 `(拟议，待后端结构核对)`**：包含 `runtimeId`、`provider`、`displayName`、`adapterKind`（`codex-app-server | codex-exec | claude-stream-json | acp-adapter | detected-only`）、`availability`、`version`、`binarySource`、`authState`（`authenticated | unauthenticated | unknown`）、`schedulable`、`capabilities`（`nativeResume`, `interactiveApproval`, `structuredUserInput`, `liveSteer`, `perTurnUsage`, `contextOccupancy`, `mcpInjection`, `skillLoading`, `strictWorkspaceSandbox`，均取值 `supported | partial | unsupported | unknown`）、`mcpCompatibility`、`skillCompatibility`、`workerRecursionIsolated`、`lastProbedAt`、`lastHealthyAt`、`probeError`。

### 6.3 拟议协议帧与实时事件信封 `(拟议，待后端结构核对)`

- **Bridge ↔ Hub 反向 WS 增量帧**（沿用 `internal/protocol.Envelope`）：
  - `register` / `heartbeat` 增量字段：在 `PB-02` 已落地的 `runtimeDiscovery: { version: 1, detected: [] }` 基础上渐进演进为完整 `os`、`arch`、`sandboxSupport: { landlock, reason? }`、`runtimes: DiscoveredRuntime[]`、`activeRunCount`、`runtimeDigest`。
  - `runtime_probe_request`（Hub → Bridge：`{ probeId, forceRefresh? }`）与 `runtime_probe_result`（Bridge → Hub：`{ probeId, probedAt, runtimes[], warnings[] }`）。
  - `machine_admin_state`（Hub → Bridge：`{ adminState, reason? }`）。
  - `approval_sync` / `approval_snapshot` / `approval_status` / `approval_decision`：编排侧已在 `internal/protocol/automation_interactions.go` 与 `internal/bridge/automation_approvals.go` 存在（S1 由 Hub 透出给浏览器）；S2 仅需增量补齐 `expiresAt`/`stale_epoch` 及 1:1 Chat 对称同步。
  - `prompt_complete` 与 `turn.usage` 增量遥测字段：`usageState`、`apiCallCount`、`reasoningTokens`、`contextUsedTokens`、`contextPeakTokens`、`contextWindowTokens`、`contextWindowSource`（未知显式 `null`）。
- **Hub → Browser 事件信封**（对齐附件附录 A.2 `{ event_id, cursor, type, resource_type, resource_id, resource_version, occurred_at, payload }`，支持现网 WS 承载与未来 SSE 无缝切换）：
  - 新增/统一事件：`enrollment.updated`、`machine.state_changed`、`runtime.updated`、`inbox.created` / `inbox.resolved`、`approval.status_changed`、`thread.recovery_required`、`usage.turn_recorded`、`usage.context_progress`、`automation.notification_updated`。
  - 断线重放规则：浏览器按 `event_id` 去重、按 `resource_version` 防旧帧倒退；若游标超出窗口收到 `snapshot_required`，自动拉取资源快照并保留当前输入框草稿，**绝不自动重发未确认的审批或提问提交**。

### 6.4 核心状态矩阵

#### 矩阵 A：机器在线观测态 × 管理策略态

| 在线态 (`livenessState`) | 管理态 (`adminState`) | UI 徽标 | 允许新派运行？ | 活跃运行行为 | 主要操作 |
| --- | --- | --- | --- | --- | --- |
| `pending` | `active` | 等待首次连接 | 否 | 无 | 复制命令 2 · 取消注册 |
| `online` | `active` | 在线 · 就绪 | 是（受运行时门禁约束） | 正常执行 | 重新探测 · 修复 · 排空 |
| `online` | `draining` | 排空中（N 运行中） | 否（`machine_draining`） | 正常完成 | 恢复接单 · 查看活跃运行 |
| `suspect` | `active` / `draining` | 心跳延迟（核对中） | 否 | 等待重连宽限（不盲目重派） | 查看诊断 |
| `offline` | `active` / `draining` | 离线 | 否（`machine_offline`） | 进入宽限结算/核对；历史可读 | 修复命令 · 查看最后在线 |
| `reconciling` | `active` / `draining` | 恢复核对中 | 否 | 对齐本地日志与原生会话 | 等待收敛 · 查看恢复状态 |
| *任意* | `disabled` | 已停用 | 否 | 排空或只读 | 启用 · 修复 |
| *任意* | `revoked` | 已撤销 | 否（`unauthenticated`） | 已断开；历史只读留档 | 重新接入 · 软删除 |
| *任意* | `deleted` | *（活跃列表隐藏）* | 否 | 历史只读归档 | 仅历史检索可见 |

#### 矩阵 B：运行时可用性 × 权限模式安全门禁（含 ACP & MCP 诚实边界）

| 运行时状态 / 能力 | `review-required` 机器 | `strict-workspace` 机器 | `auto-execute` 机器 | MCP / Skill 状态 | UI 处置规则 |
| --- | --- | --- | --- | --- | --- |
| `ready` 且 `interactiveApproval=supported`（Codex `app-server` / Claude `stream-json`） | ✅ 可调度 | ✅ 可调度（需 Linux Landlock 通过） | ✅ 可调度 | `verified`（托管防递归已验证） | 绿标「就绪」+ 完整能力胶囊 |
| `ready` 且 `interactiveApproval=unsupported`（如 `codex-exec`） | ❌ **阻断**（`policy_denied`） | ✅ 可调度 | ✅ 可调度 | `verified` | 琥珀标「不支持浏览器审批 · 仅自动/严格模式可用」 |
| `ready` 且 `interactiveApproval=unknown`（未验证权限回调的 ACP） | ❌ **阻断**（fail-closed） | ⚠️ 仅当纳入 Landlock 包装且显式启用 | ⚠️ 需显式风险确认 | ❌ **`unsupported` / `unknown`** | 琥珀标「审批未验证 · 暂不兼容 Hub MCP」 |
| `ready` 且经 `initialize` 实测 `interactiveApproval=supported` 的 ACP | ✅ 仅 1:1 交互（若 `loadSession=false` 则标仅单次且禁静默重建） | ⚠️ 需验证包装 | ✅ 仅 1:1 | ❌ **`unsupported`**（不展示 MCP/Skill 注入） | 展示实测能力位；绝不假定与现有 MCP 兼容 |
| `detected`（`detected-only`：Gemini CLI / OpenCode / Pi / CodeBuddy / Antigravity） | ❌ 阻断 | ❌ 阻断 | ❌ 阻断 | ❌ `unsupported` | 中性标「已检测到 · 暂未适配」，可见但不可选 |
| `incompatible` / `auth_required` / `permission_denied` / `unknown` | ❌ 阻断 | ❌ 阻断 | ❌ 阻断 | 跟随适配基线 | 标出确切错误码（`runtime_incompatible` / `authentication_required` 等）与本机排查指引，绝不索取凭据上传 |

#### 矩阵 C：MCP / Skill / 邮件通知就绪矩阵

| 维度 | 状态枚举 | UI 呈现与护栏 |
| --- | --- | --- |
| **个人 MCP Token** | `active` · `revoked` · `automation_disabled` | 仅 `active` 显示完整配置模板与 AI 提示；`revoked` 隐藏旧配置并提供重新生成。 |
| **机器端 MCP 托管就绪** | `verified (v>=1, isolated)` · `upgrade_required (v=0)` · `unsupported_runtime` | 仅 `verified` 接受 MCP 编排；旧 Bridge 直链修复命令；ACP/未适配运行时明示不支持。 |
| **Skill 分发与加载** | `not_installed` · `installed_checksum_ok` · `load_verified` · `load_unconfirmed` | 严禁将 GitHub 下载校验成功呈现为“模型已自动触发加载”。 |
| **邮件通知投递模式** | `disabled` · `preview` · `smtp_ready` | `background-mail` 必须满足 `smtp_ready && savedEmail && completionEnabled && attentionEnabled`；`preview` 强制醒目标注「仅本地预览，不发真实邮箱」。 |

#### 矩阵 D：线程 / 运行 / 审批 / 提问交互状态矩阵

| 交互对象 | 关键状态流转 | 断线 / 刷新 / 过期 UI 守卫 |
| --- | --- | --- |
| **对话线程（Thread）** | `unbound` → `bound` → `active` ↔ `idle/leased`；异常 → `recovery_required` | 续发复用 `sid` + `remote_thread_id`；`recovery_required` 仅提供显式人工恢复按钮，禁止静默新建。 |
| **协作运行（Run）** | `queued` → `running`（可并存 `waiting_approval` / `waiting_input` / `reconnecting`）→ `canceling` → `completed` / `failed` / `canceled`；失联未确认 → `unknown_outcome` | `completed` 与 `verifier.verdict` 分栏展示；`unknown_outcome` 禁止自动重派；终态追问走 `POST /api/orchestrations/{runID}/prompts`。 |
| **权限审批（Approval）** | `pending` → `submitting` → `confirming` → `approved` / `denied` / `expired` / `stale_epoch` / `process_exited` | 断线锁灰进 `confirming`，重连发 `approval_sync` 核对，**0 自动重发**；过期或旧 epoch 转只读。 |
| **原生结构化提问（v3）** | `pending` → `submitting` → `queued` / `confirming` → `delivered` / `closed` / `not_sent` | 沿用 `frontend/src/app/lib/userInput.ts` 仅在 `sessionStorage` 记 pending submissionId、不存答案明文、Bridge `instanceId` 变更即作废。 |

---

## 7. 逐轮真实 Token 与可读数据图口径

### 7.1 现网统计审计与必须修复的违规清单

ProofBuddy 已具备双 CLI 缓存归一化（`internal/bridge/usage_ledger.go:parseCodexUsageLog`、`parseClaudeUsageLog`）、多模型供应商总账防重复计费（`internal/bridge/orchestration_usage.go:normalizeNativeUsage`）、读时参与者归因与 ADR-023 模型恢复（`internal/hub/orchestration_worker_usage.go:enrichOrchestrationUsageTimeline`、`internal/hub/orchestration_verifier_usage.go:enrichVerifierUsage`）、`limit=1` 渐进游标加载（`frontend/src/app/lib/useUsageOverview.ts:useUsageOverview`）以及已解析 `Limit.Context` 的目录缓存（`internal/modelcatalog/catalog.go:Model`）。但代码审计发现四类必须纠正的违规与缺口：

1. **违反「未知不可冒充零」**：
   - `frontend/src/app/lib/roundModelUsage.ts`（`amount()` 将 `undefined/NaN` 强转 `0`，且遇到全空条目直接 `continue` 静默丢弃）、`frontend/src/app/lib/workerUsage.ts`（`workerMetric` 缺失返回 `0`）、`frontend/src/app/lib/usageOverviewPages.ts`（非有限值归 `0`）；
   - `frontend/src/app/pages/OrchestrationStatsPage.tsx`（及 `AdminUsagePage.tsx`、`AdminUserUsagePage.tsx`）在全部模型未定价且 `costKnown === false` 时错误渲染 **`$0.00*`**；
   - `internal/hub/orchestration.go` 中全未知用量的 Run 在 `/api/usage/overview` 被跳过隐藏，且历史空估计占位符导致“部分未知”被展示为精确总额。
2. **1:1 Chat 遥测缺失与 CLI 硬编码错误**：
   - Hub 已在 `internal/hub/ws_bridge.go:handlePromptComplete` 持久化并经 `/messages` 与 `/runs` 返回 `usageJson`，但 `frontend/src/app/pages/Workspace.tsx:Workspace` 完全忽略该字段；
   - `internal/bridge/session.go` 在自动续跑恢复时直接覆盖首次尝试的 `Usage`，且失败/取消未保留已消耗用量；`internal/bridge/acp_runner.go` 尚未上报任何用量；
   - `internal/store/admin_analytics.go` 对所有 1:1 Chat 行硬编码 `CLI = "codex"`，导致非 Codex（如 Claude ACP）会话被错误执行 Codex 缓存扣减。
3. **违反「上下文占用 ≠ 消耗」且缺逐轮时间序视图**：
   - `internal/bridge/appserver_usage.go:appServerUsageAccumulator` 仅输出累加值，丢弃了末次单调用 `Last` 与 `modelContextWindow`；`internal/bridge/orchestration_usage.go` 累加同轮全部 `assistant` 消息，丢弃了末条单调用上下文与 `modelUsage[].contextWindow`；
   - `internal/store/orchestration_usage.go` 的稀疏索引谓词未包含 `category='native-context-compaction'`，统计页拿不到压缩标记；
   - 现有 `RoundModelUsageCharts` 仅聚合“整轮协作周期（Round）”，无法查看“逐次 Turn 调用”的消耗与上下文水位演进。
4. **文档基线过时**：`docs/features/orchestration-usage-overview.md` 仍允许前端把缺失历史用量显示为 `0`，须在实施阶段按本规格修订。

### 7.2 逐轮计量公式（A. 消耗口径 vs B. 上下文窗口占用口径）

最小计量单元为一个 **Turn**（1:1 中一次用户提问→回复；编排中一个 `turnId` 的单次 Agent 或 Verifier 调用），单 Turn 内因工具循环可能包含 $k \ge 1$ 次底层 LLM API 调用。

#### A. 消耗口径（Consumption / Billing — 流量累计维度，所有原子字段可空 `int64 | null`）

| 字段 | 归一化与完整性规则 |
| --- | --- |
| `inputUncachedTokens` | **未缓存新输入**。Codex/OpenAI（含缓存口径）：仅当 `raw.input_tokens` 与 `raw.cached_input_tokens` 同时存在时取 $\max(0, \text{raw.input} - \text{raw.cached})$（若中转漏报缓存字段则两项皆 `null` 且 `usageState='partial'`；本地账本已归一记录严禁二次扣减）。Claude/Anthropic（加法口径）：直接取 `raw.input_tokens`，绝不扣减缓存读取。 |
| `cacheReadTokens` | 缓存命中读取。实测无命中为 `0`，适配器未上报为 `null`。 |
| `cacheWriteTokens` | 缓存写入。实测无写入或模型无该机制为 `0`，未上报为 `null`。 |
| `cacheTokens` | 紧凑汇总衍生值：仅当 `cacheReadTokens` 与 `cacheWriteTokens` 均非 `null` 时相加；单侧缺失时置 `null` 并给 `partialCacheTokens` + `cacheComplete: false`（Tooltip 与明细表始终保留读/写拆分）。 |
| `outputTokens` | 模型生成总输出。 |
| `reasoningTokens` | 推理/思考 Token。**严格作为 `outputTokens` 的子集，严禁二次加总入 `totalConsumedTokens` 或单独堆叠成独立柱段**，仅在 Tooltip 与表格中标注如 `1,200（含思考 840）`。 |
| `totalConsumedTokens` | 跨本轮 $k$ 次 API 调用求和 $\sum_{j=1}^{k} (\text{inputUncached}_j + \text{cacheRead}_j + \text{cacheWrite}_j + \text{output}_j)$。仅在 `usageState === 'measured'` 时输出精确值；`partial` 时置 `null` 并返回 `partialConsumedTokens` + `isComplete: false`；`unavailable`/`unsupported_runtime` 时两者皆 `null`。 |
| `costUsd` / `knownCostUsd` | 来源优先级：`provider_reported`（供应商实报权威）`>` `catalog_estimated`（`models.dev` 上下文阶梯费率 `>` 内置官方目录，严禁模糊匹配）`>` `provider_unallocated`（防多模型总价重复计费）`>` `mixed` `>` `unknown`。全无定价时 `costUsd = knownCostUsd = null`，显示 **`—`**；部分定价时显示 **`≥ $X.XXXX*`**。 |

#### B. 上下文窗口占用口径（Context Window Occupancy — 瞬时水位维度，独立图表与纵轴）

**为何 5 步工具调用的一轮中「消耗 ≈ 5 × 上下文占用」？**

设某 Turn 内 Agent 连续执行 5 步工具调用（读文件 → 检索 → 编辑 → 跑测试 → 总结），5 次单调用的 Prompt 体积依次为 `40K, 46K, 52K, 58K, 64K`，每次输出 `1K`：
- **本轮消耗（流量积分）** = 5 次调用之和 = `(40+46+52+58+64)K + 5K = 265K tokens`（缓存命中按折后价重复累加；执行上下文压缩本身还会新增一次额外消耗）。
- **本轮上下文占用（瞬时水位）** = 本轮**最后一次 API 调用（$j=k$）**的单次 Prompt 体积 = **`64K tokens`**（受模型窗口上限约束，压缩后会锯齿状骤降）。
- **缓存读取的双重角色**：在上下文占用中，`cacheReadTokens` 与未缓存输入、缓存写入同等占据物理窗口；在计费消耗中，`cacheReadTokens` 单独低价计费并在多步调用中累加。

| 字段 | 精确定义与来源优先级 |
| --- | --- |
| `contextUsedTokens` | 本轮末次单调用 Prompt 体积：$\text{lastCall.inputUncached} + \text{lastCall.cacheRead} + \text{lastCall.cacheWrite}$。**缺失单调用快照时必须返回 `null`，禁止用多步累加值替代。** |
| `contextPeakTokens` | 可选，本轮内 $\max_{j=1..k}(\text{promptTokens}_j)$，用于捕捉轮内自动压缩前的峰值压力。 |
| `contextWindowTokens` | 窗口上限解析优先级：① Runtime 实报（Codex `model_context_window` / Claude `modelUsage[m].contextWindow`）→ ② 经审核预设覆写（`ClaudeContextWindow`）→ ③ `modelcatalog.Default.Lookup(model).Limit.Context` → ④ 未知则返回 **`null`**（严禁静默假设 128K/200K）。 |
| `contextOccupancyPct` | 仅当 `contextUsedTokens != null && contextWindowTokens > 0` 时计算百分比；任一缺失则 **`null`**。 |
| `compactionEvents[]` | 关联 `bridge.note`（`category='native-context-compaction'`）与原生自动压缩事件，记录 `afterTurnId`、`workerSlot`、`trigger`、`status` 与压缩前后水位。 |

#### C. 诚实缺失状态机与视觉编码铁律

- **`usageState`**：`measured`（完整实测）｜`partial`（部分分量/部分轮次缺失）｜`pending_sync`（原生账本排队同步中）｜`unavailable`（原生日志缺失/旧版无快照）｜`unsupported_runtime`（如 `echo`、无用量 ACP 适配器）。
- **`modelSource`**：`native`（实报/原生日志证据）｜`configured`（不可变预设/图绑定）｜`inherited`（同图验证器继承）｜`unresolved`（关联 ADR-023 `modelRecoveryStatus`，绝不猜模型）。

| 数据状态 | 柱状图（Bar） | 折线图（Line） | 明细表（Table） | KPI 卡片 / 合计 |
| --- | --- | --- | --- | --- |
| **实测为 `0`**（`measured`） | 2px 极细实线基线，Tooltip 显示 `0` | 落点 `0` 并连线 | `0` | `0` |
| **未知 / 不支持 / 同步中**（`null`） | **斜纹填充（hatch）+ 虚线框占位柱**（固定 16% 视觉高度，不按 0 画），Tooltip 注明原因 | 传 `null` + `connectNulls={false}` **显式断线**，X 轴基线置空心 `?` | `—` + 微标签（`未上报` / `同步中` / `不支持`） | 全未知显示 **`—`（未知）**，绝不显 `0` 或 `$0.00*` |
| **混合（已知 + N 轮未知）** | 已知实柱，未知斜纹柱 | 未知处断线；累计模式在未知点后切为虚线并标 `≥` | 已知精确值，未知 `—` | 显示 **`≥ 128.5K*`** + 必显横幅：**“包含 N 轮未知用量，当前合计为已知下界（≥），非完整总额”** |
| **费用未知 / 部分已知** | 未知不画 0 元柱 | 未知断线 | 全未知 `—`；部分已知 `$X.XXXXXX*` | 全未知 **`—`**；部分已知 **`≥ $X.XX*`** |

### 7.3 两层可读图表与明细表套件

1. **第一层 · 工作区轻量微遥测（物理分离双胶囊）**：
   - **顶栏双胶囊**：左侧「消耗胶囊」（`消耗 ≥142.3K · $0.84*`，全未知显 `消耗 —`），右侧独立分隔「上下文水位胶囊」（单聊显 `上下文 64K/200K · 32%` + 36px 细条，`<70%` 绿 / `70–85%` 琥珀 / `>85%` 红，未知为虚线 `上下文 —`；多 Agent 显最高压力槽位，点击弹层分列各常驻槽位）。
   - **每轮消息底栏**：桌面一行静音等宽信息（`[模型 + 来源点] · 消耗 18.2K (输入 1.4K · 缓存 15.6K · 输出 1.2K) · $0.031 | 上下文 32%`）；手机折叠为 `18.2K · $0.03 · 上下文 32%`，点击展开完整读/写/思考/API 调用次数。
2. **第二层 · 完整分析套件（Inspector「用量」页签 + `/usage` 与 `/orchestrate/stats`）**：
   - **顶部双分区 KPI + 完整性/恢复横幅**：A 区「累计消耗」（总消耗、未缓存输入、缓存含读/写副标、输出含思考副标、费用、调用数与耗时）与 B 区「当前上下文窗口」（独立卡片 + 常驻口径说明：“上下文占用为单次调用水位，不等于多步调用累计消耗”）。
   - **Chart 1 · 逐轮 Token 消耗图**：支持 `柱状图 / 折线图`、`逐轮调用 (Turn) / 协作周期 (Round)`、`按类型堆叠 (未缓存输入 / 缓存读 / 缓存写 / 输出) / 按模型或槽位`、`单轮增量 / 累计趋势` 四组 `≥ 44px` 切换按钮；保留 `minWidth: Math.max(300, points.length * 48)` 横滚、紧凑 `K/M/B/T` Y 轴与千分位 Tooltip（分割线下方附“该轮末次上下文占用”供对照而不混轴）。
   - **Chart 2 · 上下文窗口占用轨迹图（独立卡片与独立纵轴）**：纵轴 `0%–100%`（`70%`/`85%` 参考线；窗口上限未知时自动切为原始 Token 数纵轴并标“上限未知”）；多 Agent 按常驻槽位分绘独立折线（独立 Verifier 仅散点或筛选，不连入 Worker 折线）；在 `compactionEvents` 位置绘 Recharts 垂直虚线标记压缩回落。
   - **Chart 3 · 模型与槽位贡献对比条 + 10 列精确明细表**：在 `frontend/src/app/components/RoundModelUsageCharts.tsx:RoundModelUsageCharts` 基础上增加 `按模型 / 按槽位` 切换；Token 与 Cost 双独立比例尺；10 列明细表（`轮次`、`槽位/CLI`、`实际模型与来源`、`未缓存输入`、`缓存读`、`缓存写`、`输出(含思考)`、`消耗合计`、`上下文占用(淡色区隔列)`、`费用与来源`），手机端自动切换为可展开紧凑卡片；提供「复制 CSV / 复制 JSON」（未知导出空值/`null` + `usageState`，永不导出 `0`；兼容 Android WebView 剪贴板优先）。
   - **Chart 4 · 跨机器 / 跨项目 / 跨会话总览（`/usage`）**：复用 `useUsageOverview.ts` 的 `limit=1` 渐进游标加载与 25s 单页超时重试，扩展支持 `全部 / 1:1 对话 / 多 Agent 编排` 与 `按机器 / 按项目` 切换，保留全未知用量会话并在每日趋势 X 轴对含未知轮次的日期加警示圆点。

---

## 8. 端到端验收计划（Exit Gates）

### 8.1 视口几何与 Android 宿主门禁（Playwright + Android 实机/模拟器）

- [ ] **Desktop Wide（`1440×900`）**：三栏均可拖拽与键盘调节（`ArrowLeft/Right`、`Home/End`），中央阅读区恒定 `≥ 480px`，刷新保留栏宽。
- [ ] **Desktop Compact（`1024×768`）**：打开右侧 Inspector 时左栏自动折叠为 `52px` 图标条，中央阅读区恒定 `≥ 560px`，无按钮截断或重叠。
- [ ] **Phone Portrait（`390×844`）**：零横向溢出；所有可交互控件热区 `≥ 48px`；输入框字号 `≥ 16px` 防自动缩放；Chat 与 Orchestration 均具右下 `48×48` 回底按钮。
- [ ] **Phone IME 压缩（`390×400`）与横屏（`844×390`）**：
  - 含 ACP `TakeoverHint` 的活跃 1:1 对话下，主时间线可视高度 **`≥ 120 CSS px`**。
  - 同时含形式化证明 + 待审批 + 待答原生提问（v3）的活跃编排下，主时间线可视高度 **`≥ 120 CSS px`**（干预区保持单槽折叠胶囊；点开全高 `MobileSurface` 关闭后滚动位置与草稿完好，发送/审批键 `≥ 48px` 可触达）。
- [ ] **Android 单系统 WebView 宿主**：API 30+ 零双重 Safe-Area 留白；返回手势逐层解退 `IME → 顶层 dialog → SPA 路由 → 退出`（无弹窗未关直接退 App）；`fontScale = 1.5×` 无文案截断；导出通过剪贴板/第一方 HTTPS 端点无断链 `blob:`；普通 Chat/默认运行网络瀑布中零 `@xyflow/react` 与 `recharts` chunk；Release APK 遵守 5 MiB 预算，真实机型 RSS 单独留证（未测真机显式标为未验证）。

### 8.2 连续性、安全干预与能力诚实门禁

- [ ] **R8 连续性与草稿隔离**：1:1 切换会话/旋转屏幕/刷新后各目标草稿互不串味，发送复用原 `sid`（零意外 `POST /api/sessions`）；多 Agent 终态追问调 `POST /api/orchestrations/{runID}/prompts`，仅显式 `+ 新建协作` 调 `POST /api/orchestrations`；模拟 `recovery_required` 时弹出人工恢复卡且零自动新建请求。
- [ ] **跨运行 Inbox 与审批/提问竞态**：后台运行 A 触发阻塞审批、当前运行 B 触发提问时，Inbox 徽标显示 `2`，从 Inbox 处置或跳转后返回 B 不丢失 B 的输入草稿与已选多题选项；提交中 WS 断开立即锁灰进 `confirming`，刷新走 `user_input_sync` / `approval_sync` 且 **0 重复提交帧**；`expired` / `stale_epoch` / Bridge `instanceId` 变更后卡片锁定只读。
- [ ] **两条命令接入与能力诚实**：单/零 CLI 机器可通过 2 命令成功上线并展示实时探测结果；`review-required` 机器下 `interactiveApproval !== 'supported'` 的运行时被禁选（零假审批开关、零静默放行）；未验证 ACP 与 `detected-only` CLI 均标 `mcpCompatibility: unsupported/unknown` 且不展示 MCP/Skill 伪注入入口；`strict-workspace` 严格按 `user.features` 放量开关门控，在已放量 Linux 可选、在 macOS 诚实提示不支持 Landlock。

### 8.3 逐轮用量口径与形式化证明门禁

- [ ] **未知 ≠ 0 回归**：构造含 1 轮 `measured` + 1 轮 `unavailable` + 1 轮全未定价模型的 Fixture，验证柱状图出现斜纹占位柱、折线图 `connectNulls={false}` 断线、顶部出现 `≥` 下界横幅、全未定价费用显示 `—`（**零 `$0.00*`、零假 `0` 柱**）、CSV/JSON 导出未知为 `null`/空值。
- [ ] **上下文占用 ≠ 消耗回归**：构造单 Turn 5 次工具调用（消耗 `265K`，末次上下文 `64K/200K`）+ 1 次 `native-context-compaction` 的 Fixture，验证两项数据分居独立图表/卡片且压缩处出现垂直标记线；旧 Bridge 缺单调用字段时上下文水位诚实降级为 `—（端点版本需升级）`。
- [ ] **1:1 Chat 与总览一致**：1:1 聊天完成帧在顶栏与消息底栏渲染真实消耗与上下文；`/usage` 游标分页（`limit=1`）覆盖 Chat + Orchestration 且保留全未知会话，断页重试不重复计入。
- [ ] **形式化证明渐进披露**：`profile='default'` 零证明噪音；`profile='formal-proof'` 中英文无硬编码泄漏，390px 手机端清单顺畅纵滚无地图截胡，单层地图弹窗切换分支图/执行链正常返回。

---

## 9. Reviewer Q&A

**Q1：为什么不直接照搬附件（Kervlo）的 `Work / Projects / Autopilot / Team` 7 个一级导航？**

因为 ProofBuddy 当前真实后端是单 Go Hub + SQLite + 反向 WSS Bridge，尚未落库 `projects`、`requirements`、`deliveries`、`standing_assistant` 或 `dream_runs`。强推任务看板首页要么把 1:1 长单聊和形式化证明流程变繁琐，要么迫使前端堆砌假页面。选择 **Option B（S0–S2）→ B+（S3–S4）** 既让今天的所有真实能力（单聊、多 Agent、形式化证明、MCP、用量、Android）立刻收敛进统一壳层，又为后端逐步交付业务 Task/Project 预留了无需重写主画布的无痛升级位。

**Q2：前端把 1:1 对话和协作放进同一套工作台左栏，是否违背“不合并 `sessions` 与 `orchestration_runs`”的约束？**

不违背。左栏只是统一导航与筛选视图，底层数据模型、协议与连续性路径保持完全独立：1:1 对话继续走 `sessions` + `/ws/chat?sid=...` + `remote_thread_id`，多 Agent 协作继续走 `orchestration_runs` + `/ws/orchestrations` + `POST /api/orchestrations/{runID}/prompts`，并用清晰的图标、类型筛选与 Inspector 面板让用户一眼分辨两者。

**Q3：为什么必须区分“用户任务段 / 计划与证明清单项 / 内部执行链节点”三层“任务”？**

现有代码里 `orchestration_tasks` 实际是单次协作内部的图执行步骤（`planner/worker/integrator/reviewer`），而用户口中的“任务”既可能指一次追问目标，也可能指证明义务或未来 Kervlo 的跨运行业务 Task。如果不把内部图节点明确降级命名为“执行链步骤（次级诊断）”，后续接入真正带依赖图与验收门的业务 `Task` 时会出现严重概念撞车。

**Q4：为何把「未知用量不可冒充零」与「上下文占用 ≠ 消耗」提升为硬门禁？**

在多步工具调用与多模型协作下，将 5 步工具循环的累计输入 `265K` 误当上下文占用会误导用户以为窗口将爆，而把缺上报的第三方中转站/ACP 轮次强转 `0` 或 `$0.00*` 会直接扭曲实验成本审计。拆分两套物理维度并显式标注 `null` / `≥` / `—`，是实验记录与成本核算可信的底线。

**Q5：新前端上线后，未及时升级私网 Bridge 的旧机器会坏掉吗？**

不会。遵守 `AGENTS.md` R9，S0 与 S1 绝大部分改动（统一壳层、移动端防压垮修复、前端假 `0`/`$0.00*` 清理、Action Inbox、编排浏览器审批回执透出、机器与 MCP 独立页、1:1 已有 `usage_json` 读取）仅更新 Hub 与嵌入前端即可生效；S2 中依赖私网 Bridge 升级的新能力（机器级身份与手动刷新、真实 ACP `initialize` 探针、单调用 `contextUsedTokens`、1:1 Chat `approval_sync`）均通过协议能力位协商，旧 Bridge 自动走可读降级提示并附带一键修复命令，不强制停机或自动升级私网端点。

**Q6：企业企微、自主协调 / Dreaming 与 PostgreSQL 切换何时进入前端？**

三者全部作为 **S4 条件性依赖**：只有在对应企业合规授权与后端真实契约验收通过、并由 Hub `/api/me` 显式下发能力标志后才激活对应入口。同时前端从 S0 起即采用不透明游标字符串、统一事件流适配层与 `Idempotency-Key`，确保未来后端即使从 SQLite 迁至 PostgreSQL + SSE，前端亦无需重写状态与页面逻辑。
