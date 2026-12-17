package com.novaops.backend.agent.task;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.engine.*;
import com.novaops.backend.agent.engine.model.*;
import com.novaops.backend.auth.dto.MenuDataResponse;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.ticket.dto.TicketDetailResponse;
import com.novaops.backend.ops.ticket.service.TicketService;
import java.util.ArrayDeque;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import com.novaops.backend.IsolatedMySql;

class ConfirmationRecoveryTest {
  private final CurrentSession user = new CurrentSession("tester", "tester", "Tester");
  private final AtomicInteger reads = new AtomicInteger();
  private final AtomicInteger writes = new AtomicInteger();
  private final AtomicInteger proposals = new AtomicInteger();
  private final MenuDataResponse menu = new MenuDataResponse();
  private RecoveryDatabase database;
  private ToolRegistry registry;
  private RuntimeException planFailure;

  ConfirmationRecoveryTest() {
    menu.setPermissions(List.of("agent:task", "ticket:comment"));
    database = RecoveryDatabase.fresh();
  }

  @AgentTool(name = "ticket.detail", title = "工单", description = "读工单")
  class ReadTicket implements AgentToolExecutor {
    public ToolSchema inputSchema() { return ToolSchema.object(); }
    public ToolResult execute(ToolContext ctx, Map<String, Object> args, boolean confirmed) {
      return ToolResult.ok(Map.of("read", reads.incrementAndGet()));
    }
  }

  @AgentTool(name = "kb.search", title = "知识", description = "读知识")
  class ReadKb extends ReadTicket {}

  @AgentTool(name = "ticket.comment", title = "备注", description = "写工单",
      category = AgentToolCategory.WRITE, permission = "ticket:comment")
  class WriteNote extends ReadTicket {
    @Override
    public ToolResult execute(ToolContext ctx, Map<String, Object> args, boolean confirmed) {
      if (!confirmed) return ToolResult.needsConfirmation(args);
      assertEquals("T1", args.get("ticketId"));
      return ToolResult.ok(Map.of("write", writes.incrementAndGet()));
    }
  }

  private AgentTaskService restart() {
    return restart(Runnable::run);
  }

  private AgentTaskService restart(Executor dispatcher) {
    database = new RecoveryDatabase(database.source, false);
    registry = new ToolRegistry(List.of(new ReadTicket(), new ReadKb(), new WriteNote()));
    var gateway = new TaskModelGateway() {
      private final PlannedStep note = new PlannedStep(2, "ticket.comment",
          Map.of("ticketId", "T1", "content", "已检查"), "记录处置");
      public TaskPlan plan(String goal, List<ToolDescriptor> tools) {
        if (planFailure != null) throw planFailure;
        return TaskPlan.of(List.of(new PlannedStep(1, "ticket.detail", Map.of(), "前置查询"), note,
            new PlannedStep(3, "ticket.detail", Map.of(), "后置查询")));
      }
      public TaskPlan replan(String goal, List<ToolDescriptor> tools, List<StepOutcome> history) {
        proposals.incrementAndGet();
        return TaskPlan.of(List.of(note));
      }
      public String summarize(String goal, List<StepOutcome> history) {
        return "完成" + history.stream().filter(StepOutcome::confirmed)
            .map(o -> "[证据:" + o.evidenceId() + "]").findFirst().orElse("");
      }
    };
    var ticketService = mock(TicketService.class);
    var ticket = new TicketDetailResponse();
    ticket.setTitle("无法登录");
    when(ticketService.detail(any(), eq("T1"))).thenReturn(ticket);
    var auth = mock(AuthService.class);
    var account = new com.novaops.backend.auth.model.UserRecord();
    account.setId(user.getUserId());
    account.setUsername(user.getUsername());
    account.setDisplayName(user.getDisplayName());
    when(auth.requireEnabledUser(user.getUserId())).thenReturn(account);
    when(auth.menu(any())).thenReturn(menu);
    var engine = new AgentTaskEngine(registry, gateway, new EngineConfig(10, 2, 2000, 20, 1),
        Runnable::run, new ObjectMapper(), database.writes(auth));
    return new AgentTaskService(engine, registry, auth, database.tasks, database.audits,
        new ObjectMapper(), ticketService, dispatcher, database.store, database.runtime);
  }

