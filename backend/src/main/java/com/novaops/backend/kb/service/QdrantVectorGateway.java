package com.novaops.backend.kb.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.cfg.JsonNodeFeature;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.novaops.backend.kb.config.KbProperties;
import com.novaops.backend.kb.dto.RetrievalChunk;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClient;

@Service
public class QdrantVectorGateway {

  public record VectorPoint(String id, String content, Map<String, Object> payload) {
  }

  public record CorpusFingerprint(
      int version, String collection, int pointCount, String sha256, String searchConfigSha256,
      int selectedPointCount, String selectedChunkBindingSha256) {
  }

  private static final int SCROLL_PAGE_SIZE = 128;

  // embedding 与写入都分批：大文档会切出数千 chunk，
  // 一次性提交必然触发远端接口限制或超时，失败后还得整体重试
  private static final int EMBED_BATCH_SIZE = 16;
  private static final int UPSERT_BATCH_SIZE = 64;

  private final KbProperties properties;
  private final EmbeddingModel embeddingModel;
  private final RestClient client;
  private final ObjectMapper objectMapper;
  private final AtomicBoolean collectionReady = new AtomicBoolean();

  public QdrantVectorGateway(KbProperties properties, EmbeddingModel embeddingModel, RestClient.Builder builder, ObjectMapper objectMapper) {
    this.properties = properties;
    this.embeddingModel = embeddingModel;
    this.objectMapper = objectMapper;
    // Qdrant 是外部依赖：不设超时的话，服务一旦挂起会无限期阻塞摄取与检索线程
    var requestFactory = new org.springframework.http.client.SimpleClientHttpRequestFactory();
    requestFactory.setConnectTimeout(3000);
    requestFactory.setReadTimeout(10000);
    RestClient.Builder configured = builder
        .baseUrl(properties.getQdrantBaseUrl())
        .requestFactory(requestFactory);
    if (StringUtils.hasText(properties.getQdrantApiKey())) {
      configured.defaultHeader("api-key", properties.getQdrantApiKey());
    }
    this.client = configured.build();
  }

  public void add(List<VectorPoint> points) {
    if (points.isEmpty()) {
      return;
    }
    List<float[]> vectors = new ArrayList<>(points.size());
    for (int start = 0; start < points.size(); start += EMBED_BATCH_SIZE) {
      List<String> batchTexts = points.subList(start, Math.min(points.size(), start + EMBED_BATCH_SIZE))
          .stream().map(VectorPoint::content).toList();
      vectors.addAll(embeddingModel.embed(batchTexts));
    }
    ensureCollection(vectors.get(0).length);

    for (int start = 0; start < points.size(); start += UPSERT_BATCH_SIZE) {
      List<Map<String, Object>> bodyPoints = new ArrayList<>();
      int end = Math.min(points.size(), start + UPSERT_BATCH_SIZE);
      for (int i = start; i < end; i++) {
        VectorPoint point = points.get(i);
        Map<String, Object> payload = new HashMap<>(point.payload());
        payload.put("content", point.content());
        bodyPoints.add(Map.of("id", point.id(), "vector", vectors.get(i), "payload", payload));
      }
      client.put()
          .uri("/collections/{collection}/points?wait=true", properties.getQdrantCollection())
          .contentType(MediaType.APPLICATION_JSON)
          .body(Map.of("points", bodyPoints))
          .retrieve()
          .toBodilessEntity();
    }
  }

  public void delete(List<String> ids) {
    if (ids.isEmpty()) {
      return;
    }
    client.post()
        .uri("/collections/{collection}/points/delete?wait=true", properties.getQdrantCollection())
        .contentType(MediaType.APPLICATION_JSON)
        .body(Map.of("points", ids))
        .retrieve()
        .toBodilessEntity();
  }

  public boolean healthy() {
    try {
      client.get().uri("/readyz").retrieve().toBodilessEntity();
      return true;
    } catch (Exception ignored) {
      return false;
    }
  }

  public List<RetrievalChunk> search(String query, int topK, double minScore) {
    return search(query, topK, minScore, "");
  }

  public List<RetrievalChunk> search(String query, int topK, double minScore, String documentFilter) {
    float[] vector = embeddingModel.embed(query);
    ensureCollection(vector.length);
    Map<String, Object> request = new HashMap<>();
    request.put("vector", vector);
    request.put("limit", topK);
    request.put("score_threshold", minScore);
    request.put("with_payload", true);
    if (StringUtils.hasText(documentFilter)) {
      request.put("filter", Map.of("must", List.of(
          Map.of("key", "documentName", "match", Map.of("value", documentFilter)))));
    }
    JsonNode root = client.post()
        .uri("/collections/{collection}/points/search", properties.getQdrantCollection())
        .contentType(MediaType.APPLICATION_JSON)
        .body(request)
        .retrieve()
        .body(JsonNode.class);
    List<RetrievalChunk> result = new ArrayList<>();
    if (root == null) {
      return result;
    }
    for (JsonNode hit : root.path("result")) {
      JsonNode payload = hit.path("payload");
      result.add(new RetrievalChunk(payload.path("chunkId").asText(), payload.path("documentId").asText(), payload.path("documentName").asText(), payload.path("content").asText(), hit.path("score").asDouble()));
    }
    return result;
  }

