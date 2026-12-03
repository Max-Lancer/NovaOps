package com.novaops.backend.ops.ticket.service;

import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.common.util.DateTimeUtils;
import com.novaops.backend.ops.ticket.dto.SendTicketMessageRequest;
import com.novaops.backend.ops.ticket.dto.TicketMessagePage;
import com.novaops.backend.ops.ticket.dto.TicketMessageResponse;
import com.novaops.backend.ops.ticket.dto.TicketMessageSummary;
import com.novaops.backend.ops.ticket.mapper.TicketMapper;
import com.novaops.backend.ops.ticket.mapper.TicketMessageMapper;
import com.novaops.backend.ops.ticket.model.TicketMessage;
import com.novaops.backend.ops.ticket.model.TicketRecord;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class TicketMessageService {
  private final TicketMapper tickets;
  private final TicketMessageMapper messages;
  private final ApplicationEventPublisher events;

  public TicketMessageService(TicketMapper tickets, TicketMessageMapper messages, ApplicationEventPublisher events) {
    this.tickets = tickets;
    this.messages = messages;
    this.events = events;
  }

  @Transactional
  public TicketMessagePage list(CurrentSession session, String ticketId, Long beforeId, Long afterId, int limit) {
    if (limit < 1 || limit > 100 || (beforeId != null && (beforeId < 1 || afterId != null))
        || (afterId != null && afterId < 0)) {
      throw new BusinessException(400, "消息分页参数不正确");
    }
    TicketRecord ticket = lockConversation(session, ticketId);
    var rows = messages.list(ticketId, beforeId, afterId, limit + 1);
    boolean hasMore = rows.size() > limit;
    var page = new ArrayList<>(rows.subList(0, Math.min(limit, rows.size())));
    if (afterId == null) {
      Collections.reverse(page);
    }
    return new TicketMessagePage(page.stream().map(TicketMessageService::toResponse).toList(),
        acceptsMessages(ticket), hasMore);
  }

  @Transactional
  public TicketMessageResponse send(CurrentSession session, String ticketId, SendTicketMessageRequest request) {
    TicketRecord ticket = lockConversation(session, ticketId);
    if (!acceptsMessages(ticket)) {
      throw new BusinessException(409, "已完成工单的沟通记录仅可查看");
    }
    String authorId = session.getUserId();
    String content = request.content().strip();
    String clientMessageId = request.clientMessageId();
    TicketMessage existing = messages.findClientMessage(ticketId, authorId, clientMessageId);
    if (existing != null) {
      if (!existing.content().equals(content)) {
        throw new BusinessException(409, "同一客户端消息 ID 对应不同内容");
      }
      return toResponse(existing);
    }
    messages.insert(ticketId, authorId, clientMessageId, content, LocalDateTime.now());
    events.publishEvent(TicketConversationChanged.forUsers(ticket.getCreatorId(), ticket.getAssigneeId()));
    return toResponse(messages.findClientMessage(ticketId, authorId, clientMessageId));
  }

  @Transactional
  public void markRead(CurrentSession session, String ticketId, long lastReadId) {
    lockConversation(session, ticketId);
    if (lastReadId < 0 || (lastReadId > 0 && !messages.contains(ticketId, lastReadId))) {
      throw new BusinessException(400, "指定的消息不在当前工单中");
    }
    messages.markRead(ticketId, session.getUserId(), lastReadId);
  }

  public List<TicketMessageSummary> summaries(CurrentSession session, List<String> ticketIds) {
    if (ticketIds.size() > 100) {
      throw new BusinessException(400, "一次最多查询 100 张工单");
    }
    return ticketIds.isEmpty() ? List.of() : messages.summaries(ticketIds, session.getUserId());
  }

  private TicketRecord lockConversation(CurrentSession session, String ticketId) {
    TicketRecord ticket = tickets.lockTicket(ticketId);
    String userId = session.getUserId();
    if (ticket == null || userId == null
        || (!userId.equals(ticket.getCreatorId()) && !userId.equals(ticket.getAssigneeId()))) {
      throw new BusinessException(404, "工单沟通不存在");
    }
    if (ticket.getAssigneeId() == null || (!acceptsMessages(ticket) && !"done".equals(ticket.getStatus()))) {
      throw new BusinessException(409, "工单开始处理后可使用沟通");
    }
    return ticket;
  }

  private static boolean acceptsMessages(TicketRecord ticket) {
    return "processing".equals(ticket.getStatus()) || "review".equals(ticket.getStatus());
  }

  private static TicketMessageResponse toResponse(TicketMessage message) {
    return new TicketMessageResponse(message.id(), message.authorId(), message.authorName(),
        message.content(), DateTimeUtils.toIsoString(message.createdAt()));
  }
}
