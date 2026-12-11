package com.novaops.backend.ops.ticket.dto;

public record TicketMessageSummary(String ticketId, long unreadCount, boolean handoffPending) {
}