  public CorpusFingerprint corpusFingerprint(String selectedDocumentId) {
    String collection = properties.getQdrantCollection();
    String searchConfigSha256 = searchConfigFingerprint(collection);
    Map<String, List<String>> documents = new HashMap<>();
    List<String> selectedBindings = new ArrayList<>();
    Set<JsonNode> offsets = new HashSet<>();
    JsonNode offset = null;
    int pointCount = 0;
    do {
      Map<String, Object> request = new HashMap<>();
      request.put("limit", SCROLL_PAGE_SIZE);
      request.put("with_payload", List.of("documentId", "documentName", "content", "chunkId"));
      request.put("with_vector", true);
      if (offset != null) {
        request.put("offset", offset);
      }
      JsonNode root = client.post()
          .uri("/collections/{collection}/points/scroll", collection)
          .contentType(MediaType.APPLICATION_JSON)
          .body(request)
          .retrieve()
          .body(JsonNode.class);
      JsonNode page = root == null ? null : root.path("result");
      if (page == null || !page.path("points").isArray()) {
        throw new IllegalStateException("Qdrant 未返回有效的语料分页");
      }

      for (JsonNode point : page.path("points")) {
        JsonNode payload = point.path("payload");
        JsonNode documentId = payload.path("documentId");
        JsonNode title = payload.path("documentName");
        JsonNode content = payload.path("content");
        JsonNode vector = point.path("vector");
        if (!documentId.isTextual() || documentId.textValue().isBlank()
            || !title.isTextual() || !content.isTextual() || !vector.isArray() || vector.isEmpty()) {
          throw new IllegalStateException("Qdrant 分块缺少文档、正文或向量信息");
        }
        String pointHash = sha256(objectMapper.createArrayNode().add(title).add(content).add(vector).toString());
        documents.computeIfAbsent(documentId.textValue(), ignored -> new ArrayList<>()).add(pointHash);
        if (selectedDocumentId.equals(documentId.textValue())) {
          JsonNode chunkId = payload.path("chunkId");
          if (!chunkId.isTextual() || chunkId.textValue().isBlank()) {
            throw new IllegalStateException("Qdrant 源文档分块缺少 chunkId");
          }
          selectedBindings.add(sha256(chunkId.textValue() + '\0' + content.textValue()));
        }
        pointCount++;
      }
      offset = page.get("next_page_offset");
      if (offset != null && offset.isNull()) {
        offset = null;
      }
      if (offset != null && (!(offset.isTextual() || offset.isIntegralNumber()) || !offsets.add(offset))) {
        throw new IllegalStateException("Qdrant 语料分页游标无效或重复");
      }
    } while (offset != null);

    // 保留文档分组和重复分块的数量，忽略采样间重新生成的点 ID 与文档 ID。
    List<String> documentHashes = documents.values().stream()
        .map(hashes -> sha256(String.join("", hashes.stream().sorted().toList())))
        .sorted()
        .toList();
    return new CorpusFingerprint(3, collection, pointCount, sha256(String.join("", documentHashes)),
        searchConfigSha256, selectedBindings.size(), sha256(String.join("", selectedBindings.stream().sorted().toList())));
  }

  private String searchConfigFingerprint(String collection) {
    JsonNode root = client.get()
        .uri("/collections/{collection}", collection)
        .retrieve()
        .body(JsonNode.class);
    JsonNode details = root == null ? objectMapper.missingNode() : root.path("result");
    JsonNode config = details.path("config");
    JsonNode vectors = config.path("params").path("vectors");
    if (!vectors.path("distance").isTextual() || !vectors.path("size").isIntegralNumber()
        || !(details.path("payload_schema") instanceof ObjectNode schema)) {
      throw new IllegalStateException("Qdrant 未返回可核验的集合检索配置");
    }
    ObjectNode settings = objectMapper.createObjectNode();
    settings.set("config", config);
    ObjectNode indexes = schema.deepCopy();
    // points 是索引的动态统计值，索引类型与参数才属于配置。
    indexes.forEach(index -> {
      if (index instanceof ObjectNode indexSettings) {
        indexSettings.remove("points");
      }
    });
    settings.set("payload_schema", indexes);
    try {
      return sha256(objectMapper.writer().with(JsonNodeFeature.WRITE_PROPERTIES_SORTED).writeValueAsString(settings));
    } catch (JsonProcessingException ex) {
      throw new IllegalStateException("无法生成 Qdrant 集合检索配置指纹", ex);
    }
  }

  private static String sha256(String value) {
    return HexFormat.of().formatHex(KbFileStorage.sha256().digest(value.getBytes(StandardCharsets.UTF_8)));
  }

  private void ensureCollection(int dimensions) {
    if (collectionReady.get()) {
      return;
    }
    try {
      client.get().uri("/collections/{collection}", properties.getQdrantCollection()).retrieve().toBodilessEntity();
    } catch (Exception missing) {
      client.put()
          .uri("/collections/{collection}", properties.getQdrantCollection())
          .contentType(MediaType.APPLICATION_JSON)
          .body(Map.of("vectors", Map.of("size", dimensions, "distance", "Cosine")))
          .retrieve()
          .toBodilessEntity();
    }
    collectionReady.set(true);
  }
}