  private String start() {
    return (String) restart().create(user, "测试任务").get("taskId");
  }

  private String token(String id) {
    return database.store.pending(id, user.getUserId()).confirmationId();
  }

  @Test
  void staleSessionCannotReportCancellationAfterAnotherWorkerCompleted() {
    useOptionalMySql();
    var first = restart();
    String id = (String) first.create(user, "跨实例取消").get("taskId");
    var cached = first.sessionIfPresent(id);
    restart().confirm(user, id, token(id), true);
    assertEquals("DONE", database.tasks.findTask(id, "tester").getStatus());
    first.cancel(user, id);
    assertEquals("DONE", database.tasks.findTask(id, "tester").getStatus());
    assertFalse(cached.historySnapshot().stream().anyMatch(e -> "error".equals(e.type())
        && "用户取消任务".equals(e.payload().get("message"))));
    assertNull(first.sessionIfPresent(id));
  }

  @Test
  void lockedFirstTaskDoesNotBlockRecoveryOfOtherTasks() throws Exception {
    useOptionalMySql();
    var first = restart(command -> {});
    String a = (String) first.create(user, "任务一").get("taskId");
    String b = (String) first.create(user, "任务二").get("taskId");
    database.expireLease(a);
    database.expireLease(b);
    var next = restart();
    var ids = database.runtime.runningIds();
    assertEquals(2, ids.size());
    var pool = java.util.concurrent.Executors.newSingleThreadExecutor();
    try (var connection = database.source.getConnection();
         var lock = connection.prepareStatement("select status from agent_task where id=? for update")) {
      connection.setAutoCommit(false);
      lock.setString(1, ids.get(0));
      try (var row = lock.executeQuery()) {
        assertTrue(row.next());
        var scan = pool.submit(next::recoverRunningTasks);
        assertEquals(1, scan.get(4, java.util.concurrent.TimeUnit.SECONDS));
        assertNotNull(database.store.pending(ids.get(1), "tester"));
        assertEquals("RUNNING", database.tasks.findTask(ids.get(0), "tester").getStatus());
      } finally {
        connection.rollback();
      }
    } finally {
      pool.shutdown();
      pool.awaitTermination(10, java.util.concurrent.TimeUnit.SECONDS);
      next.cancel(user, a);
      next.cancel(user, b);
    }
  }

  @Test
  void cleanupDropsPromptDecidedByAnotherWorkerAndPreservesNewDecision() {
    var first = restart();
    String id = (String) first.create(user, "跨实例确认").get("taskId");
    var original = token(id);
    var next = restart();
    next.confirm(user, id, original, false);
    String replacement = token(id);
    assertNotEquals(original, replacement);
    first.sweepStaleTasks(java.time.Duration.ofMinutes(30));
    assertNull(first.sessionIfPresent(id));
    first.openStream(user, id);
    assertEquals(replacement, first.sessionIfPresent(id).state().pendingConfirmationId());
    assertEquals(0, writes.get());
  }

  @Test
  void heartbeatExtendsCurrentOwnerButCannotReviveExpiredLease() {
    var queue = new ArrayDeque<Runnable>();
    var first = restart(queue::add);
    String id = (String) first.create(user, "续租").get("taskId");
    var lease = first.sessionIfPresent(id).state().ctx().lease();
    database.db.update("update agent_task_lease set lease_until=timestampadd(second,10,current_timestamp(3))");
    first.heartbeat();
    assertTrue(database.db.queryForObject(
        "select lease_until>timestampadd(second,40,current_timestamp(3)) from agent_task_lease", Boolean.class));
    var next = restart();
    assertEquals(0, next.recoverRunningTasks());
    database.expireLease(id);
    first.heartbeat();
    assertNull(first.sessionIfPresent(id));
    assertFalse(database.runtime.leases().renew(lease));
    assertEquals(1, next.recoverRunningTasks());
    queue.remove().run();
    assertEquals(1, reads.get());
    assertNull(database.db.queryForObject("select worker_id from agent_task_lease", String.class));
    assertNotNull(token(id));
  }

