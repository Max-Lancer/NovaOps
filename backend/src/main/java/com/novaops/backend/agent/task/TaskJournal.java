package com.novaops.backend.agent.task;

import org.springframework.jdbc.core.JdbcTemplate;

/** Call only inside the transition transaction with the parent task row locked.
 * Never persist model output, worker credentials, or confirmation parameters here. */
final class TaskJournal {
  private TaskJournal() {}

  static void append(JdbcTemplate db, String id, String type, String stepId, String reason) {
    // The parent lock precedes snapshot reads. Avoid gap locks on other tasks' first inserts.
    var versions = db.queryForList("""
        select event_version from agent_task_event where task_id=?
        order by event_version desc limit 1
        """, Long.class, id);
    long version = versions.isEmpty() ? 1 : versions.get(0) + 1;
    db.update("""
        insert into agent_task_event(task_id,event_version,event_type,step_id,retry_reason)
        values(?,?,?,?,?)
        """, id, version, type, stepId, reason);
  }
}
