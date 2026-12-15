package com.novaops.backend.agent.task.model;

public class AgentTaskRecord {

  private String id;
  private String userId;
  private String goal;
  private String status;
  private String planJson;
  private String resultText;
  private String errorText;
  private String createdAt;
  private String updatedAt;
  private long eventVersion;
  private String phase;
  private long retryCount;
  private long recoveryCount;
  private String retryAt;
  private String retryReason;

  public long getEventVersion() { return eventVersion; }
  public void setEventVersion(long value) { eventVersion = value; }
  public String getPhase() { return phase; }
  public void setPhase(String value) { phase = value; }
  public long getRetryCount() { return retryCount; }
  public void setRetryCount(long value) { retryCount = value; }
  public long getRecoveryCount() { return recoveryCount; }
  public void setRecoveryCount(long value) { recoveryCount = value; }
  public String getRetryAt() { return retryAt; }
  public void setRetryAt(String value) { retryAt = value; }
  public String getRetryReason() { return retryReason; }
  public void setRetryReason(String value) { retryReason = value; }

  public String getId() {
    return id;
  }

  public void setId(String id) {
    this.id = id;
  }

  public String getUserId() {
    return userId;
  }

  public void setUserId(String userId) {
    this.userId = userId;
  }

  public String getGoal() {
    return goal;
  }

  public void setGoal(String goal) {
    this.goal = goal;
  }

  public String getStatus() {
    return status;
  }

  public void setStatus(String status) {
    this.status = status;
  }

  public String getPlanJson() {
    return planJson;
  }

  public void setPlanJson(String planJson) {
    this.planJson = planJson;
  }

  public String getResultText() {
    return resultText;
  }

  public void setResultText(String resultText) {
    this.resultText = resultText;
  }

  public String getErrorText() {
    return errorText;
  }

  public void setErrorText(String errorText) {
    this.errorText = errorText;
  }

  public String getCreatedAt() {
    return createdAt;
  }

  public void setCreatedAt(String createdAt) {
    this.createdAt = createdAt;
  }

  public String getUpdatedAt() {
    return updatedAt;
  }

  public void setUpdatedAt(String updatedAt) {
    this.updatedAt = updatedAt;
  }
}
