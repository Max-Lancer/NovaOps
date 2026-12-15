# NovaOps 校招开发进度

**更新于 2026-12-15** · 基准分支 `Lancer/campus-recruiting` · 功能分支 `Lancer/campus-agent-recovery-ui` · 分支起点 `7e43a7d` · [开发规范](AGENTS.md)

## 当前状态

**当前仍在总路线第 1 阶段。** [PR #21](https://github.com/Max-Lancer/NovaOps/pull/21) 已合入校招基准 `7e43a7d`。Agent 恢复专项第 4 步已在功能分支实现，尚未合入校招基准。待在 Docker 环境核验容器启动和 CI，再做双实例联调与审查。尚未进入 Redis 阶段。

| 已交付 | 能做什么 | 依据 |
| --- | --- | --- |
| 工单与资产 | 本人报修、进度跟踪、实时沟通、未读提醒、资产巡检和异常转单 | [工单沟通 #17](https://github.com/Max-Lancer/NovaOps/pull/17)、[巡检 #18](https://github.com/Max-Lancer/NovaOps/pull/18) |
| 智能诊断 | 读取工单及关联资产、检索资料、校验报告引用，处置备注需确认 | [诊断与证据 #16](https://github.com/Max-Lancer/NovaOps/pull/16) |
| 恢复第一阶段 | 保存确认请求和快照，重启后原用户可继续确认，重复决定不会重复执行 | [PR #19](https://github.com/Max-Lancer/NovaOps/pull/19) |
| 恢复第二阶段 | 保存运行检查点，重启后复核授权并恢复，工单写入防重，结果不明时停止执行 | [PR #20](https://github.com/Max-Lancer/NovaOps/pull/20) |
| 恢复第三阶段 | 多实例租约、过期接管、有限重试和旧实例写入隔离 | [PR #21](https://github.com/Max-Lancer/NovaOps/pull/21) |

## 校招总路线（六个阶段）

依据 2026-12-12 云端会话《确认云端代码仓库可见性》中的校招规划和后续 Agent 专项设计整理。原计划保留模块化单体架构，先用现有 MySQL 和 Spring 调度能力解决可靠性与并发问题，再按需引入 Redis 和消息队列。下表为当时约六周的参考顺序，工期均为初估，未交付的内容尚未排期。

| 阶段 | 目标与原估工期 | 计划内容与当前边界 |
| --- | --- | --- |
| 1 | Agent 持久化与故障恢复 · 5–7 天 | 先保证重启可续跑、写入不重复，再支持多实例接管。细化后的专项共四步，各步进度见下方专项表。 |
| 2 | Redis 限流、缓存与跨实例 SSE · 4–6 天 | 优先限制每用户请求频率、每日 Token、并发任务数和单任务模型调用次数。用 Redis Pub/Sub 跨实例通知工单消息，保留数据库补查。再评估登录限流、权限和知识库元数据缓存及失效策略。当前 [工单消息订阅](backend/src/main/java/com/novaops/backend/ops/ticket/service/TicketMessageEvents.java) 仍在进程内。 |
| 3 | 工单复盘与知识沉淀 · 4–6 天 | 诊断时推荐相似工单，关闭时由 AI 生成摘要和复盘草稿，经人工审核后进入知识库。收集方案反馈，后续可扩展 SLA 预警与升级处理。 |
| 4 | RabbitMQ 异步文档处理 · 5–7 天 | 从上传完成到解析、分块、向量化、写入 Qdrant 和更新状态，提供进度查询。处理可靠投递、重复消费、限流、重试与死信，验证文档删除和异步处理并发时 MySQL 与向量库的一致性。 |
| 5 | 监控、链路追踪与压测 · 4–5 天 | 用 TraceId 关联请求，拟用 Actuator、Micrometer、Prometheus 和 Grafana 观测接口延迟与错误率、JVM、慢 SQL、缓存命中、模型用量与首字延迟、检索耗时、任务成功率、SSE 重连及队列积压。用 k6 或 JMeter 对工单、检索和消息推送做同条件前后对照。 |
| 6 | 集成测试、部署与文档 · 3–5 天 | 建立校招线 CI，覆盖 MySQL 并发、Redis、进程重启、重复消费与 Playwright 端到端测试。评估 Flyway，补齐部署、迁移、回滚与演示说明。 |

## Agent 恢复专项（总路线第 1 阶段）

专项设计以 `a212a52` 为基线，细化后原估共 9–15 个开发日。它和总表第 1 阶段的粗估指向同一项工作，工期不相加。

| 专项步骤 | 原估 | 状态与验收目标 |
| --- | --- | --- |
| 1. 任务快照与人工确认 | 2–3 天 | PR #19 已合入。等待确认时重启，原用户仍可批准或拒绝，同一决定不会重复生效。 |
| 2. 写操作幂等与检查点恢复 | 3–5 天 | PR #20 已合入。单实例下，在工单备注与回执提交后中断进程，恢复后备注只出现一次，并补全证据和审计。 |
| 3. 多实例调度、租约与有限重试 | 2–4 天 | PR #21 已合入。双实例竞争只有一个领取，租约过期后可接管，旧实例无法回写。 |
| 4. 前端恢复、监控与集成测试 | 2–3 天 | **功能分支已实现，待联调**。恢复时间线、跨实例状态同步、统计和故障注入 CI 见下文。 |

### 专项第 3 步的实现与验收

[租约表迁移](backend/sql/migration_agent_lease.sql) 只新增一张表。[租约管理](backend/src/main/java/com/novaops/backend/agent/task/TaskLeaseStore.java) 使用数据库时间。租约有效期 60 秒，心跳间隔 15 秒，恢复扫描间隔 5 秒。每个任务累计最多额外重试 3 次，退避范围依次为 3–5、6–10、11–20 秒。数据库完全不可写时本次退避无法入库，保留原检查点，待租约失效后重新扫描。

- **执行权**。从 [任务恢复入口](backend/src/main/java/com/novaops/backend/agent/task/AgentTaskService.java) 和 [清扫任务](backend/src/main/java/com/novaops/backend/agent/task/AgentTaskCleanupTask.java) 入手。用 MySQL 条件更新和版本号领取任务，记录执行实例、租约到期时间和递增的隔离令牌（`lease_epoch`）。运行时心跳续租，等待人工确认时释放租约，失效后从已提交检查点接管。
- **防止旧实例写入**。状态推进、检查点保存和工单写入都要核对执行实例、令牌与租约有效期。业务写入在同一事务内锁定并复核执行权，继续使用已有回执防重。取消、超时和清扫也要遵守同一规则。
- **重试边界**。模型限流或临时故障、数据库或 Qdrant 短暂不可用、执行池满时，按原因限次重试，采用指数退避和随机抖动。持久化重试预算，与业务重规划次数分开。撤权、取消和确认过期不自动重试。写入超时先查回执，结果不明时进入 `NEEDS_REVIEW`，禁止盲目重放。
- **验收**。让两个后端实例共用隔离的 MySQL 库，分别验证并发领取、运行中断后接管、旧实例暂停至租约失效再恢复、取消与写入竞争、重试耗尽。核对工单、回执、证据和审计，确保无重复写入、无旧实例回写，已提交的操作可追溯。

### 专项第 4 步的实现与验收

- [任务中心](src/views/agent/tasks.vue) 与 [工作台](src/views/agent/console.vue) 共用[恢复面板](src/components/agent/TaskRecovery.vue)，显示等待执行、等待重试、恢复中、待人工核对、退避原因和时间线。工作台按当前用户统计恢复次数、重试次数和等待重试的任务数。
- [事件记录](backend/src/main/java/com/novaops/backend/agent/task/TaskJournal.java) 随任务变更在同一事务写入。恢复次数按恢复执行开始计，重试次数取自租约。历史事件不补录。[同步逻辑](src/views/agent/taskSync.ts) 断线后退避重连，定期查详情兜底。按任务版本、步骤 ID 和事件版本核对快照，旧实例重放不能重新弹出已处理的确认。
- [CI](.github/workflows/ci.yml) 启用 Testcontainers MySQL，检查重复迁移、事务回滚及旧数据可读性，并校验 Surefire 报告，防止 [工单消息并发](backend/src/test/java/com/novaops/backend/ops/ticket/service/TicketMessageMySqlTest.java)、[崩溃恢复](backend/src/test/java/com/novaops/backend/agent/task/AgentExecutionCrashMySqlTest.java) 和确认恢复测试静默跳过。

**另行评估**。将待人工核对任务扩展为可登记处理结论、审核后继续执行的流程，列为后续补充建议。当前核对方式见 [README](README.md)。

## 技术决定与限制

- 启动及定时清扫从已提交的检查点恢复。未保存的只读调用可能重复，缺少检查点的旧任务不自动重放。
- [ToolExecutionStore](backend/src/main/java/com/novaops/backend/agent/task/ToolExecutionStore.java) 将指派、转派、关闭、备注与回执放在同一事务中，恢复时先查回执。外部调用结果不明时转人工核对，避免重放造成重复操作。
- 升级旧库前查阅 [README](README.md) 的恢复说明。第三步库增量执行 [事件表迁移](backend/sql/migration_agent_recovery.sql)，第二步库先补租约迁移。回退前排空任务、核对工单并停掉新版，保留事件表与租约表，禁止混跑新旧版本。

## 验证与最近记录

- **2026-12-15** · 专项第 4 步，基于 `7e43a7d`。独立 MySQL 8.0.45 使用基准版及新版分别建库，各重复执行两次事件表迁移。另在该临时实例执行 CI 的 Spring 建库及迁移逻辑，验证事务回滚和旧任务可读。后端全量 298 项通过，0 跳过，含真实 MySQL 并发、子 JVM 崩溃、接管和事件记录核验。模型与鉴权使用替身。前端 113 项通过，覆盖模拟断线换实例、重复乱序、已处理确认、撤权停止重试、保留输入与时间线。`npm run lint`、`npm run build` 通过，构建有大包提示。Docker 引擎不可用，本地 Testcontainers 启动失败。尚未运行远端 CI、两个完整应用实例的浏览器联调、真实模型和 Qdrant 故障演练或应用版本回退演练。

- **2026-12-14** · 专项第 3 步，基于 `871fa0e`。更新调度、检查点、事务写入、清扫和退避。隔离 MySQL 8.0.45 分别使用基准版及新版建库，各重复执行两次租约迁移成功。后端全量 `mvn test` 共 297 项通过，0 失败、0 错误、0 跳过，包含真实 MySQL 工单消息和 Agent 恢复测试。子 JVM 在工单备注和回执提交后退出，两个独立服务实例竞争恢复，最终备注、回执、证据和审计各一条。另验证阻塞旧实例后取消或接管、续租及重试耗尽。[审查](https://github.com/Max-Lancer/NovaOps/pull/21#pullrequestreview-6334057896) 复现并修复两处问题。领取时跳过被锁任务，避免阻塞其他任务恢复。仅在取消事务确实改变任务状态时广播取消事件。测试调早数据库到期时间，模型和鉴权使用替身。未进行两个完整应用进程的部署联调、真实模型及 Qdrant 故障联调或版本回退演练。前端未改动，未在本地运行前端测试。

- **2026-12-14** · 建立交接记录后，回查 12 月 12 日云端原方案，补入六阶段总路线与四步专项计划，修正原先的下一步建议。已对照当前代码、PR 记录和 CI 配置，本次同步只更新进度文档，未重跑应用测试。
- **2026-12-12** · 第二阶段合入。按 [PR #20 验证记录](https://github.com/Max-Lancer/NovaOps/pull/20)，后端 284 项、前端 108 项及构建通过，并验证 MySQL 进程中断恢复。模型与鉴权使用替身，真实大模型端到端联调仍待完成。
