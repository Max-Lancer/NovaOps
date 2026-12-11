package com.novaops.backend.kb.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.novaops.backend.kb.dto.RetrievalChunk;
import com.novaops.backend.kb.dto.RetrievalResult.Scope;
import com.novaops.backend.kb.mapper.KbMapper;
import java.io.InputStream;
import java.sql.Connection;
import java.sql.Statement;
import java.util.List;
import org.apache.ibatis.builder.xml.XMLMapperBuilder;
import org.apache.ibatis.datasource.unpooled.UnpooledDataSource;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSession;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.apache.ibatis.transaction.jdbc.JdbcTransactionFactory;
import org.junit.jupiter.api.Test;

class QdrantKbRetrievalServiceTest {
  @Test
  void resolvesCurrentUniqueTitleAndChecksEachCandidateBeforeDeduplication() throws Exception {
    try (var session = openFixture()) {
      var vector = mock(QdrantVectorGateway.class);
      when(vector.search("VPN", 6, 0.55, "d-new")).thenReturn(List.of(
          hit("current", "other", 0.99), hit("other-chunk", "other", 0.98), hit("old-chunk", "d-new", 0.96),
          hit("current", "d-new", 0.94), hit("current", "d-new", 0.90), hit("second", "d-new", 0.81)));
      var retriever = new QdrantKbRetrievalService(vector, session.getMapper(KbMapper.class));
      var result = retriever.retrieve("VPN", 2, 0.55, "新标题");

      assertThat(result.scope()).isEqualTo(Scope.AVAILABLE);
      assertThat(result.chunks()).containsExactly(
          new RetrievalChunk("current", "d-new", "新标题", "current canonical content", 0.94),
          new RetrievalChunk("second", "d-new", "新标题", "second canonical content", 0.81));
      verify(vector).search("VPN", 6, 0.55, "d-new");
    }
  }

  @Test
  void unresolvedScopeDoesNotSearchTheWholeCollection() throws Exception {
    try (var session = openFixture()) {
      var vector = mock(QdrantVectorGateway.class);
      var retriever = new QdrantKbRetrievalService(vector, session.getMapper(KbMapper.class));
      assertThat(retriever.retrieve("VPN", 2, 0.55, "旧标题").scope()).isEqualTo(Scope.NOT_FOUND);
      assertThat(retriever.retrieve("VPN", 2, 0.55, "同名").scope()).isEqualTo(Scope.AMBIGUOUS);
      assertThat(retriever.retrieve("VPN", 2, 0.55, "处理中").scope()).isEqualTo(Scope.NOT_READY);
      assertThat(retriever.retrieve("VPN", 2, 0.55, "已删除").scope()).isEqualTo(Scope.NOT_FOUND);
      assertThat(retriever.retrieve("VPN", 2, 0.55, "vpn 手册").scope()).isEqualTo(Scope.NOT_FOUND);
      verifyNoInteractions(vector);
    }
  }

  @Test
  void unfilteredSearchRejectsOrphanDeletedNotReadyAndWrongDocumentCandidates() throws Exception {
    try (var session = openFixture()) {
      var vector = mock(QdrantVectorGateway.class);
      when(vector.search("VPN", 6, 0.55, null)).thenReturn(List.of(
          hit("old-chunk", "d-new", 0.99), hit("deleted-chunk", "deleted", 0.98),
          hit("unfinished-chunk", "pending", 0.97), hit("current", "other", 0.96),
          hit("current", "d-new", 0.85), hit("second", "d-new", 0.84)));
      var retriever = new QdrantKbRetrievalService(vector, session.getMapper(KbMapper.class));
      assertThat(retriever.retrieve("VPN", 2, 0.55).chunks()).extracting(RetrievalChunk::chunkId)
          .containsExactly("current", "second");
    }
  }

  @Test
  void doesNotCutConfiguredTopKWhenItExceedsTheOversamplingCap() throws Exception {
    try (var session = openFixture()) {
      var vector = mock(QdrantVectorGateway.class);
      var retriever = new QdrantKbRetrievalService(vector, session.getMapper(KbMapper.class));
      assertThat(retriever.retrieve("VPN", 80, 0.55, "VPN 手册").scope()).isEqualTo(Scope.AVAILABLE);
      verify(vector).search("VPN", 80, 0.55, "vpn");
    }
  }

  private static RetrievalChunk hit(String chunkId, String documentId, double score) {
    return new RetrievalChunk(chunkId, documentId, "旧标题", "outdated payload", score);
  }

  private SqlSession openFixture() throws Exception {
    var db = new UnpooledDataSource("org.h2.Driver",
        "jdbc:h2:mem:" + java.util.UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "");
    try (Connection connection = db.getConnection(); Statement sql = connection.createStatement()) {
      sql.execute("create table kb_document (id varchar(64) primary key, title varchar_ignorecase(100), status varchar(20), deleted int)");
      sql.execute("create table kb_chunk (id varchar(64) primary key, document_id varchar(64), content varchar(1000))");
      sql.execute("""
          insert into kb_document values ('d-new', '新标题', 'READY', 0), ('other', '另一份', 'READY', 0),
            ('dup-ready', '同名', 'READY', 0), ('dup-building', '同名', 'PARSING', 0),
            ('pending', '处理中', 'VECTORIZING', 0), ('deleted', '已删除', 'READY', 1),
            ('vpn', 'VPN 手册', 'READY', 0)
          """);
      sql.execute("""
          insert into kb_chunk values ('current', 'd-new', 'current canonical content'),
            ('second', 'd-new', 'second canonical content'), ('other-chunk', 'other', 'other content'),
            ('unfinished-chunk', 'pending', 'unfinished content'), ('deleted-chunk', 'deleted', 'deleted content')
          """);
    }
    var config = new Configuration(new Environment("test", new JdbcTransactionFactory(), db));
    config.setMapUnderscoreToCamelCase(true);
    String resource = "mapper/KbMapper.xml";
    try (InputStream stream = getClass().getClassLoader().getResourceAsStream(resource)) {
      new XMLMapperBuilder(stream, config, resource, config.getSqlFragments()).parse();
    }
    return new SqlSessionFactoryBuilder().build(config).openSession();
  }
}
