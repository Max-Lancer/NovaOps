package com.novaops.backend.agent.task;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.engine.AgentTaskEngine;
import com.novaops.backend.agent.engine.AgentTool;
import com.novaops.backend.agent.engine.AgentToolCategory;
import com.novaops.backend.agent.engine.AgentToolExecutor;
import com.novaops.backend.agent.engine.ExecutionLease;
import com.novaops.backend.agent.engine.TaskModelGateway;
import com.novaops.backend.agent.engine.ToolContext;
import com.novaops.backend.agent.engine.ToolDescriptor;
import com.novaops.backend.agent.engine.ToolRegistry;
import com.novaops.backend.agent.engine.ToolResult;
import com.novaops.backend.agent.engine.ToolSchema;
import com.novaops.backend.agent.engine.model.EngineConfig;
import com.novaops.backend.agent.engine.model.EngineEvent;
import com.novaops.backend.agent.engine.model.EngineListener;
import com.novaops.backend.agent.engine.model.EngineState;
import com.novaops.backend.agent.engine.model.PlannedStep;
import com.novaops.backend.agent.engine.model.RunningSnapshot;
import com.novaops.backend.agent.engine.model.StepOutcome;
import com.novaops.backend.agent.engine.model.TaskPlan;
import com.novaops.backend.agent.task.mapper.AgentAuditMapper;
import com.novaops.backend.agent.task.mapper.AgentTaskMapper;
import com.novaops.backend.agent.task.model.AgentAuditRecord;
import com.novaops.backend.agent.task.model.AgentTaskEvidenceRecord;
import com.novaops.backend.agent.task.model.AgentTaskRecord;
import com.novaops.backend.agent.task.model.AgentTaskStepRecord;
import com.novaops.backend.auth.dto.MenuDataResponse;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.ticket.dto.TicketDetailResponse;
import com.novaops.backend.ops.ticket.service.TicketService;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * 任务编排服务的关键守卫测试：
 * 引擎异常逃逸时任务必须落到 FAILED 并广播 error 事件；
 * 终态一旦写入不被后续事件/取消覆盖（SQL 幂等由 AgentTaskMapperTest 覆盖）。
 */
@ExtendWith(MockitoExtension.class)
class AgentTaskServiceTest {

  @Mock
  private AgentTaskEngine engine;
  @Mock
  private ToolRegistry toolRegistry;
  @Mock
  private AuthService authService;
  @Mock
  private AgentTaskMapper taskMapper;
  @Mock
  private AgentAuditMapper auditMapper;

  @Mock
  private TicketService ticketService;

  @Mock
  private ConfirmationStore confirmations;
  @Mock
  private RuntimeStore runtime;
  private RecoveryDatabase recovery;
  private AgentTaskService service;
  private final CurrentSession session = new CurrentSession("user-1", "alice", "Alice");

  @BeforeEach
  void setUp() {
    lenient().doAnswer(call -> {
      call.getArgument(1, Runnable.class).run();
      return new ExecutionLease(call.getArgument(0, RunningSnapshot.class).taskId(), "worker", 1);
    }).when(runtime).begin(any(), any());
    lenient().doAnswer(call -> {
      call.getArgument(1, Runnable.class).run();
      return null;
    }).when(runtime).fenced(any(), any());
    lenient().doAnswer(call -> {
      call.getArgument(2, Runnable.class).run();
      return null;
    }).when(runtime).advance(any(), any(), any());
    lenient().doAnswer(call -> {
      call.getArgument(1, Runnable.class).run();
      return null;
    }).when(runtime).finish(any(), any());
    //直接执行器：引擎在 create 调用线程内同步跑完，便于断言
    service = new AgentTaskService(
        engine, toolRegistry, authService, taskMapper, auditMapper,
        new ObjectMapper(), ticketService, Runnable::run, confirmations, runtime);
    MenuDataResponse menu = new MenuDataResponse();
    menu.setPermissions(List.of("agent:task"));
    lenient().when(authService.menu(any())).thenReturn(menu);
    lenient().when(toolRegistry.toolsFor(any())).thenReturn(List.of());
  }

