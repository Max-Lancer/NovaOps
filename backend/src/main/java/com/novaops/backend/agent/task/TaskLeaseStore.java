package com.novaops.backend.agent.task;

import com.novaops.backend.agent.engine.ExecutionLease;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Take the task lock first for all transitions, including cancellation. The task row also
 * serializes first acquisition for pre-migration cursors. All clocks are database clocks.
 */
final class TaskLeaseStore {
  private final String worker = UUID.randomUUID().toString();
  private final JdbcTemplate db;
  private final TransactionTemplate tx;
  static final int TTL_SECONDS = 60;
  static final int MAX_RETRIES = 3;

  TaskLeaseStore(JdbcTemplate db, TransactionTemplate tx) {
    this.db = db;
    this.tx = tx;
  }

  private boolean lockRunning(String id) {
    return db.queryForList("select status from agent_task where id=? for update", String.class, id)
        .equals(List.of("RUNNING"));
  }

  ExecutionLease claim(String id) {
    return tx.execute(ignored -> {
      // Scanners visit the same candidates in order. Leave busy rows for the next scan.
      var status = db.queryForList("select status from agent_task where id=? for update skip locked",
          String.class, id);
      if (!status.equals(List.of("RUNNING")) || db.queryForList(
          "select task_id from agent_task_runtime where task_id=? for update", String.class, id).isEmpty()) {
        return null;
      }
      var versions = db.queryForList(
          "select lease_epoch from agent_task_lease where task_id=? for update", Long.class, id);
      if (versions.isEmpty()) db.update("insert into agent_task_lease(task_id) values(?)", id);
      long version = versions.isEmpty() ? 0L : versions.get(0);
      int changed = db.update("""
          update agent_task_lease set worker_id=?,lease_epoch=lease_epoch+1,
            lease_until=timestampadd(second,?,current_timestamp(3)),retry_at=null
          where task_id=? and lease_epoch=?
            and (lease_until is null or lease_until<=current_timestamp(3))
            and (retry_at is null or retry_at<=current_timestamp(3))
          """, worker, TTL_SECONDS, id, version);
      return changed == 1 ? new ExecutionLease(id, worker, version + 1) : null;
    });
  }

  // Check time in a separate statement after obtaining the lock: MySQL NOW() uses statement start.
  void lock(ExecutionLease lease) {
    if (lease == null || !lockRunning(lease.taskId())) throw new ExecutionLease.Lost();
    check(lease);
  }

  void check(ExecutionLease lease) {
    if (db.queryForList("""
        select lease_epoch from agent_task_lease
        where task_id=? and worker_id=? and lease_epoch=? and lease_until>current_timestamp(3) for update
        """, Long.class, lease.taskId(), lease.workerId(), lease.epoch()).isEmpty()) {
      throw new ExecutionLease.Lost();
    }
  }

  boolean renew(ExecutionLease lease) {
    return Boolean.TRUE.equals(tx.execute(ignored -> {
      // A transaction currently advancing this task already fences competing workers.
      // Do not let a slow ticket transaction stall heartbeats for every other task.
      var status = db.queryForList("select status from agent_task where id=? for update skip locked",
          String.class, lease.taskId());
      if (status.isEmpty()) return true;
      if (!status.equals(List.of("RUNNING"))) return false;
      return db.update("""
          update agent_task_lease set lease_until=timestampadd(second,?,current_timestamp(3))
          where task_id=? and worker_id=? and lease_epoch=? and lease_until>current_timestamp(3)
          """, TTL_SECONDS, lease.taskId(), lease.workerId(), lease.epoch()) == 1;
    }));
  }

  /** Only inside a transaction holding the task row. Never reset the fencing counter. */
  void release(String taskId) {
    db.update("update agent_task_lease set worker_id=null,lease_until=null,retry_at=null where task_id=?", taskId);
  }

  void defer(ExecutionLease lease, String reason, Runnable exhausted) {
    tx.executeWithoutResult(ignored -> {
      lock(lease);
      int count = db.queryForObject(
          "select retry_count from agent_task_lease where task_id=? for update", Integer.class, lease.taskId());
      if (count >= MAX_RETRIES) {
        exhausted.run();
        TaskJournal.append(db, lease.taskId(), "EXHAUSTED", null, reason);
        check(lease);
        release(lease.taskId());
        return;
      }
      // Equal jitter, budget is per task across process restarts and confirmation pauses.
      int ceiling = 5 << count;
      int delay = java.util.concurrent.ThreadLocalRandom.current().nextInt(ceiling / 2 + 1, ceiling + 1);
      if (db.update("""
          update agent_task_lease set retry_count=retry_count+1,retry_reason=?,
            retry_at=timestampadd(second,?,current_timestamp(3)),worker_id=null,lease_until=null
          where task_id=? and worker_id=? and lease_epoch=? and lease_until>current_timestamp(3)
          """, reason, delay, lease.taskId(), lease.workerId(), lease.epoch()) != 1) {
        throw new ExecutionLease.Lost();
      }
      TaskJournal.append(db, lease.taskId(), "RETRY", null, reason);
    });
  }
}
