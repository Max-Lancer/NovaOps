# NovaOps

NovaOps 是一个面向企业运维场景的运维管理与 RAG 智能问答平台。项目覆盖认证授权、用户管理、工单、资产、知识库、Agent 对话和数据看板，并支持前端 Mock 演示与 Java 真实后端联调。

## 核心能力

- 单租户统一存储：用户、权限、业务数据、知识库向量和 Agent 会话均在同一租户上下文中管理，按身份与权限码控制访问。
- 单身份权限：每个用户绑定一个身份，管理员可维护用户状态、身份和密码。
- 动态权限：后端下发菜单与权限码，前端实现动态路由和按钮级鉴权。
- 知识库：支持文档上传、Apache Tika 异步解析、重叠分块、向量化、分块预览、替换与删除。
- 可信问答：问题先由受控 Router 分流到 METADATA / RAG / CHAT；RAG 路径具备查询改写、相关性过滤、真实 chunk 证据、grounding 与 chunkId 引用完整性校验。
- 运维业务：提供工单、资产、Dashboard 等常见中后台模块。
- 任务型智能体（Agent 工作台）：受控 Plan-and-Act 循环 + 可扩展工具集 + 写操作人工确认 + 全链路审计，并通过 MCP 双向开放/接入外部工具。
- 双运行模式：可完全使用 MSW Mock，也可连接 Spring Boot、MySQL、Qdrant 与 SiliconFlow。
- 主题与布局：支持亮色/暗色主题、紧凑模式、动态菜单、多标签页和全局 Agent 浮窗。

## 技术栈

### 前端

- Vue 3、TypeScript、Vite
- Ant Design Vue、Pinia、Vue Router
- Axios、ECharts、MSW
- ESLint、Prettier、Husky、lint-staged、commitlint

### 后端与 AI

- Java 17、Spring Boot 3.4、Spring AI
- MyBatis、MySQL 8、JWT
- Apache Tika、Qdrant
- SiliconFlow OpenAI 兼容接口

## 项目结构

```text
NovaOps/
├─ backend/
│  ├─ sql/                         # 初始化与升级脚本
│  └─ src/main/
│     ├─ java/com/novaops/backend/
│     │  ├─ auth/                  # 认证、用户与权限
│     │  ├─ ticket/                # 工单
│     │  ├─ kb/                    # 文档解析、分块与检索
│     │  ├─ agent/                 # RAG 对话与会话
│     │  └─ common/                # 响应、异常与安全上下文
│     └─ resources/mapper/         # MyBatis 映射
├─ src/
│  ├─ api/                         # 接口客户端
│  ├─ components/                  # 通用组件与 Agent 浮窗
│  ├─ composables/                 # 对话等组合式逻辑
│  ├─ layout/                      # 后台布局
│  ├─ mocks/                       # MSW 数据与处理器
│  ├─ router/                      # 静态和动态路由
│  ├─ store/                       # 用户、主题、标签页、对话状态
│  ├─ views/                       # 页面模块
│  └─ utils/                       # 请求、SSE 等工具
├─ docker-compose.yml              # 一键启动 MySQL + Qdrant + 后端 + 前端
├─ Dockerfile                      # 前端镜像（Node 构建 + Nginx 托管）
├─ docker/nginx.conf               # Nginx：SPA 回退、/api 反代、SSE 关闭缓冲
├─ backend/Dockerfile              # 后端镜像（Maven 构建 + JRE 运行）
└─ .env.example                    # 环境变量示例
```

## 环境要求

- Node.js 20+ 与 npm
- Java 17 与 Maven 3.9+
- MySQL 8
- Docker 与 Docker Compose（一键整体启动时需要；手动模式下仅 Qdrant 需要 Docker）
- SiliconFlow API Key（知识库向量化和 RAG 问答时需要）

## 快速开始

### 方式一：前端 Mock 演示

```bash
npm install
npm run dev
```

默认访问地址：`http://127.0.0.1:5173/login`。

`.env.development` 可配置：

```dotenv
VITE_API_BASE_URL=/api
VITE_ENABLE_MOCK=full
```

`VITE_ENABLE_MOCK` 支持：

- `full`：所有接口使用 MSW。
- `partial`：已实现的接口访问 Java 后端，其余接口由 MSW 接管。
- `off`：关闭 MSW，所有 `/api` 请求访问真实后端。

预置账号密码均为 `123456`：

