# ProofBuddy 容量扩展计划

这份计划用于长时间运行后出现的容量、可用性或运维瓶颈。单机部署继续以 Go Hub、反向
WebSocket Bridge 和本地 SQLite 为基线。生产引入新组件前，基于实际部署指标和隔离演练
选择方案，分别记录变更决策、验收和回退条件。

Go 为后端主语言。Hub、Bridge、调度器、消息生产者和业务消费者都以 Go 实现。需要独立扩缩容
时，先在现有 Go 模块中拆出可单独运行的 worker，沿用服务端权限、事务和状态契约。

## 先测出瓶颈

| 观测对象 | 记录内容 | 对应决策 |
| --- | --- | --- |
| API 与数据库 | 按读写路径记录 p95/p99、连接池等待、事务耗时、`SQLITE_BUSY`、WAL 增长与 checkpoint 耗时 | 先检查查询计划、索引、事务持锁时间和磁盘。写入仍持续排队时比较 MySQL 与 PostgreSQL |
| 后台作业 | 同时记录到期到首次处理的延迟、积压最老作业、重试、持久回执延迟和跨项目公平性 | 作业争抢 Hub 资源或需要独立扩缩容时评估队列与独立 worker |
| 事件分发 | 按订阅方记录端到端延迟、并发订阅数、历史回放耗时与保留所需的空间 | 存在独立消费者、可复现的回放需求或长保留压力时评估 Kafka |
| 故障恢复 | 以真实体量测备份恢复时间、数据损失窗口、恢复后积压消化和 Bridge 重连 | 恢复目标无法靠单机演练满足时评估独立数据库、高可用及多实例 Hub |

先用现有峰值的工作负载建立基线，再加入预期增长量和故障恢复时的补偿流量。分别覆盖
桌面打开和分页、知识审核、自动化扫描、Bridge 并发回传和长历史项目。以业务延迟和恢复目标
决定迁移时点。单独用文件大小或一次性能尖峰不足以判断。
[SQLite WAL 官方说明](https://www.sqlite.org/wal.html)

## 组件与引入顺序

下列步骤可按瓶颈独立启用。业务写入仍由 Go Hub 的事务和权限校验管理。

1. **优化 SQLite 并固定契约。** 为热路径补索引，收紧事务和批量大小，保留可恢复游标。
   保持现有外部 ID、审批版本、回放语义和 MCP 接口。持续记录备份校验和恢复演练。
2. **Redis 负责短期共享状态。** 适用于可重建的目录缓存、只读投影、在线提示或多实例限流。
   缓存失效从主库读取，归属和撤销校验继续使用数据库。Redis 故障时回源或按当前操作的
   安全边界降级。缓存使用自己的容量预算和驱逐策略，任务回执继续由数据库持久保存。
   [Redis 驱逐说明](https://redis.io/docs/latest/reference/eviction/) ·
   [Redis 持久化说明](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)
3. **RabbitMQ 或 RocketMQ 承接任务投递。** 作业需要跨进程分发、独立扩缩容或可靠重试时，
   选一个低风险、可重复执行的作业试点。普通任务分发与路由优先验证 RabbitMQ 的
   quorum queue、发布确认及消费者手动确认。需要大量延迟投递或按业务主体保序时，同时
   评估 RocketMQ 对应能力和 Go 客户端兼容性。用同一业务负载比较，选定其中一个。
   Go 在同一事务保存业务状态和待派发记录（outbox）。转发器用稳定作业 ID 投递并确认
   已入队，Go worker 写入结果和回执后再确认消费。数据库保存幂等键、租约或派发代次和
   终态。重复投递只产生一次业务结果。设定重试上限、退避和死信处置并核对可恢复性。
   [RabbitMQ 确认机制](https://www.rabbitmq.com/docs/confirms) ·
   [RabbitMQ quorum queue](https://www.rabbitmq.com/docs/quorum-queues) ·
   [RocketMQ 延迟消息](https://rocketmq.apache.org/docs/featureBehavior/02delaymessage/) ·
   [RocketMQ 消费重试](https://rocketmq.apache.org/docs/featureBehavior/10consumerretrypolicy/)
   如果需求局限于同库事务入队和 Go 后台作业，也评估 River。它以 PostgreSQL 为主，
   SQLite 驱动基于现用的 `modernc.org/sqlite`，上游仍标为实验性。
   试点需比较现有调度的补偿、恢复、事务边界与 SQLite 单写压力，并核对 MPL-2.0
   和持久定时等 Pro 能力的边界。[SQLite 驱动](https://riverqueue.com/docs/sqlite) ·
   [River 仓库](https://github.com/riverqueue/river)
4. **MySQL 或 PostgreSQL 接管权威业务数据。** 如果数据库写入、备份窗口或多个 Hub 的
   写入需要超出 SQLite 的能力，在同一套数据和压测下对两种方案做选型，只迁移到选中的
   一种。验证索引、时间和字符串比较规则、唯一约束、外键、事务隔离以及死锁重试。
   队列表领取可实测 `SKIP LOCKED`，审批和版本读取继续使用能完整检查前置条件的事务。
   [MySQL InnoDB 锁定读](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html) ·
   [PostgreSQL 锁定子句](https://www.postgresql.org/docs/current/sql-select.html)
5. **Kafka 负责可重放的事件分发。** 有多个独立消费者需要重复读取长时间历史时，再从
   outbox 发布带 `eventId`、主体键、版本和来源的事件。按需要保持顺序的运行或项目 ID
   分区。消费者提交结果后确认进度，对重复、断线和重放按事件 ID 去重。审批、任务回执和
   版本仍以业务库为准，Kafka 保留策略需满足资料隐私与删除要求。
   [Apache Kafka 投递语义](https://kafka.apache.org/41/design/design/)

## 数据迁移、双跑和回退

- **确认一致性边界。** 用户归属、项目、已批准知识、原生任务代次、回执和不可变来源为
  主库事实。新依赖使用版本化的内部消息，消息仅带需要的 ID 和参数。敏感正文、密钥和
  完整日志不随缓存键、任务参数或事件广播传播。
- **隔离试迁移与对账。** 从脱敏备份恢复，核对表计数、外键、稳定 ID 和业务摘要。
  按同一批操作比较新旧读模型，保留旧写入端。新 worker 或消费者先处理隔离记录或
  影子流量，核对顺序、重试、可重放性和终态，再逐步承接实际作业。
- **数据库切换。** 暂停并排空旧写入，记录水位和最终备份，迁移增量并核对后更换唯一
  写入端。准备明确的回退点。新库开始接收写入后，只有反向增量已对账并验证可用才回切
  旧库，否则保留新库处理故障，避免遗漏新审批或重复派发。
- **队列与事件回退。** 暂停派发，核对运行中租约与回执，失效旧派发代次，再用数据库
  中未完成的记录恢复原处理器。测试进程崩溃、重复投递、分区重平衡、连接中断、撤销、
  快照恢复和新旧版本混跑。用同一幂等键核对多个路径只能落一个用户可见结果。
- **上线门槛。** 新方案要在相同负载和故障场景下证明达到约定的延迟、恢复和一致性目标。
  记录容量预算、负责人、监控、备份演练和切换步骤，生产接入另行授权。
