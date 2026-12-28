package com.novaops.backend.ops.ticket.dto;

import com.novaops.backend.ops.ticket.dto.TicketRetrospectivePreview.Source;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

public record TicketRetrospectiveDraft(
    String ticketId, int version, String status,
    String summary, String resolution, String followUp, List<Source> sources,
    String documentId, String documentStatus, String updatedAt) {

  public record SaveRequest(
      @NotNull @Min(0) Integer version,
      @NotBlank @Size(max = 1000) String summary,
      @NotBlank @Size(max = 1000) String resolution,
      @NotBlank @Size(max = 1000) String followUp,
      @NotNull @Size(min = 1, max = 2) List<@NotBlank @Size(max = 64) String> sourceIds) {}

  public record PublishRequest(@NotNull @Min(1) Integer version) {}
}
