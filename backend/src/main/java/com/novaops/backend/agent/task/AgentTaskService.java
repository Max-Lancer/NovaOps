package com.novaops.backend.agent.task;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.engine.AgentTaskEngine;
import com.novaops.backend.agent.engine.AgentToolCategory;
import com.novaops.backend.agent.engine.ExecutionLease;
import com.novaops.backend.agent.engine.TaskRetry;
import com.novaops.backend.agent.engine.ToolContext;
import com.novaops.backend.agent.engine.ToolRegistry;
import com.novaops.backend.agent.engine.UncertainWriteException;
import com.novaops.backend.agent.engine.model.EngineEvent;
import com.novaops.backend.agent.engine.model.EngineListener;
import com.novaops.backend.agent.engine.model.EngineResult;
import com.novaops.backend.agent.engine.model.EngineState.WaitingSnapshot;
import com.novaops.backend.agent.engine.model.EngineState;
import com.novaops.backend.agent.engine.model.PlannedStep;
import com.novaops.backend.agent.engine.model.RunningSnapshot;
import com.novaops.backend.agent.engine.model.TicketDiagnosis;
import com.novaops.backend.agent.task.mapper.AgentAuditMapper;
import com.novaops.backend.agent.task.mapper.AgentTaskMapper;
import com.novaops.backend.agent.task.model.AgentAuditRecord;
import com.novaops.backend.agent.task.model.AgentTaskEvidenceRecord;
import com.novaops.backend.agent.task.model.AgentTaskRecord;
import com.novaops.backend.agent.task.model.AgentTaskStepRecord;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.common.util.IdGenerator;
import com.novaops.backend.common.util.StringUtils;
import com.novaops.backend.ops.ticket.service.TicketService;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.concurrent.RejectedExecutionException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * 任务型 Agent 的编排服务：任务生命周期（创建/流式/确认/取消）、
 * 事件广播、步骤与审计持久化。待确认任务从数据库按需重建，内存只持有当前执行和连接。
 */
@Service
public class AgentTaskService {

  private static final Logger log = LoggerFactory.getLogger(AgentTaskService.class);
  private static final Set<String> DIAGNOSIS_TOOLS = Set.of("ticket.detail", "asset.detail", "kb.search", "ticket.comment");
  private static final int MAX_SESSIONS = 100;

  private final AgentTaskEngine engine;
  private final ToolRegistry toolRegistry;
  private final AuthService authService;
  private final AgentTaskMapper taskMapper;
  private final AgentAuditMapper auditMapper;
  private final ObjectMapper objectMapper;
  private final ConfirmationStore confirmations;
  private final RuntimeStore runtime;
  private final Executor taskExecutor;
  private final TicketService ticketService;
  private final Map<String, AgentTaskSession> sessions = new ConcurrentHashMap<>();
  private final TaskReportCitationValidator citationValidator = new TaskReportCitationValidator();

  public AgentTaskService(
      AgentTaskEngine engine,
      ToolRegistry toolRegistry,
      AuthService authService,
      AgentTaskMapper taskMapper,
      AgentAuditMapper auditMapper,
      ObjectMapper objectMapper,
      TicketService ticketService,
      @Qualifier("agentTaskExecutor") Executor taskExecutor, ConfirmationStore confirmations,
      RuntimeStore runtime) {
    this.runtime = runtime;
    this.confirmations = confirmations;
    this.engine = engine;
    this.toolRegistry = toolRegistry;
    this.authService = authService;
    this.taskMapper = taskMapper;
    this.auditMapper = auditMapper;
    this.objectMapper = objectMapper;
    this.ticketService = ticketService;
    this.taskExecutor = taskExecutor;
  }

  public Map<String, Object> create(CurrentSession session, String goal) {
    Set<String> permissions = Set.copyOf(authService.menu(session).getPermissions());
    return start(session, new EngineState(IdGenerator.randomId("task"), goal,
        new ToolContext(session.getUserId(), session.getUsername(), permissions), toolRegistry.toolsFor(permissions)));
  }