| 账号 | 身份 | 用途 |
| --- | --- | --- |
| `admin` | 管理员 | 全部功能及用户管理 |
| `staff` | 运维人员 | 工单、资产和智能问答 |
| `guest` | 访客 | 授权范围内只读访问 |

新账号通过邮箱注册并激活，默认授予普通成员身份；管理员账号请通过初始化脚本创建（默认 `admin / 123456`）。

### 方式二：一条命令容器启动（MySQL + Qdrant + 后端 + 前端）

```bash
cp .env.docker.example .env    # PowerShell: Copy-Item .env.docker.example .env
# 编辑 .env，至少填入 NOVAOPS_JWT_SECRET（≥32 字节随机值）
docker compose up -d
```

首次启动会构建前后端镜像，并在 MySQL 数据卷首次创建时自动导入 `backend/sql/novaops_init.sql`，完成后访问：

- 前端：`http://127.0.0.1:8088`
- 后端：`http://127.0.0.1:8090`
- Qdrant：`http://127.0.0.1:6333`
- MySQL：`127.0.0.1:13306`（root / `.env` 中的 `NOVAOPS_DB_PASSWORD`）

端口、密钥与 SiliconFlow Key 均通过 `.env` 配置，所有发布端口默认只绑定 `127.0.0.1`；`docker compose down -v` 可清空数据重新初始化。

### 前端容器：构建、启动、校验与回滚

前端镜像由根目录的 `Dockerfile` 构建。Nginx 托管静态资源，将前端路由回退到 `index.html`，并将 `/api/` 转发给同一 Compose 网络中的后端。登录页默认隐藏演示账号及密码。仅在隔离演示环境中使用 `docker compose build --build-arg VITE_SHOW_DEMO_ACCOUNTS=true frontend` 替换下方构建命令。本地开发可在 `.env.local` 中设置 `VITE_SHOW_DEMO_ACCOUNTS=true` 后重启 Vite。此开关只控制提示，部署到其他环境前仍需更改预置账号密码。

已准备好 `.env` 且后端服务健康时，可以单独更新前端。若需快速回滚，在构建前用 `docker image tag novaops-frontend:local novaops-frontend:previous` 保留当前可用镜像。

```bash
docker compose build frontend
docker compose up -d --no-deps frontend
node tests/check-deployment.mjs http://127.0.0.1:8088
```

检查脚本使用 Node.js 22，无需登录。若调整了 `WEB_HOST_PORT`，请替换命令中的端口。任一检查失败时进程会返回非零退出码。

- `/index.html`、`/login`、工作台和工单详情深层链接应返回相同的 HTML，包含 `Cache-Control: no-store`。
- 从入口页提取的带哈希 JS 和 CSS 应能下载，类型正确，缓存时间为 30 天且带有 `immutable`。
- `GET /api/health` 应返回 JSON，`status` 为 `UP`。该检查只验证后端存活和代理转发。

SSE 需要单独验证。使用具备诊断权限的账号打开测试工单，点击“AI 辅助诊断”和“开始诊断”。在浏览器网络面板查看任务的 `POST /api/agent/tasks/{id}/stream`，确认响应类型为 `text/event-stream`，且 `X-Accel-Buffering` 为 `no`。选择包含耗时检索的任务，核对流结束前已收到多批事件。仅检查响应头无法判断事件何时到达。

若知识库有相关资料且模型提议写入备注，刷新页面应恢复同一待确认任务。拒绝后检查工单没有新增备注。批准路径请使用独立测试工单，检查新增备注与预览一致。

若已保留旧镜像，按以下步骤只回滚前端。没有旧镜像时，从上一可用版本重新构建前端，再执行重建和校验命令。

```bash
docker image tag novaops-frontend:previous novaops-frontend:local
docker compose up -d --no-deps --no-build --force-recreate frontend
node tests/check-deployment.mjs http://127.0.0.1:8088
```

### 方式三：手动运行完整服务

#### 1. 初始化数据库

创建数据库并导入完整初始化脚本：

```sql
CREATE DATABASE novaops DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
```

```bash
mysql -uroot -p novaops < backend/sql/novaops_init.sql
```

如果数据库来自旧版本，再执行：

