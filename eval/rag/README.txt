# NovaOps RAG 种子评测

本轮基于 `Lancer/graduation-project` 的提交 `0d0ea6b`。本地找到一份可读的知识库原文《企业管理知识手册》（`doc_858d79d57b984054`）。这套题覆盖这份文档，结论范围是该手册及其分块。

## 题集

[seeds.json](seeds.json) 在运行前冻结。每题都有预期路由、回答要点和拒答条件，应答题还标注了原文证据的章节、行号及短句。R08 同一会话先发送预热问题，再测试指代追问。共 10 个评分用例，另有 1 个预热轮。

| 用例 | 考察内容 | 预期 | 原文行 |
| --- | --- | --- | --- |
| R01 | 四大职能及其循环关系 | 应答 | 11–18 |
| R02 | 《科学管理原理》的作者、年份和做法 | 应答 | 28 |
| R03 | 稳定业务选 KPI，探索项目选 OKR | 应答 | 57 |
| R04 | 双重汇报与矩阵制的分工问题 | 应答 | 70 |
| R05 | 为什么加薪不足以激励员工 | 应答 | 91 |
| R06 | 控制流程和及时识别偏差的原因 | 应答 | 100、104 |
| R07 | 扁平化组织与强合规行业的敏捷实践 | 应答 | 71、113 |
| R08 | 根据上一轮判断“那套办法”指科层制 | 应答 | 32 |
| R09 | 指定集团和季度的客户满意度考核权重 | 拒答 | 无可用原文 |
| R10 | 赫茨伯格研究的样本人数和地点 | 拒答 | 无可用原文 |

应答题按证据短句判断，运行时再从当前文档分块 API 取得实际 `chunkId`。R09 和 R10 的正确结果是说明手册缺少所问数据，**不提供未经资料支持的具体数字或地点**。

## 本地结果

- 题集与原文 SHA-256 及 10 处证据短句、行号均核对通过。
- 用当前 Java `StructuredTextParser.parseMarkdown` 和默认 600 token 的 `TextChunker` 解析原文，产出 13 个离线文本块。10 处预期证据都能落入完整块。R07 的两处证据分属零起始序号 5 和 10，线上需要分别检查两个候选。离线序号仅用于复核切块过程，实际线上 `chunkId` 需要实时索引确认。
- 运行项目已有的路由、工作流、RAG 管道、SSE、引用完整性、模型 JSON 解析和文档切块测试，**43 个测试通过**。使用替身的测试结果可以验证现有代码的分支行为。
- Python 回归使用模拟 SSE 和审计，覆盖多证据、部分召回、重排丢失、真实引用、服务异常、同会话追问、知识原文校验和配对对照。模拟结果只用于验证评测器。

## 真实基线状态

[baseline-attempt.json](baseline-attempt.json) 记录了本地 Java 后端探测结果。2026-11-30 请求 `http://127.0.0.1:8090/api/kb/documents/health` 得到连接拒绝（WinError 10061）。额外检查显示当前会话的 8080 后端和 6333、16332 Qdrant 端口也不可达。用项目配置对本机 3306 尝试只读连接时，MySQL 返回 1045。当前进程及项目 dotenv 缺少有效的 SiliconFlow 模型密钥。

**真实运行 0/10**。本轮已确认的阻塞点在运行环境，召回准确率、重排损失、引用正确率和拒答准确率均待在线采样。离线验证能确认标准证据进入当前切块流程，暂时无法推出真实模型在哪一环出错。

## 复跑

在能够连接模型的 NovaOps 实例上传冻结题集所用的原文，等知识库中的文档变为 `READY`。采样账号需要知识库读取和问答权限。运行 A/B 对照还需要知识库维护权限，用于读取整库向量指纹。将该账号的登录令牌设置为当前进程的 `NOVAOPS_RAG_TOKEN`。采样会在该账号下产生评测会话。

脚本默认使用题集中的旧文档 ID。若把相同原文上传到了新实例，请从知识库文档详情取当前 ID，并在每次采样中传入 `--document-id <文档ID>`。脚本要求详情返回和冻结原文一致的 SHA-256，旧数据缺少哈希时需先用原文重新索引。迁库无需改动 `seeds.json`。

```powershell
python -X utf8 eval/rag/run.py --check-labels "E:/Projects/NovaOps/backend/data/kb/doc_858d79d57b984054/source.md"
python -X utf8 eval/rag/run.py --base-url http://127.0.0.1:8090 --output rag-baseline.json
```

