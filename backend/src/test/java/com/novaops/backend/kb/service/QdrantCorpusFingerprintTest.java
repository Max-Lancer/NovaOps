package com.novaops.backend.kb.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.RETURNS_SELF;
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
  private QdrantVectorGateway gateway;

  @BeforeEach
  void setUp() {
    RestClient.Builder builder = mock(RestClient.Builder.class, RETURNS_SELF);
    RestClient client = mock(RestClient.class);
    when(builder.build()).thenReturn(client);
    when(client.post()).thenReturn(request);
    when(request.retrieve()).thenReturn(response);
    gateway = new QdrantVectorGateway(new KbProperties(), null, builder, mapper);
  }

  @Test
  void scansEveryPageWithoutFilteringAndKeepsFingerprintAcrossRegeneratedIds() {
    when(response.body(JsonNode.class)).thenReturn(
        page("point-2", point("point-1", "doc-1", "Seed", "seed evidence", 0.2)),
        page(null, point("point-2", "doc-2", "Other", "other evidence", 0.3)));
    var before = gateway.corpusFingerprint();

    ArgumentCaptor<Object> bodies = ArgumentCaptor.forClass(Object.class);
    verify(request, times(2)).uri("/collections/{collection}/points/scroll", "novaops_kb");
    verify(request, times(2)).body(bodies.capture());
    assertThat(bodies.getAllValues()).containsExactly(
        Map.of("limit", 128, "with_payload", List.of("documentId", "documentName", "content"), "with_vector", true),
        Map.of("limit", 128, "with_payload", List.of("documentId", "documentName", "content"), "with_vector", true,
            "offset", mapper.getNodeFactory().textNode("point-2")));

    when(response.body(JsonNode.class)).thenReturn(page(null,
        point("migrated-point-1", "migrated-doc-2", "Other", "other evidence", 0.3),
        point("migrated-point-2", "migrated-doc-1", "Seed", "seed evidence", 0.2)));
    assertThat(before.collection()).isEqualTo("novaops_kb");
    assertThat(before.pointCount()).isEqualTo(2);
    assertThat(gateway.corpusFingerprint()).isEqualTo(before);
  }

  @Test
  void detectsChangesInAnotherDocumentsContentTitleVectorsAndMultiplicity() {
    JsonNode seed = point("point-1", "doc-1", "Seed", "seed evidence", 0.2);
    JsonNode other = point("point-2", "doc-2", "Other", "other evidence", 0.3);
    when(response.body(JsonNode.class)).thenReturn(page(null, seed, other));
    var baseline = gateway.corpusFingerprint();

    for (JsonNode changed : List.of(
        point("point-2", "doc-2", "Other", "modified evidence", 0.3),
        point("point-2", "doc-2", "Renamed", "other evidence", 0.3),
        point("point-2", "doc-2", "Other", "other evidence", 0.4),
        point("point-2", "doc-1", "Other", "other evidence", 0.3))) {
      when(response.body(JsonNode.class)).thenReturn(page(null, seed, changed));
      assertThat(gateway.corpusFingerprint().sha256()).isNotEqualTo(baseline.sha256());
    }

    when(response.body(JsonNode.class)).thenReturn(
        page(null, seed),
        page(null, seed, other, point("point-3", "doc-2", "Other", "other evidence", 0.3)));
    assertThat(gateway.corpusFingerprint().sha256()).isNotEqualTo(baseline.sha256());
    assertThat(gateway.corpusFingerprint().sha256()).isNotEqualTo(baseline.sha256());
  }

  @Test
  void rejectsRepeatedPaginationCursorAndIncompletePoints() {
    ObjectNode point = point("point-1", "doc-1", "Seed", "seed evidence", 0.2);
    when(response.body(JsonNode.class)).thenReturn(page("point-2", point), page("point-2", point));
    assertThatThrownBy(gateway::corpusFingerprint)
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("分页游标");

    point.remove("vector");
    when(response.body(JsonNode.class)).thenReturn(page(null, point));
    assertThatThrownBy(gateway::corpusFingerprint)
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("向量");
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
    point.putObject("payload").put("documentId", documentId).put("documentName", title).put("content", content);
    point.putArray("vector").add(vector);
    return point;
  }
}
