package com.novaops.backend.ops.ticket.controller;

import com.novaops.backend.common.api.ApiResponse;
import com.novaops.backend.common.security.RequestContext;
import com.novaops.backend.ops.ticket.dto.TicketRetrospectiveDraft;
import com.novaops.backend.ops.ticket.dto.TicketRetrospectiveDraft.PublishRequest;
import com.novaops.backend.ops.ticket.dto.TicketRetrospectiveDraft.SaveRequest;
import com.novaops.backend.ops.ticket.service.TicketRetrospectiveDraftService;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/tickets/{id}/retrospective")
public class TicketRetrospectiveDraftController {

  private final TicketRetrospectiveDraftService service;

  public TicketRetrospectiveDraftController(TicketRetrospectiveDraftService service) {
    this.service = service;
  }

  @GetMapping("/draft")
  public ApiResponse<TicketRetrospectiveDraft> load(@PathVariable("id") String id) {
    return ApiResponse.success(service.load(RequestContext.getRequired(), id));
  }

  @PutMapping("/draft")
  public ApiResponse<TicketRetrospectiveDraft> save(
      @PathVariable("id") String id, @Valid @RequestBody SaveRequest request) {
    return ApiResponse.success(service.save(RequestContext.getRequired(), id, request));
  }

  @PostMapping("/publish")
  public ApiResponse<TicketRetrospectiveDraft> publish(
      @PathVariable("id") String id, @Valid @RequestBody PublishRequest request) {
    return ApiResponse.success(service.publish(RequestContext.getRequired(), id, request.version()));
  }
}
