package com.novaops.backend.agent.task;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.novaops.backend.agent.task.model.AgentTaskEvidenceRecord;
import java.util.List;
import org.junit.jupiter.api.Test;

class TaskReportCitationValidatorTest {
  private final TaskReportCitationValidator validator = new TaskReportCitationValidator();

  @Test
  void knowledgeReportRequiresPersistedCitationFromSameTask() {
    AgentTaskEvidenceRecord evidence = new AgentTaskEvidenceRecord();
    evidence.setId("task-1:2");
    evidence.setTaskId("task-1");
    evidence.setToolName("kb.search");
    evidence.setObservationJson("{\"chunks\":[{\"chunkId\":\"chunk-A\"}]}");
    List<AgentTaskEvidenceRecord> records = List.of(evidence);

    assertTrue(validator.valid("task-1", "按手册检查网关。[证据:task-1:2#chunk-A]", records));
    assertFalse(validator.valid("task-1", "按手册检查网关。", records));
    assertFalse(validator.valid("task-1", "按手册检查网关。[证据:task-2:2#chunk-A]", records));
    assertFalse(validator.valid("task-1", "按手册检查网关。[证据:task-1:2#chunk-B]", records));
    assertFalse(validator.valid("task-1", "按手册检查网关。[证据:task-1:2", records));
  }

  @Test
  void unrelatedToolCitationCannotSubstituteForKnowledgeEvidence() {
    AgentTaskEvidenceRecord kb = new AgentTaskEvidenceRecord();
    kb.setId("task-1:1");
    kb.setTaskId("task-1");
    kb.setToolName("kb.search");
    kb.setObservationJson("{\"chunks\":[{\"chunkId\":\"chunk-A\"}]}");
    AgentTaskEvidenceRecord ticket = new AgentTaskEvidenceRecord();
    ticket.setId("task-1:2");
    ticket.setTaskId("task-1");
    ticket.setToolName("ticket.search");

    assertFalse(validator.valid("task-1", "已核对。[证据:task-1:2]", List.of(kb, ticket)));
    assertTrue(validator.valid("task-1", "已核对。[证据:task-1:1#chunk-A]", List.of(kb, ticket)));
  }

  @Test
  void confirmedWriteMustBeCited() {
    AgentTaskEvidenceRecord write = new AgentTaskEvidenceRecord();
    write.setId("task-1:3");
    write.setTaskId("task-1");
    write.setToolName("ticket.close");
    write.setConfirmed(true);

    assertFalse(validator.valid("task-1", "工单已关闭。", List.of(write)));
    assertTrue(validator.valid("task-1", "工单已关闭。[证据:task-1:3]", List.of(write)));
  }
}