```bash
mysql -uroot -p novaops < backend/sql/refactor_rag_migration.sql
mysql -uroot -p novaops < backend/sql/add_agent_chat_execution_audit.sql
mysql -uroot -p novaops < backend/sql/migration_system_observe.sql
mysql -uroot -p novaops < backend/sql/migration_agent_task_evidence.sql
mysql -uroot -p novaops < backend/sql/migration_agent_confirmation.sql
mysql -uroot -p novaops < backend/sql/migration_agent_execution.sql
mysql -uroot -p novaops < backend/sql/migration_agent_lease.sql
mysql -uroot -p novaops < backend/sql/migration_agent_recovery.sql
mysql -uroot -p novaops < backend/sql/migration_ticket_due_date.sql
mysql -uroot -p novaops < backend/sql/migration_ticket_messages.sql
mysql -uroot -p novaops < backend/sql/migration_ticket_message_read.sql
mysql -uroot -p novaops < backend/sql/migration_asset_inspection.sql
```

**已有数据库在使用「系统详情」（运行概览、运行日志）之前，必须先执行 `backend/sql/migration_system_observe.sql`。** 未执行时，相关接口会因缺少 `system:observe` 权限以及 `sys_module_check`、`sys_access_log` 表而失败。该脚本可重复执行。全新库只导入 `novaops_init.sql` 即可，其中已包含同等表结构（模块检查时间 `checked_at` 为毫秒精度 `datetime(3)`）。Docker 的 MySQL 数据卷若在该功能加入之前已经初始化，`docker compose up` 不会改旧卷，同样需要手工执行这份迁移。撤回用 `backend/sql/rollback_system_observe.sql`。

#### 2. 启动 Qdrant

```bash
docker compose up -d qdrant
```

Qdrant HTTP 与 gRPC 默认端口分别为 `6333` 和 `6334`。

#### 3. 配置环境变量

至少配置数据库、JWT 和 SiliconFlow 密钥。`NOVAOPS_JWT_SECRET` 没有默认值，缺失或长度不足 32 字节时后端会拒绝启动。PowerShell 示例：

```powershell
$env:NOVAOPS_DB_URL="jdbc:mysql://127.0.0.1:3306/novaops?useSSL=false&serverTimezone=Asia/Shanghai&allowPublicKeyRetrieval=true&characterEncoding=utf8"
$env:NOVAOPS_DB_USERNAME="root"
$env:NOVAOPS_DB_PASSWORD="你的数据库密码"
$env:NOVAOPS_JWT_SECRET="请替换为足够长的随机密钥"
$env:SILICONFLOW_API_KEY="你的 API Key"
```

可选配置：

```dotenv
SILICONFLOW_BASE_URL=https://api.siliconflow.cn
SILICONFLOW_CHAT_MODEL=Qwen/Qwen3-8B
SILICONFLOW_EMBEDDING_MODEL=BAAI/bge-m3
QDRANT_BASE_URL=http://localhost:6333
QDRANT_COLLECTION=novaops_kb
NOVAOPS_KB_STORAGE=./data/kb
NOVAOPS_AGENT_TOP_K=5
NOVAOPS_AGENT_MIN_SCORE=0.55
NOVAOPS_AGENT_RETRIEVAL_VALIDATION_MIN_SCORE=0.5
NOVAOPS_AGENT_METADATA_MAX_DOCUMENTS=200
NOVAOPS_TICKET_STORAGE=./data/attachments
NOVAOPS_TICKET_MAX_FILE_BYTES=20971520
```

知识库分片上传的临时分片落在 `NOVAOPS_KB_STORAGE/_uploads/`，工单附件落在 `NOVAOPS_TICKET_STORAGE`；两者都是本地运行时目录，已在 `.gitignore` 中忽略，容器化部署时需要挂载出去。

不要提交真实密码、API Key 或本地配置文件。

#### 4. 启动后端

```bash
cd backend
mvn -gs mvn-settings.xml spring-boot:run
```

后端默认地址：`http://127.0.0.1:8090`。

#### 5. 启动前端

```bash
npm install
npm run dev
```

Vite 会将 `/api` 代理到 `http://127.0.0.1:8090`。

## 主要接口

### 认证与用户

- `POST /api/auth/login`
- `POST /api/auth/refresh`
- `POST /api/auth/register`
- `GET /api/auth/verify`
- `GET /api/auth/me`
- `GET /api/auth/menu`
- `GET /api/auth/roles`
- `GET /api/auth/users`
- `PUT /api/auth/users/{id}/status`
- `PUT /api/auth/users/{id}/role`
- `PUT /api/auth/users/{id}/password`

### 知识库与 Agent