  @Test
  void diagnosisQueryIncludesDescriptionTokensAndHandlesBlankDescription() {
    assertEquals("远程接入失败 VPN 客户端 E806 R-210",
        AgentTaskService.diagnosisQuery(" 远程接入失败 ", "\n VPN 客户端\u3000E806\tR-210 "));
    assertEquals("远程接入失败", AgentTaskService.diagnosisQuery(" 远程接入失败 ", "\r\n "));
    assertEquals("远程接入失败", AgentTaskService.diagnosisQuery("远程接入失败", null));
  }

  @Test
  void diagnosisQueryBoundsTitleAndDescriptionWithoutSplittingCharacters() {
    String title = "网".repeat(199) + "😀";
    String description = "接".repeat(799) + "😀";
    assertEquals(title + " " + description,
        AgentTaskService.diagnosisQuery(title + "忽略", description + "忽略"));
  }

  @Test
  void onlyDiagnosisEnablesEvidenceValidationAndPlansTheDescriptionQuery() {
    var permissions = Set.of("agent:task", "ticket:view", "kb:view");
    var menu = new MenuDataResponse();
    menu.setPermissions(List.copyOf(permissions));
    when(authService.menu(session)).thenReturn(menu);
    when(toolRegistry.toolsFor(permissions)).thenReturn(List.of(
        new ToolDescriptor("ticket.detail", "工单详情", "", "ticket:view", AgentToolCategory.READ, Map.of()),
        new ToolDescriptor("kb.search", "知识库检索", "", "kb:view", AgentToolCategory.READ, Map.of())));
    var ticket = new TicketDetailResponse();
    ticket.setTitle("远程接入失败");
    ticket.setDescription("VPN 客户端出现 E806");
    when(ticketService.detail(session, "T-A")).thenReturn(ticket);

    var diagnosis = service.createDiagnosis(session, "T-A");
    var generic = service.create(session, "搜索手册");

    var diagnosisState = service.sessionIfPresent((String) diagnosis.get("taskId")).state();
    var genericState = service.sessionIfPresent((String) generic.get("taskId")).state();
    assertTrue(diagnosisState.ctx().requireRelevantKnowledge());
    assertTrue(diagnosisState.diagnosis().reads().stream().anyMatch(step -> "kb.search".equals(step.tool())
        && Map.of("query", "远程接入失败 VPN 客户端出现 E806", "topK", 3).equals(step.args())));
    assertFalse(genericState.ctx().requireRelevantKnowledge());
  }

  @Test
  void diagnosisDoesNotCreateATaskWhenTicketAccessIsDenied() {
    when(ticketService.detail(session, "foreign-ticket"))
        .thenThrow(new BusinessException(403, "无权访问"));
    assertThrows(BusinessException.class, () -> service.createDiagnosis(session, "foreign-ticket"));
    verify(taskMapper, never()).insertTask(any());
  }

  @Test
  void engineCrashMarksTerminalPersistsFailedAndBroadcastsError() {
    doAnswer(invocation -> {
      throw new RuntimeException("boom");
    }).when(engine).run(any(EngineState.class), any(EngineListener.class));

    Map<String, Object> created = service.create(session, "巡检核心交换机");
    String taskId = (String) created.get("taskId");

    verify(taskMapper).finishTask(taskId, "FAILED", null, "任务执行异常，请重新发起");
    AgentTaskSession agentSession = service.sessionIfPresent(taskId);
    assertTrue(agentSession.isTerminal());
    List<EngineEvent> history = agentSession.historySnapshot();
    assertEquals(1, history.size());
    assertEquals("error", history.get(0).type());
    assertEquals("任务执行异常，请重新发起", history.get(0).payload().get("message"));
  }

