package com.novaops.backend.ops.ticket.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.ticket.dto.SendTicketMessageRequest;
import com.novaops.backend.ops.ticket.mapper.TicketMapper;
import com.novaops.backend.ops.ticket.mapper.TicketMessageMapper;
import com.novaops.backend.ops.ticket.model.TicketMessage;
import com.novaops.backend.ops.ticket.model.TicketRecord;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.ApplicationEventPublisher;

class TicketMessageServiceTest {
  private static final String TICKET = "TK-1";
  private static final String CLIENT_ID = "bbbbbbbb-1111-4444-8888-aaaaaaaaaaaa";
  private static final CurrentSession CREATOR = new CurrentSession("creator", "member", "报修人");
  private static final CurrentSession ASSIGNEE = new CurrentSession("assignee", "staff", "处理人");
  private static final CurrentSession STRANGER = new CurrentSession("other", "admin", "管理员");
  private final TicketMapper tickets = mock(TicketMapper.class);
  private final TicketMessageMapper messages = mock(TicketMessageMapper.class);
  private final TicketMessageService service = new TicketMessageService(tickets, messages, mock(ApplicationEventPublisher.class));

  @Test
  void listChecksParticipantBeforeReadingMessages() {
    stubTicket("processing");
    assertThatThrownBy(() -> service.list(STRANGER, TICKET, null, null, 30))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(404));
    assertThatThrownBy(() -> service.send(STRANGER, TICKET, new SendTicketMessageRequest(CLIENT_ID, "补充错误码")))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(404));
    verifyNoInteractions(messages);
  }

  @ParameterizedTest
  @ValueSource(strings = {"pending", "claiming"})
  void pendingOrClaimingTicketRemainsUnavailableEvenWithAnAssignee(String status) {
    stubTicket(status);
    assertThatThrownBy(() -> service.list(CREATOR, TICKET, null, null, 30))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(409));
    verifyNoInteractions(messages);
  }

  @Test
  void closedTicketHistoryIsReadOnly() {
    stubTicket("done");
    when(messages.list(TICKET, null, null, 3)).thenReturn(List.of(message(3), message(2), message(1)));

    var page = service.list(ASSIGNEE, TICKET, null, null, 2);
    assertThat(page.messages()).extracting(item -> item.id()).containsExactly(2L, 3L);
    assertThat(page.canSend()).isFalse();
    assertThat(page.hasMore()).isTrue();
    assertThatThrownBy(() -> service.send(CREATOR, TICKET, new SendTicketMessageRequest(CLIENT_ID, "新消息")))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(409));
  }

  @Test
  void cursorCatchUpReturnsTheOldestMissingPageFirst() {
    stubTicket("review");
    when(messages.list(TICKET, null, 1L, 3)).thenReturn(List.of(message(2), message(3), message(4)));

    var page = service.list(CREATOR, TICKET, null, 1L, 2);
    assertThat(page.messages()).extracting(item -> item.id()).containsExactly(2L, 3L);
    assertThat(page.canSend()).isTrue();
    assertThat(page.hasMore()).isTrue();
  }

  @Test
  void rejectsAmbiguousPaginationBeforeTouchingDatabase() {
    assertThatThrownBy(() -> service.list(CREATOR, TICKET, 3L, 1L, 30))
        .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(400));
    verifyNoInteractions(tickets, messages);
  }

  private void stubTicket(String status) {
    TicketRecord ticket = new TicketRecord();
    ticket.setCreatorId(CREATOR.getUserId());
    ticket.setAssigneeId(ASSIGNEE.getUserId());
    ticket.setStatus(status);
    when(tickets.lockTicket(TICKET)).thenReturn(ticket);
  }

  private TicketMessage message(long id) {
    return new TicketMessage(id, ASSIGNEE.getUserId(), "处理人", "请提供错误码", LocalDateTime.now());
  }
}
