package com.novaops.backend.ops.ticket.mapper;

import com.novaops.backend.ops.ticket.model.TicketMessage;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Param;

public interface TicketMessageMapper {
  TicketMessage findClientMessage(
      @Param("ticketId") String ticketId,
      @Param("authorId") String authorId,
      @Param("clientMessageId") String clientMessageId);

  List<TicketMessage> list(
      @Param("ticketId") String ticketId,
      @Param("beforeId") Long beforeId,
      @Param("afterId") Long afterId,
      @Param("limit") int limit);

  void insert(
      @Param("ticketId") String ticketId,
      @Param("authorId") String authorId,
      @Param("clientMessageId") String clientMessageId,
      @Param("content") String content,
      @Param("createdAt") LocalDateTime createdAt);
}
