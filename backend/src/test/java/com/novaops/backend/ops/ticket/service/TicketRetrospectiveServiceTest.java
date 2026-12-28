package com.novaops.backend.ops.ticket.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.exception.GlobalExceptionHandler;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.common.security.RequestContext;
import com.novaops.backend.ops.ticket.controller.TicketRetrospectiveController;
import com.novaops.backend.ops.ticket.mapper.TicketMapper;
import com.novaops.backend.ops.ticket.model.TicketRecord;
import com.novaops.backend.ops.ticket.model.TicketTimelineRecord;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.model.Generation;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class TicketRetrospectiveServiceTest {

  private static final String ID = "ticket-1";
  private static final CurrentSession USER = new CurrentSession("u1", "tester", "Tester");
  private static final String VALID = """
      {"summary":"已处理网络问题","followUp":"建议检查连通性","sourceIds":["tl-1"]}
      """;
  private static final LocalDateTime TIME = LocalDateTime.of(2026, 1, 1, 12, 0);
  private final TicketMapper tickets = mock(TicketMapper.class);
  private final AuthService auth = mock(AuthService.class);
  private final ChatModel model = mock(ChatModel.class);
  private final TicketRecord ticket = new TicketRecord();
  private TicketRetrospectiveService service;

  @BeforeEach
  void setUp() {
    service = new TicketRetrospectiveService(auth, tickets, ChatClient.builder(model), new ObjectMapper());
    clearInvocations(model); // ChatClient 构造时读取默认模型选项。
    ticket.setId(ID);
    ticket.setTitle("网络故障");
    ticket.setDescription("private-description");
    ticket.setAssigneeId(USER.getUserId());
    ticket.setUpdatedAt(TIME);
    ticket.setStatus("done");
    when(tickets.findTicket(ID)).thenReturn(ticket);
    when(tickets.listTimeline(ID)).thenReturn(List.of(event("tl-1", "close", "已更换网线")));
  }

  @ParameterizedTest
  @ValueSource(strings = {"approve", "close"})
  void previewUsesServerEvidenceAndNeverWrites(String action) throws Exception {
    when(tickets.listTimeline(ID)).thenReturn(List.of(event("tl-1", action, "已更换网线")));
    when(model.call(any(Prompt.class))).thenReturn(reply(VALID));
    var mvc = MockMvcBuilders.standaloneSetup(new TicketRetrospectiveController(service))
        .setControllerAdvice(new GlobalExceptionHandler()).build();
    RequestContext.set(USER);
    try {
      mvc.perform(post("/api/tickets/{id}/retrospective/preview", ID))
          .andExpect(status().isOk()).andExpect(jsonPath("$.code").value(0))
          .andExpect(jsonPath("$.data.ticketId").value(ID))
          .andExpect(jsonPath("$.data.summary").value("已处理网络问题"))
          .andExpect(jsonPath("$.data.resolution").value("已更换网线"))
          .andExpect(jsonPath("$.data.followUp").value("建议检查连通性"))
          .andExpect(jsonPath("$.data.sources[0].id").value("tl-1"))
          .andExpect(jsonPath("$.data.sources[0].action").value(action))
          .andExpect(jsonPath("$.data.sources[0].remark").value("已更换网线"))
          .andExpect(jsonPath("$.data.sources[0].createdAt").isString());
    } finally {
      RequestContext.clear();
    }
    var prompt = ArgumentCaptor.forClass(Prompt.class);
    verify(model).call(prompt.capture());
    assertThat(prompt.getValue().getUserMessage().getText())
        .contains("已更换网线", "网络故障").doesNotContain("private-description", "private-name");
    verify(tickets, times(2)).findTicket(ID);
    verify(tickets, times(2)).listTimeline(ID);
    verifyNoMoreInteractions(tickets);
  }

  @ParameterizedTest
  @ValueSource(strings = {"ticket:view", "agent:task"})
  void assigneeCannotBypassPermission(String permission) {
    doThrow(new BusinessException(403, "无权限")).when(auth).requirePermission(USER, permission);
    expectError(403);
    verifyNoInteractions(model, tickets);
  }

  @Test
  void rejectsUnknownAndUnfinishedTickets() {
    ticket.setStatus("review");
    expectError(409);
    when(tickets.findTicket(ID)).thenReturn(null);
    expectError(404);
    verifyNoInteractions(model);
  }

  @Test
  void rejectedOrForeignEvidenceDoesNotJustifyPreview() {
    var other = event("other", "advance", "另一工单");
    other.setTicketId("ticket-2");
    when(tickets.listTimeline(ID)).thenReturn(List.of(
        event("tl-1", "approve", " "), other, event("tl-2", "reject", "驳回"),
        event("tl-3", "advance", "已驳回的方案"), event("tl-4", "create", "新建")));
    expectError(409);
    verifyNoInteractions(model);
  }

  @Test
  void rejectsMissingOrAmbiguousCompletion() {
    when(tickets.listTimeline(ID)).thenReturn(List.of(event("tl-1", "advance", "提交复核")));
    expectError(409);
    when(tickets.listTimeline(ID)).thenReturn(List.of(
        event("tl-1", "approve", "通过"), event("tl-2", "close", "关闭")));
    expectError(409);
    verifyNoInteractions(model);
  }

  @Test
  void excludesAdvanceEvenIfRandomIdSortsItAheadOfSameSecondRejection() {
    when(tickets.listTimeline(ID)).thenReturn(List.of(
        event("tl-3", "approve", ""), event("tl-2", "advance", "旧处理方案"), event("tl-1", "reject", "驳回")));
    expectError(409);
    verifyNoInteractions(model);
  }

  @Test
  void oversizedSourceFailsBeforeModelCall() {
    when(tickets.listTimeline(ID)).thenReturn(List.of(event("tl-1", "close", "超".repeat(256))));
    expectError(409);
    verifyNoInteractions(model);
  }

  @Test
  void includesCurrentReviewWhenApprovalHasNoNote() {
    when(tickets.listTimeline(ID)).thenReturn(List.of(
        event("tl-2", "approve", null), event("tl-1", "advance", "已更换网线")));
    when(model.call(any(Prompt.class))).thenReturn(reply(VALID));
    assertThat(service.preview(USER, ID).resolution()).isEqualTo("已更换网线");
  }

  @Test
  void rechecksAuthorizationAfterGeneration() {
    when(model.call(any(Prompt.class))).thenReturn(reply(VALID));
    doNothing().doThrow(new BusinessException(403, "已撤权")).when(auth).requirePermission(USER, "agent:task");
    expectError(403);
    verify(auth, times(2)).requireEnabledUser(USER.getUserId());
    verify(auth, times(2)).requirePermission(USER, "ticket:view");
  }

  @Test
  void stateChangedDuringGenerationIsRejected() {
    when(model.call(any(Prompt.class))).thenAnswer(call -> {
      ticket.setStatus("processing");
      return reply(VALID);
    });
    expectError(409);
  }

  @Test
  void directCloseDoesNotIncludeOldReview() {
    var closed = event("tl-2", "close", "直接关闭");
    closed.setFromStatus("processing");
    when(tickets.listTimeline(ID)).thenReturn(List.of(closed, event("tl-1", "advance", "先前方案")));
    when(model.call(any(Prompt.class))).thenReturn(reply(VALID));
    expectError(502);
  }

  @Test
  void detectsChangedEvidenceWithinSameTimestamp() {
    when(model.call(any(Prompt.class))).thenAnswer(call -> {
      when(tickets.listTimeline(ID)).thenReturn(List.of(event("tl-1", "close", "变更后的记录")));
      return reply(VALID);
    });
    expectError(409);
  }

  @ParameterizedTest
  @ValueSource(strings = {"not json", "{}", VALID + "{}", """
      {"summary":"摘要","followUp":"建议","sourceIds":["tl-1","invented"]}
      """, """
      {"summary":"摘要","followUp":"建议","sourceIds":["tl-1","tl-1"]}
      """, """
      {"summary":"摘要","followUp":"建议","sourceIds":[]}
      """, """
      {"summary":" ","followUp":"建议","sourceIds":["tl-1"]}
      """, """
      {"summary":"摘要","followUp":"建议","sourceIds":["tl-1"],"resolution":"虚假步骤"}
      """})
  void rejectsInvalidModelOutput(String raw) {
    when(model.call(any(Prompt.class))).thenReturn(reply(raw));
    expectError(502);
  }

  @Test
  void upstreamFailureDoesNotExposeModelDetails() {
    when(model.call(any(Prompt.class))).thenThrow(new IllegalStateException("private-details"));
    expectError(502);
  }

  private void expectError(int code) {
    assertThatThrownBy(() -> service.preview(USER, ID)).isInstanceOfSatisfying(BusinessException.class, ex -> {
      assertThat(ex.getCode()).isEqualTo(code);
      assertThat(ex.getMessage()).doesNotContain("private-details");
    });
  }

  private static TicketTimelineRecord event(String id, String action, String remark) {
    var event = new TicketTimelineRecord();
    event.setId(id);
    event.setTicketId(ID);
    event.setAction(action);
    event.setOperatorName("private-name");
    event.setRemark(remark);
    event.setFromStatus("advance".equals(action) ? "processing" : "review");
    event.setToStatus(switch (action) {
      case "advance" -> "review";
      case "approve", "close" -> "done";
      default -> "processing";
    });
    event.setCreatedAt(TIME);
    return event;
  }

  private static ChatResponse reply(String raw) {
    return new ChatResponse(List.of(new Generation(new AssistantMessage(raw))));
  }
}