  public Map<String, Object> createDiagnosis(CurrentSession session, String ticketId) {
    var ticket = ticketService.detail(session, ticketId);
    Set<String> permissions = Set.copyOf(authService.menu(session).getPermissions());
    var tools = toolRegistry.toolsFor(permissions).stream()
        .filter(tool -> DIAGNOSIS_TOOLS.contains(tool.name()))
        .toList();
    var allowed = tools.stream().map(tool -> tool.name()).collect(java.util.stream.Collectors.toSet());
    if (!allowed.contains("ticket.detail")) {
      throw new BusinessException(403, "无权读取工单进行诊断");
    }
    List<PlannedStep> reads = new ArrayList<>();
    reads.add(new PlannedStep(1, "ticket.detail", Map.of("ticketId", ticketId), "读取当前工单"));
    if (allowed.contains("asset.detail") && ticket.getAssetIds() != null) {
      for (String assetId : ticket.getAssetIds().stream().distinct().limit(2).toList()) {
        reads.add(new PlannedStep(reads.size() + 1, "asset.detail", Map.of("assetId", assetId), "读取工单关联资产"));
      }
    }
    if (allowed.contains("kb.search")) {
      reads.add(new PlannedStep(reads.size() + 1, "kb.search",
          Map.of("query", diagnosisQuery(ticket.getTitle(), ticket.getDescription()), "topK", 3), "检索相关处置资料"));
    }
    String goal = "诊断工单 " + ticketId + "。报告分为已知事实、排查建议、待核实信息。"
        + "仅使用工具返回的证据，缺少资料时如实标明；处置备注必须由用户确认。";
    return start(session, new EngineState(IdGenerator.randomId("task"), goal,
        new ToolContext(session.getUserId(), session.getUsername(), permissions, true),
        tools, new TicketDiagnosis(ticketId, reads)));
  }

  static String diagnosisQuery(String title, String description) {
    String detail = description == null ? "" : description.replaceAll("(?U)\\s+", " ").strip();
    String prefix = StringUtils.truncateByCodePoints(title == null ? "" : title.strip(), 200);
    return (prefix + " " + StringUtils.truncateByCodePoints(detail, 800)).strip();
  }

  private Map<String, Object> start(CurrentSession session, EngineState state) {
    String goal = state.goal();
    AgentTaskSession agentSession = new AgentTaskSession(state.taskId(), state);

    evictOldSessions();
    sessions.put(state.taskId(), agentSession);

    AgentTaskRecord record = new AgentTaskRecord();
    record.setId(state.taskId());
    record.setUserId(session.getUserId());
    record.setGoal(goal);
    record.setStatus("RUNNING");
    try {
      state.bindLease(runtime.begin(state.runningSnapshot(false), () -> taskMapper.insertTask(record)));
    } catch (RuntimeException ex) {
      sessions.remove(state.taskId(), agentSession);
      throw ex;
    }
    submit(session, state, agentSession, false);
    return Map.of("taskId", state.taskId());
  }

  /** 启动/续跑引擎：先落库，再标记终态和广播。 */
  private boolean submit(CurrentSession owner, EngineState state, AgentTaskSession live, boolean recovery) {
    ExecutionLease lease = state.ctx().lease();
    FutureTask<Void> future = new FutureTask<>(() -> {
      try {
        if (live.isTerminal()) return;
        // Time spent queued can exceed a lease. Never run an expired dispatch.
        runtime.fenced(lease, () -> runtime.record(state.taskId(), recovery ? "RECOVERING" : "RUNNING", null));
        var result = engine.run(state, progressListener(owner, state, live));
        if (result != null && result.phase() == EngineResult.Phase.FAILED) detach(live, state);
      } catch (ExecutionLease.Lost lost) {
        detach(live, state);
      } catch (TaskRetry retry) {
        defer(lease, retry.reason(), live, state);
      } catch (Exception ex) {
        try {
          TaskRetry.propagate(ex, TaskRetry.Reason.DATABASE);
          synchronized (live) {
            if (live.isTerminal() || live.state() != state) return;
            log.error("任务执行异常: taskId={}, type={}", state.taskId(), ex.getClass().getSimpleName());
            recordEvent(owner, state, live, EngineEvent.of(
                "error", state.nextGlobalSeq(), Map.of("message", "任务执行异常，请重新发起")));
          }
        } catch (TaskRetry retry) {
          defer(lease, retry.reason(), live, state);
        } finally {
          detach(live, state);
        }
      }
    }, null);
    live.future(future);
    try {
      taskExecutor.execute(future);
      return true;
    } catch (RejectedExecutionException full) {
      defer(lease, TaskRetry.Reason.CAPACITY, live, state);
      return false;
    }
  }

