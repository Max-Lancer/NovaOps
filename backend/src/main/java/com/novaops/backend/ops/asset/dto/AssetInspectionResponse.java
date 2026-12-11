package com.novaops.backend.ops.asset.dto;

public record AssetInspectionResponse(
    String id, String title, String status, String creatorName, String createdAt,
    String operatorName, String completedAt, boolean hasTicket, TicketLink ticket) {

  public record TicketLink(String id, String status, String mode) {
  }
}
