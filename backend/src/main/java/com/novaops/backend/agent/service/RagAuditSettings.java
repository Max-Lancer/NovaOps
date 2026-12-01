package com.novaops.backend.agent.service;

import com.novaops.backend.kb.config.KbProperties;
import java.net.URI;
import org.springframework.ai.model.openai.autoconfigure.OpenAiChatProperties;
import org.springframework.ai.model.openai.autoconfigure.OpenAiConnectionProperties;
import org.springframework.ai.model.openai.autoconfigure.OpenAiEmbeddingProperties;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

@Component
public class RagAuditSettings {
  private final Snapshot snapshot;

  public RagAuditSettings(
      RagPipeline pipeline,
      OpenAiChatProperties chatProperties,
      OpenAiEmbeddingProperties embeddingProperties,
      OpenAiConnectionProperties connectionProperties,
      KbProperties kb,
      @Value("${spring.ai.retry.max-attempts:2}") int modelMaxAttempts,
      @Value("${app.agent.sse-timeout-ms:120000}") long sseTimeoutMs) {
    var chat = chatProperties.getOptions();
    var embedding = embeddingProperties.getOptions();
    var chatSettings = new ChatSettings(
        chat.getModel(), providerOrigin(chatProperties.getBaseUrl(), connectionProperties.getBaseUrl()),
        chat.getTemperature(), chat.getTopP(), chat.getSeed(), chat.getMaxTokens(),
        chat.getMaxCompletionTokens(), chat.getFrequencyPenalty(), chat.getPresencePenalty());
    var embeddingSettings = new EmbeddingSettings(
        embedding.getModel(), providerOrigin(embeddingProperties.getBaseUrl(), connectionProperties.getBaseUrl()),
        embedding.getDimensions(), embedding.getEncodingFormat());
    this.snapshot = new Snapshot(
        1, pipeline.retrievalSettings(), chatSettings, embeddingSettings,
        kb.getQdrantCollection(), kb.getChunkTokens(), modelMaxAttempts, sseTimeoutMs);
  }

  public Snapshot snapshot() {
    return snapshot;
  }

  private static String providerOrigin(String override, String baseUrl) {
    String url = StringUtils.hasText(override) ? override : baseUrl;
    if (!StringUtils.hasText(url)) {
      return null;
    }
    try {
      URI uri = URI.create(url);
      if (uri.getHost() == null || uri.getScheme() == null) {
        return null;
      }
      return uri.getScheme() + "://" + uri.getHost() + (uri.getPort() < 0 ? "" : ":" + uri.getPort());
    } catch (IllegalArgumentException ex) {
      return null;
    }
  }

  public record Snapshot(
      int version, RagPipeline.RetrievalSettings retrieval, ChatSettings chat, EmbeddingSettings embedding,
      String qdrantCollection, int chunkTokens, int modelMaxAttempts, long sseTimeoutMs) {}

  public record ChatSettings(
      String model, String providerOrigin, Double temperature, Double topP, Integer seed, Integer maxTokens,
      Integer maxCompletionTokens, Double frequencyPenalty, Double presencePenalty) {}

  public record EmbeddingSettings(String model, String providerOrigin, Integer dimensions, String encodingFormat) {}
}