  private void detach(AgentTaskSession live, EngineState state) {
    synchronized (live) {
      if (live.state() == state && !live.isTerminal()) {
        sessions.remove(state.taskId(), live);
        live.disconnect();
      }
    }
  }

  private void defer(ExecutionLease lease, TaskRetry.Reason reason, AgentTaskSession live, EngineState state) {
    try {
      runtime.leases().defer(lease, reason.name(), () -> {
        var cursor = runtime.load(lease.taskId());
        boolean review = cursor == null || cursor.externalInFlight() || cursor.approvedId() != null;
        taskMapper.finishTask(lease.taskId(), review ? "NEEDS_REVIEW" : "FAILED", null,
            review ? "重试次数已用尽，请核对操作与回执" : "临时故障重试次数已用尽");
        if (!review) runtime.remove(lease.taskId());
      });
    } catch (ExecutionLease.Lost lost) {
      // Another owner or cancellation won the row lock.
    } catch (RuntimeException unavailable) {
      // Cannot record backoff during a database outage. Stop heartbeats so the durable cursor is reclaimable.
      log.warn("无法提交任务退避，保留检查点: taskId={}", lease.taskId());
    } finally {
      if (live != null) detach(live, state);
    }
  }

  public void heartbeat() {
    for (var live : sessions.values()) {
      var state = live.state();
      var future = live.future();
      if (live.isTerminal() || future == null || future.isDone() || state.ctx().lease() == null) continue;
      try {
        if (!runtime.leases().renew(state.ctx().lease())) {
          synchronized (live) {
            if (live.state() != state || live.isTerminal() || future.isDone()) continue;
            future.cancel(true);
            detach(live, state);
          }
        }
      } catch (org.springframework.dao.DataAccessException | org.springframework.transaction.TransactionException ex) {
        log.warn("任务续租失败，后续提交仍需校验执行权: taskId={}", state.taskId());
      }
    }
  }

  private EngineListener progressListener(CurrentSession owner, EngineState state, AgentTaskSession live) {
    return new EngineListener() {
      @Override
      public void onEvent(EngineEvent event) {
        synchronized (live) {
          if (!live.isTerminal()) recordEvent(owner, state, live, event);
        }
      }

      @Override
      public void onStep(EngineEvent evidence, EngineEvent step, EngineEvent audit, RunningSnapshot next) {
        synchronized (live) {
          if (live.isTerminal()) return;
          try {
            runtime.advance(state.ctx().lease(), next, () -> {
              if (evidence != null) persistEvidence(state.taskId(), evidence);
              persist(owner, state, step);
              persist(owner, state, audit);
            });
          } catch (RuntimeException ex) {
            TaskRetry.propagate(ex, TaskRetry.Reason.DATABASE);
            log.error("工具步骤提交失败: taskId={}, seq={}", state.taskId(), step.seq());
            throw new UncertainWriteException("工具步骤未能完整保存，请核对工单和执行回执");
          }
          live.record(step);
          live.record(audit);
        }
      }

      @Override
      public void checkpoint(boolean externalInFlight) {
        synchronized (live) {
          if (live.isTerminal()) throw new IllegalStateException("任务已结束");
          runtime.advance(state.ctx().lease(), state.runningSnapshot(externalInFlight), () -> {});
        }
      }
    };
  }

