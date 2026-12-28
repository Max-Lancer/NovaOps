package com.novaops.backend.ops.ticket.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.common.util.DateTimeUtils;
import com.novaops.backend.kb.service.KbDocumentService;
import com.novaops.backend.kb.service.KbReviewedDocumentPublisher;
import com.novaops.backend.ops.ticket.dto.TicketRetrospectiveDraft;
import com.novaops.backend.ops.ticket.dto.TicketRetrospectiveDraft.SaveRequest;
import com.novaops.backend.ops.ticket.dto.TicketRetrospectivePreview.Source;
import com.novaops.backend.ops.ticket.mapper.TicketMapper;
import com.novaops.backend.ops.ticket.mapper.TicketRetrospectiveMapper;
import com.novaops.backend.ops.ticket.mapper.TicketRetrospectiveMapper.Row;
import com.novaops.backend.ops.ticket.model.TicketRecord;
import java.util.List;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class TicketRetrospectiveDraftService {

  private final TicketRetrospectiveService review;
  private final TicketRetrospectiveMapper drafts;
  private final TicketMapper tickets;
  private final AuthService auth;
  private final KbReviewedDocumentPublisher publisher;
  private final KbDocumentService documents;
  private final ObjectMapper json;
  private final TransactionTemplate transaction;

  public TicketRetrospectiveDraftService(TicketRetrospectiveService review, TicketRetrospectiveMapper drafts,
      TicketMapper tickets, AuthService auth, KbReviewedDocumentPublisher publisher, KbDocumentService documents,
      ObjectMapper json, PlatformTransactionManager manager) {
    this.review = review;
    this.drafts = drafts;
    this.tickets = tickets;
    this.auth = auth;
    this.publisher = publisher;
    this.documents = documents;
    this.json = json;
    transaction = new TransactionTemplate(manager);
    transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
  }

  public TicketRetrospectiveDraft load(CurrentSession session, String id) {
    TicketRecord ticket = review.requireCompletedTicket(session, id);
    Row row = drafts.find(ticket.getId());
    return row == null ? null : response(session, row);
  }

  public TicketRetrospectiveDraft save(CurrentSession session, String id, SaveRequest request) {
    auth.requirePermission(session, "ticket:view");
    return transaction.execute(status -> {
      TicketRecord ticket = lockCompleted(session, id);
      Row current = drafts.find(ticket.getId());
      if (current == null ? request.version() != 0
          : current.documentId() != null || request.version() != current.version()) {
        throw conflict();
      }
      Evidence evidence = evidence(ticket, request.sourceIds());
      Row row = new Row(ticket.getId(), request.version(), request.summary().strip(), request.resolution().strip(),
          request.followUp().strip(), encode(evidence), null, null);
      int changed = current == null ? drafts.insert(row, session.getUserId()) : drafts.edit(row, session.getUserId());
      if (changed != 1) {
        throw conflict();
      }
      return response(session, drafts.find(ticket.getId()));
    });
  }

  public TicketRetrospectiveDraft publish(CurrentSession session, String id, int version) {
    auth.requirePermission(session, "ticket:view");
    String created = transaction.execute(status -> {
      TicketRecord ticket = lockCompleted(session, id);
      auth.requirePermission(session, "ticket:approve");
      auth.requirePermission(session, "kb:view");
      auth.requirePermission(session, "kb:edit");
      Row row = drafts.find(ticket.getId());
      if (row == null) {
        throw conflict();
      }
      if (row.documentId() != null && (version == row.version() - 1 || version == row.version())) {
        return null;
      }
      if (row.documentId() != null || row.version() != version) {
        throw conflict();
      }
      Evidence saved = decode(row);
      if (!saved.equals(evidence(ticket, saved.sources().stream().map(Source::id).toList()))) {
        throw new BusinessException(409, "复盘依据已变化，请重新生成并保存草稿");
      }
      String content = "## 问题概述\n\n" + row.summary() + "\n\n## 处理结果\n\n" + row.resolution()
          + "\n\n## 后续建议\n\n" + row.followUp();
      String documentId = publisher.register(session, content);
      if (drafts.publish(ticket.getId(), version, documentId, session.getUserId()) != 1) {
        throw conflict();
      }
      return documentId;
    });
    if (created != null) {
      try {
        documents.retry(session, created);
      } catch (BusinessException ex) {
        // 只允许重试现有文档。调度拒绝、并发领取或删除时返回已提交的实际状态。
        if (ex.getCode() != 503 && ex.getCode() != 409 && ex.getCode() != 404 && ex.getCode() != 410) {
          throw ex;
        }
      }
    }
    return load(session, id);
  }

  private TicketRecord lockCompleted(CurrentSession session, String id) {
    // 先锁父行，串行化尚无草稿的首次保存。获得锁后重查权限及终态。
    if (tickets.lockTicket(id) == null) {
      throw new BusinessException(404, "工单不存在");
    }
    return review.requireCompletedTicket(session, id);
  }

  private TicketRetrospectiveDraft response(CurrentSession session, Row row) {
    String documentId = null;
    String documentStatus = null;
    if (row.documentId() != null && auth.hasPermission(session, "kb:view")) {
      documentId = row.documentId();
      try {
        documentStatus = documents.detail(session, documentId).getStatus();
      } catch (BusinessException ex) {
        if (ex.getCode() != 404) {
          throw ex;
        }
        documentStatus = "DELETED";
      }
    }
    return new TicketRetrospectiveDraft(row.ticketId(), row.version(), row.documentId() == null ? "DRAFT" : "PUBLISHED",
        row.summary(), row.resolution(), row.followUp(), decode(row).sources(), documentId, documentStatus,
        DateTimeUtils.toIsoString(row.updatedAt()));
  }

  private Evidence evidence(TicketRecord ticket, List<String> ids) {
    List<Source> sources = review.sources(ticket).stream().filter(s -> ids.contains(s.id())).toList();
    if (sources.isEmpty() || ids.size() != sources.size()) {
      throw new BusinessException(409, "引用记录无效，请重新生成复盘");
    }
    return new Evidence(ticket.getTitle(), sources);
  }

  private String encode(Evidence evidence) {
    try {
      return json.writeValueAsString(evidence);
    } catch (JsonProcessingException ex) {
      throw new BusinessException(500, "复盘依据保存失败");
    }
  }

  private Evidence decode(Row row) {
    try {
      return json.readValue(row.sourceJson(), Evidence.class);
    } catch (JsonProcessingException ex) {
      throw new BusinessException(409, "复盘依据损坏，请重新保存");
    }
  }

  private static BusinessException conflict() {
    return new BusinessException(409, "草稿版本或发布状态已变化，请刷新后核对");
  }

  private record Evidence(String title, List<Source> sources) {}
}