  @Test
  void persistsFullEvidenceAndRejectsUnboundReportCitation() {
    ArgumentCaptor<AgentTaskEvidenceRecord> saved = ArgumentCaptor.forClass(AgentTaskEvidenceRecord.class);
    java.util.concurrent.atomic.AtomicReference<AgentTaskEvidenceRecord> stored =
        new java.util.concurrent.atomic.AtomicReference<>();
    doAnswer(invocation -> {
      stored.set(invocation.getArgument(0));
      return null;
    }).when(taskMapper).insertEvidence(any(AgentTaskEvidenceRecord.class));
    when(taskMapper.listEvidence(anyString())).thenAnswer(invocation -> List.of(stored.get()));
    doAnswer(invocation -> {
      EngineState state = invocation.getArgument(0);
      EngineListener listener = invocation.getArgument(1);
      listener.onEvent(EngineEvent.of("evidence", 1, Map.of(
          "id", state.taskId() + ":1", "tool", "kb.search",
          "observation", "{\"chunks\":[{\"chunkId\":\"chunk-A\",\"content\":\"" + "x".repeat(5000) + "\"}]}",
          "confirmed", false)));
      listener.onEvent(EngineEvent.of("result", 0, Map.of("summary", "错误引用[证据:other:1#chunk-A]")));
      return null;
    }).when(engine).run(any(EngineState.class), any(EngineListener.class));

    String taskId = (String) service.create(session, "核对 VPN 手册").get("taskId");

    verify(taskMapper).insertEvidence(saved.capture());
    assertEquals(taskId + ":1", saved.getValue().getId());
    assertTrue(saved.getValue().getObservationJson().contains("x".repeat(5000)));
    verify(taskMapper).finishTask(eq(taskId), eq("DONE"),
        eq("任务已结束，但自动报告的证据引用未通过校验。请查看执行过程和原始证据。"), isNull());
    ArgumentCaptor<AgentTaskStepRecord> reportStep = ArgumentCaptor.forClass(AgentTaskStepRecord.class);
    verify(taskMapper).insertStep(reportStep.capture());
    assertEquals("FAILED", reportStep.getValue().getStatus());
    assertEquals(1, service.sessionIfPresent(taskId).historySnapshot().size(),
        "完整证据不应进入 SSE 历史");
  }

  @Test
  void cancelOnTerminalSessionDoesNotRewriteTerminal() {
    //引擎同步跑完并发 error 终态事件；随后到达的 cancel 不应再写 CANCELLED 覆盖 FAILED
    doAnswer(invocation -> {
      EngineListener listener = invocation.getArgument(1);
      listener.onEvent(EngineEvent.of("step", 1, Map.of("seq", 1, "tool", "ticket.search")));
      listener.onEvent(EngineEvent.of("error", 2, Map.of("message", "引擎失败")));
      return null;
    }).when(engine).run(any(EngineState.class), any(EngineListener.class));

    Map<String, Object> created = service.create(session, "巡检");
    String taskId = (String) created.get("taskId");

    service.cancel(session, taskId);

    verify(taskMapper, times(1)).finishTask(taskId, "FAILED", null, "引擎失败");
    verify(taskMapper, never()).finishTask(anyString(), eq("CANCELLED"), any(), any());
  }

  @Test
  void executorRejectionDefersDurableTask() {
    java.util.concurrent.Executor rejectingExecutor = command -> {
      throw new RejectedExecutionException("pool exhausted");
    };
    AgentTaskService rejectingService = new AgentTaskService(
        engine, toolRegistry, authService, taskMapper, auditMapper,
        new ObjectMapper(), ticketService, rejectingExecutor, confirmations, runtime);

    var leases = mock(TaskLeaseStore.class);
    when(runtime.leases()).thenReturn(leases);
    String id = (String) rejectingService.create(session, "巡检").get("taskId");
    verify(leases).defer(eq(new ExecutionLease(id, "worker", 1)), eq("CAPACITY"), any());
    assertNull(rejectingService.sessionIfPresent(id));
  }

  // ---------- T4：挂起确认恢复 / TTL 清扫 / 会话驱逐 ----------

  @AgentTool(name = "ticket.comment", title = "写操作", description = "两段式写操作",
      category = AgentToolCategory.WRITE)
  static class PausingWriteTool implements AgentToolExecutor {
    @Override
    public ToolResult execute(ToolContext ctx, Map<String, Object> args, boolean confirmed) {
      if (!confirmed) {
        return ToolResult.needsConfirmation(Map.of("ticketId", "A-1", "action", "assign"));
      }
      return ToolResult.ok(Map.of("done", true));
    }

