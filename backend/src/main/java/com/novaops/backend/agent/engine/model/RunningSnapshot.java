package com.novaops.backend.agent.engine.model;

import java.util.List;

/**
 * The next unit of work. A non-null approvedId binds only to the queue head, never to a
 * model-supplied sequence number. A denied step still needs its SKIPPED record.
 */
public record RunningSnapshot(String taskId, String userId, String goal, boolean planMade,
    List<PlannedStep> remaining, List<StepOutcome> outcomes, int revisions, int globalSeq,
    TicketDiagnosis diagnosis, boolean diagnosisNotePlanned, String approvedId, PlannedStep denied,
    String replanReason, boolean externalInFlight) {

  public RunningSnapshot {
    remaining = List.copyOf(remaining);
    outcomes = List.copyOf(outcomes);
    if (revisions < 0 || globalSeq != outcomes.size()
        || (approvedId != null && (remaining.isEmpty() || denied != null || replanReason != null))) {
      throw new IllegalArgumentException("运行检查点不一致");
    }
  }

  public static RunningSnapshot decision(EngineState.WaitingSnapshot waiting, boolean approved) {
    var queue = new java.util.ArrayList<>(waiting.remaining());
    if (approved) queue.add(0, waiting.pending());
    return new RunningSnapshot(waiting.taskId(), waiting.userId(), waiting.goal(), true,
        queue, waiting.outcomes(), waiting.revisions(), waiting.globalSeq(),
        waiting.diagnosis(), waiting.diagnosisNotePlanned(),
        approved ? waiting.stepId() : null, approved ? null : waiting.pending(), null, false);
  }
}