- `GET/POST /api/kb/documents`
- `GET/PUT/DELETE /api/kb/documents/{id}`
- `GET /api/kb/documents/{id}/chunks`
- `POST /api/kb/documents/{id}/replace`
- `POST /api/agent/chat`（SSE）
- `GET /api/agent/conversations`
- `GET /api/agent/conversations/{id}`
- `POST /api/agent/tasks`（任务型智能体）
- `POST /api/agent/tasks/{id}/stream`（SSE）
- `POST /api/agent/tasks/{id}/confirm` / `POST /api/agent/tasks/{id}/cancel`
- `GET /api/agent/tasks` / `GET /api/agent/tasks/{id}`
- `GET /api/agent/tasks/{id}/evidence`（按任务归属读取完整工具证据）
- `POST /api/mcp`（MCP Server，默认禁用）

#### 任务型智能体（Agent 工作台）

在受控问答之外，项目提供任务型智能体：用户下达运维目标，Agent 在**用户权限范围内**、**业务状态机约束内**、**全链路审计**下规划并执行。

- 范式：受控 Plan-and-Act——模型负责"计划与总结"，代码负责"派发、校验、限额"；步骤失败/空结果触发事件驱动的有界重规划（默认 ≤2 次，总步数 ≤10）。
- 工具：`ticket.search/detail/assign/transfer/close/comment`、`asset.search`、`kb.search/metadata`，可动态扩展（实现 `AgentToolExecutor` 即自动注册）；远端 MCP 工具桥接后以 `mcp_<server>_<tool>` 出现。
- 写操作两段式确认：WRITE 工具先返回效果预览（不落库），用户在前端确认后才真正执行；状态机与动作级权限由 Service 层强制。
- 审计：任务、步骤流水与每一次工具调用（含越权拦截）均落库（`agent_task` / `agent_task_step` / `agent_audit_log`）。
- 完整证据：成功工具调用的原始 JSON 在展示截断前同步写入 `agent_task_evidence`，任务详情可按归属读取；知识库报告的 `[证据:任务ID:步骤序号#chunkId]` 须命中本任务的真实片段，已确认写操作须引用对应的成功步骤。引用不合格时报告改为保守提示。该校验保证引用身份与归属，不替代语义事实核验。
- 运行模型：引擎循环护栏（步数/重规划/观察截断/单步超时）见 `app.agent.task.*` 配置。多个后端共享 MySQL，租约失效后从数据库检查点恢复任务。工单写入与成功回执同事务提交。
- 线程池：任务主循环与工具执行使用两个独立池（`nova-agent-*` / `nova-agent-tool-*`），避免任务线程阻塞等工具时双重占坑；工具池满载时快速拒绝并由引擎降级为单步失败重规划，配置见 `app.agent.executor-*` 与 `app.agent.tool-executor-*`。
- MCP Server：`POST /api/mcp`（JSON-RPC 2.0，协议版本 2025-03-26）。设置 `NOVAOPS_AGENT_MCP_SERVER_TOKEN` 后启用；仅暴露只读工具，外部宿主（如 Claude Desktop、IDE Agent）以 `Authorization: Bearer <token>` 接入。
- MCP Client（接入外部工具，如 Tavily）：

```yaml
app:
  agent:
    mcp:
      remote:
        servers:
          - name: tavily
            endpoint: https://mcp.tavily.com/mcp
            token: ${TAVILY_API_KEY:}
            enabled: ${TAVILY_MCP_ENABLED:false}
```


Agent 对话会先返回受控路由结果（`route` 事件），并根据路由确定性生成可公开展示的行动计划（`plan` 事件），再执行真实的处理管线；展示计划不再额外调用模型。路由器只接受版本化 JSON，支持 `METADATA`、`RAG`、`CHAT`、`CLARIFY`、`REJECT`；置信度不足或路由模型不可用时不会默认执行检索，而是返回澄清提示。`METADATA` 直接根据数据库元数据生成列表、详情和统计，不执行向量检索或回答模型；`CHAT` 仅处理路由器明确识别的合理通用对话。RAG 没有有效证据时不会调用回答模型，回答未通过 grounding / chunkId 完整性校验时会安全拒答；会话首轮没有可补全的指代时也会跳过检索词改写调用。路由、候选 chunk、有效 chunk、引用和校验结果会写入 `agent_message.execution_json`。任务型 Agent 的真实 Plan-and-Act 由独立引擎处理，不受对话展示计划调整影响。

`POST /api/agent/chat` 的 SSE 事件如下：

