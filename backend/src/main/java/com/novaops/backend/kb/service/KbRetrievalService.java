package com.novaops.backend.kb.service;

import com.novaops.backend.kb.dto.RetrievalResult;
import java.util.List;

public interface KbRetrievalService {
  RetrievalResult retrieve(String query, int topK, double minScore);

  default RetrievalResult retrieve(String query, int topK, double minScore, String documentFilter) {
    if (documentFilter != null && !documentFilter.isBlank()) {
      return new RetrievalResult(List.of(), RetrievalResult.Scope.NOT_FOUND);
    }
    return retrieve(query, topK, minScore);
  }
}
