package com.novaops.backend.agent.task;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.engine.ExecutionLease;
import com.novaops.backend.agent.engine.UncertainWriteException;
import com.novaops.backend.agent.engine.model.EngineState.WaitingSnapshot;
import com.novaops.backend.agent.engine.model.RunningSnapshot;
import com.novaops.backend.agent.task.mapper.AgentTaskMapper;
import com.novaops.backend.agent.task.model.AgentTaskStepRecord;
import com.novaops.backend.common.exception.BusinessException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/** A decision and its continuation commit together. Repeated API calls never schedule a second run. */
@Service
public class ConfirmationStore {
  static final int SCHEMA = 1;
  private final JdbcTemplate db;
  private final TransactionTemplate tx;
  private final ObjectMapper json;
  private final AgentTaskMapper tasks;
  private final RuntimeStore runtime;

  public ConfirmationStore(JdbcTemplate db, TransactionTemplate tx, ObjectMapper json, AgentTaskMapper tasks, RuntimeStore runtime) {
    this.runtime = runtime;
    this.db = db;
    this.tx = tx;
    this.json = json;
    this.tasks = tasks;
  }

  public void pause(ExecutionLease lease, WaitingSnapshot snapshot, AgentTaskStepRecord step) {
    String state;
    try {
      state = json.writeValueAsString(snapshot);
      step.setObservationJson(json.writeValueAsString(snapshot.preview()));
      step.setArgsJson(json.writeValueAsString(snapshot.pending().args()));
    } catch (JsonProcessingException ex) {
      throw new IllegalStateException("确认快照无法保存");
    }
    if (!lease.taskId().equals(snapshot.taskId())) throw new ExecutionLease.Lost();
    runtime.finish(lease, () -> {
      if (db.update("""
          update agent_task set status='AWAITING_CONFIRM', updated_at=current_timestamp
          where id=? and user_id=? and status='RUNNING'
          """, snapshot.taskId(), snapshot.userId()) != 1) throw conflict();
      tasks.insertStep(step);
      runtime.record(snapshot.taskId(), "AWAITING_CONFIRM", snapshot.stepId());
      db.update("""
          insert into agent_task_checkpoint(task_id,step_id,schema_version,state_json) values(?,?,?,?)
          """, snapshot.taskId(), snapshot.stepId(), SCHEMA, state);
      db.update("""
          insert into agent_task_confirmation(id,task_id,step_id,user_id,snapshot_hash,status,expires_at)
          values(?,?,?,?,?,'PENDING',timestampadd(hour,24,current_timestamp(3)))
          """, snapshot.confirmationId(), snapshot.taskId(), snapshot.stepId(), snapshot.userId(), hash(state));
    });
  }

  public WaitingSnapshot pending(String taskId, String userId) {
    var rows = db.query("""
        select c.id,c.step_id,c.snapshot_hash,k.state_json,k.schema_version
        from agent_task_confirmation c join agent_task_checkpoint k
          on k.task_id=c.task_id and k.step_id=c.step_id
        join agent_task t on t.id=c.task_id and t.user_id=c.user_id
        where c.task_id=? and c.user_id=? and t.status='AWAITING_CONFIRM'
          and c.status='PENDING' and c.expires_at>current_timestamp(3)
        """, (rs, index) -> {
      String state = rs.getString("state_json");
      if (rs.getInt("schema_version") != SCHEMA || !hash(state).equals(rs.getString("snapshot_hash"))) {
        throw invalid();
      }
      try {
        var snapshot = json.readValue(state, WaitingSnapshot.class);
        if (!taskId.equals(snapshot.taskId()) || !userId.equals(snapshot.userId())
            || !rs.getString("id").equals(snapshot.confirmationId())
            || !rs.getString("step_id").equals(snapshot.stepId()) || snapshot.pending() == null) throw invalid();
        return snapshot;
      } catch (JsonProcessingException ex) {
        throw invalid();
      }
    }, taskId, userId);
    if (rows.size() > 1) throw invalid();
    return rows.isEmpty() ? null : rows.get(0);
  }

  public boolean alreadyDecided(String taskId, String userId, String id, boolean approved) {
    var rows = db.queryForList("""
        select status from agent_task_confirmation where task_id=? and user_id=? and id=?
        """, String.class, taskId, userId, id);
    if (rows.isEmpty()) throw conflict();
    if ("PENDING".equals(rows.get(0))) return false;
    if (!decision(approved).equals(rows.get(0))) throw conflict();
    return true;
  }