  @Test
  void transientRetrievalFailureIsDistinctFromEmptyOrInvalidQuery() {
    var retrieval = mock(com.novaops.backend.kb.service.KbRetrievalService.class);
    when(retrieval.retrieve("校园网", 5, 0.55)).thenThrow(
        new org.springframework.web.client.HttpServerErrorException(org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE));
    var tool = new com.novaops.backend.agent.tools.KbReadTools.KbSearchTool(retrieval, null, 0.55);
    var ctx = new ToolContext("tester", "tester", java.util.Set.of());
    assertEquals(TaskRetry.Reason.RETRIEVAL, assertThrows(TaskRetry.class,
        () -> tool.execute(ctx, Map.of("query", "校园网"), false)).reason());
    assertEquals(ToolResult.Status.FAILED, tool.execute(ctx, Map.of(), false).status());
  }

  @Test
  void transientFailuresResumeWithoutConsumingBusinessReplans() {
    planFailure = new org.springframework.web.client.HttpClientErrorException(
        org.springframework.http.HttpStatus.TOO_MANY_REQUESTS);
    String id = start();
    assertEquals("MODEL", database.db.queryForObject("select retry_reason from agent_task_lease", String.class));
    assertEquals(0, restart().recoverRunningTasks());
    database.makeDue(id);
    planFailure = new org.springframework.dao.DataAccessResourceFailureException("temporary");
    assertEquals(1, restart().recoverRunningTasks());
    assertEquals("DATABASE", database.db.queryForObject("select retry_reason from agent_task_lease", String.class));
    database.makeDue(id);
    planFailure = null;
    assertEquals(1, restart().recoverRunningTasks());
    assertEquals(2, database.db.queryForObject("select retry_count from agent_task_lease", Integer.class));
    assertEquals(0, proposals.get());
    assertEquals(1, reads.get());
    assertNotNull(token(id));
  }

  @Test
  void exhaustedRetryAfterApprovalStopsForReviewEvenAcrossRestarts() {
    String id = start();
    Executor busy = command -> { throw new RejectedExecutionException(); };
    restart(busy).confirm(user, id, token(id), true);
    for (int count = 0; count < TaskLeaseStore.MAX_RETRIES; count++) {
      database.makeDue(id);
      restart(busy).recoverRunningTasks();
    }
    assertEquals("NEEDS_REVIEW", database.tasks.findTask(id, "tester").getStatus());
    assertEquals(1, database.db.queryForObject(
        "select count(*) from agent_task_runtime where task_id=?", Integer.class, id));
    assertEquals(0, restart().recoverRunningTasks());
    assertEquals(0, writes.get());
  }

  @Test
  void retryBudgetSurvivesRestartsAndStopsWhenQueueStaysFull() {
    useOptionalMySql();
    Executor busy = command -> { throw new RejectedExecutionException(); };
    String id = (String) restart(busy).create(user, "排队").get("taskId");
    for (int count = 1; count <= 3; count++) {
      assertEquals(count, database.db.queryForObject(
          "select retry_count from agent_task_lease where task_id=?", Integer.class, id));
      assertEquals("RUNNING", database.tasks.findTask(id, "tester").getStatus());
      assertFalse(database.runtime.runningIds().contains(id));
      database.makeDue(id);
      restart(busy).recoverRunningTasks();
    }
    assertEquals("FAILED", database.tasks.findTask(id, "tester").getStatus());
    assertNull(database.runtime.load(id));
    assertEquals(0, restart().recoverRunningTasks());
    assertEquals(0, reads.get());
  }

