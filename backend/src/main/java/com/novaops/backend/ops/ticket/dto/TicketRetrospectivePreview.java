package com.novaops.backend.ops.ticket.dto;

import java.util.List;

public record TicketRetrospectivePreview(
    String ticketId, String summary, String resolution, String followUp, List<Source> sources) {

  public record Source(String id, String action, String remark, String createdAt) {}
}
