package com.novaops.backend.agent.engine.model;

import com.novaops.backend.agent.engine.ExecutionLease;
import com.novaops.backend.agent.engine.ToolContext;
import com.novaops.backend.agent.engine.ToolDescriptor;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 引擎的可推进运行状态（tick 模型）：任务层持有它，run(state) 每次推进到
 * COMPLETED / FAILED / AWAITING_CONFIRMATION 为止；确认落定后续跑即可。
 * 引擎是唯一的业务写入口，保证循环护栏（步数/重规划上限）不被外层破坏。
 */
public class EngineState {

  private final String taskId;
  private final String goal;
  private ToolContext ctx;
  private final List<ToolDescriptor> tools;
  private final TicketDiagnosis diagnosis;
  private final List<StepOutcome> outcomes = new ArrayList<>();
  // 只确认当前挂起的步骤对象；重规划可复用 seq，不能继承旧确认。
  private PlannedStep approvedStep;
  private final Deque<PlannedStep> remaining = new ArrayDeque<>();

  private int revisions;
  private int globalSeq;
  private String pendingStepId;
  private PlannedStep pendingStep;
  private String pendingConfirmationId;
  private boolean planMade;
  private PlannedStep deniedStep;

  private boolean diagnosisNotePlanned;
  private String replanReason;

  public void replanAfterStep(String reason) {
    replanReason = reason;
  }

  public String replanReason() {
    return replanReason;
  }

  public String approvedId() {
    return approvedStep == null ? null : pendingStepId;
  }

  // Stage the new outcome; do not expose it to the engine until persistence succeeds.
  public RunningSnapshot afterStep(StepOutcome outcome, String reason) {
    var completed = new ArrayList<>(outcomes);
    completed.add(outcome);
    return new RunningSnapshot(taskId, ctx.userId(), goal, planMade, List.copyOf(remaining),
        completed, revisions, globalSeq, diagnosis, diagnosisNotePlanned, null, null, reason, false);
  }

  public RunningSnapshot runningSnapshot(boolean externalInFlight) {
    return new RunningSnapshot(taskId, ctx.userId(), goal, planMade, List.copyOf(remaining),
        outcomes(), revisions, globalSeq, diagnosis, diagnosisNotePlanned, approvedId(),
        deniedStep, replanReason, externalInFlight);
  }

  public static EngineState resume(RunningSnapshot snapshot, ToolContext context, List<ToolDescriptor> tools) {
    var state = new EngineState(snapshot.taskId(), snapshot.goal(), context, tools, snapshot.diagnosis());
    state.planMade = snapshot.planMade();
    state.remaining.addAll(snapshot.remaining());
    state.outcomes.addAll(snapshot.outcomes());
    state.revisions = snapshot.revisions();
    state.globalSeq = snapshot.globalSeq();
    state.diagnosisNotePlanned = snapshot.diagnosisNotePlanned();
    state.pendingStepId = snapshot.approvedId();
    if (snapshot.approvedId() != null) state.approvedStep = state.remaining.getFirst();
    state.deniedStep = snapshot.denied();
    state.replanReason = snapshot.replanReason();
    return state;
  }

  public EngineState(String taskId, String goal, ToolContext ctx, List<ToolDescriptor> tools) {
    this(taskId, goal, ctx, tools, null);
  }

  public EngineState(String taskId, String goal, ToolContext ctx, List<ToolDescriptor> tools, TicketDiagnosis diagnosis) {
    this.diagnosis = diagnosis;
    this.taskId = taskId;
    this.goal = goal;
    this.ctx = ctx;
    this.tools = List.copyOf(tools);
  }

  public String taskId() {
    return taskId;
  }

  public String goal() {
    return goal;
  }

  /** Bind once before publication to the executor. Restored states always acquire a fresh lease. */
  public void bindLease(ExecutionLease lease) {
    if (ctx.lease() != null || !taskId.equals(lease.taskId())) throw new ExecutionLease.Lost();
    ctx = ctx.withLease(lease);
  }

  public ToolContext ctx() {
    return ctx;
  }

  public List<ToolDescriptor> tools() {
    return tools;
  }

  public TicketDiagnosis diagnosis() {
    return diagnosis;
  }

  public boolean claimDiagnosisNotePlanning() {
    if (diagnosis == null || diagnosisNotePlanned) return false;
    diagnosisNotePlanned = true;
    return true;
  }