  @Test
  void startupResumesApprovedStepBeforeFirstDispatchAndHonorsCapacity() {
    String id = start();
    var queue = new ArrayDeque<Runnable>();
    restart(queue::add).confirm(user, id, token(id), true);
    assertEquals(1, queue.size());
    assertEquals(0, writes.get());
    assertEquals(0, restart().recoverRunningTasks());
    database.expireLease(id);
    var overloaded = restart(command -> { throw new RejectedExecutionException(); });
    assertEquals(0, overloaded.recoverRunningTasks());
    assertNotNull(database.runtime.load(id));
    assertNull(overloaded.sessionIfPresent(id));
    assertEquals(0, overloaded.recoverRunningTasks());
    database.makeDue(id);
    var service = restart();
    new AgentTaskCleanupTask(service, 30).resumeOnStartup();
    assertEquals(1, writes.get());
    assertEquals(2, reads.get());
    assertEquals("DONE", database.tasks.findTask(id, "tester").getStatus());
    assertNull(database.runtime.load(id));
    assertEquals(0, restart().recoverRunningTasks());
  }

  @Test
  void fullQueueAfterApprovalLeavesDurableWorkForNextScan() {
    String id = start();
    String confirmation = token(id);
    var service = restart(command -> { throw new RejectedExecutionException(); });
    assertEquals(true, service.confirm(user, id, confirmation, true).get("approved"));
    assertNotNull(database.runtime.load(id));
    assertEquals("RUNNING", database.tasks.findTask(id, "tester").getStatus());
    assertEquals(0, writes.get());
    var recovered = restart();
    assertEquals(0, recovered.recoverRunningTasks());
    database.makeDue(id);
    new AgentTaskCleanupTask(recovered, 30).sweep();
    assertEquals(1, writes.get());
    assertEquals("DONE", database.tasks.findTask(id, "tester").getStatus());
  }

  @Test
  void ownerCanCancelApprovedWorkWithoutALiveSessionBeforeNextScan() {
    String id = start();
    var service = restart(command -> { throw new RejectedExecutionException(); });
    service.confirm(user, id, token(id), true);
    assertNull(service.sessionIfPresent(id));
    var other = new CurrentSession("other", "other", "Other");
    assertThrows(BusinessException.class, () -> service.cancel(other, id));
    assertNotNull(database.runtime.load(id));
    service.cancel(user, id);
    assertEquals("CANCELLED", database.tasks.findTask(id, "tester").getStatus());
    assertNull(database.runtime.load(id));
    assertEquals(0, restart().recoverRunningTasks());
    assertEquals(0, writes.get());
  }

  @Test
  void recoveryWaitsForRemoteDiscoveryBeforeDecidingWhetherAToolIsMissing() {
    var paused = restart(task -> {});
    String id = (String) paused.create(user, "远端查询").get("taskId");
    var state = paused.sessionIfPresent(id).state();
    state.markPlanMade();
    state.replaceRemaining(List.of(new PlannedStep(1, "mcp_test_read", Map.of(), "查询")));
    database.runtime.advance(state.ctx().lease(), state.runningSnapshot(false), () -> {});
    database.expireLease(id);
    var service = restart();
    assertEquals(0, service.recoverRunningTasks());
    assertEquals("RUNNING", database.tasks.findTask(id, "tester").getStatus());
    registry.register(new ToolDescriptor("mcp_test_read", "查询", "查询", "",
        AgentToolCategory.READ, ToolSchema.object().build()), new ReadTicket());
    registry.finishRemoteDiscovery();
    assertEquals(1, service.recoverRunningTasks());
    assertEquals("DONE", database.tasks.findTask(id, "tester").getStatus());
    assertEquals(1, reads.get());
  }

  @Test
  void startupDatabaseOutageDoesNotStopBootAndScanRunsAgain() {
    var tasks = mock(AgentTaskService.class);
    when(tasks.recoverRunningTasks()).thenThrow(new org.springframework.dao.DataAccessResourceFailureException("offline"))
        .thenReturn(1);
    var job = new AgentTaskCleanupTask(tasks, 30);
    assertDoesNotThrow(job::resumeOnStartup);
    job.sweep();
    verify(tasks, times(2)).recoverRunningTasks();
  }

