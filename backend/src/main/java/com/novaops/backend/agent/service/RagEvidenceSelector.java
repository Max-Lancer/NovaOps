package com.novaops.backend.agent.service;

import com.novaops.backend.agent.model.ChunkRelevance;
import com.novaops.backend.kb.dto.RetrievalChunk;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class RagEvidenceSelector {
  private final AgentModelGateway modelGateway;
  private final double relevanceThreshold;

  public RagEvidenceSelector(
      AgentModelGateway modelGateway,
      @Value("${app.agent.retrieval-validation-min-score:0.5}") double relevanceThreshold) {
    this.modelGateway = modelGateway;
    this.relevanceThreshold = Math.max(0, Math.min(1, relevanceThreshold));
  }

  double relevanceThreshold() {
    return relevanceThreshold;
  }

  public List<RetrievalChunk> select(String query, List<RetrievalChunk> retrieved) {
    List<ChunkRelevance> decisions = modelGateway.validateRetrieval(query, retrieved);
    Map<String, ChunkRelevance> allowedDecisions = new HashMap<>();
    Map<String, RetrievalChunk> retrievedById = new LinkedHashMap<>();
    for (RetrievalChunk chunk : retrieved) {
      if (chunk != null && chunk.chunkId() != null && !chunk.chunkId().isBlank()) {
        retrievedById.putIfAbsent(chunk.chunkId(), chunk);
      }
    }
    if (decisions != null) {
      for (ChunkRelevance decision : decisions) {
        if (decision != null && retrievedById.containsKey(decision.chunkId())) {
          allowedDecisions.merge(decision.chunkId(), decision,
              (left, right) -> left.score() >= right.score() ? left : right);
        }
      }
    }
    return retrievedById.values().stream()
        .filter(chunk -> {
          ChunkRelevance decision = allowedDecisions.get(chunk.chunkId());
          return decision != null && decision.relevant() && decision.score() >= relevanceThreshold;
        })
        .sorted(Comparator.comparingDouble(
            (RetrievalChunk chunk) -> allowedDecisions.get(chunk.chunkId()).score()).reversed())
        .toList();
  }
}
