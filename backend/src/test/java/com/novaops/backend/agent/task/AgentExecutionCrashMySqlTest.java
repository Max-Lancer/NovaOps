package com.novaops.backend.agent.task;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.engine.AgentTaskEngine;
import com.novaops.backend.agent.engine.ApprovedToolExecutor;
import com.novaops.backend.agent.engine.TaskModelGateway;
import com.novaops.backend.agent.engine.ToolContext;
import com.novaops.backend.agent.engine.ToolDescriptor;
import com.novaops.backend.agent.engine.ToolHandle;
import com.novaops.backend.agent.engine.ToolRegistry;
import com.novaops.backend.agent.engine.ToolResult;
import com.novaops.backend.agent.engine.model.EngineConfig;
import com.novaops.backend.agent.engine.model.PlannedStep;
import com.novaops.backend.agent.engine.model.StepOutcome;
import com.novaops.backend.agent.engine.model.TaskPlan;
import com.novaops.backend.auth.dto.MenuDataResponse;
import com.novaops.backend.auth.model.UserRecord;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.ticket.mapper.TicketMapper;
import com.novaops.backend.ops.ticket.service.TicketAttachmentStorage;
import com.novaops.backend.ops.ticket.service.TicketService;
import com.novaops.backend.ops.tools.TicketWriteTools;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.mybatis.spring.SqlSessionFactoryBean;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/** Only run on an isolated, initialized MySQL schema. No model or external service is required. */
@EnabledIfEnvironmentVariable(named = "NOVAOPS_AGENT_TEST_MYSQL_URL", matches = "jdbc:mysql:.+")
class AgentExecutionCrashMySqlTest {
  private static final CurrentSession OWNER = new CurrentSession("u-staff", "staff", "原处理人");
  private static final int CRASH_AFTER_COMMIT = 86;

  @Test
  void restartUsesReceiptAfterTicketCommitBeforeEngineAdvance(@TempDir Path temp) throws Exception {
    var db = database();
    assertThat(db.db.queryForObject("select count(*) from agent_task where status='RUNNING'", Integer.class))
        .as("恢复测试需要独占临时库，不能接管其他任务").isZero();
    String ticketId = "crash-test-" + UUID.randomUUID();
    seedTicket(db, ticketId);
    verifyCrashRecovery(db, ticketId, temp);
  }

  private static void seedTicket(RecoveryDatabase db, String ticketId) {
    db.db.update("""
        insert into biz_ticket
          (id,title,description,status,priority,creator_id,assignee_id,created_at,updated_at)
        values (?, '恢复测试', '测试描述', 'processing', 'medium', 'u-admin', ?, now(), now())
        """, ticketId, OWNER.getUserId());
  }

