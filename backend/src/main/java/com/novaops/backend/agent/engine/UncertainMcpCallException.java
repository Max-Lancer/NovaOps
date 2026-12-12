package com.novaops.backend.agent.engine;

/** 未收到可靠的远端执行结果，禁止自动重试或通过重规划再次调用。 */
public final class UncertainMcpCallException extends RuntimeException {
  public UncertainMcpCallException() {
    super("远端 MCP 调用结果不明，请人工核对");
  }
}
