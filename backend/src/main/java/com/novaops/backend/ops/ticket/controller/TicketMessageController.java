package com.novaops.backend.ops.ticket.controller;

import com.novaops.backend.common.api.ApiResponse;
import com.novaops.backend.common.security.RequestContext;
import com.novaops.backend.ops.ticket.dto.ReadTicketMessagesRequest;
import com.novaops.backend.ops.ticket.dto.SendTicketMessageRequest;
import com.novaops.backend.ops.ticket.dto.TicketMessagePage;
import com.novaops.backend.ops.ticket.dto.TicketMessageResponse;
import com.novaops.backend.ops.ticket.dto.TicketMessageSummary;
import com.novaops.backend.ops.ticket.service.TicketMessageEvents;
import com.novaops.backend.ops.ticket.service.TicketMessageService;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api/tickets")
public class TicketMessageController {
  private final TicketMessageService messages;
  private final TicketMessageEvents events;

  public TicketMessageController(TicketMessageService messages, TicketMessageEvents events) {
    this.messages = messages;
    this.events = events;
  }

  @PostMapping("/message-events")
  public ResponseEntity<SseEmitter> stream() {
    return ResponseEntity.ok().contentType(MediaType.TEXT_EVENT_STREAM).cacheControl(CacheControl.noStore())
        .body(events.open(RequestContext.getRequired().getUserId()));
  }

  @GetMapping("/{ticketId}/messages")
  public ApiResponse<TicketMessagePage> list(
      @PathVariable("ticketId") String ticketId,
      @RequestParam(name = "beforeId", required = false) Long beforeId,
      @RequestParam(name = "afterId", required = false) Long afterId,
      @RequestParam(name = "limit", defaultValue = "30") int limit) {
    return ApiResponse.success(messages.list(RequestContext.getRequired(), ticketId, beforeId, afterId, limit));
  }

  @PostMapping("/{ticketId}/messages")
  public ApiResponse<TicketMessageResponse> send(
      @PathVariable("ticketId") String ticketId, @Valid @RequestBody SendTicketMessageRequest request) {
    return ApiResponse.success(messages.send(RequestContext.getRequired(), ticketId, request));
  }

  @PutMapping("/{ticketId}/messages/read")
  public ApiResponse<Void> markRead(
      @PathVariable("ticketId") String ticketId, @Valid @RequestBody ReadTicketMessagesRequest request) {
    messages.markRead(RequestContext.getRequired(), ticketId, request.lastReadId());
    return ApiResponse.success(null);
  }

  @GetMapping("/message-summaries")
  public ApiResponse<List<TicketMessageSummary>> summaries(@RequestParam("ticketIds") List<String> ticketIds) {
    return ApiResponse.success(messages.summaries(RequestContext.getRequired(), ticketIds));
  }
}