  public ExecutionLease decide(WaitingSnapshot snapshot, boolean approved) {
    return tx.execute(ignored -> {
      lockTask(snapshot.taskId(), snapshot.userId());
      int changed = db.update("""
          update agent_task_confirmation set status=?,decided_at=current_timestamp(3)
          where task_id=? and user_id=? and id=? and step_id=? and status='PENDING'
            and expires_at>current_timestamp(3)
          """, decision(approved), snapshot.taskId(), snapshot.userId(), snapshot.confirmationId(), snapshot.stepId());
      if (changed == 0) {
        if (alreadyDecided(snapshot.taskId(), snapshot.userId(), snapshot.confirmationId(), approved)) return null;
        throw conflict();
      }
      if (db.update("""
          update agent_task set status='RUNNING',updated_at=current_timestamp
          where id=? and user_id=? and status='AWAITING_CONFIRM'
          """, snapshot.taskId(), snapshot.userId()) != 1) throw conflict();
      return runtime.begin(RunningSnapshot.decision(snapshot, approved), () -> {});
    });
  }

  // 与写工具共用任务行锁。先锁任务再操作确认记录，避免与批准、过期交错。
  private String lockTask(String taskId, String userId) {
    var statuses = db.queryForList("select status from agent_task where id=? and user_id=? for update",
        String.class, taskId, userId);
    if (statuses.isEmpty()) throw new BusinessException(404, "任务不存在");
    return statuses.get(0);
  }

  /** Only the caller that changed the persisted status may announce cancellation. */
  public boolean cancel(String taskId, String userId) {
    return Boolean.TRUE.equals(tx.execute(ignored -> {
      String status = lockTask(taskId, userId);
      if ("RUNNING".equals(status)) {
        try {
          var cursor = runtime.load(taskId);
          if (cursor != null && cursor.approvedId() != null && !db.queryForList("""
              select step_id from agent_tool_execution where task_id=? and step_id=?
              """, String.class, taskId, cursor.approvedId()).isEmpty()) {
            throw new BusinessException(409, "工单已写入，正在补全步骤和审计，暂时无法取消");
          }
        } catch (UncertainWriteException ex) {
          throw new BusinessException(409, ex.getMessage());
        }
      } else if ("AWAITING_CONFIRM".equals(status)) {
        db.update("""
            update agent_task_confirmation set status='CANCELLED',decided_at=current_timestamp(3)
            where task_id=? and user_id=? and status='PENDING'
            """, taskId, userId);
      } else {
        return false;
      }
      runtime.leases().release(taskId);
      runtime.remove(taskId);
      runtime.record(taskId, "CANCELLED", null);
      tasks.finishTask(taskId, "CANCELLED", null, "用户取消任务");
      return true;
    }));
  }

  /** Another instance may have accepted, cancelled or expired a locally cached prompt. */
  List<String> settled(Set<String> ids) {
    if (ids.isEmpty()) return List.of();
    return new NamedParameterJdbcTemplate(db).queryForList(
        "select id from agent_task_confirmation where id in (:ids) and status<>'PENDING'",
        Map.of("ids", ids), String.class);
  }

  public List<String> expiredTasks() {
    return db.queryForList("""
        select task_id from agent_task_confirmation where status='PENDING'
          and expires_at<=current_timestamp(3) order by expires_at limit 200
        """, String.class);
  }

  public boolean expire(String taskId) {
    return Boolean.TRUE.equals(tx.execute(ignored -> {
      if (!db.queryForList("select status from agent_task where id=? for update",
          String.class, taskId).equals(List.of("AWAITING_CONFIRM"))) return false;
      if (db.update("""
          update agent_task_confirmation set status='EXPIRED',decided_at=current_timestamp(3)
          where task_id=? and status='PENDING' and expires_at<=current_timestamp(3)
          """, taskId) == 0) return false;
      runtime.record(taskId, "EXPIRED", null);
      tasks.finishTask(taskId, "FAILED", null, "确认已过期，请重新发起");
      return true;
    }));
  }

  static BusinessException conflict() {
    return new BusinessException(409, "确认请求已处理或已过期");
  }

  private static BusinessException invalid() {
    return new BusinessException(409, "确认快照无效或版本不兼容，请重新发起");
  }

  private static String decision(boolean approved) {
    return approved ? "APPROVED" : "REJECTED";
  }

  static String hash(String state) {
    try {
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(state.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException impossible) {
      throw new IllegalStateException(impossible);
    }
  }
}