  @org.junit.jupiter.params.ParameterizedTest
  @org.junit.jupiter.params.provider.ValueSource(booleans = {true, false})
  void delayedWriteIsFencedAfterCancellationOrTakeover(boolean cancel) throws Exception {
    var db = database();
    String ticketId = "lease-test-" + UUID.randomUUID();
    seedTicket(db, ticketId);
    var entered = new java.util.concurrent.CountDownLatch(1);
    var release = new java.util.concurrent.CountDownLatch(1);
    var hold = new java.util.concurrent.atomic.AtomicBoolean();
    var original = service(db, ticketId, command -> {
      if (hold.get()) {
        entered.countDown();
        try {
          if (!release.await(20, TimeUnit.SECONDS)) throw new AssertionError("写入等待超时");
        } catch (InterruptedException ex) {
          throw new AssertionError(ex);
        }
      }
      command.run();
    }, false);
    var other = service(database(), ticketId, Runnable::run, false);
    String id = (String) original.create(OWNER, ticketId).get("taskId");
    String token = db.store.pending(id, OWNER.getUserId()).confirmationId();
    hold.set(true);
    var pool = Executors.newSingleThreadExecutor();
    try {
      var pending = pool.submit(() -> original.confirm(OWNER, id, token, true));
      assertTrue(entered.await(10, TimeUnit.SECONDS));
      db.db.update("update agent_task_lease set lease_until=timestampadd(second,10,current_timestamp(3)) where task_id=?", id);
      original.heartbeat();
      assertThat(db.db.queryForObject(
          "select lease_until>timestampadd(second,40,current_timestamp(3)) from agent_task_lease where task_id=?",
          Boolean.class, id)).isTrue();
      assertThat(other.recoverRunningTasks()).isZero();
      if (cancel) {
        other.cancel(OWNER, id);
      } else {
        db.expireLease(id);
        assertThat(other.recoverRunningTasks()).isEqualTo(1);
      }
      release.countDown();
      pending.get(20, TimeUnit.SECONDS);
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
    assertThat(db.tasks.findTask(id, OWNER.getUserId()).getStatus()).isEqualTo(cancel ? "CANCELLED" : "DONE");
    assertThat(db.tasks.listEvidence(id)).hasSize(cancel ? 0 : 1);
    assertThat(db.audits.listAuditsByTask(id)).hasSize(cancel ? 0 : 1);
    if (!cancel) {
      assertSingleWrite(db, ticketId, id);
    } else {
      assertThat(db.db.queryForList("select id from biz_ticket_comment where ticket_id=?", ticketId)).isEmpty();
      assertThat(db.db.queryForList("select task_id from agent_tool_execution where task_id=?", id)).isEmpty();
    }
  }

  private void verifyCrashRecovery(RecoveryDatabase db, String ticketId, Path temp) throws Exception {
    var output = temp.resolve("child.log");
    var process = new ProcessBuilder(Path.of(System.getProperty("java.home"), "bin", "java").toString(),
        "-cp", System.getProperty("surefire.test.class.path", System.getProperty("java.class.path")),
        AgentExecutionCrashMySqlTest.class.getName(), ticketId)
        .redirectErrorStream(true).redirectOutput(output.toFile()).start();
    try {
      assertTrue(process.waitFor(60, TimeUnit.SECONDS), "写工具子进程未按时退出");
      assertThat(process.exitValue()).as("子进程输出 %s", Files.readString(output)).isEqualTo(CRASH_AFTER_COMMIT);
    } finally {
      if (process.isAlive()) process.destroyForcibly();
    }

    String taskId = db.db.queryForObject("select id from agent_task where goal=? and user_id=?",
        String.class, ticketId, OWNER.getUserId());
    assertThat(db.tasks.findTask(taskId, OWNER.getUserId()).getStatus()).isEqualTo("RUNNING");
    assertSingleWrite(db, ticketId, taskId);
    assertThat(db.tasks.listEvidence(taskId)).isEmpty();
    assertThat(db.audits.listAuditsByTask(taskId)).isEmpty();

    var service = service(db, ticketId, Runnable::run, false);
    assertThat(assertThrows(BusinessException.class, () -> service.cancel(OWNER, taskId)).getCode())
        .as("已提交的回执必须保留恢复路径").isEqualTo(409);
    assertThat(db.runtime.load(taskId).approvedId()).isNotNull();
    assertThat(service.recoverRunningTasks()).isZero();
    db.expireLease(taskId);
    var other = service(database(), ticketId, Runnable::run, false);
    var pool = Executors.newFixedThreadPool(2);
    try {
      var barrier = new java.util.concurrent.CyclicBarrier(2);
      var results = java.util.stream.Stream.of(service, other).map(instance -> pool.submit(() -> {
        barrier.await(10, TimeUnit.SECONDS);
        return instance.recoverRunningTasks();
      })).toList();
      assertThat(results.get(0).get(30, TimeUnit.SECONDS) + results.get(1).get(30, TimeUnit.SECONDS))
          .isEqualTo(1);
    } finally {
      pool.shutdownNow();
    }
    var completed = db.tasks.findTask(taskId, OWNER.getUserId());
    assertThat(completed.getStatus()).isEqualTo("DONE");
    assertThat(completed.getResultText()).isEqualTo("备注已写入[证据:" + taskId + ":1]");
    assertThat(service.recoverRunningTasks()).isZero();
    assertSingleWrite(db, ticketId, taskId);
    assertThat(db.tasks.listEvidence(taskId)).singleElement()
        .satisfies(evidence -> assertThat(evidence.getToolName()).isEqualTo("ticket.comment"));
    assertThat(db.audits.listAuditsByTask(taskId)).singleElement().satisfies(audit -> {
      assertThat(audit.getToolName()).isEqualTo("ticket.comment");
      assertThat(audit.getWriteOperation()).isTrue();
      assertThat(audit.getConfirmed()).isTrue();
    });
    assertThat(db.tasks.listSteps(taskId)).filteredOn(s -> "tool".equals(s.getKind())).hasSize(1);
  }

  private static void assertSingleWrite(RecoveryDatabase db, String ticketId, String taskId) {
    assertThat(db.db.queryForList("select content from biz_ticket_comment where ticket_id=?",
        String.class, ticketId)).containsExactly("恢复测试备注");
    assertThat(db.db.queryForList("select tool_name from agent_tool_execution where task_id=?",
        String.class, taskId)).containsExactly("ticket.comment");
  }

  /** Entry point of the disposable child JVM only. */
  public static void main(String[] args) throws Exception {
    if (args.length != 1 || !args[0].startsWith("crash-test-")) throw new IllegalArgumentException();
    var db = database();
    var worker = Executors.newSingleThreadExecutor();
    try {
      var service = service(db, args[0], worker, true);
      String taskId = (String) service.create(OWNER, args[0]).get("taskId");
      String token = db.store.pending(taskId, OWNER.getUserId()).confirmationId();
      service.confirm(OWNER, taskId, token, true);
      throw new AssertionError("子进程未在工单事务提交后退出");
    } finally {
      worker.shutdownNow();
    }
  }

  private static RecoveryDatabase database() {
    return new RecoveryDatabase(new DriverManagerDataSource(System.getenv("NOVAOPS_AGENT_TEST_MYSQL_URL"),
        System.getenv("NOVAOPS_AGENT_TEST_MYSQL_USER"), System.getenv("NOVAOPS_AGENT_TEST_MYSQL_PASSWORD")), false);
  }

  private static AgentTaskService service(RecoveryDatabase db, String ticketId, Executor worker,
      boolean crash) throws Exception {
    var user = new UserRecord();
    user.setId(OWNER.getUserId());
    user.setUsername(OWNER.getUsername());
    user.setDisplayName(OWNER.getDisplayName());
    user.setEnabled(true);
    var menu = new MenuDataResponse();
    menu.setPermissions(List.of("agent:task", "ticket:comment"));
    var auth = mock(AuthService.class);
    when(auth.requireEnabledUser(OWNER.getUserId())).thenReturn(user);
    when(auth.menu(any())).thenReturn(menu);

    var factory = new SqlSessionFactoryBean();
    factory.setDataSource(db.source);
    var config = new org.apache.ibatis.session.Configuration();
    config.setMapUnderscoreToCamelCase(true);
    factory.setConfiguration(config);
    factory.setMapperLocations(new ClassPathResource("mapper/TicketMapper.xml"));
    var tickets = new TicketService(new SqlSessionTemplate(factory.getObject()).getMapper(TicketMapper.class),
        auth, mock(TicketAttachmentStorage.class), event -> {});
    var registry = new ToolRegistry(List.of(new TicketWriteTools.TicketCommentTool(tickets)));
    var gateway = new TaskModelGateway() {
      public TaskPlan plan(String goal, List<ToolDescriptor> tools) {
        if (!crash && ticketId.startsWith("crash-test-")) throw new AssertionError("恢复时不应重新规划");
        return TaskPlan.of(List.of(new PlannedStep(1, "ticket.comment",
            Map.of("ticketId", ticketId, "content", "恢复测试备注"), "记录备注")));
      }

      public TaskPlan replan(String goal, List<ToolDescriptor> tools, List<StepOutcome> history) {
        throw new AssertionError("写入成功后不应重规划");
      }

      public String summarize(String goal, List<StepOutcome> history) {
        return "备注已写入[证据:" + history.get(0).evidenceId() + "]";
      }
    };
    var writes = db.writes(auth);
    var engine = new AgentTaskEngine(registry, gateway, EngineConfig.defaults(), worker,
        new ObjectMapper(), crash ? new CrashAfterCommit(writes) : writes);
    return new AgentTaskService(engine, registry, auth, db.tasks, db.audits,
        new ObjectMapper(), tickets, Runnable::run, db.store, db.runtime);
  }

  private record CrashAfterCommit(ApprovedToolExecutor delegate) implements ApprovedToolExecutor {
    public ToolResult execute(String taskId, String stepId, ToolHandle tool, ToolContext ctx, Map<String, Object> args) {
      ToolResult result = delegate.execute(taskId, stepId, tool, ctx, args);
      if (result.status() == ToolResult.Status.OK) Runtime.getRuntime().halt(CRASH_AFTER_COMMIT);
      return result;
    }

    public Optional<ToolResult> readReceipt(String taskId, String stepId, String tool,
        ToolContext ctx, Map<String, Object> args) {
      return delegate.readReceipt(taskId, stepId, tool, ctx, args);
    }
  }
}
