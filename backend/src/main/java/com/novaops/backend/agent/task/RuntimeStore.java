package com.novaops.backend.agent.task;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.engine.ExecutionLease;
import com.novaops.backend.agent.engine.UncertainWriteException;
import com.novaops.backend.agent.engine.model.RunningSnapshot;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/** Durable restart cursor. Never hold this transaction across model or tool calls. */
@Service
public class RuntimeStore {
  private final JdbcTemplate db;
  private final TaskLeaseStore leases;
  private final TransactionTemplate tx;
  private final ObjectMapper json;

  public RuntimeStore(JdbcTemplate db, TransactionTemplate tx, ObjectMapper json) {
    this.db = db;
    this.leases = new TaskLeaseStore(db, tx);
    this.tx = tx;
    this.json = json;
  }

  TaskLeaseStore leases() {
    return leases;
  }

  void record(String id, String type, String stepId) {
    TaskJournal.append(db, id, type, stepId, null);
  }

  // Creation and an accepted decision publish a cursor and its owner atomically.
  ExecutionLease begin(RunningSnapshot snapshot, Runnable insert) {
    return tx.execute(ignored -> {
      insert.run();
      save(snapshot);
      var lease = leases.claim(snapshot.taskId());
      if (lease == null) throw new ExecutionLease.Lost();
      String event = snapshot.approvedId() != null ? "APPROVED"
          : snapshot.denied() != null ? "REJECTED" : "QUEUED";
      record(snapshot.taskId(), event, snapshot.approvedId());
      return lease;
    });
  }

  void fenced(ExecutionLease lease, Runnable persist) {
    tx.executeWithoutResult(ignored -> {
      leases.lock(lease);
      persist.run();
      leases.check(lease);
    });
  }

  void advance(ExecutionLease lease, RunningSnapshot snapshot, Runnable events) {
    if (!lease.taskId().equals(snapshot.taskId())) throw new ExecutionLease.Lost();
    fenced(lease, () -> {
      events.run();
      save(snapshot);
    });
  }

  private void save(RunningSnapshot snapshot) {
    String serialized;
    try {
      serialized = json.writeValueAsString(snapshot);
    } catch (JsonProcessingException ex) {
      throw new IllegalStateException("无法保存执行进度");
    }
    remove(snapshot.taskId());
    db.update("""
        insert into agent_task_runtime(task_id,schema_version,state_json,state_hash)
        values(?,1,?,?)
        """, snapshot.taskId(), serialized, ConfirmationStore.hash(serialized));
  }

  void finish(ExecutionLease lease, Runnable persist) {
    tx.executeWithoutResult(ignored -> {
      fenced(lease, persist);
      remove(lease.taskId());
      leases.release(lease.taskId());
    });
  }

  void release(ExecutionLease lease) {
    tx.executeWithoutResult(ignored -> {
      leases.lock(lease);
      leases.release(lease.taskId());
    });
  }

  void remove(String taskId) {
    db.update("delete from agent_task_runtime where task_id=?", taskId);
  }

  public List<String> runningIds() {
    return db.queryForList("""
        select t.id from agent_task_runtime r join agent_task t on t.id=r.task_id
        left join agent_task_lease l on l.task_id=t.id
        where t.status='RUNNING'
          and (l.lease_until is null or l.lease_until<=current_timestamp(3))
          and (l.retry_at is null or l.retry_at<=current_timestamp(3))
        order by r.updated_at,t.id
        """, String.class);
  }

  public RunningSnapshot load(String taskId) {
    var rows = db.query("""
        select t.user_id,t.goal,r.schema_version,r.state_json,r.state_hash
        from agent_task_runtime r join agent_task t on t.id=r.task_id
        where t.id=? and t.status='RUNNING'
        """, (rs, index) -> {
      String serialized = rs.getString("state_json");
      if (rs.getInt("schema_version") != 1 || !ConfirmationStore.hash(serialized).equals(rs.getString("state_hash"))) {
        throw invalid();
      }
      try {
        var snapshot = json.readValue(serialized, RunningSnapshot.class);
        if (snapshot == null || !taskId.equals(snapshot.taskId()) || !rs.getString("user_id").equals(snapshot.userId())
            || !rs.getString("goal").equals(snapshot.goal())) throw invalid();
        return snapshot;
      } catch (JsonProcessingException ex) {
        throw invalid();
      }
    }, taskId);
    return rows.isEmpty() ? null : rows.get(0);
  }

  private static UncertainWriteException invalid() {
    return new UncertainWriteException("任务运行检查点损坏或版本不兼容，请人工核对");
  }
}
