package com.novaops.backend.kb.service;

import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.common.util.IdGenerator;
import com.novaops.backend.kb.mapper.KbMapper;
import com.novaops.backend.kb.model.KbDocumentRecord;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** 审核事务内只建档。提交成功后通过知识库的重试入口领取解析任务。 */
@Service
public class KbReviewedDocumentPublisher {

  private final KbFileStorage storage;
  private final KbMapper mapper;
  private final AuthService auth;

  public KbReviewedDocumentPublisher(KbFileStorage storage, KbMapper mapper, AuthService auth) {
    this.storage = storage;
    this.mapper = mapper;
    this.auth = auth;
  }

  @Transactional(propagation = Propagation.MANDATORY)
  public String register(CurrentSession session, String content) {
    auth.requirePermission(session, "kb:edit");
    String id = IdGenerator.randomId("doc");
    byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
    var stored = saveMarkdown(id, bytes);
    TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
      @Override
      public void afterCompletion(int status) {
        if (status == STATUS_ROLLED_BACK) {
          storage.delete(stored.path());
        }
      }
    });

    var document = new KbDocumentRecord();
    document.setId(id);
    document.setTitle("工单复盘 · " + id.substring(4));
    document.setFileName("复盘.md");
    document.setFileType(stored.extension());
    document.setFileSize((long) bytes.length);
    document.setStoragePath(stored.path().toString());
    document.setContentHash(stored.contentHash());
    // 即使进程在提交后、首次调度前中断，管理员仍可恢复原文档，无需重新审核或建档。
    document.setStatus("FAILED");
    document.setCreatedBy(session.getUserId());
    mapper.insertDocument(document);
    return id;
  }

  private KbFileStorage.StoredFile saveMarkdown(String id, byte[] bytes) {
    Path temporary = storage.temporaryPath(id);
    String hash;
    try (var output = Files.newOutputStream(temporary)) {
      hash = KbFileStorage.digest(new ByteArrayInputStream(bytes), output);
    } catch (IOException ex) {
      storage.delete(temporary);
      throw new BusinessException(500, "复盘文件保存失败");
    }
    return storage.commitTemporary(id, "md", temporary, hash);
  }
}
