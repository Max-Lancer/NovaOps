package com.novaops.backend.agent.task;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.task.model.AgentTaskEvidenceRecord;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 检查报告引用是否只指向本任务已持久化的成功工具证据。 */
public class TaskReportCitationValidator {
  private static final Pattern CITATION = Pattern.compile("\\[证据:([^\\]]*)\\]");
  private final ObjectMapper objectMapper = new ObjectMapper();

  public boolean valid(String taskId, String report, List<AgentTaskEvidenceRecord> evidence) {
    if (report == null || report.isBlank()) {
      return false;
    }
    Set<String> allowed = new HashSet<>();
    Set<String> requiredWrites = new HashSet<>();
    boolean hasKbEvidence = false;
    if (evidence != null) {
      for (AgentTaskEvidenceRecord item : evidence) {
        if (item != null && taskId.equals(item.getTaskId()) && item.getId() != null) {
          if ("kb.search".equals(item.getToolName())) {
            try {
              JsonNode chunks = objectMapper.readTree(item.getObservationJson()).path("chunks");
              for (JsonNode chunk : chunks) {
                String chunkId = chunk.path("chunkId").asText("");
                if (!chunkId.isBlank()) {
                  allowed.add(item.getId() + "#" + chunkId);
                  hasKbEvidence = true;
                }
              }
            } catch (Exception ex) {
              return false;
            }
          } else {
            allowed.add(item.getId());
            if (Boolean.TRUE.equals(item.getConfirmed())) {
              requiredWrites.add(item.getId());
            }
          }
        }
      }
    }
    Matcher matcher = CITATION.matcher(report);
    boolean citedKb = false;
    int citationCount = 0;
    while (matcher.find()) {
      citationCount++;
      String id = matcher.group(1);
      if (!allowed.contains(id)) {
        return false;
      }
      requiredWrites.remove(id);
      citedKb |= id.contains("#");
    }
    int markerCount = 0;
    for (int at = report.indexOf("[证据:"); at >= 0; at = report.indexOf("[证据:", at + 1)) {
      markerCount++;
    }
    return markerCount == citationCount && (!hasKbEvidence || citedKb)
        && requiredWrites.isEmpty();
  }
}
