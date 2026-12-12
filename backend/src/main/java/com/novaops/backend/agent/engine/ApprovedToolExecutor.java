package com.novaops.backend.agent.engine;

import java.util.Map;
import java.util.Optional;

/** Approved writes run on the tool thread. Looking up a receipt must never invoke the tool. */
public interface ApprovedToolExecutor {
  ToolResult execute(String taskId, String stepId, ToolHandle handle, ToolContext ctx, Map<String, Object> args);

  Optional<ToolResult> readReceipt(String taskId, String stepId, String tool,
      ToolContext ctx, Map<String, Object> args);
}