    @Override
    public ToolSchema inputSchema() {
      return ToolSchema.object();
    }
  }

  /** 每次计划都包含一个未确认写步骤：引擎会停在 AWAITING_CONFIRMATION。 */
  static class PausePlanGateway implements TaskModelGateway {
    @Override
    public TaskPlan plan(String goal, List<ToolDescriptor> tools) {
      return TaskPlan.of(List.of(
          new PlannedStep(1, "ticket.comment", Map.of("id", "A-1"), "需要确认的写操作")));
    }

    @Override
    public TaskPlan replan(String goal, List<ToolDescriptor> tools, List<StepOutcome> history) {
      return TaskPlan.of(List.of());
    }

    @Override
    public String summarize(String goal, List<StepOutcome> history) {
      return "完成";
    }
  }

  @AgentTool(name = "test.echo", title = "回显", description = "返回输入值")
  static class EchoTool implements AgentToolExecutor {
    @Override
    public ToolResult execute(ToolContext ctx, Map<String, Object> args, boolean confirmed) {
      return ToolResult.ok(Map.of("echo", String.valueOf(args.get("value"))));
    }

    @Override
    public ToolSchema inputSchema() {
      return ToolSchema.object();
    }
  }

  /** 单步回显计划：任务直接跑完到总结。 */
  static class EchoPlanGateway implements TaskModelGateway {
    @Override
    public TaskPlan plan(String goal, List<ToolDescriptor> tools) {
      return TaskPlan.of(List.of(
          new PlannedStep(1, "test.echo", Map.of("value", "v1"), "回显一步")));
    }

    @Override
    public TaskPlan replan(String goal, List<ToolDescriptor> tools, List<StepOutcome> history) {
      return TaskPlan.of(List.of());
    }

    @Override
    public String summarize(String goal, List<StepOutcome> history) {
      return "完成";
    }
  }

  /** 真实引擎 + 挂起写工具的服务：任务创建后停在等待确认状态。 */
  private AgentTaskService pausedService() {
    return pausedService(Runnable::run);
  }

  private AgentTaskService pausedService(Executor executor) {
    if (recovery == null) recovery = RecoveryDatabase.fresh();
    ToolRegistry registry = new ToolRegistry(List.of(new PausingWriteTool()));
    AgentTaskEngine realEngine = new AgentTaskEngine(
        registry, new PausePlanGateway(), new EngineConfig(10, 2, 2000, 20, 1),
        Runnable::run, new ObjectMapper(), recovery.writes(authService));
    return new AgentTaskService(
        realEngine, registry, authService, recovery.tasks, recovery.audits,
        new ObjectMapper(), ticketService, executor, recovery.store, recovery.runtime);
  }

  @Test
  void rejectionConsumesConfirmationBeforeQueuedResume() {
    var queue = new ArrayDeque<Runnable>();
    var service = pausedService(queue::add);
    String id = (String) service.create(session, "挂起任务").get("taskId");
    queue.remove().run();
    var live = service.sessionIfPresent(id);
    String confirmation = live.state().pendingConfirmationId();
    assertNotNull(confirmation);
    service.confirm(session, id, confirmation, false);
    assertThrows(BusinessException.class, () -> service.confirm(session, id, confirmation, true));
    assertEquals(false, service.confirm(session, id, confirmation, false).get("approved"));
    assertEquals(1, queue.size());
    queue.remove().run();
    assertTrue(live.isTerminal());
    assertEquals(StepOutcome.SKIPPED, live.state().outcomes().get(0).status());
  }

  @Test
  void concurrentConfirmationConsumesTheTokenOnlyOnce() throws Exception {
    AgentTaskService suspended = pausedService();
    String taskId = (String) suspended.create(session, "挂起任务").get("taskId");
    String confirmation = suspended.sessionIfPresent(taskId).state().pendingConfirmationId();
    var start = new CountDownLatch(1);
    var executor = Executors.newFixedThreadPool(2);
    java.util.concurrent.Callable<Boolean> confirm = () -> {
      start.await();
      try {
        suspended.confirm(session, taskId, confirmation, true);
        return true;
      } catch (BusinessException ex) {
        return false;
      }
    };
    try {
      var first = executor.submit(confirm);
      var second = executor.submit(confirm);
      start.countDown();
      assertTrue(first.get(5, TimeUnit.SECONDS) && second.get(5, TimeUnit.SECONDS));
      assertEquals(1, recovery.tasks.listEvidence(taskId).size());
    } finally {
      executor.shutdownNow();
    }
  }