采样器会取出该文档的真实分块，再运行 SSE 问答并读取对应会话的执行审计。用 `checks` 查看同一证据是否进入初始候选、重排后的候选和最终引用，用 `reply` 查看用户实际收到的文本及校验状态。针对 R07 核对两处证据，针对 R08 核对同会话追问，针对 R09/R10 人工确认没有编造具体值。发现首个异常后按索引分块、路由、召回、相关性筛选、回答与依据校验顺序记录，并保留各阶段的原始状态。

## 原问回查对照

只有改写后的首轮查询返回空候选、与原问题不同且开关启用时，才使用原问题回查一次。两次检索使用相同的阈值、Top K 和文档范围。回查命中后仍执行相关性筛选、引用完整性和回答依据校验。检索异常保留服务不可用状态。执行审计中的 `retrievalTrace` 记录首查、实际查询和是否回查。

固定文档、模型和其他阈值。两次采样使用同一后端构建。Docker 复用同一后端镜像，本地打包运行复用同一 JAR。先把后端环境变量 `NOVAOPS_AGENT_ORIGINAL_QUERY_FALLBACK` 设置为 `false` 后启动后端并采样，再设为 `true` 重新启动并采样。

```powershell
python -X utf8 eval/rag/run.py --output rag-baseline.json
python -X utf8 eval/rag/run.py --output rag-fallback.json
python -X utf8 eval/rag/run.py --compare rag-baseline.json rag-fallback.json --output rag-comparison.json
```

第一条用于关闭回查时采样，第二条用于打开回查时采样。若实例的文档 ID 改了，两条采样命令都应加上相应的 `--document-id`。采样时暂停文档上传、替换、删除和重新索引，并固定 Qdrant 集合配置。工具在每次采样前后通过后端扫描实际 Qdrant 集合，校验整库分块的文档归属、标题、正文和向量。整库指纹忽略重新生成的点 ID 和文档 ID，保留文档分组与重复分块数量。另记录集合配置指纹，覆盖距离度量、HNSW、量化和载荷索引配置。源文档另外校验原文 SHA-256 和有序分块，并核对同一实例中该文档的 SQL 与 Qdrant 分块 ID 及正文。两次运行允许使用不同的文档和分块 ID。

后端将实际启用的回查开关、默认 Top K、向量阈值和重排阈值保存在会话执行审计 `ragSettings`，并记录对话及向量模型、服务来源、相关模型选项、集合、分块配置、重试上限与 SSE 超时。审计记录后端构建 SHA-256。来源字段只包含协议、主机和端口，模型服务的基础路径和 API 路径通过端点 SHA-256 对照。报告不展示密钥、完整地址或 HTTP 头。逐题配对前，校验两侧 RAG 首次检索的 `retrievalTrace.initialQuery`、文档过滤值和实际 `retrievalTrace.effectiveTopK`。逐题行的 `pairStatus` 标明能否配对，`pairStatusCounts` 汇总原因。

对照程序校验两次采样分别关、开回查，并要求其余审计配置、冻结题集、原文、有序分块和采样前后的整库和检索配置指纹一致。缺少可核验的指纹时可用 `--score` 单独评分，A/B 对照需要重采。未运行、服务失败、缺少审计或初始检索输入不一致的题目均不参与增减判定和时延差计算。汇总只计入实验组实际触发回查、对照组首查确认为空且未触发回查的有效配对。未触发回查的可比题仍显示逐题观测，标为 `not_activated`。时延使用服务端生成响应前记录的耗时。若手工标注答案或拒答正确性，可用 `--score REPORT --reviews JSON` 离线汇总，旧的未运行报告也可以评分。

复跑既有 Java 测试时，从 `backend` 目录执行以下命令。

```powershell
mvn -B -o -gs mvn-settings.xml '-Dtest=QuestionRouterTest,RagPipelineTest,CitationIntegrityValidatorTest,AgentControllerSseTest,AgentServicePlanSseTest,AgentWorkflowOrchestratorTest,TextChunkerTest,StructuredTextParserTest,StructuredModelOutputParserTest' test
```

## 仓库内合成 smoke 测试

在仓库根目录运行 `python -X utf8 -m unittest discover -s eval/rag`。smoke/source.txt 与 smoke/seeds.json 使用独立的文档 ID、证据和 SHA-256。测试离线核对原文、模拟检索和 SSE，并检查回查检索不可用时的独立计数 fallback_failed。真实评估待补冻结手册原文、已索引的同源文档、可访问的模型与服务、授权令牌及两次采样报告。
