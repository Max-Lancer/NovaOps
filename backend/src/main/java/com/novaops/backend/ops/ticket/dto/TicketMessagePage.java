package com.novaops.backend.ops.ticket.dto;

import java.util.List;

public record TicketMessagePage(
    List<TicketMessageResponse> messages, boolean canSend, boolean hasMore) {
}