  @Test
  void cancellationClosesTheStreamAndCannotBeFollowedByAConfirmation() {
    AgentTaskService suspended = pausedService();
    String taskId = (String) suspended.create(session, "挂起任务").get("taskId");
    var live = suspended.sessionIfPresent(taskId);
    String confirmation = live.state().pendingConfirmationId();

    suspended.cancel(session, taskId);
    assertThrows(BusinessException.class, () -> suspended.confirm(session, taskId, confirmation, true));
    assertTrue(live.isTerminal());
    assertEquals("CANCELLED", recovery.tasks.findTask(taskId, "user-1").getStatus());
  }

  @Test
  void detailExposesPendingConfirmationForSuspendedTask() {
    AgentTaskService suspended = pausedService();
    String taskId = (String) suspended.create(session, "挂起任务").get("taskId");

    Map<String, Object> detail = suspended.detail(session, taskId);
    @SuppressWarnings("unchecked")
    Map<String, Object> pending = (Map<String, Object>) detail.get("pendingConfirmation");

    assertNotNull(pending);
    assertEquals("ticket.comment", pending.get("tool"));
    assertEquals("写操作", pending.get("title"));
    assertEquals(suspended.sessionIfPresent(taskId).state().pendingConfirmationId(),
        pending.get("confirmationId"));
    @SuppressWarnings("unchecked")
    Map<String, Object> preview = (Map<String, Object>) pending.get("preview");
    assertEquals("A-1", preview.get("ticketId"));
  }

  @Test
  void sweepStaleTasksSkipsActiveSessionsAndFailsOrphans() {
    AgentTaskService suspended = pausedService();
    String activeId = (String) suspended.create(session, "活跃挂起任务").get("taskId");

    recovery.db.update("insert into agent_task(id,user_id,goal,status) values('task_orphan','user-1','old','AWAITING_CONFIRM')");
    recovery.db.update("update agent_task set updated_at=timestampadd(hour,-2,current_timestamp)");
    int swept = pausedService().sweepStaleTasks(java.time.Duration.ofMinutes(30));
    assertEquals(1, swept);
    assertEquals("FAILED", recovery.tasks.findTask("task_orphan", "user-1").getStatus());
    assertEquals("AWAITING_CONFIRM", recovery.tasks.findTask(activeId, "user-1").getStatus());
  }

  @Test
  void evictAllowsCapacityOverflowWithWarningThenSweepsTerminal() {
    AgentTaskService suspended = pausedService();
    for (int i = 0; i < 100; i++) {
      suspended.create(session, "批量任务" + i);
    }
    // 达到 100 上限后继续创建不抛错（告警放行）
    Map<String, Object> overflow = assertDoesNotThrow(() -> suspended.create(session, "超限任务"));
    String overflowId = (String) overflow.get("taskId");
    assertNotNull(overflowId);

    // 终态会话在下次 create 时被驱逐
    suspended.cancel(session, overflowId);
    assertDoesNotThrow(() -> suspended.create(session, "驱逐后任务"));
    assertNull(suspended.sessionIfPresent(overflowId));
  }

  // ---------- T7：审计明细接口与统计装配 ----------

