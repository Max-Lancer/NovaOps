package com.novaops.backend.agent.engine;

/** 无法可靠判定写操作的结果，必须停止通常的重试和重规划。 */
public class UncertainWriteException extends RuntimeException {
  public UncertainWriteException(String message) {
    super(message);
  }
}
