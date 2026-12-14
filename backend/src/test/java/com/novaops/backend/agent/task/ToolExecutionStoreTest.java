package com.novaops.backend.agent.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.engine.ExecutionLease;
import com.novaops.backend.agent.engine.ToolContext;
import com.novaops.backend.agent.engine.ToolHandle;
import com.novaops.backend.agent.engine.ToolRegistry;
import com.novaops.backend.agent.engine.ToolResult;
import com.novaops.backend.agent.engine.UncertainWriteException;
import com.novaops.backend.agent.engine.model.EngineState.WaitingSnapshot;
import com.novaops.backend.agent.engine.model.PlannedStep;
import com.novaops.backend.agent.engine.model.RunningSnapshot;
import com.novaops.backend.auth.dto.UserOptionResponse;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.ops.ticket.dto.TicketActionRequest;
import com.novaops.backend.ops.ticket.dto.TicketDetailResponse;
import com.novaops.backend.ops.ticket.service.TicketService;
import com.novaops.backend.ops.tools.TicketWriteTools;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;

class ToolExecutionStoreTest {
  private ToolContext owner = new ToolContext("user", "tester", Set.of("agent:task", "ticket:comment"));
  private static final Map<String, Object> COMMENT = Map.of("ticketId", "T1", "content", "已修复");
  private final RecoveryDatabase database = RecoveryDatabase.fresh();
  private final AuthService auth = mock(AuthService.class);
  private final TicketService tickets = mock(TicketService.class);
  private final ToolRegistry registry = new ToolRegistry(List.of(new TicketWriteTools.TicketCommentTool(tickets),
      new TicketWriteTools.TicketCloseTool(tickets, auth), new TicketWriteTools.TicketAssignTool(tickets, auth),
      new TicketWriteTools.TicketTransferTool(tickets, auth)));
  private final ToolHandle comment = registry.find("ticket.comment").orElseThrow();
  private final ObjectMapper json = new ObjectMapper();

  private ToolExecutionStore store() {
    return database.writes(auth);
  }

  @BeforeEach
  void init() {
    database.db.update("insert into agent_task(id,user_id,goal,status) values('task','user','goal','RUNNING')");
    database.db.execute("create table test_comment (id int)");
    when(tickets.createComment(any(), eq("T1"), any())).thenAnswer(invocation -> {
      database.db.update("insert into test_comment values(1)");
      return null;
    });
  }

  @Test
  void expiryInsideTransactionRollsBackBothBusinessWriteAndReceipt() throws Exception {
    approve(comment, COMMENT);
    org.mockito.Mockito.doAnswer(invocation -> {
      database.db.update("insert into test_comment values(1)");
      database.expireLease("task");
      return null;
    }).when(tickets).createComment(any(), eq("T1"), any());
    assertThrows(ExecutionLease.Lost.class, () -> store().execute("task", "step", comment, owner, COMMENT));
    assertEquals(0, database.db.queryForObject("select count(*) from test_comment", Integer.class));
    assertTrue(store().readReceipt("task", "step", "ticket.comment", owner, COMMENT).isEmpty());
  }

  @Test
  void expiredWriterCannotCreateCommentOrOverwriteSuccessor() throws Exception {
    approve(comment, COMMENT);
    var stale = owner.lease();
    var snapshot = database.runtime.load("task");
    database.expireLease("task");
    var successor = new RecoveryDatabase(database.source, false).runtime.leases().claim("task");
    assertTrue(successor.epoch() > stale.epoch());
    assertThrows(ExecutionLease.Lost.class, () -> store().execute("task", "step", comment, owner, COMMENT));
    assertThrows(ExecutionLease.Lost.class, () -> database.runtime.advance(stale, snapshot, () -> {}));
    assertThrows(ExecutionLease.Lost.class, () -> database.runtime.finish(stale, () -> {}));
    assertEquals(0, database.db.queryForObject("select count(*) from test_comment", Integer.class));
    store().execute("task", "step", comment, owner.withLease(successor), COMMENT);
    assertEquals(1, database.db.queryForObject("select count(*) from test_comment", Integer.class));
  }

