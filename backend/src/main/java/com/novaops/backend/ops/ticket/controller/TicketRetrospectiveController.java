package com.novaops.backend.ops.ticket.controller;

import com.novaops.backend.common.api.ApiResponse;
import com.novaops.backend.common.security.RequestContext;
import com.novaops.backend.ops.ticket.dto.TicketRetrospectivePreview;
import com.novaops.backend.ops.ticket.service.TicketRetrospectiveService;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class TicketRetrospectiveController {

  private final TicketRetrospectiveService service;

  public TicketRetrospectiveController(TicketRetrospectiveService service) {
    this.service = service;
  }

  @PostMapping("/api/tickets/{id}/retrospective/preview")
  public ApiResponse<TicketRetrospectivePreview> preview(@PathVariable("id") String id) {
    return ApiResponse.success(service.preview(RequestContext.getRequired(), id));
  }
}
