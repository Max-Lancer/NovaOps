package com.novaops.backend.agent.task;

import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.dao.DataAccessException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 分别处理已过期的人工确认和失去内存会话的旧任务，保留未过期的持久化确认点。
 */
@Component
public class AgentTaskCleanupTask {

  private static final Logger log = LoggerFactory.getLogger(AgentTaskCleanupTask.class);

  private final AgentTaskService taskService;
  private final long staleMinutes;

  public AgentTaskCleanupTask(
      AgentTaskService taskService,
      @Value("${app.agent.task.stale-minutes:30}") long staleMinutes) {
    this.taskService = taskService;
    this.staleMinutes = staleMinutes;
  }

  @EventListener(ApplicationReadyEvent.class)
  public void resumeOnStartup() {
    try {
      int count = taskService.recoverRunningTasks();
      log.info("agent tasks resumed on startup: {}", count);
    } catch (DataAccessException | org.springframework.transaction.TransactionException ex) {
      log.warn("启动恢复扫描失败，检查数据库连接和 Agent 迁移，定时任务将再次扫描: {}",
          ex.getClass().getSimpleName());
    }
  }

  @Scheduled(fixedDelay = 15_000, initialDelay = 15_000)
  public void heartbeat() {
    taskService.heartbeat();
  }

  @Scheduled(fixedDelay = 5_000, initialDelay = 5_000)
  public void sweep() {
    try {
      taskService.recoverRunningTasks();
      int swept = taskService.sweepStaleTasks(Duration.ofMinutes(staleMinutes));
      if (swept > 0) {
        log.info("agent task cleanup: swept {} stale task(s)", swept);
      }
    } catch (Exception ex) {
      log.warn("agent task cleanup failed", ex);
    }
  }
}
