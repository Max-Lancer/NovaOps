package com.novaops.backend.ops.ticket.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;

public record ReadTicketMessagesRequest(
    @NotNull @PositiveOrZero Long lastReadId) {
}
