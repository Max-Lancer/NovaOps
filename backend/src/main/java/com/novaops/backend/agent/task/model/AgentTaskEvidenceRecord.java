package com.novaops.backend.agent.task.model;

/** 完整工具返回，仅通过任务归属校验后的接口读取。 */
public class AgentTaskEvidenceRecord {
  private String id;
  private String taskId;
  private Integer seq;
  private String toolName;
  private String observationJson;
  private Boolean confirmed;

  public String getId() { return id; }
  public void setId(String id) { this.id = id; }
  public String getTaskId() { return taskId; }
  public void setTaskId(String taskId) { this.taskId = taskId; }
  public Integer getSeq() { return seq; }
  public void setSeq(Integer seq) { this.seq = seq; }
  public String getToolName() { return toolName; }
  public void setToolName(String toolName) { this.toolName = toolName; }
  public String getObservationJson() { return observationJson; }
  public void setObservationJson(String observationJson) { this.observationJson = observationJson; }
  public Boolean getConfirmed() { return confirmed; }
  public void setConfirmed(Boolean confirmed) { this.confirmed = confirmed; }
}