| 事件 | 用途 |
| --- | --- |
| `route` | 受控路由结果、意图、置信度、检索词与项目支持的过滤条件 |
| `plan` | 一次性下发 `steps`，包含 `action/label/query/reason/status`，已按路由裁剪 |
| `step` | 按 `action` 更新执行状态：`running/done/failed`，结果摘要放在 `payload` |
| `delta` | 回答正文增量 |
| `citation` | 知识库引用列表 |
| `evidence` | 通过校验的原始检索证据 |
| `meta` | 检索与校验统计、依据校验结果与耗时 |
| `done` | 本轮正常完成 |
| `error` | 本轮失败；包括建会话等流建立前的同步异常 |

该接口必须返回 `text/event-stream`。前端发现 HTTP 200 携带普通 JSON 错误体时，会读取其中的 `message` 并显示错误，不再产生空白 AI 气泡。

#### Agent 任务恢复

**部署范围** 所有后端实例必须使用相同版本并连接同一 MySQL 8 主库。检查点、租约、回执与工单业务必须共用同一数据源和事务管理器。任务 ID 和批准步骤 ID 一起标识一次写操作。用户新建的另一项任务有独立的执行记录。

**升级** 先停止接收任务，处理完原版本待确认操作和运行中的任务，备份数据库并停止旧实例。已有租约表的第三步库仅执行最后一条命令，第二步库执行最后两条，第一步库执行最后三条。新库直接使用新版初始化脚本。已有库不要执行会删表的 `novaops_init.sql` 或 `add_agent_module.sql`。

```bash
mysql -u root -p novaops < backend/sql/migration_agent_confirmation.sql
mysql -u root -p novaops < backend/sql/migration_agent_execution.sql
mysql -u root -p novaops < backend/sql/migration_agent_lease.sql
mysql -u root -p novaops < backend/sql/migration_agent_recovery.sql
```

**执行权** 每个服务实例启动时生成独立的 `worker_id`。领取任务时递增 `lease_epoch`，按数据库时钟持有 60 秒租约，每 15 秒为未结束的派发续租。等待确认、进入退避或任务结束时释放租约，保留版本号和已用重试次数。启动时及每隔 5 秒扫描一次，未过期的租约不得接管。扫描间隔和数据库负载会影响实际恢复时间。

**重试** 对模型限流或临时错误、检索服务或数据库短暂故障、执行池拒绝派发，按任务共享 3 次额外重试，分别随机等待 3–5、6–10、11–20 秒后才允许领取。查看 `agent_task_lease.retry_count`、`retry_reason` 和 `retry_at` 可核对累计次数、最近原因和最早可重试时间。业务重规划使用独立预算。重试耗尽后任务失败，涉及已批准写入或外部调用结果不明时转人工核对。数据库完全不可写时无法持久化本次退避，停止本次执行，由后续扫描在租约失效后接管。

| 中断位置 | 恢复行为 |
| --- | --- |
| 等待人工确认 | 原用户从历史记录查看原参数和预览。确认自生成起 24 小时有效，按数据库时钟判断。相同决定重复提交只返回已有结果。 |
| 批准或拒绝后，工作线程尚未执行 | 决定和运行检查点同事务提交。仅领取租约可用且已到重试时间的运行检查点。恢复前重查账号和权限。 |
| 执行池满或重启后尚未派发 | 原用户仍可停止任务。取消与写入通过同一任务行锁串行执行。若当前步骤已有工单回执但还未保存审计，取消返回 409，保留检查点继续补全记录。 |
| 计划、只读工具、重规划、总结 | 从最近成功提交的步骤续跑。已保存的结果直接复用。尚未保存的模型请求或本地只读查询可能再次调用。 |
| 工单指派、转派、关闭、备注 | 工具线程在同一事务中锁定任务、校验批准和参数、写入工单并保存回执。写入前及提交前校验实例、版本和有效期，校验失败时回滚。恢复先查回执，成功则复用，未提交且仍有有效授权时才能重新执行。旧指派和转派预览缺少目标用户 ID 时必须重新发起。 |
| 超时无法确认写入结果、运行快照损坏或远端 MCP 调用超时、中断 | 标记 `NEEDS_REVIEW`，停止自动推进。不要直接重跑任务。 |
| 历史任务没有运行检查点 | 不推断批准或自动重放。原清扫策略继续处理失效会话。 |

**恢复监控** 任务中心可按等待执行、等待重试和恢复中筛选。`GET /api/agent/tasks/{id}` 返回 `task.phase`、`task.eventVersion`、`task.recoveryCount`、`task.retryCount` 及 `timeline`。`agent_task_event` 的版本号在每个任务内递增，按提交顺序展示，旧任务不补录历史。`GET /api/agent/tasks/stats` 按当前用户汇总恢复执行开始次数、已安排重试次数和当前等待重试的任务数。一次重试实际开始执行时也可能计入恢复次数，两个累计值不可相加。

