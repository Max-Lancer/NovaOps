package com.novaops.backend.kb.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.RETURNS_SELF;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.novaops.backend.kb.config.KbProperties;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.client.RestClient;

class QdrantCorpusFingerprintTest {
  private final ObjectMapper mapper = new ObjectMapper();
  private final RestClient.RequestBodyUriSpec request = mock(RestClient.RequestBodyUriSpec.class, RETURNS_SELF);
  private final RestClient.ResponseSpec response = mock(RestClient.ResponseSpec.class);
  private final RestClient.ResponseSpec collectionResponse = mock(RestClient.ResponseSpec.class);
  private QdrantVectorGateway gateway;

  @BeforeEach
  void setUp() {
    RestClient.Builder builder = mock(RestClient.Builder.class, RETURNS_SELF);
    RestClient client = mock(RestClient.class);
    when(builder.build()).thenReturn(client);
    when(client.post()).thenReturn(request);
    when(request.retrieve()).thenReturn(response);
    RestClient.RequestHeadersUriSpec<?> collectionRequest = mock(RestClient.RequestHeadersUriSpec.class, RETURNS_SELF);
    doReturn(collectionRequest).when(client).get();
    when(collectionRequest.retrieve()).thenReturn(collectionResponse);
    when(collectionResponse.body(JsonNode.class)).thenReturn(collectionDetails("Cosine", false));
    gateway = new QdrantVectorGateway(new KbProperties(), null, builder, mapper);
  }

  @Test
  void scansEveryPageWithoutFilteringAndKeepsFingerprintAcrossRegeneratedIds() {
    when(response.body(JsonNode.class)).thenReturn(
        page("point-2", point("point-1", "doc-1", "Seed", "seed evidence", 0.2)),
        page(null, point("point-2", "doc-2", "Other", "other evidence", 0.3)));
    var before = gateway.corpusFingerprint("doc-1");

    ArgumentCaptor<Object> bodies = ArgumentCaptor.forClass(Object.class);
    verify(request, times(2)).uri("/collections/{collection}/points/scroll", "novaops_kb");
    verify(request, times(2)).body(bodies.capture());
    assertThat(bodies.getAllValues()).containsExactly(
        Map.of("limit", 128, "with_payload", List.of("documentId", "documentName", "content", "chunkId"), "with_vector", true),
        Map.of("limit", 128, "with_payload", List.of("documentId", "documentName", "content", "chunkId"), "with_vector", true,
            "offset", mapper.getNodeFactory().textNode("point-2")));

    when(response.body(JsonNode.class)).thenReturn(page(null,
        point("migrated-point-1", "migrated-doc-2", "Other", "other evidence", 0.3),
        point("migrated-point-2", "migrated-doc-1", "Seed", "seed evidence", 0.2)));
    assertThat(before.collection()).isEqualTo("novaops_kb");
    assertThat(before.pointCount()).isEqualTo(2);
    var migrated = gateway.corpusFingerprint("migrated-doc-1");
    assertThat(migrated.sha256()).isEqualTo(before.sha256());
    assertThat(migrated.selectedPointCount()).isEqualTo(1);
    assertThat(migrated.selectedChunkBindingSha256()).isNotEqualTo(before.selectedChunkBindingSha256());

    var stale = gateway.corpusFingerprint("doc-1");
    assertThat(stale.sha256()).isEqualTo(before.sha256());
    assertThat(stale.selectedPointCount()).isZero();
    assertThat(stale.selectedChunkBindingSha256()).isNotEqualTo(before.selectedChunkBindingSha256());
  }