  private void approve(ToolHandle handle, Map<String, Object> args) throws JsonProcessingException {
    ToolResult preview = handle.executor().execute(owner, args, false);
    assertEquals(ToolResult.Status.CONFIRM_REQUIRED, preview.status());
    @SuppressWarnings("unchecked")
    var payload = (Map<String, Object>) preview.payload();
    var step = new PlannedStep(1, handle.descriptor().name(), args, "preview");
    var snapshot = new WaitingSnapshot("task", "user", "goal", "confirmation", "step", step, List.of(),
        List.of(), 0, 0, null, false, payload, "preview");
    String state = json.writeValueAsString(snapshot);
    database.db.update("""
        insert into agent_task_checkpoint(task_id,step_id,schema_version,state_json) values('task','step',1,?)
        """, state);
    database.db.update("""
        insert into agent_task_confirmation(id,task_id,step_id,user_id,snapshot_hash,status,expires_at,decided_at)
        values('confirmation','task','step','user',?,'APPROVED',current_timestamp,current_timestamp)
        """, ConfirmationStore.hash(state));
    owner = owner.withLease(database.runtime.begin(RunningSnapshot.decision(snapshot, true), () -> {}));
  }

  @Test
  void concurrentDispatchAndRestartReuseTheOnlyCommittedReceipt() throws Exception {
    approve(comment, COMMENT);
    var barrier = new CyclicBarrier(2);
    var pool = Executors.newFixedThreadPool(2);
    try {
      var futures = List.of(store(), store()).stream().map(worker -> pool.submit(() -> {
        barrier.await(5, TimeUnit.SECONDS);
        return worker.execute("task", "step", comment, owner, COMMENT);
      })).toList();
      var result = futures.get(0).get(5, TimeUnit.SECONDS);
      assertEquals(ToolResult.Status.OK, result.status());
      assertEquals(result, futures.get(1).get(5, TimeUnit.SECONDS));
      doThrow(new BusinessException(403, "权限已撤销")).when(auth).requireEnabledUser("user");
      assertEquals(result, store().readReceipt("task", "step", "ticket.comment", owner, COMMENT).orElseThrow());
      assertEquals(result, store().execute("task", "step", comment, owner, COMMENT));
      verify(tickets, times(1)).createComment(any(), eq("T1"), any());
      assertEquals(1, database.db.queryForObject("select count(*) from test_comment", Integer.class));
    } finally {
      pool.shutdownNow();
    }
  }

  @Test
  void cancellationCannotEraseCommittedReceiptBeforeStepPersistence() throws Exception {
    approve(comment, COMMENT);
    store().execute("task", "step", comment, owner, COMMENT);
    var conflict = assertThrows(BusinessException.class, () -> database.store.cancel("task", "user"));
    assertEquals(409, conflict.getCode());
    assertEquals("step", database.runtime.load("task").approvedId());
    assertEquals("RUNNING", database.tasks.findTask("task", "user").getStatus());
    assertTrue(store().readReceipt("task", "step", "ticket.comment", owner, COMMENT).isPresent());
  }

  @Test
  void receiptInsertFailureRollsBackBusinessWrite() throws Exception {
    approve(comment, COMMENT);
    database.db.execute("alter table agent_tool_execution add constraint fail_receipt check(task_id <> 'task')");
    assertThrows(UncertainWriteException.class, () -> store().execute("task", "step", comment, owner, COMMENT));
    assertEquals(0, database.db.queryForObject("select count(*) from test_comment", Integer.class));
    assertTrue(store().readReceipt("task", "step", "ticket.comment", owner, COMMENT).isEmpty());
  }