工作台和任务中心收到 SSE 后查询已提交详情，断线时退避重连。连到没有本地执行会话的实例或连接静默时，定期查询同一主库的任务详情。重启时，涉及远端工具的待执行计划会等首次 MCP 工具发现完成后再恢复。若发现完成后仍缺少所需工具，则转人工核对。

**核对** 在任务中心筛选“待人工核对”，查看工单、执行步骤和审计。按 `task_id`、`step_id` 对照 `agent_task_confirmation` 与 `agent_tool_execution`，确认业务是否已发生。待确认快照损坏时详情接口返回 `pendingConfirmationError` 并保留历史，不提供批准入口。核对完成后再决定是否单独创建未完成事项。当前版本不提供强制重放功能。检查点和回执可能包含业务数据，按工单的访问和保留策略管理。

**回退** 停止新任务，等待运行中、退避中和待确认任务清空并核对结果不明的工单。备份数据库，停止全部新版实例，再部署第三步版本。保留 `agent_task_event` 和 `agent_task_lease` 用于核查，回退无需删表。禁止混跑。若退至不校验租约的第二步版本，只能运行一个实例。

**验收** 在 `backend` 运行 `mvn test`。默认使用 H2，未配置专用库或容器时跳过 MySQL 用例。Docker 可用时，在 `backend` 运行 `mvn "-Dnovaops.mysql.container=true" test` 与 CI 对齐。Testcontainers 启动独立 MySQL，验证重复迁移、事务回滚和旧数据可读性，再运行崩溃恢复及工单并发测试。CI 会检查测试报告是否缺失或跳过。容器内的事务回滚检查不覆盖旧版应用重新部署。

若使用自行管理的测试库，先创建独占的临时 MySQL 8 库并导入新版 `novaops_init.sql`。配置环境变量 `NOVAOPS_AGENT_TEST_MYSQL_URL`、`NOVAOPS_AGENT_TEST_MYSQL_USER`、`NOVAOPS_AGENT_TEST_MYSQL_PASSWORD`，运行 `mvn "-Dtest=AgentExecutionCrashMySqlTest,ConfirmationRecoveryTest" test`。测试子 JVM 在备注与回执提交后立即退出，父进程重建两个服务实例并发接管，核对备注、回执、证据、审计各一条且任务完成。另有用例在写入前阻塞一个实例，分别由另一实例取消或接管，再放行原实例。测试直接调早数据库中的到期时间。测试使用模型与鉴权替身，会写入测试工单，不可连接共享库。现有工单会话集成测试另需 `NOVAOPS_TICKET_CHAT_MYSQL_*` 同名后缀变量。

### 工单

- `GET/POST /api/tickets`
- `GET/PUT /api/tickets/{id}`
- `POST /api/tickets/{id}/actions`
- `GET/POST /api/tickets/{id}/comments`
- `POST /api/tickets/{id}/attachments`

## 常用命令

```bash
npm run dev
npm run build
npm run lint
npm run format
```

后端验证（单元测试覆盖登录安全逻辑、自助注册约束、权限码校验、JWT 密钥与工单 ID 生成）：

```bash
cd backend
mvn -gs mvn-settings.xml test
```

生产构建生成在 `dist/`，该目录已被 Git 忽略，可部署到 Nginx 等静态服务器。

### CI

每次向 `master` 推送，以及所有 pull request，都会在 GitHub Actions 中并行运行两项检查（见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)）：

- **frontend**：Node.js 22，执行 `npm ci`、`npm run lint`、`npm run test`、`npm run build`。
- **backend**：Java 17（Temurin），在 `backend/` 下执行 `mvn -B test`。测试使用 H2，不依赖 MySQL；依赖从 Maven Central 拉取。

结果在仓库的 **Actions** 页，以及对应 pull request 的 **Checks** 中查看。仓库可以在分支保护规则里把 `frontend` 和 `backend` 设为合并前必须通过的检查。本地的 Husky 与 commitlint 仍然负责提交前拦截，CI 是远端门禁。

## 安全说明

- 生产环境必须覆盖默认数据库密码和 `NOVAOPS_JWT_SECRET`。
- 知识库文件、向量数据、本地环境变量和构建产物均不应提交到仓库。
- 业务数据归属由服务端认证上下文统一确定，前端无法自行声明。