  private void recordEvent(CurrentSession owner, EngineState state, AgentTaskSession session, EngineEvent incoming) {
    if ("evidence".equals(incoming.type())) {
      runtime.fenced(state.ctx().lease(), () -> persistEvidence(state.taskId(), incoming));
      return;
    }
    EngineEvent event = "result".equals(incoming.type()) ? validatedResult(state.taskId(), incoming) : incoming;
    if ("confirm_required".equals(event.type())) {
      @SuppressWarnings("unchecked")
      var preview = (Map<String, Object>) event.payload().get("preview");
      var snapshot = state.snapshot(preview, (String) event.payload().get("title"));
      var step = stepRecord(state.taskId(), event, "confirm", "AWAITING_CONFIRM");
      step.setId(snapshot.stepId());
      step.setRevision(state.revisions());
      try {
        confirmations.pause(state.ctx().lease(), snapshot, step);
      } catch (RuntimeException ex) {
        TaskRetry.propagate(ex, TaskRetry.Reason.DATABASE);
        log.error("确认点事务失败: taskId={}, type={}", state.taskId(), ex.getClass().getSimpleName());
        throw new IllegalStateException("确认信息保存失败，任务已停止");
      }
    } else if ("plan".equals(event.type())) {
      runtime.advance(state.ctx().lease(), state.runningSnapshot(false), () -> persist(owner, state, event));
    } else if ("result".equals(event.type()) || "error".equals(event.type())) {
      runtime.finish(state.ctx().lease(), () -> persist(owner, state, event));
      session.markTerminal();
    } else {
      runtime.fenced(state.ctx().lease(), () -> persist(owner, state, event));
    }
    session.record(event);
  }

  public SseEmitter openStream(CurrentSession session, String taskId) {
    AgentTaskSession agentSession = requireSession(session, taskId);
    return agentSession.attach();
  }

  public Map<String, Object> confirm(
      CurrentSession session, String taskId, String confirmationId, boolean approved) {
    if (confirmationId == null || confirmationId.isBlank()) throw ConfirmationStore.conflict();
    var receipt = Map.<String, Object>of("taskId", taskId, "approved", approved);
    if (confirmations.alreadyDecided(taskId, session.getUserId(), confirmationId, approved)) return receipt;
    AgentTaskSession agentSession = requireSession(session, taskId);
    synchronized (agentSession) {
      var snapshot = confirmations.pending(taskId, session.getUserId());
      if (agentSession.isTerminal() || snapshot == null || !snapshot.confirmationId().equals(confirmationId)) {
        if (confirmations.alreadyDecided(taskId, session.getUserId(), confirmationId, approved)) return receipt;
        throw ConfirmationStore.conflict();
      }
      // Always reconstruct from the committed snapshot, including on the original JVM.
      EngineState state = restore(session, snapshot);
      if (approved) {
        var tool = toolRegistry.find(snapshot.pending().tool()).orElseThrow(ConfirmationStore::conflict);
        if (tool.descriptor().category() != AgentToolCategory.WRITE
            || !ToolRegistry.permitted(tool.descriptor(), state.ctx().permissions())) {
          throw new BusinessException(403, "无权执行待确认操作");
        }
        if (snapshot.diagnosis() != null) {
          ticketService.detail(session, snapshot.diagnosis().ticketId());
        }
        state.confirmApproved();
      } else {
        state.confirmDenied();
      }
      ExecutionLease lease = confirmations.decide(snapshot, approved);
      if (lease != null) {
        state.bindLease(lease);
        agentSession.resume(state);
        submit(session, state, agentSession, false);
      }
    }
    return receipt;
  }

  private EngineState restore(CurrentSession session, WaitingSnapshot snapshot) {
    Set<String> permissions = Set.copyOf(authService.menu(session).getPermissions());
    if (!permissions.contains("agent:task")) throw new BusinessException(403, "无权操作任务");
    boolean diagnosis = snapshot.diagnosis() != null;
    var tools = toolRegistry.toolsFor(permissions);
    if (diagnosis) {
      tools = tools.stream()
          .filter(tool -> DIAGNOSIS_TOOLS.contains(tool.name()))
          .toList();
    }
    return EngineState.restore(snapshot,
        new ToolContext(session.getUserId(), session.getUsername(), permissions, diagnosis), tools);
  }

  public void cancel(CurrentSession session, String taskId) {
    while (true) {
      var live = sessions.get(taskId);
      if (live == null) {
        // 与恢复扫描互斥，且在取消提交前禁止同一任务通过确认接口重建会话。
        synchronized (this) {
          live = sessions.computeIfAbsent(taskId, id -> {
            confirmations.cancel(id, session.getUserId());
            return null;
          });
        }
        if (live == null) return;
      }
      synchronized (live) {
        if (sessions.get(taskId) != live) continue;
        if (!live.state().ctx().userId().equals(session.getUserId())) {
          throw new BusinessException(403, "无权访问该任务");
        }
        if (live.isTerminal()) return;
        boolean cancelled = confirmations.cancel(taskId, session.getUserId());
        Future<?> future = live.future();
        if (future != null) future.cancel(true);
        if (!cancelled) {
          // A different worker has already finished. Let the client reload the committed result.
          detach(live, live.state());
          return;
        }
        live.markTerminal();
        live.record(EngineEvent.of("error", 0, Map.of("message", "用户取消任务")));
        return;
      }
    }
  }

