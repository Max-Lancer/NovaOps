package com.novaops.backend.kb.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.RETURNS_SELF;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.kb.config.KbProperties;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.web.client.RestClient;

class QdrantVectorSearchTest {
  @Test
  void documentScopeIsSentAsDocumentIdEquality() {
    var mapper = new ObjectMapper();
    var client = mock(RestClient.class);
    var builder = mock(RestClient.Builder.class, RETURNS_SELF);
    when(builder.build()).thenReturn(client);
    var get = mock(RestClient.RequestHeadersUriSpec.class, RETURNS_SELF);
    doReturn(get).when(client).get();
    when(get.retrieve()).thenReturn(mock(RestClient.ResponseSpec.class));
    var search = mock(RestClient.RequestBodyUriSpec.class, RETURNS_SELF);
    when(client.post()).thenReturn(search);
    var response = mock(RestClient.ResponseSpec.class);
    when(search.retrieve()).thenReturn(response);
    when(response.body(JsonNode.class)).thenReturn(mapper.createObjectNode().putArray("result"));
    var embedding = mock(EmbeddingModel.class);
    when(embedding.embed("VPN")).thenReturn(new float[]{1.0f});
    var gateway = new QdrantVectorGateway(new KbProperties(), embedding, builder, mapper);

    gateway.search("VPN", 6, 0.55, "stable-id");

    var request = ArgumentCaptor.forClass(Object.class);
    verify(search).uri("/collections/{collection}/points/search", "novaops_kb");
    verify(search).body(request.capture());
    assertThat(((Map<?, ?>) request.getValue()).get("filter")).isEqualTo(
        Map.of("must", List.of(Map.of("key", "documentId", "match", Map.of("value", "stable-id")))));
  }
}