  @Test
  void rejectionSurvivesCrashBeforeWorkerStartsAndReplansOnlyOnce() {
    String id = start();
    restart(task -> {}).confirm(user, id, token(id), false);
    assertNotNull(database.runtime.load(id).denied());
    database.expireLease(id);
    assertEquals(1, restart().recoverRunningTasks());
    assertEquals(0, writes.get());
    assertEquals(1, proposals.get());
    assertEquals(1, reads.get());
    assertEquals(1, database.store.pending(id, "tester").revisions());
    assertNull(database.runtime.load(id));
  }

  @Test
  void runningSnapshotDamageAndUncertainExternalCallStopForReview() {
    var service = restart(task -> {});
    String damaged = (String) service.create(user, "损坏").get("taskId");
    String external = (String) service.create(user, "MCP").get("taskId");
    database.db.update("update agent_task_runtime set state_json='{}' where task_id=?", damaged);
    var state = service.sessionIfPresent(external).state();
    database.runtime.advance(state.ctx().lease(), state.runningSnapshot(true), () -> {});
    database.expireLease(damaged);
    database.expireLease(external);
    assertEquals(0, restart().recoverRunningTasks());
    for (String id : List.of(damaged, external)) {
      database.tasks.finishTask(id, "FAILED", null, "stale");
      assertEquals("NEEDS_REVIEW", database.tasks.findTask(id, "tester").getStatus());
    }
    assertEquals(0, reads.get());
    assertEquals(0, writes.get());
  }

  @Test
  void approvalCannotRunWithRevokedPermissionOrAfterCancellation() {
    String id = start();
    restart(task -> {}).confirm(user, id, token(id), true);
    menu.setPermissions(List.of("agent:task"));
    database.expireLease(id);
    assertEquals(1, restart().recoverRunningTasks());
    assertEquals("FAILED", database.tasks.findTask(id, "tester").getStatus());
    var service = restart(task -> {});
    String cancelled = (String) service.create(user, "取消").get("taskId");
    service.cancel(user, cancelled);
    assertEquals(0, restart().recoverRunningTasks());
    assertNull(database.runtime.load(cancelled));
    assertEquals(0, writes.get());
  }

  @Test
  void failedAuditRollsBackStepAndEvidenceAndStopsWork() {
    database.db.execute("alter table agent_audit_log add constraint fail_audit check(source<>'task')");
    String id = start();
    assertEquals("NEEDS_REVIEW", database.tasks.findTask(id, "tester").getStatus());
    assertTrue(database.tasks.listEvidence(id).isEmpty());
    assertTrue(database.tasks.listSteps(id).isEmpty());
    assertEquals(0, restart().recoverRunningTasks());
    assertEquals(0, writes.get());
  }

  @Test
  void failureSavingContinuationRollsBackApproval() {
    String id = start();
    String original = token(id);
    database.db.execute("alter table agent_task_runtime add constraint reject_resume check(schema_version<>1)");
    assertThrows(org.springframework.dao.DataAccessException.class, () -> restart().confirm(user, id, original, true));
    assertEquals(original, token(id));
    assertEquals("AWAITING_CONFIRM", database.tasks.findTask(id, "tester").getStatus());
    assertEquals(0, writes.get());
  }

  @Test
  void startupBeforePlanningIsRecoverableAndActiveTasksAreNotSubmittedTwice() {
    var paused = restart(task -> {});
    String id = (String) paused.create(user, "初始任务").get("taskId");
    var queue = new ArrayDeque<Runnable>();
    var recovered = restart(queue::add);
    assertEquals(0, recovered.recoverRunningTasks());
    database.expireLease(id);
    assertEquals(1, recovered.recoverRunningTasks());
    assertEquals(0, recovered.recoverRunningTasks());
    assertEquals(1, queue.size());
    queue.remove().run();
    assertNotNull(database.store.pending(id, "tester"));
    assertEquals(1, reads.get());
  }

