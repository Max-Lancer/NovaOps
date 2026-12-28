package com.novaops.backend.ops.ticket.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.IsolatedMySql;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.kb.config.KbProperties;
import com.novaops.backend.kb.mapper.KbMapper;
import com.novaops.backend.kb.service.KbDocumentService;
import com.novaops.backend.kb.service.KbFileStorage;
import com.novaops.backend.kb.service.KbIngestionService;
import com.novaops.backend.kb.service.KbReviewedDocumentPublisher;
import com.novaops.backend.ops.ticket.dto.TicketRetrospectiveDraft.SaveRequest;
import com.novaops.backend.ops.ticket.mapper.TicketMapper;
import com.novaops.backend.ops.ticket.mapper.TicketRetrospectiveMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.apache.ibatis.session.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIf;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mybatis.spring.SqlSessionFactoryBean;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class TicketRetrospectiveDraftTest {

  private static final CurrentSession USER = new CurrentSession("u-admin", "admin", "审核人");
  private final String id = "review-" + UUID.randomUUID();
  private final String sourceId = "source-" + UUID.randomUUID();
  private final AuthService auth = mock(AuthService.class);
  private final KbIngestionService ingestion = mock(KbIngestionService.class);
  @TempDir Path storage;
  private JdbcTemplate db;
  private KbMapper kb;
  private KbDocumentService documents;
  private TicketRetrospectiveDraftService drafts;
  private SimilarTicketService similar;

  @Test
  void similarTicketsUseOnlyReviewedReadyDocuments() throws Exception {
    prepareH2();
    exerciseSimilarTickets();
  }

  @Test
  @EnabledIf("com.novaops.backend.IsolatedMySql#agentEnabled")
  void similarTicketsMySql() throws Exception {
    prepare(IsolatedMySql.agent());
    exerciseSimilarTickets();
  }

  private void exerciseSimilarTickets() throws Exception {
    db.update("update biz_ticket set title='TENANT-A 网络故障 VPN #4' where id=?", id);
    drafts.save(USER, id, request(0, "不能推荐自身"));
    kb.updateStatus(drafts.publish(USER, id, 1).documentId(), "READY", 1, null);
    insertCandidate("old", "网络", "READY", 1);
    insertCandidate("tie-b", "VPN", "READY", 2);
    insertCandidate("tie-a", "网络巡检", "READY", 2);
    insertCandidate("best", "vpn 网络", "READY", 1);
    insertCandidate("failed", "网络 VPN", "FAILED", 4);
    insertCandidate("indexing", "网络 VPN", "VECTORIZING", 4);
    insertCandidate("deleted", "网络 VPN", "READY", 4);
    kb.softDeleteDocument(id + "-deleted");
    insertCandidate("draft", "网络 VPN", "READY", 4);
    db.update("update biz_ticket_retrospective set reviewed_by=null, document_id=null where ticket_id=?", id + "-draft");
    insertCandidate("unreviewed", "网络 VPN", "READY", 4);
    db.update("update biz_ticket_retrospective set reviewed_by=null where ticket_id=?", id + "-unreviewed");
    insertCandidate("open", "网络 VPN", "READY", 4);
    db.update("update biz_ticket set status='processing' where id=?", id + "-open");
    var results = similar.find(USER, id);
    assertThat(results).extracting(SimilarTicketService.Match::ticketId)
        .containsExactly(id + "-best", id + "-tie-a", id + "-tie-b");
    assertThat(results.get(0).matchedKeywords()).containsExactly("网络", "vpn");
    assertThat(results.get(0).summary()).isEqualTo("审核后的摘要");
    assertThat(results.get(0).resolution()).isEqualTo("审核后的结论");
    assertThat(new ObjectMapper().writeValueAsString(results)).doesNotContain("内部备注", "内部标题", "网络巡检");
    db.update("update biz_ticket set title='打印机卡纸', status='processing' where id=?", id);
    assertThat(similar.find(USER, id)).isEmpty();
  }

  private void insertCandidate(String suffix, String title, String status, int day) {
    String key = id + "-" + suffix;
    db.update("""
        insert into biz_ticket(id,title,description,status,priority,creator_id,done_at,created_at,updated_at)
        values (?, ?, '内部描述', 'done', 'low', 'u-admin', now(), now(), now())
        """, key, title);
    db.update("""
        insert into kb_document(id,title,file_name,file_type,file_size,storage_path,status,created_by)
        values (?, '复盘', '复盘.md', 'md', 10, 'test.md', ?, 'u-admin')
        """, key, status);
    db.update("""
        insert into biz_ticket_retrospective
          (ticket_id,version,summary,resolution,follow_up,source_json,edited_by,reviewed_by,document_id,updated_at)
        values (?, 2, '审核后的摘要', '审核后的结论', '建议', '内部备注', 'u-admin', 'u-admin', ?, ?)
        """, key, key, java.time.LocalDateTime.of(2026, 1, day, 12, 0));
  }

  @ParameterizedTest
  @ValueSource(strings = {"ticket:view", "agent:task", "kb:view"})
  void similarTicketsRequireAllPermissions(String permission) throws Exception {
    prepareH2();
    doThrow(new BusinessException(403, "已撤权")).when(auth).requirePermission(USER, permission);
    assertThatThrownBy(() -> similar.find(USER, id))
        .isInstanceOfSatisfying(BusinessException.class, ex -> assertThat(ex.getCode()).isEqualTo(403));
  }

  @Test
  void keywordsIgnoreGenericSingleOrRepeatedTerms() {
    assertThat(SimilarTicketService.keywords("TENANT-A 工单 问题 失败 网 #123")).isEmpty();
    assertThat(SimilarTicketService.keywords("VPN访问失败，vpn 网络网络 #7"))
        .containsExactly("vpn", "访问", "网络", "络网");
    assertThat(SimilarTicketService.keywords("甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥")).hasSize(12);
  }

  @Test
  void editConflictAndDuplicatePublication() throws Exception {
    prepareH2();
    exerciseWorkflow();
  }

  @Test
  @EnabledIf("com.novaops.backend.IsolatedMySql#agentEnabled")
  void concurrentPublishMySql() throws Exception {
    prepare(IsolatedMySql.agent());
    exerciseWorkflow();
  }

  private void exerciseWorkflow() throws Exception {
    assertThat(drafts.load(USER, id)).isNull();
    var initial = drafts.save(USER, id, request(0, "初稿"));
    assertThat(initial.status()).isEqualTo("DRAFT");
    assertThat(initial.version()).isEqualTo(1);
    assertThat(initial.sources()).singleElement().satisfies(source -> assertThat(source.remark()).isEqualTo("内部备注"));
    assertThat(drafts.load(USER, id)).isEqualTo(initial);
    assertThat(db.queryForObject("select count(*) from biz_ticket_retrospective where ticket_id=? and document_id is not null",
        Integer.class, id)).isZero();
    verifyNoInteractions(ingestion);

    var edits = concurrent(() -> {
      try {
        return drafts.save(USER, id, request(1, "确认更换网线")).version();
      } catch (BusinessException ex) {
        return ex.getCode();
      }
    });
    assertThat(edits).containsExactlyInAnyOrder(2, 409);
    assertThatThrownBy(() -> drafts.publish(USER, id, 1)).isInstanceOf(BusinessException.class);
    var published = concurrent(() -> drafts.publish(USER, id, 2));
    String document = published.get(0).documentId();
    assertThat(document).isNotBlank();
    assertThat(published).allSatisfy(result -> {
      assertThat(result.documentId()).isEqualTo(document);
      assertThat(result.version()).isEqualTo(3);
      assertThat(result.status()).isEqualTo("PUBLISHED");
    });
    assertThat(drafts.publish(USER, id, 3).documentId()).isEqualTo(document);
    assertThatThrownBy(() -> drafts.save(USER, id, request(3, "覆盖"))).isInstanceOf(BusinessException.class);
    verify(ingestion, times(1)).process(any());
    assertThatThrownBy(() -> documents.replace(USER, document, "更换内容", null))
        .isInstanceOfSatisfying(BusinessException.class, ex -> assertThat(ex.getCode()).isEqualTo(409));
    var metadata = kb.findDocument(document);
    assertThat(metadata.getStatus()).isEqualTo("PARSING");
    assertThat(metadata.getTitle()).doesNotContain(id, "内部标题");
    assertThat(Files.readString(Path.of(metadata.getStoragePath())))
        .contains("确认更换网线", "已恢复", "观察运行状况")
        .doesNotContain(id, sourceId, "内部备注", "内部标题");
    when(auth.hasPermission(USER, "kb:view")).thenReturn(false);
    var hidden = drafts.load(USER, id);
    assertThat(hidden.documentId()).isNull();
    assertThat(hidden.documentStatus()).isNull();
    assertThat(hidden.status()).isEqualTo("PUBLISHED");
  }

  @Test
  void rejectsForgedDuplicateAndStaleSources() throws Exception {
    prepareH2();
    for (var ids : List.of(List.of("forged"), List.of(sourceId, sourceId))) {
      assertThatThrownBy(() -> drafts.save(USER, id, new SaveRequest(0, "摘要", "结果", "建议", ids)))
          .isInstanceOf(BusinessException.class);
    }
    drafts.save(USER, id, request(0, "草稿"));
    db.update("update biz_ticket_timeline set remark = '变更' where id = ?", sourceId);
    assertThatThrownBy(() -> drafts.publish(USER, id, 1)).isInstanceOf(BusinessException.class);
    assertUnpublished();
  }

  @ParameterizedTest
  @ValueSource(strings = {"ticket:view", "agent:task", "ticket:approve", "kb:edit", "kb:view"})
  void requiresCurrentGrants(String grant) throws Exception {
    prepareH2();
    drafts.save(USER, id, request(0, "草稿"));
    doThrow(new BusinessException(403, "已撤权")).when(auth).requirePermission(USER, grant);
    assertThatThrownBy(() -> drafts.publish(USER, id, 1))
        .isInstanceOfSatisfying(BusinessException.class, ex -> assertThat(ex.getCode()).isEqualTo(403));
    assertUnpublished();
  }

  @Test
  void permissionsReloadAfterAcquiringTicketLock() throws Exception {
    prepareH2();
    drafts.save(USER, id, request(0, "草稿"));
    var checks = new java.util.ArrayList<Boolean>();
    org.mockito.Mockito.doAnswer(call -> {
      checks.add(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive());
      if (checks.size() == 2) throw new BusinessException(403, "已撤权");
      return null;
    }).when(auth).requirePermission(USER, "ticket:view");
    assertThatThrownBy(() -> drafts.publish(USER, id, 1)).isInstanceOf(BusinessException.class);
    assertThat(checks).containsExactly(false, true);
    assertUnpublished();
  }

  @Test
  void failedChunkLookupMarksDocumentRetryable() throws Exception {
    var mapper = mock(KbMapper.class);
    var document = new com.novaops.backend.kb.model.KbDocumentRecord();
    document.setId("doc");
    document.setStoragePath(Files.writeString(storage.resolve("document.md"), "复盘").toString());
    when(mapper.listChunks("doc")).thenThrow(new IllegalStateException("读取失败"));
    new KbIngestionService(mapper, null, null, null).process(document);
    verify(mapper).updateStatus("doc", "FAILED", 0, "读取失败");
  }

  @Test
  void failureAfterClaimRestoresFailedStatus() throws Exception {
    var mapper = mock(KbMapper.class);
    var document = new com.novaops.backend.kb.model.KbDocumentRecord();
    document.setId("doc");
    document.setStatus("FAILED");
    document.setStoragePath(Files.writeString(storage.resolve("document.md"), "复盘").toString());
    when(mapper.findDocument("doc")).thenReturn(document).thenThrow(new IllegalStateException("读取失败"));
    when(mapper.claimRetry("doc")).thenReturn(1);
    var service = new KbDocumentService(mapper, auth, null, ingestion, null);
    assertThatThrownBy(() -> service.retry(USER, "doc")).isInstanceOf(BusinessException.class);
    verify(mapper).updateStatus("doc", "FAILED", 0, "解析任务提交失败，请重试");
    verifyNoInteractions(ingestion);
  }

  @Test
  void rollbackRemovesFileAndDocument() throws Exception {
    prepareH2();
    drafts.save(USER, id, request(0, "草稿"));
    db.execute("alter table biz_ticket_retrospective add constraint fail_review check (reviewed_by is null)");
    assertThatThrownBy(() -> drafts.publish(USER, id, 1)).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
    assertUnpublished();
    try (var paths = Files.walk(storage)) {
      assertThat(paths.filter(Files::isRegularFile)).isEmpty();
    }
  }

  @Test
  void rejectedSubmissionCanRetrySameDocument() throws Exception {
    prepareH2();
    drafts.save(USER, id, request(0, "草稿"));
    doThrow(new IllegalStateException("队列满")).doNothing().when(ingestion).process(any());
    var result = drafts.publish(USER, id, 1);
    assertThat(result.documentStatus()).isEqualTo("FAILED");
    assertThat(documents.retry(USER, result.documentId()).getStatus()).isEqualTo("PARSING");
    assertThatThrownBy(() -> documents.retry(USER, result.documentId())).isInstanceOf(BusinessException.class);
    assertThat(drafts.publish(USER, id, 1).documentId()).isEqualTo(result.documentId());
    verify(ingestion, times(2)).process(any());
    kb.softDeleteDocument(result.documentId());
    assertThat(drafts.publish(USER, id, 1).documentStatus()).isEqualTo("DELETED");
  }

  private void assertUnpublished() {
    assertThat(db.queryForObject("select count(*) from kb_document", Integer.class)).isZero();
    assertThat(db.queryForObject("select count(*) from biz_ticket_retrospective where document_id is null", Integer.class))
        .isOne();
    verifyNoInteractions(ingestion);
  }

  private SaveRequest request(int version, String summary) {
    return new SaveRequest(version, summary, "已恢复", "观察运行状况", List.of(sourceId));
  }

  private static <T> List<T> concurrent(Callable<T> action) throws Exception {
    var executor = Executors.newFixedThreadPool(2);
    var start = new CountDownLatch(2);
    Callable<T> task = () -> {
      start.countDown();
      if (!start.await(10, TimeUnit.SECONDS)) throw new AssertionError("并发启动超时");
      return action.call();
    };
    try {
      var one = executor.submit(task);
      var two = executor.submit(task);
      return List.of(one.get(20, TimeUnit.SECONDS), two.get(20, TimeUnit.SECONDS));
    } finally {
      executor.shutdownNow();
    }
  }

  private void prepareH2() throws Exception {
    var ds = new DriverManagerDataSource("jdbc:h2:mem:" + id + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "");
    var sql = new JdbcTemplate(ds);
    sql.execute("create table sys_user(id varchar(64) primary key, display_name varchar(64))");
    String init = Files.readString(Path.of("sql/novaops_init.sql"));
    for (String table : List.of("biz_ticket", "biz_ticket_timeline", "kb_document")) {
      int start = init.indexOf("create table " + table + " (");
      String ddl = init.substring(start, init.indexOf(");", start) + 2);
      sql.execute(ddl.replaceFirst("(?s),\\s*index .*", ")"));
    }
    String migration = Files.readString(Path.of("sql/migration_ticket_retrospective.sql")).strip();
    assertThat(init.replace("\r\n", "\n")).contains(migration.replace("\r\n", "\n"));
    sql.execute(migration);
    sql.execute(migration);
    prepare(ds);
  }

  private void prepare(DataSource ds) throws Exception {
    db = new JdbcTemplate(ds);
    db.update("""
        insert into biz_ticket(id,title,description,status,priority,creator_id,done_at,created_at,updated_at)
        values (?, '内部标题', '故障描述', 'done', 'low', 'u-admin', now(), now(), now())
        """, id);
    db.update("""
        insert into biz_ticket_timeline(id,ticket_id,action,operator_id,remark,from_status,to_status,created_at)
        values (?, ?, 'close', 'u-admin', '内部备注', 'processing', 'done', now())
        """, sourceId, id);
    Configuration configuration = new Configuration();
    configuration.setMapUnderscoreToCamelCase(true);
    configuration.addMapper(TicketRetrospectiveMapper.class);
    var bean = new SqlSessionFactoryBean();
    bean.setDataSource(ds);
    bean.setConfiguration(configuration);
    bean.setMapperLocations(new ClassPathResource("mapper/TicketMapper.xml"), new ClassPathResource("mapper/KbMapper.xml"));
    var template = new SqlSessionTemplate(bean.getObject());
    var tickets = template.getMapper(TicketMapper.class);
    kb = template.getMapper(KbMapper.class);
    similar = new SimilarTicketService(auth, tickets, template.getMapper(TicketRetrospectiveMapper.class));
    var properties = new KbProperties();
    properties.setStoragePath(storage.toString());
    var files = new KbFileStorage(properties);
    when(auth.hasPermission(USER, "kb:view")).thenReturn(true);
    var json = new ObjectMapper();
    var review = new TicketRetrospectiveService(auth, tickets, ChatClient.builder(mock(ChatModel.class)), json);
    documents = new KbDocumentService(kb, auth, files, ingestion, null);
    drafts = new TicketRetrospectiveDraftService(review, template.getMapper(TicketRetrospectiveMapper.class),
        tickets, auth, new KbReviewedDocumentPublisher(files, kb, auth), documents, json,
        new DataSourceTransactionManager(ds));
  }
}
