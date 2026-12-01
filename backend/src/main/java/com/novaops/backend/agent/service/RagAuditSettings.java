package com.novaops.backend.agent.service;

import com.novaops.backend.kb.config.KbProperties;
import java.net.URI;
import java.util.Locale;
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
    var chatProvider = provider(chatProperties.getBaseUrl(), connectionProperties.getBaseUrl(),
        chatProperties.getCompletionsPath());
    var embeddingProvider = provider(embeddingProperties.getBaseUrl(), connectionProperties.getBaseUrl(),
        embeddingProperties.getEmbeddingsPath());
    var chatSettings = new ChatSettings(
        chat.getModel(), chatProvider.origin(), chatProvider.endpointSha256(),
        chat.getTemperature(), chat.getTopP(), chat.getSeed(), chat.getMaxTokens(),
        chat.getMaxCompletionTokens(), chat.getFrequencyPenalty(), chat.getPresencePenalty());
    var embeddingSettings = new EmbeddingSettings(
        embedding.getModel(), embeddingProvider.origin(), embeddingProvider.endpointSha256(),
        embedding.getDimensions(), embedding.getEncodingFormat());
    this.snapshot = new Snapshot(
        2, RagBuildIdentity.current(), pipeline.retrievalSettings(), chatSettings, embeddingSettings,
        kb.getQdrantCollection(), kb.getChunkTokens(), modelMaxAttempts, sseTimeoutMs);
  }

  public Snapshot snapshot() {
    return snapshot;
  }

  private static Provider provider(String override, String baseUrl, String apiPath) {
    String url = StringUtils.hasText(override) ? override : baseUrl;
    if (!StringUtils.hasText(url) || !StringUtils.hasText(apiPath)) {
      return new Provider(null, null);
    }
    try {
      URI uri = URI.create(url);
      if (uri.getHost() == null || uri.getScheme() == null) {
        return new Provider(null, null);
      }
      String origin = uri.getScheme().toLowerCase(Locale.ROOT) + "://" + uri.getHost().toLowerCase(Locale.ROOT)
          + (uri.getPort() < 0 ? "" : ":" + uri.getPort());
      String query = uri.getRawQuery() == null ? "" : "?" + uri.getRawQuery();
      String endpoint = origin + uri.getRawPath() + query + "\n" + apiPath;
      return new Provider(origin, RagBuildIdentity.textFingerprint(endpoint));
    } catch (IllegalArgumentException ex) {
      return new Provider(null, null);
    }
  }

  private record Provider(String origin, String endpointSha256) {}

  public record Snapshot(
      int version, String backendBuildSha256, RagPipeline.RetrievalSettings retrieval,
      ChatSettings chat, EmbeddingSettings embedding,
      String qdrantCollection, int chunkTokens, int modelMaxAttempts, long sseTimeoutMs) {}

  public record ChatSettings(
      String model, String providerOrigin, String providerEndpointSha256,
      Double temperature, Double topP, Integer seed, Integer maxTokens,
      Integer maxCompletionTokens, Double frequencyPenalty, Double presencePenalty) {}

  public record EmbeddingSettings(
      String model, String providerOrigin, String providerEndpointSha256, Integer dimensions, String encodingFormat) {}
}
