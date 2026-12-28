package com.novaops.backend.ops.ticket.controller;

import com.novaops.backend.common.api.ApiResponse;
import com.novaops.backend.common.security.RequestContext;
import com.novaops.backend.ops.ticket.service.SimilarTicketService;
import com.novaops.backend.ops.ticket.service.SimilarTicketService.Match;
import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class SimilarTicketController {

  private final SimilarTicketService service;

  public SimilarTicketController(SimilarTicketService service) {
    this.service = service;
  }

  @GetMapping("/api/tickets/{id}/similar")
  public ApiResponse<List<Match>> similar(@PathVariable("id") String id) {
    return ApiResponse.success(service.find(RequestContext.getRequired(), id));
  }
}
