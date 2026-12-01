package com.novaops.backend.ops.ticket.dto;

import java.util.List;

public record ReportedTicketResponse(
    String id, String title, String status, String priority, String createdAt, String updatedAt,
    String description, List<Progress> progress) {

  public record Progress(String status, String at) {}
}