  @Test
  void progressIsOwnerScopedVersionedAndSeparateFromNormalConfirmation() {
    useOptionalMySql();
    var first = restart(command -> { throw new RejectedExecutionException(); });
    String id = (String) first.create(user, "恢复统计").get("taskId");
    var task = database.tasks.findTask(id, "tester");
    assertEquals("WAITING_RETRY", task.getPhase());
    assertEquals(1, task.getRetryCount());
    assertEquals("CAPACITY", task.getRetryReason());
    assertEquals(0, task.getRecoveryCount());
    assertTrue(database.tasks.timeline(id, "other").isEmpty());
    assertEquals(0L, restart().stats(new CurrentSession("other", "other", "other")).get("retryCount"));
    database.makeDue(id);
    assertEquals("QUEUED", database.tasks.findTask(id, "tester").getPhase());
    var resumed = restart();
    assertEquals(1, resumed.recoverRunningTasks());
    assertEquals(1, database.tasks.findTask(id, "tester").getRecoveryCount());
    resumed.confirm(user, id, token(id), true);
    var done = database.tasks.findTask(id, "tester");
    assertEquals("DONE", done.getPhase());
    assertEquals(1, done.getRecoveryCount());
    assertTrue(done.getEventVersion() > task.getEventVersion());
    var events = database.tasks.timeline(id, "tester");
    assertEquals(events, resumed.detail(user, id).get("timeline"));
    assertEquals(done.getEventVersion(), events.size());
    for (int i = 0; i < events.size(); i++) assertEquals(i + 1, events.get(i).version());
    assertEquals(List.of("QUEUED","RETRY","RECOVERING","PLAN","STEP","AWAITING_CONFIRM",
        "APPROVED","RUNNING","STEP","STEP","DONE"), events.stream().map(e -> e.type()).toList());
    assertEquals(database.tasks.listSteps(id).get(0).getId(), events.get(4).stepId());
    assertTrue((long) resumed.stats(user).get("recoveryCount") >= 1);
    assertEquals(1, writes.get());
  }

  private void useOptionalMySql() {
    if (IsolatedMySql.agentEnabled()) database = new RecoveryDatabase(IsolatedMySql.agent(), false);
  }

  @Test
  void resumeOnlyOnceWithOriginalPreviewAndRemainingSteps() {
    useOptionalMySql();
    var original = restart();
    String id = (String) original.create(user, "测试任务").get("taskId");
    var before = original.detail(user, id).get("pendingConfirmation");
    String token = token(id);
    var service = restart();
    assertNull(service.sessionIfPresent(id));
    assertEquals(before, service.detail(user, id).get("pendingConfirmation"));
    service.openStream(user, id);
    assertEquals(1, reads.get());
    assertEquals(0, writes.get());
    service.confirm(user, id, token, true);
    assertEquals("DONE", database.tasks.findTask(id, "tester").getStatus());
    assertEquals(3, database.tasks.listEvidence(id).size());
    assertEquals(2, reads.get());
    assertEquals(true, restart().confirm(user, id, token, true).get("approved"));
    assertThrows(BusinessException.class, () -> restart().confirm(user, id, token, false));
    assertEquals(1, writes.get());
  }

  @Test
  void rejectedStepAndReplannedStepWithSameSequenceRequireSeparateDecisions() {
    String id = start();
    String first = token(id);
    restart().confirm(user, id, first, false);
    String second = token(id);
    assertNotEquals(first, second);
    assertEquals(1, database.store.pending(id, user.getUserId()).revisions());
    assertThrows(BusinessException.class, () -> restart().confirm(user, id, first, true));
    assertEquals(0, writes.get());
    var service = restart();
    service.confirm(user, id, second, true);
    assertEquals(1, writes.get());
    assertEquals(1, service.sessionIfPresent(id).state().revisions());
    assertEquals(3, service.sessionIfPresent(id).state().outcomes().size());
    assertEquals("DONE", database.tasks.findTask(id, "tester").getStatus());
  }

