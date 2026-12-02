package com.novaops.backend.ops.ticket.controller;

import com.novaops.backend.common.api.ApiResponse;
import com.novaops.backend.common.security.RequestContext;
import com.novaops.backend.ops.ticket.dto.SendTicketMessageRequest;
import com.novaops.backend.ops.ticket.dto.TicketMessagePage;
import com.novaops.backend.ops.ticket.dto.TicketMessageResponse;
import com.novaops.backend.ops.ticket.service.TicketMessageService;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/tickets/{ticketId}/messages")
public class TicketMessageController {
  private final TicketMessageService messages;

  public TicketMessageController(TicketMessageService messages) {
    this.messages = messages;
  }

  @GetMapping
  public ApiResponse<TicketMessagePage> list(
      @PathVariable("ticketId") String ticketId,
      @RequestParam(name = "beforeId", required = false) Long beforeId,
      @RequestParam(name = "afterId", required = false) Long afterId,
      @RequestParam(name = "limit", defaultValue = "30") int limit) {
    return ApiResponse.success(messages.list(RequestContext.getRequired(), ticketId, beforeId, afterId, limit));
  }

  @PostMapping
  public ApiResponse<TicketMessageResponse> send(
      @PathVariable("ticketId") String ticketId, @Valid @RequestBody SendTicketMessageRequest request) {
    return ApiResponse.success(messages.send(RequestContext.getRequired(), ticketId, request));
  }
}
