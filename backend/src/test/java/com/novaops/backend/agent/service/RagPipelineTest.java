package com.novaops.backend.agent.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.when;

import com.novaops.backend.agent.model.ChunkRelevance;
import com.novaops.backend.agent.model.ConversationTurn;
import com.novaops.backend.agent.model.GeneratedAnswer;
import com.novaops.backend.agent.model.GroundingDecision;
import com.novaops.backend.agent.model.QueryRoute;
import com.novaops.backend.agent.model.RouteDecision;
import com.novaops.backend.agent.model.ValidationStatus;
import com.novaops.backend.kb.dto.RetrievalChunk;
import com.novaops.backend.kb.dto.RetrievalResult;
import com.novaops.backend.kb.service.KbRetrievalService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

class RagPipelineTest {
  private KbRetrievalService retriever;
  private AgentModelGateway gateway;
  private RagPipeline pipeline;
  private RouteDecision route;
  private RetrievalChunk chunk;

  @BeforeEach
  void setUp() {
    retriever = Mockito.mock(KbRetrievalService.class);
    gateway = Mockito.mock(AgentModelGateway.class);
    pipeline = new RagPipeline(retriever, gateway, 5, 0.55, new RagEvidenceSelector(gateway, 0.5), true);
    route = new RouteDecision(QueryRoute.RAG, "具体知识问题");
    chunk = new RetrievalChunk("chunk-12", "doc-1", "Guide.md", "pnpm add vue-element-plus-x", 0.86);
    when(gateway.rewrite(anyString(), anyList())).thenAnswer(invocation -> invocation.getArgument(0));
  }

