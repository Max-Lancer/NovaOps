package com.novaops.backend.ops.ticket.dto;

public record TicketMessageResponse(
    long id, String authorId, String authorName, String content, String createdAt) {
}