  public List<StepOutcome> outcomes() {
    return List.copyOf(outcomes);
  }

  public int revisions() {
    return revisions;
  }

  public int executedCount() {
    return outcomes.size();
  }

  public PlannedStep pendingStep() {
    return pendingStep;
  }

  public String pendingConfirmationId() {
    return pendingConfirmationId;
  }

  public boolean isPlanMade() {
    return planMade;
  }

  public void markPlanMade() {
    planMade = true;
  }

  public boolean hasRemainingSteps() {
    return !remaining.isEmpty();
  }

  public void restoreUnsubmittedStep(PlannedStep step) {
    remaining.addFirst(step);
  }

  public PlannedStep pollNextStep() {
    return remaining.poll();
  }

  public void replaceRemaining(List<PlannedStep> steps) {
    remaining.clear();
    remaining.addAll(steps);
  }

  public void incrementRevisions() {
    revisions++;
  }

  public int nextGlobalSeq() {
    return ++globalSeq;
  }

  public void addOutcome(StepOutcome outcome) {
    outcomes.add(outcome);
  }

  // Only an unconsumed confirmation is a restart point. Do not serialize permissions or runtime handles.
  public record WaitingSnapshot(String taskId, String userId, String goal, String confirmationId,
      String stepId, PlannedStep pending, List<PlannedStep> remaining, List<StepOutcome> outcomes,
      int revisions, int globalSeq, TicketDiagnosis diagnosis, boolean diagnosisNotePlanned,
      Map<String, Object> preview, String title) {}

  public WaitingSnapshot snapshot(Map<String, Object> preview, String title) {
    if (!planMade || pendingStep == null || pendingConfirmationId == null) {
      throw new IllegalStateException("任务未处于确认点");
    }
    return new WaitingSnapshot(taskId, ctx.userId(), goal, pendingConfirmationId, pendingStepId,
        pendingStep, List.copyOf(remaining), outcomes(), revisions, globalSeq, diagnosis,
        diagnosisNotePlanned, preview, title);
  }

  public static EngineState restore(WaitingSnapshot snapshot, ToolContext context, List<ToolDescriptor> tools) {
    var state = new EngineState(snapshot.taskId(), snapshot.goal(), context, tools, snapshot.diagnosis());
    state.planMade = true;
    state.pendingStepId = snapshot.stepId();
    state.pendingStep = snapshot.pending();
    state.pendingConfirmationId = snapshot.confirmationId();
    state.remaining.addAll(snapshot.remaining());
    state.outcomes.addAll(snapshot.outcomes());
    state.revisions = snapshot.revisions();
    state.globalSeq = snapshot.globalSeq();
    state.diagnosisNotePlanned = snapshot.diagnosisNotePlanned();
    return state;
  }

  public void beginConfirmation(PlannedStep step, String confirmationId) {
    pendingStepId = UUID.randomUUID().toString();
    this.pendingStep = step;
    this.pendingConfirmationId = confirmationId;
  }

  /** 批准确认：该步获得确认标记并回到队列队首，续跑时以 confirmed=true 执行。 */
  public void confirmApproved() {
    if (pendingStep != null) {
      approvedStep = pendingStep;
      remaining.addFirst(pendingStep);
    }
    pendingStep = null;
    pendingConfirmationId = null;
  }

  /** 拒绝确认：保留被拒步骤供引擎补记 SKIPPED 结局并触发有界重规划。 */
  public void confirmDenied() {
    if (pendingStep != null) {
      deniedStep = pendingStep;
      pendingStep = null;
      pendingConfirmationId = null;
    }
  }

  public boolean isDenialPending() {
    return deniedStep != null;
  }

  /** 引擎读取被拒步骤并结束确认挂起。 */
  public PlannedStep takeDeniedStep() {
    PlannedStep denied = deniedStep;
    deniedStep = null;
    return denied;
  }

  public boolean consumeApproval(PlannedStep step) {
    if (approvedStep == null || approvedStep != step) return false;
    approvedStep = null;
    return true;
  }

  /** 确认令牌：UUID 全长去横线（32 位 hex，128 bit 熵），避免令牌可被猜测遍历。 */
  public String mintConfirmationId() {
    return "confirm-" + UUID.randomUUID().toString().replace("-", "");
  }
}
