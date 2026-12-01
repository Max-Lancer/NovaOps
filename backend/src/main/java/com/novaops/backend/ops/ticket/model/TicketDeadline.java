package com.novaops.backend.ops.ticket.model;

import com.novaops.backend.common.exception.BusinessException;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;

public record TicketDeadline(LocalDateTime from, LocalDateTime until) {
  public static LocalDateTime now() {
    return LocalDateTime.now().truncatedTo(ChronoUnit.SECONDS);
  }

  public static TicketDeadline forFilter(String filter, LocalDateTime asOf) {
    if (filter == null || filter.isBlank()) return null;
    LocalDateTime time = asOf == null ? now() : asOf;
    return switch (filter) {
      case "overdue" -> new TicketDeadline(null, time);
      case "due-soon" -> new TicketDeadline(time, time.plusHours(24));
      default -> throw new BusinessException(400, "无效的截止时间筛选");
    };
  }
}
