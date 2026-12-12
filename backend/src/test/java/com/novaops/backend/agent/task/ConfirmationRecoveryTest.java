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
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class ConfirmationRecoveryTest {
  private final CurrentSession user = new CurrentSession("tester", "tester", "Tester");
  private final AtomicInteger reads = new AtomicInteger();
  private final AtomicInteger writes = new AtomicInteger();
  private final AtomicInteger proposals = new AtomicInteger();
  private final MenuDataResponse menu = new MenuDataResponse();
  private RecoveryDatabase database;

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
    database = new RecoveryDatabase(database.source, false);
    var registry = new ToolRegistry(List.of(new ReadTicket(), new ReadKb(), new WriteNote()));
    var gateway = new TaskModelGateway() {
      private final PlannedStep note = new PlannedStep(2, "ticket.comment",
          Map.of("ticketId", "T1", "content", "已检查"), "记录处置");
      public TaskPlan plan(String goal, List<ToolDescriptor> tools) {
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
    when(ticketService.detail(user, "T1")).thenReturn(ticket);
    var auth = mock(AuthService.class);
    when(auth.menu(user)).thenReturn(menu);
    var engine = new AgentTaskEngine(registry, gateway, new EngineConfig(10, 2, 2000, 20, 1),
        Runnable::run, new ObjectMapper());
    return new AgentTaskService(engine, registry, auth, database.tasks, database.audits,
        new ObjectMapper(), ticketService, Runnable::run, database.store);
  }

  private String start() {
    return (String) restart().create(user, "测试任务").get("taskId");
  }

  private String token(String id) {
    return database.store.pending(id, user.getUserId()).confirmationId();
  }

  @Test
  void resumeOnlyOnceWithOriginalPreviewAndRemainingSteps() {
    // Optional real MySQL run against a pre-initialized disposable test schema.
    String url = System.getenv("NOVAOPS_AGENT_TEST_MYSQL_URL");
    if (url != null) {
      database = new RecoveryDatabase(new DriverManagerDataSource(url,
          System.getenv("NOVAOPS_AGENT_TEST_MYSQL_USER"), System.getenv("NOVAOPS_AGENT_TEST_MYSQL_PASSWORD")), false);
    }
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
          return store.decide(snapshot, store == first);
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