  @Test
  void detectsChangesInAnotherDocumentsContentTitleVectorsAndMultiplicity() {
    JsonNode seed = point("point-1", "doc-1", "Seed", "seed evidence", 0.2);
    JsonNode other = point("point-2", "doc-2", "Other", "other evidence", 0.3);
    when(response.body(JsonNode.class)).thenReturn(page(null, seed, other));
    var baseline = gateway.corpusFingerprint("doc-1");

    for (JsonNode changed : List.of(
        point("point-2", "doc-2", "Other", "modified evidence", 0.3),
        point("point-2", "doc-2", "Renamed", "other evidence", 0.3),
        point("point-2", "doc-2", "Other", "other evidence", 0.4),
        point("point-2", "doc-1", "Other", "other evidence", 0.3))) {
      when(response.body(JsonNode.class)).thenReturn(page(null, seed, changed));
      assertThat(gateway.corpusFingerprint("doc-1").sha256()).isNotEqualTo(baseline.sha256());
    }

    when(response.body(JsonNode.class)).thenReturn(
        page(null, seed),
        page(null, seed, other, point("point-3", "doc-2", "Other", "other evidence", 0.3)));
    assertThat(gateway.corpusFingerprint("doc-1").sha256()).isNotEqualTo(baseline.sha256());
    assertThat(gateway.corpusFingerprint("doc-1").sha256()).isNotEqualTo(baseline.sha256());
  }

  @Test
  void detectsSearchConfigurationDriftAndIgnoresFieldOrderAndRuntimeStatistics() {
    when(response.body(JsonNode.class)).thenReturn(page(null, point("point-1", "doc", "Title", "evidence", 0.2)));
    var baseline = gateway.corpusFingerprint("doc-1");

    ObjectNode reordered = collectionDetails("Cosine", false);
    ObjectNode result = (ObjectNode) reordered.path("result");
    ObjectNode vectors = (ObjectNode) result.path("config").path("params").path("vectors");
    vectors.remove("size");
    vectors.put("size", 1);
    result.put("segments_count", 99);
    ((ObjectNode) result.path("payload_schema").path("documentName")).put("points", 100);
    when(collectionResponse.body(JsonNode.class)).thenReturn(reordered);
    assertThat(gateway.corpusFingerprint("doc-1")).isEqualTo(baseline);

    when(collectionResponse.body(JsonNode.class)).thenReturn(
        collectionDetails("Dot", false), collectionDetails("Cosine", true));
    for (int i = 0; i < 2; i++) {
      var changed = gateway.corpusFingerprint("doc-1");
      assertThat(changed.sha256()).isEqualTo(baseline.sha256());
      assertThat(changed.searchConfigSha256()).isNotEqualTo(baseline.searchConfigSha256());
    }

    when(collectionResponse.body(JsonNode.class)).thenReturn(mapper.createObjectNode());
    assertThatThrownBy(() -> gateway.corpusFingerprint("doc-1"))
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("集合检索配置");
  }

  @Test
  void rejectsRepeatedPaginationCursorAndIncompletePoints() {
    ObjectNode point = point("point-1", "doc-1", "Seed", "seed evidence", 0.2);
    when(response.body(JsonNode.class)).thenReturn(page("point-2", point), page("point-2", point));
    assertThatThrownBy(() -> gateway.corpusFingerprint("doc-1"))
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("分页游标");

    point.remove("vector");
    when(response.body(JsonNode.class)).thenReturn(page(null, point));
    assertThatThrownBy(() -> gateway.corpusFingerprint("doc-1"))
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("向量");
  }

  private ObjectNode collectionDetails(String distance, boolean quantized) {
    ObjectNode root = mapper.createObjectNode();
    ObjectNode result = root.putObject("result");
    ObjectNode config = result.putObject("config");
    config.putObject("params").putObject("vectors").put("size", 1).put("distance", distance);
    config.putObject("hnsw_config").put("m", 16);
    if (quantized) {
      config.putObject("quantization_config").putObject("scalar").put("type", "int8");
    }
    result.putObject("payload_schema").putObject("documentName").put("data_type", "keyword").put("points", 1);
    return root;
  }

  private JsonNode page(String nextOffset, JsonNode... points) {
    ObjectNode root = mapper.createObjectNode();
    ObjectNode result = root.putObject("result");
    result.put("next_page_offset", nextOffset);
    result.putArray("points").addAll(List.of(points));
    return root;
  }

  private ObjectNode point(String id, String documentId, String title, String content, double vector) {
    ObjectNode point = mapper.createObjectNode().put("id", id);
    point.putObject("payload").put("documentId", documentId).put("documentName", title)
        .put("content", content).put("chunkId", "chunk-" + id);
    point.putArray("vector").add(vector);
    return point;
  }
}
