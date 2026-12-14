package com.novaops.backend.agent.engine;

/** Execution authority for one dispatch only. Never serialized into a checkpoint or supplied by a client. */
public record ExecutionLease(String taskId, String workerId, long epoch) {
  public static final class Lost extends RuntimeException {
    public Lost() {
      super("任务执行权已失效");
    }
  }
}