  @Test
  void stepRecordsCarryEventTimestamps() throws Exception {
    // 真实引擎 + 回显工具：任务一次跑完（工具步 + 总结步）
    ToolRegistry registry = new ToolRegistry(List.of(new EchoTool()));
    AgentTaskEngine realEngine = new AgentTaskEngine(
        registry, new EchoPlanGateway(), new EngineConfig(10, 2, 2000, 20, 1),
        Runnable::run, new ObjectMapper(), org.mockito.Mockito.mock(com.novaops.backend.agent.engine.ApprovedToolExecutor.class));
    AgentTaskService service2 = new AgentTaskService(
        realEngine, registry, authService, taskMapper, auditMapper,
        new ObjectMapper(), ticketService, Runnable::run, confirmations, runtime);

    service2.create(session, "带时间戳任务");

    ArgumentCaptor<AgentTaskStepRecord> captor = ArgumentCaptor.forClass(AgentTaskStepRecord.class);
    verify(taskMapper, times(2)).insertStep(captor.capture());
    for (AgentTaskStepRecord step : captor.getAllValues()) {
      com.fasterxml.jackson.databind.JsonNode observation =
          new ObjectMapper().readTree(step.getObservationJson());
      assertTrue(observation.hasNonNull("at") && observation.get("at").asLong() > 0,
          "observationJson 应包含事件时间戳: " + step.getObservationJson());
      assertTrue(observation.has("observation"));
    }
  }

  @Test
  void auditsRejectMissingOrForeignTask() {
    when(taskMapper.findTask("task-x", "user-1")).thenReturn(null);

    assertThrows(BusinessException.class, () -> service.audits(session, "task-x"));
    verify(auditMapper, never()).listAuditsByTask(anyString());
  }

  @Test
  void auditsReturnRecordsForOwnedTask() {
    AgentTaskRecord record = new AgentTaskRecord();
    record.setId("task-9");
    record.setUserId("user-1");
    when(taskMapper.findTask("task-9", "user-1")).thenReturn(record);
    List<AgentAuditRecord> audits = List.of(new AgentAuditRecord());
    when(auditMapper.listAuditsByTask("task-9")).thenReturn(audits);

    assertEquals(audits, service.audits(session, "task-9"));
  }

  @Test
  void statsAssemblesCountsFromMappers() {
    when(taskMapper.countTasksByStatus("user-1")).thenReturn(List.of(
        Map.of("status", "DONE", "cnt", 2L),
        Map.of("status", "FAILED", "cnt", 1L)));
    when(taskMapper.avgToolStepsPerTask("user-1")).thenReturn(1.5);
    when(auditMapper.writeAuditStats("user-1"))
        .thenReturn(Map.of("writeOperations", 3L, "confirmedOperations", 2L));

    Map<String, Object> stats = service.stats(session);

    assertEquals(3L, stats.get("total"));
    assertEquals(Map.of("DONE", 2L, "FAILED", 1L), stats.get("byStatus"));
    assertEquals(0.67, stats.get("successRate"));
    assertEquals(1.5, stats.get("avgSteps"));
    assertEquals(3L, stats.get("writeOperations"));
    assertEquals(2L, stats.get("confirmedOperations"));
  }

  @Test
  void statsHandlesEmptyHistory() {
    when(taskMapper.countTasksByStatus("user-1")).thenReturn(List.of());
    when(taskMapper.avgToolStepsPerTask("user-1")).thenReturn(0.0);
    when(auditMapper.writeAuditStats("user-1")).thenReturn(Map.of("writeOperations", 0L, "confirmedOperations", 0L));

    Map<String, Object> stats = service.stats(session);

    assertEquals(0L, stats.get("total"));
    assertEquals(0.0, stats.get("successRate"));
    assertEquals(0.0, stats.get("avgSteps"));
    assertEquals(0L, stats.get("writeOperations"));
  }

  @Test
  void detailStepViewIncludesRevision() {
    AgentTaskRecord record = new AgentTaskRecord();
    record.setId("task-rev");
    record.setUserId("user-1");
    when(taskMapper.findTask("task-rev", "user-1")).thenReturn(record);
    AgentTaskStepRecord step = new AgentTaskStepRecord();
    step.setId("step-1");
    step.setTaskId("task-rev");
    step.setSeq(2);
    step.setKind("tool");
    step.setToolName("test.echo");
    step.setStatus("DONE");
    step.setRevision(2);
    when(taskMapper.listSteps("task-rev")).thenReturn(List.of(step));

    Map<String, Object> detail = service.detail(session, "task-rev");

    @SuppressWarnings("unchecked")
    List<Map<String, Object>> steps = (List<Map<String, Object>>) detail.get("steps");
    assertEquals(2, steps.get(0).get("revision"));
  }
}
