package com.novaops.backend.agent.task;

import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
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

  @Scheduled(fixedDelay = 60_000, initialDelay = 60_000)
  public void sweep() {
    try {
      int swept = taskService.sweepStaleTasks(Duration.ofMinutes(staleMinutes));
      if (swept > 0) {
        log.info("agent task cleanup: swept {} stale task(s)", swept);
      }
    } catch (Exception ex) {
      log.warn("agent task cleanup failed", ex);
    }
  }
}
