package com.novaops.backend.kb.dto;

import java.util.List;

public record RetrievalResult(List<RetrievalChunk> chunks, Scope scope) {
  public enum Scope { AVAILABLE, NOT_FOUND, AMBIGUOUS, NOT_READY }

  public RetrievalResult(List<RetrievalChunk> chunks) {
    this(chunks, Scope.AVAILABLE);
  }

  public boolean isEmpty() {
    return chunks == null || chunks.isEmpty();
  }
}
