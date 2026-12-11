package com.novaops.backend.ops.ticket.model;

import java.time.LocalDateTime;

public record TicketMessage(
    long id, String authorId, String authorName, String content, LocalDateTime createdAt) {
}
