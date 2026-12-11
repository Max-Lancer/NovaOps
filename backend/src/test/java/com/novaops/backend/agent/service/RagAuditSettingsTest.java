package com.novaops.backend.agent.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.novaops.backend.kb.config.KbProperties;
import com.novaops.backend.kb.service.KbRetrievalService;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.ai.model.openai.autoconfigure.OpenAiChatProperties;
import org.springframework.ai.model.openai.autoconfigure.OpenAiConnectionProperties;
import org.springframework.ai.model.openai.autoconfigure.OpenAiEmbeddingProperties;

class RagAuditSettingsTest {
  @Test
  void modelEndpointFingerprintDistinguishesBaseAndApiPaths() {
    var first = settings("https://user:secret@example.test/gateway-a", "/v1/chat/completions");
    var newCredentials = settings("https://other:secret2@example.test/gateway-a", "/v1/chat/completions");
    var newBasePath = settings("https://user:secret@example.test/gateway-b", "/v1/chat/completions");
    var newApiPath = settings("https://user:secret@example.test/gateway-a", "/v2/chat/completions");

    assertThat(first.chat().providerOrigin()).isEqualTo("https://example.test");
    assertThat(first.chat().providerEndpointSha256()).matches("[0-9a-f]{64}")
        .isEqualTo(newCredentials.chat().providerEndpointSha256())
        .isNotEqualTo(newBasePath.chat().providerEndpointSha256())
        .isNotEqualTo(newApiPath.chat().providerEndpointSha256());
    assertThat(first.embedding().providerEndpointSha256())
        .isEqualTo(newApiPath.embedding().providerEndpointSha256())
        .isNotEqualTo(newBasePath.embedding().providerEndpointSha256());
  }

  @Test
  void explodedBuildFingerprintDependsOnArtifactPathsAndContents(@TempDir Path temp) throws Exception {
    Path first = Files.createDirectory(temp.resolve("first"));
    Path second = Files.createDirectory(temp.resolve("second"));
    Files.writeString(first.resolve("Application.class"), "compiled application");
    Files.writeString(first.resolve("prompt.txt"), "production prompt");
    Files.writeString(second.resolve("prompt.txt"), "production prompt");
    Files.writeString(second.resolve("Application.class"), "compiled application");

    String baseline = RagBuildIdentity.directoryFingerprint(first);
    assertThat(baseline).isEqualTo(RagBuildIdentity.directoryFingerprint(second));
    Files.writeString(second.resolve("prompt.txt"), "changed prompt");
    assertThat(RagBuildIdentity.directoryFingerprint(second)).isNotEqualTo(baseline);
    Files.writeString(second.resolve("prompt.txt"), "production prompt");
    Files.move(second.resolve("prompt.txt"), second.resolve("other.txt"));
    assertThat(RagBuildIdentity.directoryFingerprint(second)).isNotEqualTo(baseline);
  }

  private RagAuditSettings.Snapshot settings(String baseUrl, String completionPath) {
    var gateway = mock(AgentModelGateway.class);
    var pipeline = new RagPipeline(
        mock(KbRetrievalService.class), gateway, 5, 0.55, new RagEvidenceSelector(gateway, 0.5), true);
    var connection = new OpenAiConnectionProperties();
    connection.setBaseUrl(baseUrl);
    var chat = new OpenAiChatProperties();
    chat.setCompletionsPath(completionPath);
    return new RagAuditSettings(pipeline, chat, new OpenAiEmbeddingProperties(), connection,
        new KbProperties(), 2, 120000).snapshot();
  }
}
