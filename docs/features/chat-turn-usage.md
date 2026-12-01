# 单聊逐轮 Token

## 目标

让 Web 读取当前账号每个已结束聊天回合的真实用量，支持新旧记录混合显示。
沿用既有会话和运行标识，供工作台逐轮数字、图表和明细表使用。此特性是
[PB-04](proofbuddy-multi-agent-roadmap.md#pb-04--token-逐轮账本与工作中可见)
的首个读写切片。

## 非目标

此切片覆盖 Codex app-server 与 Antigravity ACP 的已结束 1:1 回合。其他运行时、实时通知、
后台对账、模型定价和上下文水位分别跟随对应运行时的原生证据交付。
既有编排用量统计和旧接口继续可用。

## 数据与协议

Hub 从已持久化的 `runs.usage_json` 读取用量，避免重复计入聊天消息中的镜像。
新版 Bridge 只接收匹配当前原生会话和回合 ID 的 Codex app-server
`thread/tokenUsage/updated`。第一条采用 `last`，后续采用同回合单调累计量
的差值。有重置或累计字段缺失时使用实际提供的当次增量。同一累计通知
重放不会多计。缺失、损坏或无法归属的计数保持未知。
用量继续走原有 `prompt_complete`，新增显式来源 `codex-app-server-turn`，
并省略未知计数。日后其他运行时可增加独立来源。无需迁移历史用量。

Antigravity 1.5.20 的 `session/prompt` 完成响应提供当轮 `usage`。
用量来源为 `antigravity-acp-turn`。其未缓存输入、缓存读写和输出相加。
推理计数已含在输出中。ACP 的 `usage_update` 是上下文水位，不进入
消耗合计。触发恢复提示时，即便适配器返回该次尝试的完整数据，整轮仍
显示部分已知，因为之前的尝试可能还未入账。

Codex 的输入量含缓存读取，分类按未缓存输入、缓存读取、缓存创建、输出
汇总。推理单独展示，已含于输出。缓存字段缺失时保留可确认的输入总体量，
未缓存输入仍为未知。只有缓存口径、输入和输出均可确认时才返回对应合计。
旧的累计快照或未明确标识来源的记录显示用量未上报。Codex 0.172.0 的
`exec --json` 在续接时会返回整个原生线程累计量，即使事件名为
`turn.completed`。直接用它按轮相加会重复计数。
[Codex 0.172.0 实现](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/exec/src/event_processor_with_jsonl_output.rs)

### 读取契约

`GET /api/sessions/{sid}/stats?limit=100&cursor=…` 只允许会话所有者读取。
仅包含结束的运行，按创建时间及同秒运行 ID 倒序。默认 100，最多 200。
`nextCursor` 为空表示历史已读完。游标限定相同会话，加载下一页不重复该页
的最后一轮。响应字段如下。

| 字段 | 含义 |
| --- | --- |
| `turns[]` | `runId`、`promptId`、`status`、`createdAt`、`finishedAt`、可空 `model`、可空 `source`、`usageState` 与 `tokens` |
| `tokens` | `inputTokens`（含缓存读取）、`inputUncachedTokens`、`cacheReadTokens`、`cacheWriteTokens`、`outputTokens`、`reasoningTokens`、`totalTokens`。未知时为 `null`，明确上报零时为 `0` |
| `usageState` | `complete` 表示总量与分类均可用。 `partial` 表示有可信计数或总量，但尚缺分类。 `unavailable` 表示无可用计数 |
| `summary` | 本页统计。 `turnCount`、`unknownTurnCount`、`partialTurnCount` 和逐指标 `knownTokens`。每个数字为本页已知计数之和，部分记录缺失时仅表示已知下界 |
| `nextCursor` | 读取更早一页的会话限定游标 |

接口不返回内容、原生日志或原生线程 ID。正在进行的运行仍由现有实时协议展示。
未完成回合也可保留已经收到的原生计数。错误与取消只报告已确认的下界，
即使适配器上报了所有分类。未收到用量的终态回合继续显示未知。

## 实施步骤

1. 在原生 app-server 适配器保留计数存在性并声明来源。已有内部编排用量
   路径继续读取同一组已知计数。
2. 增加 Hub 所有者鉴权、终态分页读取和可空用量投影。
3. 交给 agy Swarm 接入逐轮与图表入口，结合真实浏览器完成测试。

## 验收

- 恢复线程后相同历史累计量不会加进新回合。
- 真实零、缺失、格式损坏、缓存重叠和推理子项分别验证。
- 终态失败或取消仍可定位对应回合，用量缺失保留未知。
- 测试限制、分页、跨账号访问和跨会话游标。保留聊天会话续接。

## Reviewer Q&A

**为什么保留旧回合的未知状态？** 很多旧值缺少来源和回合区分，无法确定
它们表示当前轮、上次原生调用或整个会话累计。后续可从有明确回合绑定的
原生日志回填。

**为什么每页单独统计？** 长会话仍保持有界响应。用户翻页时可继续查看
更早数据，页面不能把单页数字标示为整个会话的总量。