  @Test
  void competingDecisionsAcrossIndependentStoresHaveOneWinner() throws Exception {
    String id = start();
    var first = database.store;
    var snapshot = first.pending(id, user.getUserId());
    var second = new RecoveryDatabase(database.source, false).store;
    var barrier = new java.util.concurrent.CyclicBarrier(2);
    var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
    try {
      var futures = List.of(first, second).stream().map(store -> pool.submit(() -> {
        barrier.await(5, java.util.concurrent.TimeUnit.SECONDS);
        try {
          return store.decide(snapshot, store == first) != null;
        } catch (BusinessException conflict) {
          assertEquals(409, conflict.getCode());
          return false;
        }
      })).toList();
      assertNotEquals(futures.get(0).get(5, java.util.concurrent.TimeUnit.SECONDS),
          futures.get(1).get(5, java.util.concurrent.TimeUnit.SECONDS));
      assertNull(first.pending(id, user.getUserId()));
    } finally {
      pool.shutdownNow();
    }
  }

  @Test
  void diagnosisRejectionDoesNotRegenerateNoteOrRepeatEvidence() {
    String id = (String) restart().createDiagnosis(user, "T1").get("taskId");
    String token = token(id);
    var service = restart();
    service.confirm(user, id, token, false);
    var state = service.sessionIfPresent(id).state();
    assertTrue(state.ctx().requireRelevantKnowledge());
    assertEquals("T1", state.diagnosis().ticketId());
    assertEquals("SKIPPED", state.outcomes().get(2).status());
    assertEquals(1, proposals.get());
    assertEquals(2, reads.get());
    assertEquals(0, writes.get());
    assertEquals("DONE", database.tasks.findTask(id, "tester").getStatus());
  }

  @Test
  void ownershipPermissionAndCancellationSurviveRestart() {
    String id = start();
    String token = token(id);
    var service = restart();
    var other = new CurrentSession("other", "other", "Other");
    assertThrows(BusinessException.class, () -> service.detail(other, id));
    assertThrows(BusinessException.class, () -> service.confirm(other, id, token, true));
    menu.setPermissions(List.of("agent:task"));
    assertEquals(403, assertThrows(BusinessException.class, () -> service.confirm(user, id, token, true)).getCode());
    restart().cancel(user, id);
    assertThrows(BusinessException.class, () -> restart().confirm(user, id, token, true));
    assertEquals(0, writes.get());
  }

  @Test
  void expiredDecisionCannotRunEvenBeforeSweep() {
    String id = start();
    String token = token(id);
    database.db.update("update agent_task_confirmation set expires_at=current_timestamp where task_id=?", id);
    var service = restart();
    assertThrows(BusinessException.class, () -> service.confirm(user, id, token, true));
    assertEquals(1, service.sweepStaleTasks(java.time.Duration.ofMinutes(30)));
    assertEquals("FAILED", database.tasks.findTask(id, "tester").getStatus());
    assertEquals(0, writes.get());
  }

  @Test
  void malformedAndUnsupportedCheckpointsFailClosed() {
    String id = start();
    String token = token(id);
    database.db.update("update agent_task_checkpoint set schema_version=2 where task_id=?", id);
    assertThrows(BusinessException.class, () -> restart().confirm(user, id, token, true));
    var detail = restart().detail(user, id);
    assertNotNull(detail.get("pendingConfirmationError"));
    assertNull(detail.get("pendingConfirmation"));
    assertFalse(((List<?>) detail.get("steps")).isEmpty());
    database.db.update("update agent_task_checkpoint set schema_version=1,state_json='{}' where task_id=?", id);
    assertThrows(BusinessException.class, () -> restart().confirm(user, id, token, true));
    assertEquals(0, writes.get());
  }

  @Test
  void failureOnLastInsertRollsBackSnapshotAndConfirmationStep() {
    database.db.execute("alter table agent_task_confirmation add constraint fail_pause check(status <> 'PENDING')");
    var service = restart();
    String id = (String) service.create(user, "测试任务").get("taskId");
    assertEquals("FAILED", database.tasks.findTask(id, "tester").getStatus());
    assertEquals(0, database.db.queryForObject("select count(*) from agent_task_checkpoint", Integer.class));
    assertTrue(database.tasks.listSteps(id).stream().noneMatch(s -> s.getKind().equals("confirm")));
    assertTrue(service.sessionIfPresent(id).historySnapshot().stream()
        .noneMatch(event -> event.type().equals("confirm_required")));
    assertEquals(0, writes.get());
  }
}