  @Test
  void zeroRetrievedChunksNeverCallsAnswerGenerator() {
    when(retriever.retrieve(anyString(), anyInt(), anyDouble(), anyString()))
        .thenReturn(new RetrievalResult(List.of()));

    var outcome = pipeline.execute("怎么安装？", List.of(), route);

    assertEquals(ValidationStatus.NO_EVIDENCE, outcome.response().validationStatus());
    assertFalse(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    verify(retriever, times(1)).retrieve(anyString(), anyInt(), anyDouble(), anyString());
    assertTrue(outcome.state().retrievalExecuted());
    assertTrue(outcome.state().retrievedChunks().isEmpty());
    verify(gateway, never()).generateRagAnswer(anyString(), anyList());
  }

  @Test
  void unresolvedScopeDoesNotRunRerankingOrGeneration() {
    var cases = java.util.Map.of(
        RetrievalResult.Scope.NOT_FOUND, "document_scope_not_found",
        RetrievalResult.Scope.AMBIGUOUS, "document_scope_ambiguous",
        RetrievalResult.Scope.NOT_READY, "document_scope_not_ready");
    cases.forEach((scope, reason) -> {
      when(retriever.retrieve(anyString(), anyInt(), anyDouble(), anyString()))
          .thenReturn(new RetrievalResult(List.of(), scope));
      var outcome = pipeline.execute("只查这份手册", List.of(), routedQuery("手册检索"));
      assertEquals(ValidationStatus.NO_EVIDENCE, outcome.response().validationStatus());
      assertEquals(reason, outcome.response().validationReason());
      assertFalse(outcome.response().retrievalExecuted());
      assertFalse(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
      assertTrue(outcome.response().citations().isEmpty());
    });
    verify(retriever, times(cases.size())).retrieve(anyString(), anyInt(), anyDouble(), anyString());
    verify(gateway, never()).validateRetrieval(anyString(), anyList());
    verify(gateway, never()).generateRagAnswer(anyString(), anyList());
  }

  @Test
  void usesRouterSemanticQueryTopKAndDocumentFilter() {
    RouteDecision controlledRoute = new RouteDecision(
        QueryRoute.RAG, "knowledge_question", 0.95, "specific_kb_question", "Element Plus X 安装",
        "", "Guide", "", "", 3, "具体知识问题");
    when(retriever.retrieve(anyString(), anyInt(), anyDouble(), anyString()))
        .thenReturn(new RetrievalResult(List.of()));

    pipeline.execute("这个怎么装？", List.of(), controlledRoute);

    verify(retriever).retrieve("Element Plus X 安装", 3, 0.55, "Guide");
    verify(gateway, never()).rewrite(anyString(), anyList());
    verify(gateway, never()).generateRagAnswer(anyString(), anyList());
  }

  @Test
  void emptyRewrittenQueryRetriesOriginalWithSameConstraintsAndValidatesItsEvidence() {
    String original = "Guide 中 ERR-105 怎么处理？";
    var controlledRoute = routedQuery("安装报错如何处理");
    var matchingEvidence = new RetrievalChunk(
        "chunk-err-105", "doc-1", "Guide", "遇到 ERR-105 时，请重新运行 pnpm install。", 0.86);
    when(retriever.retrieve("安装报错如何处理", 3, 0.55, "Guide"))
        .thenReturn(new RetrievalResult(List.of()));
    when(retriever.retrieve(original, 3, 0.55, "Guide"))
        .thenReturn(new RetrievalResult(List.of(matchingEvidence)));
    when(gateway.validateRetrieval(original, List.of(matchingEvidence)))
        .thenReturn(List.of(new ChunkRelevance(matchingEvidence.chunkId(), true, 0.93, "相关")));
    var answer = new GeneratedAnswer("重新运行 pnpm install。", List.of(matchingEvidence.chunkId()));
    when(gateway.generateRagAnswer(original, List.of(matchingEvidence))).thenReturn(answer);
    when(gateway.validateGrounding(answer, List.of(matchingEvidence)))
        .thenReturn(new GroundingDecision(true, "完全支持", List.of()));

    var outcome = pipeline.execute(original, List.of(), controlledRoute);

    assertEquals(ValidationStatus.PASSED, outcome.response().validationStatus());
    assertEquals("安装报错如何处理", outcome.response().retrievalTrace().initialQuery());
    assertEquals(original, outcome.response().retrievalTrace().effectiveQuery());
    assertTrue(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    assertEquals(matchingEvidence.chunkId(), outcome.response().citations().get(0).chunkId());
    var calls = Mockito.inOrder(retriever, gateway);
    calls.verify(retriever).retrieve("安装报错如何处理", 3, 0.55, "Guide");
    calls.verify(retriever).retrieve(original, 3, 0.55, "Guide");
    calls.verify(gateway).validateRetrieval(original, List.of(matchingEvidence));
    calls.verify(gateway).generateRagAnswer(original, List.of(matchingEvidence));
    calls.verify(gateway).validateGrounding(answer, List.of(matchingEvidence));
    calls.verifyNoMoreInteractions();
  }

  @Test
  void unavailableDocumentScopeDuringFallbackDoesNotGenerateAnswer() {
    when(retriever.retrieve("改写后的检索词", 3, 0.55, "Guide"))
        .thenReturn(new RetrievalResult(List.of()));
    when(retriever.retrieve("原始提问", 3, 0.55, "Guide"))
        .thenReturn(new RetrievalResult(List.of(), RetrievalResult.Scope.NOT_READY));

    var outcome = pipeline.execute("原始提问", List.of(), routedQuery("改写后的检索词"));

    assertEquals(ValidationStatus.NO_EVIDENCE, outcome.response().validationStatus());
    assertEquals("document_scope_not_ready", outcome.response().validationReason());
    assertTrue(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    verify(gateway, never()).validateRetrieval(anyString(), anyList());
    verify(gateway, never()).generateRagAnswer(anyString(), anyList());
  }

  @Test
  void disablingOriginalQueryFallbackPreservesSingleQueryBaseline() {
    var baseline = new RagPipeline(retriever, gateway, 5, 0.55, new RagEvidenceSelector(gateway, 0.5), false);
    when(retriever.retrieve("改写后的检索词", 3, 0.55, "Guide"))
        .thenReturn(new RetrievalResult(List.of()));

    var outcome = baseline.execute("原始提问", List.of(), routedQuery("改写后的检索词"));

    assertEquals(ValidationStatus.NO_EVIDENCE, outcome.response().validationStatus());
    assertFalse(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    verify(retriever, times(1)).retrieve(anyString(), anyInt(), anyDouble(), anyString());
  }

  @Test
  void retrievesAtMostTwiceBeforeReturningNoEvidence() {
    when(retriever.retrieve(anyString(), anyInt(), anyDouble(), anyString()))
        .thenReturn(new RetrievalResult(List.of()));

    var outcome = pipeline.execute("原始提问", List.of(), routedQuery("改写后的检索词"));

    assertEquals(ValidationStatus.NO_EVIDENCE, outcome.response().validationStatus());
    assertTrue(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    verify(retriever, times(2)).retrieve(anyString(), anyInt(), anyDouble(), anyString());
    verify(gateway, never()).generateRagAnswer(anyString(), anyList());
  }

  @Test
  void failedInitialRetrievalDoesNotRetryOriginalQuery() {
    when(retriever.retrieve("改写后的检索词", 3, 0.55, "Guide"))
        .thenThrow(new IllegalStateException("vector store unavailable"));

    var outcome = pipeline.execute("原始提问", List.of(), routedQuery("改写后的检索词"));

    assertEquals(ValidationStatus.SERVICE_UNAVAILABLE, outcome.response().validationStatus());
    assertFalse(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    verify(retriever, times(1)).retrieve(anyString(), anyInt(), anyDouble(), anyString());
    verify(gateway, never()).generateRagAnswer(anyString(), anyList());
  }

  @Test
  void failedFallbackRetainsServiceFailureAndRecordsAttempt() {
    when(retriever.retrieve("改写后的检索词", 3, 0.55, "Guide"))
        .thenReturn(new RetrievalResult(List.of()));
    when(retriever.retrieve("原始提问", 3, 0.55, "Guide"))
        .thenThrow(new IllegalStateException("vector store unavailable"));

    var outcome = pipeline.execute("原始提问", List.of(), routedQuery("改写后的检索词"));

    assertEquals(ValidationStatus.SERVICE_UNAVAILABLE, outcome.response().validationStatus());
    assertTrue(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    verify(retriever, times(2)).retrieve(anyString(), anyInt(), anyDouble(), anyString());
    verify(gateway, never()).generateRagAnswer(anyString(), anyList());
  }

  @Test
  void successfulAnswerUsesOriginalRetrieverChunkAsEvidence() {
    when(retriever.retrieve(anyString(), anyInt(), anyDouble(), anyString()))
        .thenReturn(new RetrievalResult(List.of(chunk)));
    when(gateway.validateRetrieval(anyString(), anyList()))
        .thenReturn(List.of(new ChunkRelevance("chunk-12", true, 0.93, "直接回答安装方式")));
    when(gateway.generateRagAnswer(anyString(), anyList()))
        .thenReturn(new GeneratedAnswer("使用 pnpm 安装。", List.of("chunk-12")));
    when(gateway.validateGrounding(any(), anyList()))
        .thenReturn(new GroundingDecision(true, "完全支持", List.of()));

    var outcome = pipeline.execute("怎么安装？", List.of(), route);

    assertEquals(ValidationStatus.PASSED, outcome.response().validationStatus());
    assertEquals(chunk.content(), outcome.response().evidence().get(0).content());
    assertEquals("chunk-12", outcome.response().citations().get(0).chunkId());
    assertTrue(outcome.state().citationIntegrityPassed());
    assertTrue(outcome.state().groundingPassed());
  }

  @Test
  void skipsQueryRewriteWithoutConversationHistory() {
    when(retriever.retrieve(anyString(), anyInt(), anyDouble(), anyString()))
        .thenReturn(new RetrievalResult(List.of()));

    pipeline.execute("怎么安装？", List.of(), route);
    verify(gateway, never()).rewrite(anyString(), anyList());

    var history = List.of(new ConversationTurn("user", "上一轮的问题"));
    pipeline.execute("那这个呢？", history, route);
    verify(gateway).rewrite("那这个呢？", history);
  }

  @Test
  void fabricatedCitationRetriesOnceThenFailsClosed() {
    when(retriever.retrieve(anyString(), anyInt(), anyDouble(), anyString()))
        .thenReturn(new RetrievalResult(List.of(chunk)));
    when(gateway.validateRetrieval(anyString(), anyList()))
        .thenReturn(List.of(new ChunkRelevance("chunk-12", true, 0.9, "相关")));
    when(gateway.generateRagAnswer(anyString(), anyList()))
        .thenReturn(new GeneratedAnswer("伪造回答", List.of("chunk-999")));

    var outcome = pipeline.execute("怎么安装？", List.of(), route);

    assertEquals(ValidationStatus.FAILED, outcome.response().validationStatus());
    assertTrue(outcome.response().citations().isEmpty());
    assertFalse(outcome.state().citationIntegrityPassed());
    verify(gateway, times(2)).generateRagAnswer(anyString(), anyList());
    verify(gateway, never()).validateGrounding(any(), anyList());
  }

  @Test
  void noValidatedChunksNeverCallsAnswerGenerator() {
    when(retriever.retrieve(anyString(), anyInt(), anyDouble(), anyString()))
        .thenReturn(new RetrievalResult(List.of(chunk)));
    when(gateway.validateRetrieval(anyString(), anyList()))
        .thenReturn(List.of(new ChunkRelevance("chunk-12", false, 0.1, "不相关")));

    var outcome = pipeline.execute("另一个问题", List.of(), routedQuery("改写后的检索词"));

    assertEquals(ValidationStatus.NO_EVIDENCE, outcome.response().validationStatus());
    assertEquals(1, outcome.response().retrievedCount());
    assertEquals(0, outcome.response().validatedCount());
    assertFalse(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    verify(retriever, times(1)).retrieve(anyString(), anyInt(), anyDouble(), anyString());
    verify(gateway, never()).generateRagAnswer(anyString(), anyList());
  }

  @Test
  void unsupportedGroundingAfterFallbackRetriesOnceThenFailsClosed() {
    when(retriever.retrieve("改写后的检索词", 3, 0.55, "Guide"))
        .thenReturn(new RetrievalResult(List.of()));
    when(retriever.retrieve("怎么安装？", 3, 0.55, "Guide"))
        .thenReturn(new RetrievalResult(List.of(chunk)));
    when(gateway.validateRetrieval(anyString(), anyList()))
        .thenReturn(List.of(new ChunkRelevance("chunk-12", true, 0.9, "相关")));
    when(gateway.generateRagAnswer(anyString(), anyList()))
        .thenReturn(new GeneratedAnswer("Node.js 必须是 22。", List.of("chunk-12")));
    when(gateway.validateGrounding(any(), anyList()))
        .thenReturn(new GroundingDecision(false, "证据未提到 Node.js 版本", List.of("Node.js 必须是 22")));

    var outcome = pipeline.execute("怎么安装？", List.of(), routedQuery("改写后的检索词"));

    assertEquals(ValidationStatus.FAILED, outcome.response().validationStatus());
    assertTrue(outcome.response().retrievalTrace().originalQueryFallbackAttempted());
    assertTrue(outcome.response().citations().isEmpty());
    assertFalse(outcome.state().groundingPassed());
    verify(gateway, times(2)).validateGrounding(any(), anyList());
  }

  private RouteDecision routedQuery(String semanticQuery) {
    return new RouteDecision(QueryRoute.RAG, "knowledge_question", 0.95, "specific_kb_question",
        semanticQuery, "", "Guide", "", "", 3, "具体知识问题");
  }
}
