# ProofBuddy 多 Agent 重构验证记录

## Linux ARM64 实机与本地 Hub

| 验证 | 执行与断言 | 结果 |
| --- | --- | --- |
| ACP 恢复与审批 | `go test ./internal/bridge -run '^Test(ACP|MapACP)' -count=1`。夹具覆盖已存 ID、适配器无 session/load、拒绝或允许的选项缺失、永久选项和重复选项 ID | 新恢复和审批用例在修改前复现问题，修复后定向测试通过 |
| 两条命令与零 CLI | 在隔离测试 HOME 和临时 Hub 上，由 `POST /api/bridge-tokens` 生成 `installCommand`、`connectCommand`，按序运行后查询 `GET /api/agents` | Bridge 在线、`runtimeDiscovery.detected=[]`，无 Codex/Claude 执行能力 |
| 两条命令与单 CLI | 同样的测试环境只把机器现有的 `agy` 链接进 PATH。执行两个命令后查看端点能力 | Bridge 在线、`detected=["antigravity"]`。此结果证明自动发现 |
| 原生 Codex 恢复 | 本机 Codex CLI 0.172.0。在临时目录使用只读沙箱运行 `exec --json`，再用首次返回的明确 ID 运行 `exec resume`。首轮要求记住随机文本，次轮复述。断言原生 ID 相同、文本正确、两轮 input/output 为正 | 通过 |
| 前两节二进制 | Linux ARM64、Go 1.25.7，`CGO_ENABLED=0 go build`。测试安装器从临时 Hub 下载此二进制 | 主机架构及运行验证通过 |
| 运行中的被动发现 | `TestEchoBridgeEndToEnd` 在已连接的测试 Bridge 的 PATH 里添加一个候选二进制 | 下次心跳刷新显示，执行能力保持独立 |
| 机器 ID 并发首次启动 | `TestLoadMachineIDConcurrentFirstStart`，32 个同时启动的调用，重复 20 次 | 每组只有一个 ID，空状态保留并报错 |
| 初始基础能力竞态检查 | Linux ARM64 Go race detector，隔离 GCC、Bridge 状态/ACP、Hub 心跳、反向 WS 集成 | 通过 |
| 真实 Codex 逐轮接口 | 隔离 Hub、SQLite、Bridge 和 Codex 0.172.0 app-server。用 WebSocket 提问，关闭连接再问。将 Hub 的两轮输入/输出计数与原生日志的当轮增量逐项对比 | 通过。同一原生 ID，第一轮输入 16,453、输出 11，第二轮输入 16,488、输出 11 |
| Antigravity 原生 ACP | 本机 agy 1.5.20。分别用两个独立进程握手，探测 `sessionCapabilities.resume`，按保存的 ID 续接 | 通过。原生响应分别上报当轮消耗与上下文水位 |
| 同机两种聊天与重启续接 | 隔离 Hub 和实际 Bridge，明确创建 Antigravity 会话，验证常驻连问、重启 Bridge 后按同一 ID 续接。对比每轮 Hub 统计与原生 ACP 响应，验证同一机器的默认 Codex 聊天 | 通过。机器和原生线程 ID 未变，三轮总量为 11,085、11,207、11,461 |
| Antigravity 原生审批的真链路 | 初测确认本机 agy 的 `always-proceed` 配置在默认会话模式下仍会放行。加入机器能力门禁后，以隔离 HOME 的明确审批配置运行真实 Hub/Bridge，通过认证的聊天 WS 拒绝创建验证文件 | 通过。收到原生审批请求，拒绝后目标文件未创建。同一原生会话重启续接、逐轮对账及默认 Codex 同时通过 |
| 两条命令连接、重连和修复机器 | Linux ARM64，新 Hub 生成机器模式的两条命令。首次从无 CLI 的项目目录连接，随后在另一个目录重复连接。同 HOME 另建 Hub 账号并独立连接。关停原测试 Bridge 后用原端点生成修复命令 | 通过。重复连接保留机器、进程和原目录。账号隔离。修复复用原 Agent ID 和机器 ID |
| OptiPlex 实机复核 | Linux x86-64、Go 1.26.10，从 `7fdb530` 编译 Hub/Bridge。隔离 SQLite 和 HOME，从两个项目目录执行生成命令，再修复原机器 | 通过。工作目录、进程及机器身份续接，第二个账号隔离；额外的 Bridge、Hub、Store 和集成测试通过 |
| 桌面检查点两条命令回归 | 从 `fc4ced8` 编译 Linux ARM64 Hub/Bridge。在隔离 SQLite 和无 Agent CLI 的 HOME 中执行 Hub 生成的安装与连接命令，换目录重复连接，再修复原机器 | 通过。重复连接保留原进程和工作目录，第二个账号隔离，修复复用同一机器和 Agent ID |
| 四种平台构建及下载 | 从 `fc4ced8` 以 Go 1.25.7 构建 Linux 和 macOS 的 ARM64、x86-64 二进制。用隔离 ARM64 Hub 验证安装脚本包含四条下载路径，并逐项对照 HTTP 元数据、响应片段及本地二进制 | 四种构建均通过。下载 `HEAD` 返回 200，范围读取返回 206，内容长度、文件名及前 512 字节匹配。关联 Mac 当时不可达，原生 macOS 安装和连接待验收 |
| Web 与 MCP 同一能力投影 | 通过正式的 Web 端点及 MCP Go SDK 读取，比较两次更新后的实际字段与旧 `cli` 编排过滤 | 通过 |
| Bridge 替换后的持久尝试 | `TestBridgeReplacementFencesUncertainAttemptAndPreservesReadyGraph` 检查原实例重连、替换实例、原尝试标识、不确定状态和未发出的 ready 图 | 通过 |
| 同一 active 尝试与运行时冲突 | `TestDurableTaskDuplicateDoesNotCancelActiveAttempt`、`TestDurableTaskRuntimeMismatchFailsBeforeExecution` | 通过。重复派发不重启原任务，运行时冲突在实际执行前报错 |
| 原生 MCP 客户端 | `PROOFBRIDGE_TEST_REAL_CLIENTS=1`，使用 Codex 0.172.0 app-server 和 Claude Code 2.1.332，干净本机配置连临时 Hub | Codex 列出全部 24 项工具，包含项目知识检索；Claude Code 报告 Connected |
| 原生 Skill 自然语言激活 | `PROOFBRIDGE_TEST_REAL_SKILL=1`，在隔离配置下加载现有 Skill 并发起有界只读请求 | Codex 测试模型 `gpt-6.1-sol` 超时。改用已在实际聊天验证的 `gpt-6.2-sol` 后，Codex 自动加载 Skill 并调用 `proofbridge_get_context`、`proofbridge_list_endpoints`，13.2 秒内完成。Claude Code 已连接 MCP，模型侧仍需登录 |
| 三运行时持久编排 | 测试 Hub、同一真实 Bridge、真实 Antigravity 1.5.20 和 Codex/Claude 协议夹具。核对三方派发、原生审批后执行实际检查、ACP 用量、运行 ID 和跨轮的原生审查会话 ID | 通过。审查终端的结构化退出码为 `0`，首轮 ACP 用量为输入 `6600`、读缓存 `18977`、输出 `1996`。真实 Codex 加入同图的单独尝试在候选节点超时，Claude 未登录 |
| 三个真实 CLI 的同一任务图 | 使用真实 Codex、Claude Code 2.1.332、Antigravity 1.5.20 及隔离 Hub/Bridge，通过浏览器审批协议仅批准测试库的只读命令。此场景关闭规划工作区 | 两轮任务均完成，三个运行时上报原生用量。四个任务槽位各自保留相同原生会话 ID，需求升级沿用同一公共 `runId`。首轮通过独立核验，实际 Git 提交由所有者验收。次轮审查收到更新后的完整冻结快照，保留有效旧条目，排除旧正文和草案 |
| 项目需求与交付 | 同一隔离 Hub/Bridge 混合测试中，从实际 Git 仓库的已记录目录新建项目及需求，保存原生审查命令，提交指定 SHA 并由测试所有者验收。修订需求后显式续接 | 通过。原任务保留相同 `runId`，返回最初的原生审查会话。接口测试覆盖越权、并发修订、错误 SHA 及过期交付 |
| OpenCode 原生 MCP 与 Skill 同步 | Linux ARM64 的 OpenCode 2.4.3，两个本地 MCP 地址和受控本机模型端点。用新版清单重新打开同一个原生会话 | 通过。收到两个地址的真实 MCP 初始化；原生 Skill 工具前后读出两版正文；同一会话 ID 和原生审批保持有效 |
| OpenCode 网关用量对账 | 真实 OpenCode ACP 和用户提供的测试网关，模型 `gpt-6.1-terra`。分开检查原生响应及真实 Hub `/api/sessions/{sid}/stats`，中途重启 Bridge | 通过。原生样本测得 5,148 未缓存输入、17 可见输出、32 推理、总量 5,197。Hub/Bridge 实测回合记录了 22,426 缓存读取及准确总量；同一原生上下文续接，未改默认用户配置 |
| 同一网关的 Codex 与 Claude Code | 隔离配置使用 `gpt-6.1-terra`。分别用 Codex exec 和 Claude Code print 发出两条简短无工具请求。第二次调用明确指定第一次返回的原生 ID | 两个 CLI 均通过原生进程重启后的续聊并上报真实用量。Codex 两轮缓存读取 22,426、32,564，Claude Code 两轮输入 6,138、6,170。此行验证各自的独立原生入口 |
| 项目知识增量 | 运行实际 Hub、Bridge 和 Antigravity 1.5.20，经本地转发检查两轮真实 ACP 请求。Codex 和 Claude 为确定性协议夹具 | 通过。首轮含初始已批准正文，次轮仅带新正文和版本目录，草案始终未派发。保留同一 `runId` 和 Antigravity 原生 ID，首轮 Git 交付由所有者验收 |
| SQLite 升级与回退 | 从 Git `9e53806` 构建旧 ARM64 二进制，使用旧 Hub 和 `echo` Bridge 建立会话并做 SQLite 备份。升级 Hub，回退 Hub，再次升级，最后用旧 Hub 单独打开预升级备份 | 通过。旧 Bridge 重连，同一个 `sid` 持续写入。回退运行仍可读新旧聊天；再次升级保留新建的项目知识；备份仅含升级前历史。此用例以旧聊天及新增资料为主，未包含升级期间活跃的 v2 图 |
| Assistant 跨项目建议和续接 | 隔离 ARM64 Hub、SQLite、Bridge 与 OpenCode 2.4.3。同步带本机凭据引用的 MCP 地址，通过认证聊天 WebSocket 在两轮中各调用一次 `proofbridge_propose_project_route`，轮间重启 Bridge。模型请求由本地夹具应答，按 [OpenCode Code Mode](https://opencode.ai/docs/tools/#execute) 调用原生工具 | 两个建议分别指向指定项目和任务，保持同一 SID 和原生会话，明确拒绝后没有派发。Go 用例另用两台受控 Bridge 验证只有采纳才派发且重复采纳复用回执 |
| 任务提交回执与交付候选 | `TestProjectTaskContinuationUsesExplicitRevisionAndSameRun`、`TestProjectRecoversEmptyReservationWithAcceptedPrompt` 和 `TestProjectDeliveryRequiresCurrentVerifiedReviewerCommand` 验证公开 API | 首次启动和续接的重试返回原运行与指令序号。不同内容复用键返回冲突，其他账号无法读取回执，图写入失败会回滚回执。只有持久化的审查回执和成功命令支持的 SHA 成为候选，需求更新后旧证据仍可查且已失效 |
| 项目定时批次重启补偿 | 编译 ARM64 Hub，使用隔离 SQLite 和受控反向 WebSocket Bridge。启用计划后关闭 Hub，跨过多个时间槽再启动并重连同一机器 | 实际定时循环只派发最近遗漏时间槽。批次回执与任务上的 `runId`、`lastPromptSeq` 一致。原创建请求重放返回同一计划 |
| 项目计划的授权与原运行 | `TestProjectScheduleAuthorizationAndDispatchRecovery` 和 `TestProjectScheduleCoalescesMissedTimeAndRecoversPendingSlot` | 验证异账号隔离、创建和立即运行去重、原生槽位续接、空运行轮数上限、已接受回执恢复、暂停与旧需求阻塞。SQLite 故障注入确认写批次失败会回滚计划时钟 |
| 项目计划桌面与嵌入包 | `USE_EMBEDDED_STATIC=1 npm run test:project-schedules-real-hub`。编译后的 Hub 直接提供生产静态资源，使用隔离 SQLite 和受控反向 WebSocket Bridge | 全部 7 项通过，涵盖跨账号隔离、创建和立即运行重放、编辑冲突恢复、真实调度派发、延后批次取消、归档只读，以及显式采用需求 v2 后在原 `runId` 追加指令 |
| 项目计划到点派发与原生续接 | 隔离 ARM64 Hub、SQLite、实际 Bridge 和真实 Antigravity 1.5.20。Codex 与 Claude 使用协议夹具。首轮验收临时 Git 提交后显式授权需求 v2，等计划到期，再暂停计划 | 两轮编排均完成。按到期时间生成的批次指向原 `runId`，两轮 SQLite 审查回执记录同一 Antigravity 原生会话 ID。审查收到当前需求和完整的已批准知识快照，新版正文生效，旧版正文与草案未派发 |
| 交付知识候选与原生读取 | 隔离 ARM64 Hub、SQLite、实际 Bridge 和真实 Antigravity 1.5.20。Codex 和 Claude 使用协议夹具。通过认证 API 验收临时 Git 交付、查看候选并批准，随后由定时批次续接任务 | 通过。待审批候选未进入搜索，原批准请求重放返回同一条目和决定。新任务在原运行与原生审查会话中收到刚批准的正文；需求推进后，该条引用旧版的知识随原生输入标为 `sourceStale: true`。停用后搜索移除条目，已冻结的任务快照及哈希仍可读 |
| 交付知识候选的嵌入包与旧 Hub | 以阶段前端构建生成嵌入包，使用隔离 ARM64 Hub、已验收交付的 SQLite 夹具和 Chromium，覆盖 1440×900 与 1024×768；将同一嵌入包装入 `ffeeb0d` 旧 Hub 对照 | 通过。批准与拒绝提交到真实 API，重复批准返回原条目，刷新后仍显示原条目，归档候选只读。旧 Hub 显示候选不可用，现有计划面板可打开 |

两条命令测试使用隔离数据库、目录、临时凭据和运行进程。均已结束。日志和
原生事件明细只保留在测试机，不入 Git。没有更改线上 Hub 或已有 Bridge。

## 证据边界

两条安装接入已在隔离 Linux ARM64 和 x86-64 实机验证。原生聊天和三运行时协作使用
与浏览器相同的认证 WebSocket 与 HTTP API。多机调度、最终用量图和 MCP/Skill 的整体上线验收仍按
[计划](../features/proofbuddy-multi-agent-roadmap.md)执行。

agy Swarm 的 [工作台设计](../features/proofbuddy-multi-agent-workspace.md)
通过独立复核。运行时发现界面通过前端单测、窄屏、键盘与嵌入资源检查，
浏览器场景使用受控能力样例。既有自动化浏览器用例的 Skill 标签不一致，
以及既有手机工具按钮动画过程的高度断言，仍需在后续前端切片解决。

网站桌面阶段覆盖 1440×900 与 1024×768。agy Swarm 的 22 项前端套件、
2 项统计命令与 9 个目标浏览器套件通过，并核对旧前端资源可用。GPT‑Terra 独立
复测当前源码的聊天续接、用量分页、刷新和运行时降级恢复。OptiPlex 重跑发布 SHA
的核心后端与两条命令。手机专项已移至后续阶段。

桌面组合回归验证了 OpenCode 的真实运行时请求和逐轮用量投影、切换会话时对迟到
响应的处理、MCP／Skill 编辑器的修订冲突恢复，以及待办部分可用和跳转。GPT‑Terra
复测了紧凑窗口内保存后按 Tab 的焦点问题。生产包对照测试把保存响应延迟 650 毫秒，
确认旧包在请求期间失去弹窗焦点，新包在请求期间及完成后保持弹窗内的键盘导航。
隔离 Go Hub 与临时 SQLite 的浏览器测试另覆盖项目创建、选择性重开、跨账号不可见、
归档和任务／交付链接在刷新后仍定位原任务。

任务执行、交付与 Assistant 组合验收使用编译后的 Hub 直接提供嵌入生产包，SQLite 保持隔离。
两台反向 WebSocket 夹具 Bridge 分别提供当前和旧的任务能力。1440×900 和 1024×768
下，从待办打开指定交付、刷新及验收均通过。续接在服务端接受后模拟丢失响应，刷新仍能
用原请求键读回原指令且没有重复派发。验证了 Assistant 绑定、正式聊天入口共用 SID、
过期建议拒绝、采纳后回原运行及跨账号隔离。原生 CLI 证据见本页实机表。

GPT‑Terra 复核发现无效聊天链接可能回落到另一条会话，Assistant 首次读取失败也可能
误显示绑定表单。agy 原生 Swarm 修复后，用生产静态包复验了缺失链接、晚到响应与
显式选择之间的竞争，以及 Assistant 读取失败后的重试。编译后的隔离 Hub 还验证了列表
上限之外的旧会话可以沿用原 SID 和持久化的原生 ID，跨账号查询返回 `404`。构建保留了
238 个已跟踪资源，80 个新增资源均可由当前清单追溯。

GPT‑Terra 复核了定时调度后端，触发旧空运行的授权轮数上限回归测试。agy 原生 Swarm
独立复核了桌面操作，修复迟到的待执行响应覆盖已接受状态，以及后台刷新需求后未重置授权选择。
浏览器覆盖 1440×900 和 1024×768。最终构建保留了 318 个已跟踪静态文件，80 个新增资源
均由当前清单引用。浏览器使用受控 Bridge，定时入口的真实 Antigravity 续接由独立实机测试覆盖。

知识候选接入后的阶段嵌入包通过了 Project Work、项目计划、工作执行与 Assistant、待办四项浏览器回归。知识候选专项通过 9 项浏览器场景，涵盖原交付跳转、草稿保留、错误重试和刷新重放、分页、快速切换项目及旧 Hub 降级。前端逻辑、统计与受影响 TypeScript 文件的严格检查也通过。

知识候选与工作区派发策略合并后，两套专项浏览器测试在同一嵌入静态包上通过。以 `USE_EMBEDDED_STATIC=1` 运行 `test:work-execution-assistant-real-hub` 和 `test:project-schedules-real-hub`。浏览器从验收交付批准提案，真实 SQLite 仅写入一个知识版本，重放与刷新都读回原条目。Assistant 暂停后，新 `run-now` 返回 `PROJECT_DISPATCH_PAUSED`，另一账号的策略不变。恢复后任务按原计划派发。两套使用隔离的编译 Go Hub 和受控反向 WebSocket Bridge。

以 `4bc47dd` 的源码隔离构建标准站点，两条嵌入式 Hub 浏览器链路复测通过。Linux ARM64、Go 1.25.7 的全量测试、Hub 构建及知识候选和调度的重点竞态检查通过。隔离的原生 Codex 0.172.0 和 Claude Code 2.1.332 均连通 MCP。Codex 通过自然语言识别 Skill，实际调用 `proofbridge_list_endpoints` 和 `proofbridge_get_context`。另用临时 SQLite 样本完成 `ffeeb0d` 到 `4bc47dd` 的升级、旧二进制重开和再次升级，交付、候选决定、暂停策略、计划修订和数据库完整性均通过核验。

agy Neon XHigh 复核定位了旧修订批次占用补偿时间、候选按提交顺序排序、冲突响应处理和静态资源保留问题。两条 Go 回归在 `4bc47dd` 复现，修复后通过普通测试、重点竞态检查和 GPT‑Terra 复核。真实 Hub 测试额外核对暂停跨两个到期点、恢复后创建补偿批次、批准正文进入下一轮快照，以及知识撤回后仅影响新快照。独立构建保留当前和紧邻上一版资源及兼容脚本，Hub 对更早的 JS 和 CSS 入口返回 `307`。

Inbox 的计划问题回归覆盖旧修订、归档、跨账号隔离、超过 50 项时优先保留阻塞，以及用户先手动停用、旧批次随后阻塞的情况。已确认后者留在原计划历史。真正触发自动暂停的批次保留来源并进入待办，修复通过 GPT‑Terra 复核。

Inbox 桌面切片在隔离嵌入式 Hub 上从原计划阻塞产生待办，经浏览器打开原项目、任务、计划和批次。刷新后精确定位仍有效，重新授权后旧问题退出待办。纯逻辑回归覆盖缺失归属字段，避免把不完整响应高亮为已定位。旧库测试复刻了缺少暂停来源字段的 SQLite schema。迁移保留原暂停及批次历史，之后记录的真实暂停原因经重复迁移仍可读取。

Work 分页修复合入后，1440×900 与 1024×768 的浏览器回归覆盖项目切换时的迟到响应、首次整页及末页刷新、以及自动查找和手动分页同时发起的边界。取消第十个后续页也计入同一地址的上限。仅移除批次查询参数并重新打开原批次时，旧版本停在上限，修复后从原游标继续并找到第十三页的批次。隔离嵌入式 Go Hub 的项目调度套件复验了 Inbox 打开并刷新后仍定位原项目、任务、计划与批次。

GPT‑Terra 发现新首页完全替换旧首页时，补回的中间记录会被追加到列表尾部。浏览器在 `300f8f9` 的隔离构建复现了需求错序。修复后，需求、任务、计划和批次的浏览器断言均通过。刷新保留旧记录，后续页按实际请求游标插入，重新读到的记录也只出现一次。

`3373102` 通过 GPT‑Terra 的源码和逻辑复核。阶段标准站点由隔离的 ARM64 Go Hub 提供，检查了当前、线上基线和上一开发包的 239 个唯一 JS/CSS 资源，均返回 `200` 和构建目录中的相同字节。线上基线的 74 个资源逐项保持原字节。上一开发包的一个同名工具脚本只有内嵌 CSS 空行的尾部空白差异。同一构建通过桌面续接的浏览器夹具回归。工作执行、默认 Assistant 和列表外聊天续接在嵌入式 Hub 与受控 Bridge 上通过。

使用从线上基线 `9e53806` 构建的旧 Hub 创建隔离 SQLite 库，试升级至 `3373102`、回退旧 Hub，再重新升级。原 Bridge 保持同一机器标识并继续同一聊天，历史和已批准知识在再次升级后仍可读。另用旧 Hub 打开迁移前的 SQLite 在线备份，验证备份快照能够恢复。

agy Neon XHigh 在 `3373102` 复现了读取失败后工具栏刷新仍停在第一页、切换目标后保留已用完的查找预算，以及任务错误和待办未知计数显示不实。修复后的标准构建通过 503 次只读请求的桌面回归，包含三个刷新入口、两个目标切换后返回的场景及原有十页上限。待办的摘要和标签显示同一未知状态，任务错误指向任务读取。

组合源码 `e95faa0` 通过 GPT‑Terra 的 PB‑10、PB‑11 专项源码复核和逻辑测试。标准桌面构建通过知识候选的分页与退出回归。测试覆盖先持有后续页请求、插入 60 条记录的两种返回顺序，以及退出后迟到的 503 和不完整响应。隔离嵌入式 Hub 的计划调度与工作执行两套端到端测试通过。提交嵌入包前，从编译后的标准 Hub 检查了 239 个当前和保留的资产，入口、健康检查和资产字节与构建一致。

以 `3f7eed7` 构建标准站点，编译 Go Hub 直接提供静态资源。`test:project-schedules-real-hub` 和 `test:work-execution-assistant-real-hub` 在隔离 SQLite 和受控 Bridge 上复测原批次定位、刷新、暂停期间两次到期、恢复补偿，以及任务回执、知识版本和 Assistant 会话。两套 Inbox 浏览器回归确认部分加载失败时显示未知数量，已阻塞的批次没有重试时间。Go 全量测试与 Inbox 部分读取失败、计划回执恢复、Assistant 跨项目建议的竞态检查均通过。定时计划存储用例关闭并重新打开 SQLite，确认旧修订批次只暂缓自身计划的补偿，原项目另一个计划仍按时登记批次。

线上 `main-9e538062e705` 提供的入口 JavaScript 与源码树内清单的入口不同。从运行中 Hub 的公开页面及其静态脚本读取实际引用的 74 个 JS/CSS 资源，作为隔离标准构建的上一版输入。新的清单包含 107 个文件，与上一版合计 156 个唯一资源。编译后的隔离 ARM64 Hub 逐项返回 `200` 和相同字节，HTML 使用新入口。线上服务和二进制未修改。

PB-09 的桌面套件验证 Chat 与编排跨入口恢复、草稿、滚动和账号切换。额外的标准站点实测先打开旧会话，再生成 100 条更新会话，把原 SID 挤出列表。从 Work 返回 Chat 时，`e75e7a0` 打开了另一条会话。使用原 SID 查询详情后，同一场景在编译后的 Go Hub、隔离 SQLite 和受控 Bridge 上通过。浏览器只连接原 SID，并呈现原消息历史。

GPT‑Terra 复核发现切换机器也沿用了有限列表。`382905e` 的隔离 Hub 可重现切换时连接到另一条会话。修复后，切换机器和清除失效链接均恢复原 SID 及历史。注入该会话详情的 `503` 时，界面禁用输入并显示重试操作，明确清除后可退出。桌面连续性、聊天工作台、桌面工作台和历史分页浏览器回归均通过。

agy Neon XHigh 对 `382905e` 的独立评测确认常态续接并复现退出后残留私有链接、导航离开后的迟到写入、旧 Hub 的恢复阻塞和编排临时失败。首次桌面改动后，1440×900 与 1024×768 回归验证了延迟历史加载、从已记住的运行重试、旧 Hub 列表回退、以及退出后直接登录另一账号。隔离 Go Hub 和 SQLite 的工作执行套件验证第二个账号未请求上一账号的运行。该套件使用受控 Bridge；Go Hub 与 Store 测试也已通过。

组合构建的知识候选浏览器测试覆盖 13 页数据。第 12、13 页的冲突由 Go 形状的响应原地更新。有重叠的首屏刷新与后页同时返回时，测试覆盖两个响应顺序。真实 Hub 的工作执行测试继续证明批准及重放只创建一个知识版本。独立评测另在两页完全无重叠与退出后才完成请求的场景复现了缺陷，这两项进入下一轮修复。

从线上 `/health` 返回的源码版本 `9e53806` 构建旧 Hub，用临时 SQLite 和两个夹具账号执行 `9e53806 → efd8c42 → 9e53806 → efd8c42`。两版通过认证 HTTP 验证旧 SID、原生线程 ID、消息历史及账号隔离。升级后项目接口可用，新写入的账号派发策略在回退及再次升级后保留。SQLite 完整性和外键检查通过。`efd8c42` 的独立标准网站构建也通过 Inbox 批次定位和刷新验收。

本轮对照了 T3 Code 的本机提供方与跨端线程、Multica 的机器与任务分层、Orca 的会话恢复，
以及 Eta 将需求、复核与续接放在项目上下文中的工作流。ProofBuddy 已验证从全局待办回到原运行，以及
刷新或切换入口后恢复原会话。统一导航、常驻工作区和按任务隔离的工作树仍按路线图单独验收。
[T3 Code](https://github.com/pingdotgg/t3code) · [Multica](https://github.com/multica-ai/multica) ·
[Orca](https://orca.dev/docs/model/session-restore) · [Eta](https://github.com/0xfe-project/eta)

## 发布候选的安全收尾与兼容性回归

- `9677cb6` 通过全量 Go 测试和定向 `-race`。隔离 Go Hub 直接提供嵌入的静态包，
  `test:work-execution-assistant-real-hub` 验证原会话续接、任务交付、知识批准重放和
  退出后的账号隔离。项目计划和 Work 的嵌入包烟测在同一静态资源及相同派发契约上通过。
- 用 `9e53806` 构建旧 Hub 和 Echo Bridge，隔离 SQLite 对 `cd35abf` 执行升级、回退和
  再升级。旧 Bridge 在升级后的 Hub 继续原聊天。旧 Hub 仍可打开迁移后的数据库，
  新记录再次升级后可读。迁移前备份也可用旧版直接打开。
- 严格工作区定向回归验证默认绑定根目录、子目录上传、聊天目录失效后的文件准备、
  TAR/TAR.GZ 导入以及保留原文件权限。Codex 异步提问夹具覆盖收到原轮结束通知前后
  的两种答复时序，并连续执行 30 次答复与归档的专项用例。
- 浏览器烟测使用受控反向 WebSocket Bridge。Echo 实机兼容演练使用临时账号与临时库。
  Bridge 端文件约束随端点二进制生效。网站发布范围见[部署文档](../deployment.md#default-deployment-scope)。

## 标准网站候选复验

- 从 `f0e1770502cc40fc69a8bd9b0715be5c79566239` 导出干净源码，运行标准
  `npm run build` 与 Go 1.25.7 Linux ARM64 Hub 构建。嵌入资源由实际 Go Hub
  提供。配套 SQLite 均为隔离临时数据库。
- `USE_EMBEDDED_STATIC=1` 下运行 `test:project-work-real-hub`、
  `test:project-schedules-real-hub` 和 `test:work-execution-assistant-real-hub`，
  三项退出码均为 0。反向 WebSocket 使用受控 Bridge。用例覆盖原聊天续接、任务提交、
  定时暂停后的补偿、知识批准重放和账号隔离。
- 用 `9e53806` 旧 Hub 和 Echo Bridge 建立机器和会话，再依次运行候选、旧版和候选
  Hub。原机器、会话和消息历史持续可读可写，候选版新增的已批准知识在再次升级后可读。
  旧 Hub 可打开升级前备份。备份通过 SQLite 完整性检查，并只包含升级前的聊天。
- `f0e1770` 的全量 Go、定向竞态及 Codex Security 0.1.95 防御性差异复审已通过。
  复审范围为该提交的变更。此前的原生 CLI 实测按本记录各自的提交和环境追溯。
- 本次为隔离候选复验。后续网站更新见下节。

## PB-11 定时知识复核与标准网站更新

- 2026-12-01 将 `bcca760ca055532ee97de91ae09b814fcbd72068` 推送开发分支并发布至
  `proofbridge.sparkon.cn`。先保留旧 Hub 二进制，再做 SQLite 在线备份并通过
  `PRAGMA quick_check`。公网 `/health` 报告 `dev-bcca760ca055`，HTML 和两个入口
  资源与标准嵌入构建的字节一致。
- 精确提交通过 Go 全量、重点竞态、前端逻辑和桌面浏览器测试。隔离真实 Hub 和 SQLite
  验证从设置启用计划、暂停与补跑、重启续扫、Inbox 审阅并批准，到认证 MCP 检索新版本。
  旧 Hub 回退后仍可读批准版本，重新升级可以恢复扫描和决定记录。
- agy Gemini Neon XHigh 和 GPT‑Terra 的独立复核均未报告发布阻塞。两位评审的环境
  缺少 Go，Go 构建与回归由隔离构建环境执行。Codex Security 0.1.95 对
  `5ef9ade..bcca760` 的 113 个变更文件报告 0 项发现。
- 更新的是标准网站 Hub，知识复核沿用生产开关 `off`。桌面专用切片已验收，完整
  Dreaming 和手机专项属于后续范围。保留旧入口资源用于兼容已有会话，历史资源清理可在
  独立维护中验收。

## PB-12 双机仓库预检

- Oracle `aarch64` 与已连接的 OptiPlex `x86_64` 均确认当前项目 Git origin 的规范身份为
  `github.com/atingaii/proofbuddy`。OptiPlex 初查时本地对象库缺少目标提交。
- 两台实机分别在独立临时 bare 对象库浅拉取已授权开发分支，读取到分支头
  `35b1bc820cb9b41d8767561ed0f5ee6c548476bb`。Git 验证部署提交
  `bcca760ca055532ee97de91ae09b814fcbd72068` 为其祖先，双方读取的 Git tree 均为
  `51ce365a40a7c3ff035e8d400ee444cfa8039e55`。
- 两个实验室环境均能取得同一已发布源码。该实验的范围为两台机器上的 Git 对象可达性。

## PB-12 桌面交付预检发布

- 2026-12-01 将 `8dc942a92e097ce6201e6463579f3d41268d3e61` 推送开发分支并发布至
  `proofbridge.sparkon.cn`。发布前保留旧 Hub 并执行 SQLite 在线备份，`PRAGMA quick_check`
  通过。公网 `/health` 返回 `dev-8dc942a92e09`。公网 HTML、两个入口资源和项目工作台资源均与候选产物逐字节一致。
- 隔离验收使用真实浏览器、Hub、SQLite 和同一宿主机上的两个 Bridge。SHA-1 和 SHA-256
  仓库均覆盖旧端点不支持、目标缺少提交和补齐对象后核验成功。旧 Hub 在候选使用过的
  SQLite 库上能读取项目、任务和已验收交付。
- Gemini Neon XHigh 和 GPT‑Terra 在源码候选上发现嵌入资源缺失。发布候选已嵌入桌面入口，
  并使用实际 Hub 二进制复验。紧凑桌面测试等待侧栏折叠完成后检查面板，50 次预检全部通过。
  Go 全量、定向竞态检查、前端逻辑与相邻桌面功能回归通过。早先一次并行桌面续接断言失败，
  对前一线上版本和本发布候选分别复跑均通过。
- 官方 Codex Security 插件 `0.1.95` 对 `98a53a6..8dc942a` 的 111 个变更文件报告 0 项发现。
  审查范围为此次发布差异。
- 预检查验 GitHub origin、本地提交和根树。离线检出还需要子树和文件对象。若打开面板时机器列表的初次请求失败，
  可在面板内刷新重试。本次更新的是标准网站 Hub，两个实体宿主机间的应用联调仍待验收。

## 接管基线复验

2026-12-01 接管时，远端开发分支和本地的业务基线均为 `8a9ab9264f19`。
远端 `main` 为 `9e538062e705`，`git rev-list --left-right --count origin/main...HEAD`
在接管提交前返回 `0 64`。开发分支的最近一次业务构建为 `8dc942a92e09`，后续
`8a9ab92` 只修改文档。公网 `/health` 报告 `dev-8dc942a92e09`。接管只读取线上。

| 验证环境及命令 | 结论与限界 |
| --- | --- |
| Linux ARM64，Go 1.25.7，`go test ./... -count=1` | 通过。此前发布候选的竞态和回退结果见上节，这次复验使用常规 Go 套件。 |
| Node 22.23.5，`npm test`、`npm run test:stats` | 通过。33 项前端逻辑及两项统计检查。 |
| `USE_EMBEDDED_STATIC=1 npm run test:work-execution-assistant-real-hub` | 通过。浏览器读取编译 Hub 嵌入资源，执行真实登录、同一运行续接、交付验收、知识版本回放和账号切换。Bridge 为协议夹具，SQLite 为临时库。 |
| `USE_EMBEDDED_STATIC=1 npm run test:project-schedules-real-hub` | 通过。验证计划暂停、补偿、需求版本变化、同一运行续接及定向批次链接，使用编译 Hub、临时 SQLite 和协议夹具 Bridge。 |
| `TEST_STATIC_DIR=../internal/web/static` 下运行 `test:project-handoff-preflight-browser` 和 `test:scheduled-knowledge-review-browser` | 通过。Playwright 使用已提交静态资源，预检 50 次请求，复核覆盖两档桌面宽度、双语及双主题。HTTP 使用受控夹具。 |
| `go test ./internal/hub -run '^TestProjectHandoffThroughTwoBridges$' -count=1` | 通过。两套实际 Bridge 客户端和 Git 目录在同一物理机运行。跨实体宿主机的应用验收仍为下一项。 |

接管后的 PR、差异安全审查和主分支发布见下方记录。后续验收按
[接管顺序](../features/proofbuddy-multi-agent-roadmap.md#接管后的实施顺序)继续。

## R0 至 R3 隔离验收记录

| 阶段 | 已取得的证据 | 剩余条件 |
| --- | --- | --- |
| R0 发布基线 | [PR #2](https://github.com/Atingaii/ProofBuddy/pull/2) 通过三项 GitHub 检查，合并为 `c0ae788f12d7` 并上线。候选已通过独立复核、官方安全差异审查及嵌入产物核对。旧 Hub 可重新打开迁移后的隔离 SQLite 库，原会话 ID 和已批准知识在再次升级后可读。 | 已通过。生产回退点见下方发布记录。 |
| R1 双机交付预检 | Oracle ARM64 在 `5ac1d5a` 的嵌入桌面上实测 SHA‑1、SHA‑256，以及旧 Bridge、缺少提交和根树就绪。OptiPlex x64 在 `50ac797` 上用 Go 1.26.10、Git 2.43.0 和两个 Bridge 核对提交、根树及目标 refs、HEAD，并复验旧编排结算和 ACP 会话选择。 | 两组使用各自的回环 Hub。两台实体机共连同一隔离 Hub 的运行验证缺少获准的测试通道。 |
| R2 连续工作 | 隔离 Chromium 使用真实 Codex Sol XHigh 驱动两轮 Chat。浏览器、Hub 和 Bridge 重启后 SID 和原生线程一致。旧严格工作区升级至 `006ee9a` 后，同一线程仍能读取首轮校验词。`5ac1d5a` 实测真实 Codex 从默认目录切换到严格模式后恢复原线程，另用确定性 ACP 适配器验证 Codex 和 Claude 格式记录及自定义 Claude ACP ID。编译 Hub、SQLite 和协议夹具覆盖 Work 同一运行、重复回执、审批与断线恢复。 | 默认目录 ACP 测试不调用模型提供方。Work 的完整原生多运行时实测仍需获准的运行时组合。 |
| R3 交付和知识 | 最终候选 `538072b` 在真实 Hub、嵌入桌面和临时 SQLite 上验证设置启用、暂停、补跑、重启、Inbox 比较并人工批准、跨账号拒绝与认证 MCP 读取新知识版本。Work 和定时计划也通过隔离验收。 | 网站使用既有生产功能开关。定时知识复核的业务流程以隔离启用后的证据为准。 |

`fd4cb48` 的 Go 全量和 Hub、Store 定向竞态检查通过。回归确认已删除的机器即使
仍有连接留在池中，旧版编排也不会追加指令、入队或回到运行中。`50ac797` 的四组 ACP
夹具在真实浏览器、Hub 和 Bridge 上验证了原生及自定义 ID 续接，以及正确的接管提示。

在 `50ac797` 的隔离 Chromium、Hub 和 Bridge 上，真实 GPT‑6.2 Sol XHigh
编排首轮完成。浏览器、Hub 和 Bridge 重启后，通过原 run 的 `/prompts` 追加请求，
返回原 run ID，至少一个原生槽位仍对应同一线程，新回合返回预期校验词。取证时追加轮仍为
`running`，测试随后关闭隔离服务。该记录验证实际续接，完整混合运行时 Work 验收仍待进行。

### 2026-12-01 标准网站发布

最终候选 `538072b6372b4a998d18ee0750e60f6b905c7abc` 与合并提交
`c0ae788f12d75b96e89eadb8a7ae882085d115e1` 的 Git 树相同，均为
`92561868c41f9af95e58aca80585c06147b50c36`。桌面改动由 Antigravity
原生 Swarm 以 Gemini 4 Neon XHigh 实现并复核，GPT‑6.2 Sol XHigh 对最终
嵌入候选独立核签。官方 Codex Security 插件 `0.1.95` 对
`8dc942a92e09..538072b` 的 300 个变更文件报告 0 项发现，记录 ID 为
`071cbe5c-0b3f-418c-9589-df73f2f02d38`。审查范围为发布差异及相关调用链。

从合并提交构建 ARM64 Hub。公网和回环的 `/health` 均返回 `ok` 和
`dev-c0ae788f12d7`。线上运行二进制的 SHA‑256 为
`9ea77681a7aab2534bfb2cab86605e59fa88ac119ff5fa333124157dbb753469`。
回环首页及 111 个嵌入资源、公网首页及五个入口与聊天分享资源均与构建源逐字节一致。
Help 页面可访问，未登录的 `/api/me` 返回 401。真实分享、撤销、账号清理和知识审批
在隔离 Hub 验证。

切换前的回退点 `standard-r0-r3-mp828IDb` 保存旧 Hub `dev-8dc942a92e09`
和 SQLite 在线备份，备份通过 `PRAGMA quick_check`。这次发布范围为标准网站 Hub，
端点 Bridge 和已有下载包沿用当前版本。后续 R1 需要两台机器可共同连接的获准隔离链路，
R2 仍需完整的原生多运行时 Work 路径实测。

### 2026-12-01 标准网站后续发布

[PR #3](https://github.com/Atingaii/ProofBuddy/pull/3) 通过 Go、前端和文档检查。
合并提交 `ca4e06f8603cc56517d9788dc25af67636b319a1` 与候选 `81b2d38` 使用同一
Git 树 `015555acff35eabe20abdf95ee6656f1bab7fe97`。上线版本为 `dev-ca4e06f8603c`，
公网与回环健康、实际二进制和嵌入资源一致。回退点 `standard-r0-r3-dr3Pv819` 的
SQLite 在线备份通过 `PRAGMA quick_check`。官方 Codex Security 差异审查
`b00dc309-efc4-4a9b-bf42-1d097ef5815c` 在 `c0ae788..81b2d38` 范围报告 0 项发现。

- **R1** — 同一发布产物在 Oracle ARM64 的嵌入桌面通过 SHA-1 和 SHA-256 预检。
  OptiPlex x64 复验了同一源码树，两套实际 Bridge 与临时 Git 仓库从各自宿主机
  回环接入。两台实体机共用隔离 Hub 仍需获准链路。
- **R2** — 发布产物在实际 Codex 上完成了两轮原生聊天与两轮传统原生编排。
  Hub、Bridge 重启及页面重载后沿用原 SID 或运行 ID 和各自原生线程。通用持久编排
  另在原运行完成两轮并延续交接上下文，节点按尝试创建线程。Work 的同运行、故障恢复
  和回执重放在隔离夹具上通过，完整原生多运行时实测仍需获准的模型路由。
- **R3** — 发布产物在隔离桌面和 SQLite 中通过交付验收、知识版本批准、计划暂停和补跑、
  认证 MCP 读取及旧 Hub 回退。生产定时知识复核开关保持现有值。

### 2026-12-01 Claude 续接修复发布与复验

[PR #4](https://github.com/Atingaii/ProofBuddy/pull/4) 的 Go、前端和文档检查均通过。
GPT-6.2 Sol XHigh 和 Gemini 4 Neon XHigh 独立复核候选 `054a94f`。Codex Security
差异审查 `44a868a0-6e6f-4442-b803-d2581c102be4` 覆盖 `ca4e06f..054a94f`，报告
0 项发现。候选与合并提交 `0df1d744e169f68bf8ac5aa42f6fbe19e02069d9` 的 Git 树均为
`a73e893d08a441533984f488cbafd0ee3b409bb5`。

公网和回环 `/health` 均确认标准站点运行 `dev-0df1d744e169`。运行中的 ARM64 Hub
SHA-256 为 `689b3cad50f955197c93c7137f9b74865316f972ed33d695c6905a79a4d86433`。
回环首页及 111 个嵌入资源、公网首页及五个入口与聊天分享资源均与合并产物逐字节一致。
回退点 `standard-r0-r3-e1Hz61zg` 保存上一版 Hub 与通过 `PRAGMA quick_check` 的
SQLite 在线备份。此次发布范围为网站 Hub。Claude 进程回收修复在端点升级后生效。

| 阶段 | 合并产物复验 |
| --- | --- |
| R1 双机交付预检 | Oracle ARM64 从嵌入桌面分别验证 SHA-1、SHA-256 的旧 Bridge、缺失提交和就绪状态。两次测试均使用实际 Bridge，确认没有新增运行且 Git refs 与 `HEAD` 保持一致。OptiPlex x64 用 Go 1.26.10 与 GCC 13.3.0 在同一 Git 树运行 Hub 定向 `go test -race`，覆盖两条回环 Bridge 连接、连接替换后旧响应隔离、机器删除及聊天结算。两台实体机共用隔离 Hub 仍需一条获准连接。 |
| R2 连续工作 | 真实 GPT-6.2 Sol XHigh 的两条聊天回复持久化。浏览器、Hub 和 Bridge 重启后，复用原 SID 和原生线程。OptiPlex 的 Bridge 交互式 Claude 定向 `go test -race` 连跑两次通过，覆盖取消、最终帧读取和旧进程回收。嵌入 Work 和计划的故障恢复、同运行回执重放由实际 Hub、SQLite 和 Bridge 协议夹具验证。完整原生多运行时 Work 验收需要 Claude Code 可调用获准模型及思考档位。 |
| R3 交付和知识 | 合并产物通过嵌入 Work 的交付证据与验收，以及定时复核的跨账号、过期基线、审批冲突、重启恢复和 MCP 读取。过期提案以 HTTP 409 拒绝批准，已批准知识保持原版本，下一次扫描生成引用新需求版本的提案。验证使用隔离 SQLite。 |

同一合并产物还通过两轮 Work 验收。嵌入桌面发起任务，重放请求返回原回执。真实
Codex 使用 GPT-6.2 Sol XHigh，真实 Antigravity 在 ACP 确认 Gemini 4 Neon XHigh 后
执行审查，Claude 槽位使用协议夹具。测试项目所有者通过认证 API 验收首轮 Git 交付。
需求升版后，计划到期触发第二轮，沿用原 `runId` 和 Antigravity 原生会话。第二轮的知识
快照包含新批准正文，保留有效旧条目，并排除已被替换的正文和未批准的草案。

### 2026-12-01 双实体机验收与 Claude 路由核对

以合并提交 `417fa5577f224450e499e5eb95de4674068bd61e` 的嵌入桌面和 Go
二进制验证 R1。Oracle ARM64 运行隔离 Hub 和来源 Bridge。OptiPlex 7000 x86_64
通过仅允许访问临时回环端口的 SSH 转发接入同一个 Hub，先运行旧版
`bcca760ca055532ee97de91ae09b814fcbd72068` Bridge，再用原机器身份接入当前
版。两端使用临时 Git 仓库和 `echo` 运行器，SQLite 中预置已验收的交付回执。

两种 Git 格式均在桌面观察到旧端点不支持、缺少本地提交、就绪和端点离线。就绪
回执的提交与根树分别与两台机器独立生成的 Git 对象一致。另一已认证账号获得
HTTP 404。就绪及离线检查前后，来源和目标各自的 refs 和 `HEAD` 指向的提交保持不变，
目标工作树保持干净。
测试任务的运行关联始终为空，未从远端拉取 Git 对象，SQLite `quick_check` 通过。
验收后已撤销临时 SSH 访问。连接替换后旧响应隔离另由该发布树的 Hub 定向测试覆盖。

| Git 格式 | 就绪回执的提交 | 根树 |
| --- | --- | --- |
| SHA-1 | `f5c80f739169586609f1c8443091381e0f0eda9b` | `613ebda395447450a03a953a6f88ec0ccd963b0a` |
| SHA-256 | `dc1f466d871683e0c03c8d6fdc6d75cee1a1797faf0badeea7ca86612f540c34` | `833c628ebc241d463819294d4e5642784b8f778e8892d4eb87e2a40eca0041f5` |

R2 的完整原生 Work 验收仍受指定测试网关阻塞。Oracle 发往模型列表和 Claude
消息端点的请求均返回 HTTP 403，模型列表响应含 Cloudflare 错误 1010。原生
Claude CLI 请求超时。网关恢复允许标准 API 客户端接入后，还需以服务端的实际
模型与推理档位证据核对 GPT-6.2 Sol XHigh，再复跑原生续接与故障恢复。

### 2026-12-01 原生续接与指定网关复验

验收使用提交 `776c960e7d15333421c7a49e68683fde4d252768` 的嵌入桌面、Go Hub
和 Bridge。模型测试使用指定网关，仓库、账号、SQLite 和原生 CLI 配置均为隔离夹具。
此前的 HTTP 403 已解除。网关接受 Codex Responses 和 Claude Messages 的
`gpt-6.2-sol`、`xhigh` 请求并返回 HTTP 200。Responses 回传 `xhigh`，Claude
原生请求的 `output_config.effort` 由回环测试记录核对。

- **Chat**。真实 Codex 在 Hub 和 Bridge 重启后，离开聊天页再返回。浏览器会话和原生
  线程 ID 保持一致，下一轮取回第一轮的随机标记。另一轮收到原生工具审批，浏览器拒绝
  原请求，目标文件未创建，回复正常落库。独立启动的两个 Claude Code 进程也使用
  `--resume` 保留同一原生会话。
- **Work 回执**。桌面首个提交已落库后，测试故意丢弃 HTTP 响应。Hub 和 Bridge
  重启后，页面重试取得原 `runId` 和 `promptSeq`，SQLite 仍只有一个任务图。新指令
  接受后再次重放旧请求，原回执可读，当前指令、任务图和两条已登记回执不变。
- **Work 原生续接**。默认模板的候选、整合与审查任务在两轮中均成功完成。两轮沿用
  同一 `runId`，真实 Codex 和 Claude 的四个原生会话 ID 全部保留，Git 工作树保持
  干净。另一次测试中，首轮未建立后续任务所需的 Claude 原生绑定，续接在派发前停止。
- **交付与知识**。嵌入桌面和真实 Hub 通过定向验收。协议夹具驱动工作验收和交付知识
  候选。定时复核测试验证暂停、重启、过期提案 HTTP 409、审批重放、授权 MCP 检索、
  旧 Hub 回退和 SQLite 完整性。

本次指定网关的 Gemini 模型目录未列出 Gemini 4 Neon，直接模型查询返回 HTTP 404。
三运行时模板的本次原生复跑仍需同一获准网关提供 Antigravity 可用的 Gemini 4 Neon
XHigh 路由。

### 2026-12-01 原生 Work 交付与知识验收

使用发布提交 `a7b246a11e18aa9cb0d985dd8600322521175fcd` 在隔离 Hub 启动
默认 Work。真实 Codex 和 Claude 向指定网关请求 `gpt-6.2-sol` 和 `xhigh`，
均收到 HTTP 200。Codex 审查槽位执行 `cat README.md` 并成功退出，事件中
保存的标题与需求一致。Bridge 将命令、需求 v1 与临时仓库的已有提交绑定为交付证据。
Hub 拒绝未经核查的提交，另一账号无法验收。

所有者从 Inbox 打开并验收交付。Hub 重启后，桌面仍显示同一交付为已验收。所有者
批准关联的知识候选，重放批准请求后仍只有一个知识版本。所有者可通过 Web 和 MCP
检索该版本，另一账号的两种检索均被拒绝。临时仓库保持干净，SQLite 完整性和外键检查
均通过。

同一发布二进制另用隔离知识夹具验证定时复核。桌面启用策略并在重启后审批，Hub
通过暂停补跑、过期提案拒绝、MCP 读取和旧 Hub 回退再升级验证。