  @org.springframework.transaction.annotation.Transactional(readOnly = true,
      isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
  public Map<String, Object> detail(CurrentSession session, String taskId) {
    AgentTaskRecord task = taskMapper.findTask(taskId, session.getUserId());
    if (task == null) {
      throw new BusinessException(404, "任务不存在");
    }
    List<AgentTaskStepRecord> stepRecords = taskMapper.listSteps(taskId);
    List<Map<String, Object>> steps = stepRecords.stream()
        .map(this::toStepView)
        .toList();
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("task", task);
    view.put("steps", steps);
    view.put("timeline", taskMapper.timeline(taskId, session.getUserId()));
    if ("AWAITING_CONFIRM".equals(task.getStatus())) {
      try {
        var snapshot = confirmations.pending(taskId, session.getUserId());
        if (snapshot != null) view.put("pendingConfirmation", pendingView(snapshot));
      } catch (BusinessException ex) {
        if (ex.getCode() != 409) throw ex;
        view.put("pendingConfirmationError", ex.getMessage());
      }
    }
    return view;
  }

  private Map<String, Object> pendingView(WaitingSnapshot snapshot) {
    var step = snapshot.pending();
    return Map.of("confirmationId", snapshot.confirmationId(), "tool", step.tool(),
        "title", snapshot.title(), "why", step.why() == null ? "" : step.why(),
        "args", step.args() == null ? Map.of() : step.args(), "preview", snapshot.preview(),
        "seq", snapshot.outcomes().size() + 1);
  }

  public List<AgentTaskRecord> list(CurrentSession session) {
    return taskMapper.listTasks(session.getUserId(), 50);
  }

  /** 任务中心的审计明细：先校验任务归属（沿用 detail 的 userId 过滤），再返回审计记录。 */
  public List<AgentAuditRecord> audits(CurrentSession session, String taskId) {
    if (taskMapper.findTask(taskId, session.getUserId()) == null) {
      throw new BusinessException(404, "任务不存在");
    }
    return auditMapper.listAuditsByTask(taskId);
  }

  public List<AgentTaskEvidenceRecord> evidence(CurrentSession session, String taskId) {
    if (taskMapper.findTask(taskId, session.getUserId()) == null) {
      throw new BusinessException(404, "任务不存在");
    }
    return taskMapper.listEvidence(taskId);
  }

  private void persistEvidence(String taskId, EngineEvent event) {
    AgentTaskEvidenceRecord record = new AgentTaskEvidenceRecord();
    record.setId(String.valueOf(event.payload().get("id")));
    record.setTaskId(taskId);
    record.setSeq(event.seq());
    record.setToolName(String.valueOf(event.payload().get("tool")));
    record.setObservationJson(String.valueOf(event.payload().get("observation")));
    record.setConfirmed(Boolean.TRUE.equals(event.payload().get("confirmed")));
    taskMapper.insertEvidence(record);
  }

  private EngineEvent validatedResult(String taskId, EngineEvent event) {
    String summary = String.valueOf(event.payload().get("summary"));
    if (citationValidator.valid(taskId, summary, taskMapper.listEvidence(taskId))) {
      return event;
    }
    return new EngineEvent("result", event.seq(), event.at(), Map.of(
        "summary", "任务已结束，但自动报告的证据引用未通过校验。请查看执行过程和原始证据。",
        "validationPassed", false));
  }

  /** 任务统计（统计卡片）：任务总数/状态分布/平均步数/写操作与确认次数。 */
  public Map<String, Object> stats(CurrentSession session) {
    String userId = session.getUserId();
    Map<String, Long> byStatus = new LinkedHashMap<>();
    long total = 0;
    long done = 0;
    for (Map<String, Object> row : taskMapper.countTasksByStatus(userId)) {
      String status = String.valueOf(valueIgnoreCase(row, "status"));
      long cnt = ((Number) valueIgnoreCase(row, "cnt")).longValue();
      byStatus.put(status, cnt);
      total += cnt;
      if ("DONE".equals(status)) {
        done = cnt;
      }
    }
    Double avgSteps = taskMapper.avgToolStepsPerTask(userId);
    Map<String, Object> writeStats = auditMapper.writeAuditStats(userId);
    long writeOperations = writeStats == null ? 0
        : (long) toNumber(valueIgnoreCase(writeStats, "writeOperations"));
    long confirmedOperations = writeStats == null ? 0
        : (long) toNumber(valueIgnoreCase(writeStats, "confirmedOperations"));

    Map<String, Object> stats = new LinkedHashMap<>();
    var recovery = taskMapper.recoveryStats(userId);
    for (String key : List.of("recoveryCount", "retryCount", "waitingRetry")) {
      stats.put(key, recovery == null ? 0L : toNumber(valueIgnoreCase(recovery, key)));
    }
    stats.put("total", total);
    stats.put("byStatus", byStatus);
    stats.put("successRate", total == 0 ? 0.0 : Math.round(done * 100.0 / total) / 100.0);
    stats.put("avgSteps", avgSteps == null ? 0 : Math.round(avgSteps * 10.0) / 10.0);
    stats.put("writeOperations", writeOperations);
    stats.put("confirmedOperations", confirmedOperations);
    return stats;
  }

  private Object valueIgnoreCase(Map<String, Object> row, String key) {
    return row.entrySet().stream()
        .filter(entry -> entry.getKey() != null && entry.getKey().equalsIgnoreCase(key))
        .findFirst()
        .map(Map.Entry::getValue)
        .orElse(null);
  }

  private long toNumber(Object value) {
    return value instanceof Number number ? number.longValue() : 0;
  }

  /** The query is only a hint. Competing workers must claim before reading a cursor. */
  public synchronized int recoverRunningTasks() {
    int resumed = 0;
    for (String id : runtime.runningIds()) {
      ExecutionLease lease = runtime.leases().claim(id);
      if (lease == null) continue;
      try {
        RunningSnapshot snapshot = runtime.load(id);
        if (snapshot == null) throw new ExecutionLease.Lost();
        if (snapshot.externalInFlight()) {
          throw new UncertainWriteException("外部工具执行时发生中断，请人工核对");
        }
        // MCP 首轮发现与启动扫描异步并行，尚未注册不代表远端工具不可用。
        if (!toolRegistry.remoteDiscoveryComplete()
            && snapshot.remaining().stream().anyMatch(step -> step.tool().startsWith("mcp_"))) {
          runtime.release(lease);
          continue;
        }
        if (snapshot.remaining().stream().anyMatch(step -> step.tool().startsWith("mcp_")
            && toolRegistry.find(step.tool()).isEmpty())) {
          throw new UncertainWriteException("恢复时无法确认外部工具可用性，请人工核对");
        }
        var user = authService.requireEnabledUser(snapshot.userId());
        var owner = new CurrentSession(user.getId(), user.getUsername(), user.getDisplayName());
        var permissions = Set.copyOf(authService.menu(owner).getPermissions());
        if (!permissions.contains("agent:task")) throw new BusinessException(403, "无任务权限");
        boolean diagnosis = snapshot.diagnosis() != null;
        if (diagnosis) ticketService.detail(owner, snapshot.diagnosis().ticketId());
        var allowed = toolRegistry.toolsFor(permissions);
        if (diagnosis) allowed = allowed.stream().filter(t -> DIAGNOSIS_TOOLS.contains(t.name())).toList();
        var state = EngineState.resume(snapshot,
            new ToolContext(owner.getUserId(), owner.getUsername(), permissions, diagnosis), allowed);
        state.bindLease(lease);
        var live = new AgentTaskSession(id, state);
        evictOldSessions();
        var previous = sessions.put(id, live);
        if (previous != null) previous.disconnect();
        if (!submit(owner, state, live, true)) break;
        resumed++;
      } catch (ExecutionLease.Lost lost) {
        // Cancelled, expired or already taken over.
      } catch (RuntimeException ex) {
        try {
          TaskRetry.propagate(ex, TaskRetry.Reason.DATABASE);
        } catch (TaskRetry retry) {
          defer(lease, retry.reason(), null, null);
          continue;
        }
        log.warn("任务无法恢复: taskId={}, type={}", id, ex.getClass().getSimpleName());
        String message = ex instanceof UncertainWriteException ? ex.getMessage()
            : "任务恢复时用户或业务条件发生变化，请人工核对";
        try {
          runtime.finish(lease, () -> {
            taskMapper.finishTask(id, "NEEDS_REVIEW", null, message);
            runtime.record(id, "NEEDS_REVIEW", null);
          });
        } catch (ExecutionLease.Lost lost) {
          // Never overwrite the new owner's status.
        }
      }
    }
    return resumed;
  }

  /**
   * 按数据库时间过期确认。无待确认记录的失效任务仍使用原清理策略。
   */
  public int sweepStaleTasks(java.time.Duration staleThreshold) {
    java.time.LocalDateTime cutoff = java.time.LocalDateTime.now().minus(staleThreshold);
    List<String> staleIds = taskMapper.findStaleTaskIds(cutoff);
    int swept = 0;
    for (String id : confirmations.expiredTasks()) {
      if (!confirmations.expire(id)) continue;
      swept++;
      var live = sessions.get(id);
      if (live != null) {
        synchronized (live) {
          live.markTerminal();
          live.record(EngineEvent.of("error", 0, Map.of("message", "确认已过期，请重新发起")));
        }
      }
    }
    // Drop obsolete prompts without closing connections for a newer confirmation on the same task.
    var waiting = new LinkedHashMap<String, AgentTaskSession>();
    for (var live : sessions.values()) {
      var token = live.state().pendingConfirmationId();
      if (!live.isTerminal() && token != null) waiting.put(token, live);
    }
    for (String token : confirmations.settled(waiting.keySet())) {
      var live = waiting.get(token);
      var state = live.state();
      if (token.equals(state.pendingConfirmationId())) detach(live, state);
    }
    for (String taskId : staleIds) {
      // 有活跃内存会话的任务（运行中或挂起确认）不误杀
      if (sessions.containsKey(taskId)) {
        continue;
      }
      swept += taskMapper.failIfStillStale(taskId, cutoff);
    }
    return swept;
  }

  private AgentTaskSession requireSession(CurrentSession session, String taskId) {
    AgentTaskSession agentSession = sessions.computeIfAbsent(taskId, id -> {
      var snapshot = confirmations.pending(id, session.getUserId());
      if (snapshot == null) return null;
      var restored = new AgentTaskSession(id, restore(session, snapshot));
      restored.record(EngineEvent.of("confirm_required", snapshot.outcomes().size() + 1, pendingView(snapshot)));
      return restored;
    });
    if (agentSession == null) {
      throw new BusinessException(404, "任务会话不存在或已失效");
    }
    if (!agentSession.state().ctx().userId().equals(session.getUserId())) {
      throw new BusinessException(403, "无权访问该任务");
    }
    return agentSession;
  }

  /** 仅供同包测试与清理任务读取内存会话。 */
  AgentTaskSession sessionIfPresent(String taskId) {
    return sessions.get(taskId);
  }

  /** 事件持久化：步骤/审计落库，终态回写任务表（广播由会话处理）。 */
  private void persist(CurrentSession owner, EngineState state, EngineEvent event) {
    String taskId = state.taskId();
    try {
      switch (event.type()) {
        case "plan" -> {
          taskMapper.updatePlanJson(taskId, toJson(event.payload().get("steps")));
          runtime.record(taskId, "PLAN", null);
        }
        case "step" -> {
          var step = stepRecord(taskId, event, "tool", String.valueOf(event.payload().get("status")));
          taskMapper.insertStep(step);
          runtime.record(taskId, "STEP", step.getId());
        }
        case "result" -> {
          String reportStatus = Boolean.FALSE.equals(event.payload().get("validationPassed"))
              ? "FAILED" : "DONE";
          var summary = stepRecord(taskId, event, "summary", reportStatus);
          summary.setSeq(state.executedCount() + 1);
          taskMapper.insertStep(summary);
          runtime.record(taskId, "DONE", summary.getId());
          taskMapper.finishTask(taskId, "DONE",
              String.valueOf(event.payload().get("summary")), null);
        }
        case "error" -> {
          String status = "NEEDS_REVIEW".equals(event.payload().get("status")) ? "NEEDS_REVIEW" : "FAILED";
          taskMapper.finishTask(taskId, status, null, String.valueOf(event.payload().get("message")));
          runtime.record(taskId, status, null);
        }
        case "audit" -> auditMapper.insertAudit(auditRecord(owner, taskId, event));
        default -> {
          // 引擎后续若新增事件类型，未落库也不影响流式
        }
      }
    } catch (Exception ex) {
      log.error("agent task event persistence failed: taskId={}, type={}", taskId, event.type());
      throw new IllegalStateException("任务事件保存失败", ex);
    }
  }

  private AgentTaskStepRecord stepRecord(String taskId, EngineEvent event, String kind, String status) {
    AgentTaskStepRecord record = new AgentTaskStepRecord();
    record.setId(IdGenerator.randomId("tstep"));
    record.setTaskId(taskId);
    record.setSeq((Integer) event.payload().get("seq"));
    record.setKind(kind);
    record.setToolName((String) event.payload().get("tool"));
    record.setArgsJson(toJson(event.payload().get("args")));
    Object observation = event.payload().get("observation") == null
        ? event.payload().get("preview")
        : event.payload().get("observation");
    // 工具/总结步骤把事件时间戳包进 observationJson（{"at":..,"observation":..}），不改表结构；
    // confirm 步骤保持裸 preview（挂起恢复弹窗依赖该格式）
    if ("confirm".equals(kind)) {
      record.setObservationJson(toJson(observation));
    } else {
      record.setObservationJson(toJson(Map.of("at", event.at(), "observation", observation == null ? Map.of() : observation)));
    }
    record.setStatus(kind.equals("confirm") ? "AWAITING_CONFIRM" : status);
    record.setRevision(payloadRevision(event));
    return record;
  }

  /** 步骤所属的计划版本：引擎在重规划后递增；旧事件缺失时按初始计划 0 处理。 */
  private int payloadRevision(EngineEvent event) {
    return event.payload().get("revision") instanceof Number number ? number.intValue() : 0;
  }

  private AgentAuditRecord auditRecord(CurrentSession owner, String taskId, EngineEvent event) {
    Map<String, Object> payload = event.payload();
    AgentAuditRecord record = new AgentAuditRecord();
    record.setId(IdGenerator.randomId("aud"));
    record.setTaskId(taskId);
    record.setUserId(owner.getUserId());
    record.setSource("task");
    record.setToolName((String) payload.get("tool"));
    record.setArgsDigest(StringUtils.truncateByCodePoints(toJson(payload.get("args")), 2000));
    record.setResultDigest(StringUtils.truncateByCodePoints(String.valueOf(payload.get("observation")), 2000));
    record.setWriteOperation(Boolean.TRUE.equals(payload.get("write")));
    record.setConfirmed(payload.get("confirmed") == null ? null
        : Boolean.TRUE.equals(payload.get("confirmed")));
    record.setAllowed(!Boolean.FALSE.equals(payload.get("allowed")));
    record.setDetail(null);
    return record;
  }

  private Map<String, Object> toStepView(AgentTaskStepRecord record) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", record.getId());
    view.put("seq", record.getSeq());
    view.put("kind", record.getKind());
    view.put("toolName", record.getToolName());
    view.put("status", record.getStatus());
    view.put("argsJson", record.getArgsJson());
    view.put("observationJson", record.getObservationJson());
    view.put("revision", record.getRevision());
    view.put("createdAt", record.getCreatedAt());
    return view;
  }

  private String toJson(Object value) {
    try {
      return value == null ? null : objectMapper.writeValueAsString(value);
    } catch (Exception ex) {
      return null;
    }
  }

  private void evictOldSessions() {
    if (sessions.size() < MAX_SESSIONS) {
      return;
    }
    // 先清终态会话腾位；若仍达上限（全部在跑/挂起），告警放行，
    // 孤儿会话由 AgentTaskCleanupTask 的 TTL 清扫兜底回收
    sessions.entrySet().removeIf(entry -> entry.getValue().isTerminal());
    if (sessions.size() >= MAX_SESSIONS) {
      log.warn("agent task sessions at capacity ({}), 全部为非终态会话，等待 TTL 清扫回收", MAX_SESSIONS);
    }
  }
}