  @Test
  void translatedBusinessFailureStillRollsBackPartialChanges() throws Exception {
    approve(comment, COMMENT);
    org.mockito.Mockito.doAnswer(invocation -> {
      database.db.update("insert into test_comment values(1)");
      throw new BusinessException(409, "状态已变化");
    }).when(tickets).createComment(any(), eq("T1"), any());
    assertEquals(ToolResult.Status.FAILED, store().execute("task", "step", comment, owner, COMMENT).status());
    assertEquals(0, database.db.queryForObject("select count(*) from test_comment", Integer.class));
    assertTrue(store().readReceipt("task", "step", "ticket.comment", owner, COMMENT).isEmpty());
  }

  @Test
  void changedArgumentsRevocationOrCancellationPreventWrite() throws Exception {
    approve(comment, COMMENT);
    assertThrows(UncertainWriteException.class, () -> store().execute("task", "step", comment, owner,
        Map.of("ticketId", "T1", "content", "替换后的内容")));
    doThrow(new BusinessException(403, "无权限")).when(auth).requirePermission(any(), eq("ticket:comment"));
    assertEquals(ToolResult.Status.FAILED, store().execute("task", "step", comment, owner, COMMENT).status());
    database.db.update("update agent_task set status='CANCELLED'");
    assertThrows(ExecutionLease.Lost.class, () -> store().execute("task", "step", comment, owner, COMMENT));
    assertEquals(0, database.db.queryForObject("select count(*) from test_comment", Integer.class));
  }

  @Test
  void previousApprovalCannotRunAfterTheCursorMovesOn() throws Exception {
    approve(comment, COMMENT);
    var snapshot = database.runtime.load("task");
    database.runtime.advance(owner.lease(), new RunningSnapshot("task", "user", "goal", true, snapshot.remaining(),
        List.of(), 0, 0, null, false, "new-step", null, null, false), () -> {});
    assertThrows(UncertainWriteException.class, () -> store().execute("task", "step", comment, owner, COMMENT));
    assertEquals(0, database.db.queryForObject("select count(*) from test_comment", Integer.class));
  }

  @Test
  void damagedReceiptNeverFallsBackToNewWrite() throws Exception {
    approve(comment, COMMENT);
    store().execute("task", "step", comment, owner, COMMENT);
    database.db.update("update agent_tool_execution set result_json='{}'");
    assertThrows(UncertainWriteException.class,
        () -> store().readReceipt("task", "step", "ticket.comment", owner, COMMENT));
    assertThrows(UncertainWriteException.class, () -> store().execute("task", "step", comment, owner, COMMENT));
    assertEquals(1, database.db.queryForObject("select count(*) from test_comment", Integer.class));
  }

  @ParameterizedTest
  @ValueSource(strings = {"assign", "transfer", "close"})
  void ticketActionsUseConfirmedTargetAndReuseResult(String action) throws Exception {
    var assignee = new UserOptionResponse();
    assignee.setId("original");
    assignee.setUsername("Alice");
    when(auth.listUserOptions()).thenReturn(List.of(assignee));
    var detail = new TicketDetailResponse();
    detail.setStatus("processing");
    detail.setTitle("工单");
    when(tickets.detail(any(), eq("T1"))).thenReturn(detail);
    when(tickets.action(any(), eq("T1"), any())).thenReturn(detail);
    var tool = registry.find("ticket." + action).orElseThrow();
    Map<String, Object> args = Map.of("ticketId", "T1", "assignee", "Alice");
    approve(tool, args);
    assignee.setId("replacement");
    var result = store().execute("task", "step", tool, owner, args);
    assertEquals(ToolResult.Status.OK, result.status());
    assertEquals(result, store().execute("task", "step", tool, owner, args));
    var capture = ArgumentCaptor.forClass(TicketActionRequest.class);
    verify(tickets, times(1)).action(any(), eq("T1"), capture.capture());
    assertEquals("close".equals(action) ? null : "original", capture.getValue().getAssigneeId());
  }
}
