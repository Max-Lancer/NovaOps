# NovaOps 校招开发进度

**更新于 2026-12-14** · 基准分支 `Lancer/campus-recruiting` · 最近代码提交 `14cbabf` · [开发规范](AGENTS.md)

## 当前状态

校招线以可演示的工单业务和可靠的 Agent 执行为主。任务恢复第二阶段已合入，支持单实例、同一 MySQL 数据源。尚未确定第三阶段范围。

| 已交付 | 能做什么 | 依据 |
| --- | --- | --- |
| 工单与资产 | 本人报修、进度跟踪、实时沟通、未读提醒、资产巡检和异常转单 | [工单沟通 #17](https://github.com/Max-Lancer/NovaOps/pull/17)、[巡检 #18](https://github.com/Max-Lancer/NovaOps/pull/18) |
| 智能诊断 | 读取工单及关联资产、检索资料、校验报告引用，处置备注需确认 | [诊断与证据 #16](https://github.com/Max-Lancer/NovaOps/pull/16) |
| 恢复第一阶段 | 保存确认请求和快照，重启后原用户可继续确认，重复决定不会重复执行 | [PR #19](https://github.com/Max-Lancer/NovaOps/pull/19) |
| 恢复第二阶段 | 保存运行检查点，重启后复核授权并恢复，工单写入防重，结果不明时停止执行 | [PR #20](https://github.com/Max-Lancer/NovaOps/pull/20) |

## 下一步与长期方向

**下一阶段尚待确认。** 建议优先完成待人工核对任务的处理流程。当前可筛选和查看 `NEEDS_REVIEW`，核对后仍需人工决定是否另建任务。

- 从 [任务中心](src/views/agent/tasks.vue) 和 [工作台](src/views/agent/console.vue) 梳理一条异常任务，核对步骤、审批、工单结果与回执。后端入口为 [AgentTaskService](backend/src/main/java/com/novaops/backend/agent/task/AgentTaskService.java)。
- 建议验收时覆盖已执行、未执行、仍无法确定三种结果。处理决定可追溯，越权和重复处理被拦截，刷新后状态一致，核对本身不触发写入。
- 后续候选包括执行统计、可安全重试步骤的退避调度和多实例执行权。外部写操作补偿需另行设计。以上均未排期。

## 技术决定与限制

- 启动及定时清扫从已提交的检查点恢复。未保存的只读调用可能重复，缺少检查点的旧任务不自动重放。
- [ToolExecutionStore](backend/src/main/java/com/novaops/backend/agent/task/ToolExecutionStore.java) 将指派、转派、关闭、备注与回执放在同一事务中，恢复时先查回执。外部调用结果不明时转人工核对，避免重放造成重复操作。
- 升级旧库前查阅 [README](README.md) 的恢复说明。按已有迁移状态核对确认表与执行表，勿在旧库直接运行初始化脚本。

## 验证与最近记录

- **2026-12-14** · 建立本地与云端交接记录，核对分支、代码入口和 PR。仅涉及文档及 Git 忽略规则，未重跑应用测试。第三阶段仍待确定。
- **2026-12-12** · 第二阶段合入。按 [PR #20 验证记录](https://github.com/Max-Lancer/NovaOps/pull/20)，后端 284 项、前端 108 项及构建通过，并验证 MySQL 进程中断恢复。模型与鉴权使用替身，真实大模型端到端联调仍待完成。
