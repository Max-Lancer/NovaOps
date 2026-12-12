package com.novaops.backend.agent.mcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.novaops.backend.agent.engine.AgentToolExecutor;
import com.novaops.backend.agent.engine.ToolContext;
import com.novaops.backend.agent.engine.ToolResult;
import com.novaops.backend.agent.engine.ToolSchema;
import com.novaops.backend.agent.engine.UncertainMcpCallException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * 远端 MCP 工具的本地执行器：把一次 execute 调用转成远端 tools/call。
 * 远端工具一律按 READ 类别接入（v1 不对远端开放写确认协议）。
 * 注册名由 {@link McpRemoteToolBridge#mcpToolName(String, String)} 统一生成，
 * 本类不自报工具名（消除注册名与自报名的双轨）。
 */
public class McpRemoteToolExecutor implements AgentToolExecutor {

  private final McpServerConfig config;
  private final String remoteToolName;
  private final Map<String, Object> inputSchema;

  public McpRemoteToolExecutor(
      McpServerConfig config, String remoteToolName, Map<String, Object> inputSchema) {
    this.config = config;
    this.remoteToolName = remoteToolName;
    this.inputSchema = inputSchema == null ? Map.of() : inputSchema;
  }

  @Override
  public ToolResult execute(ToolContext ctx, Map<String, Object> args, boolean confirmed) {
    try {
      JsonNode result = config.client().callTool(
          config.endpoint(), config.token(), config.timeoutSeconds(), remoteToolName, args);
      if (result.path("isError").asBoolean(false)) {
        return ToolResult.failed(textOf(result));
      }
      return ToolResult.ok(Map.of("text", textOf(result)));
    } catch (Exception ex) {
      // McpRemoteClient 保留了传输异常的直接原因。明确的协议和业务错误仍按步骤失败处理。
      if (ex.getCause() instanceof IOException || ex.getCause() instanceof InterruptedException) {
        throw new UncertainMcpCallException();
      }
      return ToolResult.failed("远端工具调用失败：" + ex.getMessage());
    }
  }

  @Override
  public ToolSchema inputSchema() {
    return ToolSchema.fromMap(inputSchema);
  }

  private static String textOf(JsonNode result) {
    List<String> texts = new ArrayList<>();
    result.path("content").forEach(node -> {
      if ("text".equals(node.path("type").asText())) {
        texts.add(node.path("text").asText());
      }
    });
    return String.join("\n", texts);
  }
}
