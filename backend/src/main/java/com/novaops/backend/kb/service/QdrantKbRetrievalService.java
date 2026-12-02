package com.novaops.backend.kb.service;

import com.novaops.backend.kb.dto.CurrentKbChunk;
import com.novaops.backend.kb.dto.RetrievalChunk;
import com.novaops.backend.kb.dto.RetrievalResult;
import com.novaops.backend.kb.dto.RetrievalResult.Scope;
import com.novaops.backend.kb.mapper.KbMapper;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;

@Service
public class QdrantKbRetrievalService implements KbRetrievalService {
  private static final int MAX_OVERSAMPLE = 60;

  private final QdrantVectorGateway vectorStore;
  private final KbMapper mapper;

  public QdrantKbRetrievalService(QdrantVectorGateway vectorStore, KbMapper mapper) {
    this.vectorStore = vectorStore;
    this.mapper = mapper;
  }

  @Override
  public RetrievalResult retrieve(String query, int topK, double minScore) {
    return retrieve(query, topK, minScore, null);
  }

  @Override
  public RetrievalResult retrieve(String query, int topK, double minScore, String documentFilter) {
    String documentId = null;
    if (documentFilter != null && !documentFilter.isBlank()) {
      String title = documentFilter.strip();
      // MySQL may use a case- or accent-insensitive collation for the candidate lookup.
      var documents = mapper.findByCurrentTitle(title).stream()
          .filter(document -> title.equals(document.getTitle()))
          .limit(2)
          .toList();
      if (documents.isEmpty()) return new RetrievalResult(List.of(), Scope.NOT_FOUND);
      if (documents.size() != 1) return new RetrievalResult(List.of(), Scope.AMBIGUOUS);
      var document = documents.get(0);
      if (!"READY".equals(document.getStatus())) return new RetrievalResult(List.of(), Scope.NOT_READY);
      documentId = document.getId();
      if (documentId == null || documentId.isBlank()) {
        return new RetrievalResult(List.of(), Scope.NOT_FOUND);
      }
    }
    return new RetrievalResult(searchCurrentChunks(query, topK, minScore, documentId));
  }

  private List<RetrievalChunk> searchCurrentChunks(String query, int topK, double minScore, String documentId) {
    if (topK < 1) return List.of();
    // Recover from stale points within a bounded candidate budget without reducing configured Top K.
    int candidateLimit = (int) Math.max(topK, Math.min(MAX_OVERSAMPLE, 3L * topK));
    var candidates = vectorStore.search(query, candidateLimit, minScore, documentId).stream()
        .filter(Objects::nonNull)
        .filter(hit -> hit.chunkId() != null && !hit.chunkId().isBlank())
        .filter(hit -> documentId == null || documentId.equals(hit.documentId()))
        .toList();
    var chunkIds = candidates.stream().map(RetrievalChunk::chunkId).distinct().toList();
    if (chunkIds.isEmpty()) return List.of();
    var currentById = mapper.findCurrentChunks(chunkIds).stream()
        .collect(Collectors.toMap(CurrentKbChunk::chunkId, Function.identity()));
    var seen = new HashSet<String>();
    List<RetrievalChunk> result = new ArrayList<>();
    for (var candidate : candidates) {
      var current = currentById.get(candidate.chunkId());
      if (current == null || !current.documentId().equals(candidate.documentId()) || !seen.add(current.chunkId())) {
        continue;
      }
      result.add(new RetrievalChunk(current.chunkId(), current.documentId(), current.documentName(),
          current.content(), candidate.score()));
      if (result.size() == topK) break;
    }
    return List.copyOf(result);
  }
}
