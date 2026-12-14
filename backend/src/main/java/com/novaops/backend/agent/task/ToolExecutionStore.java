package com.novaops.backend.agent.task;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.engine.AgentToolCategory;
import com.novaops.backend.agent.engine.ApprovedToolExecutor;
import com.novaops.backend.agent.engine.ExecutionLease;
import com.novaops.backend.agent.engine.ToolContext;
import com.novaops.backend.agent.engine.ToolHandle;
import com.novaops.backend.agent.engine.ToolResult;
import com.novaops.backend.agent.engine.UncertainWriteException;
import com.novaops.backend.agent.engine.model.EngineState.WaitingSnapshot;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.tools.TicketWriteTools;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/** 仅允许使用同一数据源和 REQUIRED 事务的本地写工具参与恢复。 */
@Service
public class ToolExecutionStore implements ApprovedToolExecutor {
  private static final Set<String> LOCAL_WRITES = Set.of(
      "ticket.assign", "ticket.transfer", "ticket.close", "ticket.comment");

  private final JdbcTemplate db;
  private final TransactionTemplate tx;
  private final ObjectMapper json;
  private final AuthService auth;
  private final RuntimeStore runtime;

  public ToolExecutionStore(JdbcTemplate db, TransactionTemplate tx, ObjectMapper json, AuthService auth,
      RuntimeStore runtime) {
    this.db = db;
    this.tx = tx;
    this.json = json;
    this.auth = auth;
    this.runtime = runtime;
  }

  /** 在工具线程开启事务。锁定任务后再读取回执，防止并发补跑与取消交错。 */
  @Override
  public ToolResult execute(String taskId, String stepId, ToolHandle handle, ToolContext ctx, Map<String, Object> args) {
    String tool = handle.descriptor().name();
    if (handle.descriptor().category() != AgentToolCategory.WRITE || !LOCAL_WRITES.contains(tool)) {
      throw new UncertainWriteException("该工具不支持事务性写入，请人工核对");
    }
    try {
      return tx.execute(status -> {
        if (ctx.lease() == null || !taskId.equals(ctx.lease().taskId())) throw new ExecutionLease.Lost();
        runtime.leases().lock(ctx.lease());
        var running = db.queryForList("""
            select status from agent_task where id=? and user_id=? for update
            """, String.class, taskId, ctx.userId());
        if (!running.equals(List.of("RUNNING"))) throw invalid();

        var action = approved(taskId, stepId, tool, ctx, args);
        if (action.receipt() != null) return action.receipt();
        // A previous approved action may have failed without a receipt. Only the active cursor may start it.
        var cursor = runtime.load(taskId);
        if (cursor == null || !stepId.equals(cursor.approvedId())
            || !action.snapshot().pending().equals(cursor.remaining().get(0))) throw invalid();
        var owner = new CurrentSession(ctx.userId(), ctx.username(), ctx.username());
        auth.requireEnabledUser(ctx.userId());
        auth.requirePermission(owner, "agent:task");
        auth.requirePermission(owner, handle.descriptor().permission());
        ToolResult result = TicketWriteTools.executeApproved(handle.executor(), ctx,
            action.snapshot().pending().args(), action.snapshot().preview());
        if (result.status() != ToolResult.Status.OK) {
          // TicketService 抛出业务异常时工具可能已转成 FAILED，仍需回滚整个外层事务。
          status.setRollbackOnly();
          return result;
        }
        String saved = serialize(result);
        db.update("""
            insert into agent_tool_execution(task_id,step_id,tool_name,snapshot_hash,result_json,result_hash)
            values(?,?,?,?,?,?)
            """, taskId, stepId, tool, action.hash(), saved, ConfirmationStore.hash(saved));
        runtime.leases().check(ctx.lease());
        return result;
      });
    } catch (ExecutionLease.Lost lost) {
      throw lost;
    } catch (BusinessException denied) {
      return ToolResult.failed(denied.getMessage());
    } catch (UncertainWriteException ex) {
      throw ex;
    } catch (RuntimeException ex) {
      throw new UncertainWriteException("无法确认工单事务的提交结果，请核对执行回执");
    }
  }

  /** 超时或重启后只读核对，不申请行锁，不重新调用工具。 */
  @Override
  public Optional<ToolResult> readReceipt(
      String taskId, String stepId, String tool, ToolContext ctx, Map<String, Object> args) {
    try {
      return Optional.ofNullable(approved(taskId, stepId, tool, ctx, args).receipt());
    } catch (UncertainWriteException ex) {
      throw ex;
    } catch (RuntimeException ex) {
      throw new UncertainWriteException("无法读取工单执行回执，请人工核对");
    }
  }

  private record Approved(WaitingSnapshot snapshot, String hash, ToolResult receipt) {}

  private Approved approved(String taskId, String stepId, String tool, ToolContext ctx, Map<String, Object> args) {
    var rows = db.query("""
        select c.id,c.snapshot_hash,k.state_json,k.schema_version,
               e.tool_name,e.snapshot_hash as receipt_snapshot,e.result_json,e.result_hash
        from agent_task_confirmation c join agent_task t on t.id=c.task_id and t.user_id=c.user_id
        join agent_task_checkpoint k on k.task_id=c.task_id and k.step_id=c.step_id
        left join agent_tool_execution e on e.task_id=c.task_id and e.step_id=c.step_id
        where c.task_id=? and c.step_id=? and c.user_id=? and c.status='APPROVED'
        """, (rs, index) -> {
      String state = rs.getString("state_json");
      String hash = rs.getString("snapshot_hash");
      if (rs.getInt("schema_version") != ConfirmationStore.SCHEMA || !ConfirmationStore.hash(state).equals(hash)) {
        throw invalid();
      }
      try {
        WaitingSnapshot snapshot = json.readValue(state, WaitingSnapshot.class);
        if (!taskId.equals(snapshot.taskId()) || !ctx.userId().equals(snapshot.userId())
            || !stepId.equals(snapshot.stepId()) || !rs.getString("id").equals(snapshot.confirmationId())
            || !tool.equals(snapshot.pending().tool()) || !Objects.equals(args, snapshot.pending().args())) {
          throw invalid();
        }
        String saved = rs.getString("result_json");
        if (saved == null) return new Approved(snapshot, hash, null);
        if (!tool.equals(rs.getString("tool_name")) || !hash.equals(rs.getString("receipt_snapshot"))
            || !ConfirmationStore.hash(saved).equals(rs.getString("result_hash"))) throw invalid();
        ToolResult result = json.readValue(saved, ToolResult.class);
        if (result.status() != ToolResult.Status.OK) throw invalid();
        return new Approved(snapshot, hash, result);
      } catch (JsonProcessingException ex) {
        throw invalid();
      }
    }, taskId, stepId, ctx.userId());
    if (rows.size() != 1) throw invalid();
    return rows.get(0);
  }

  private String serialize(ToolResult result) {
    try {
      return json.writeValueAsString(result);
    } catch (JsonProcessingException ex) {
      throw invalid();
    }
  }

  private static UncertainWriteException invalid() {
    return new UncertainWriteException("任务、批准信息与执行回执无法相互验证，请人工核对");
  }
}
