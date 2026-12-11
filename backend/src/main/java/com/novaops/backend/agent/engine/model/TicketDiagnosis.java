package com.novaops.backend.agent.engine.model;

import java.util.List;

public record TicketDiagnosis(String ticketId, List<PlannedStep> reads) {
  public TicketDiagnosis {
    reads = List.copyOf(reads);
  }
}
