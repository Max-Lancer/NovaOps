package com.novaops.backend.ops.ticket.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.novaops.backend.auth.model.UserRecord;
import com.novaops.backend.auth.service.AuthService;
import com.novaops.backend.common.exception.BusinessException;
import com.novaops.backend.common.security.CurrentSession;
import com.novaops.backend.ops.ticket.dto.SendTicketMessageRequest;
import com.novaops.backend.ops.ticket.dto.TicketActionRequest;
import com.novaops.backend.ops.ticket.mapper.TicketMapper;
import com.novaops.backend.ops.ticket.mapper.TicketMessageMapper;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import javax.sql.DataSource;
import org.apache.ibatis.session.SqlSessionFactory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.mybatis.spring.SqlSessionFactoryBean;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

@EnabledIfEnvironmentVariable(named = "NOVAOPS_TICKET_CHAT_MYSQL_URL", matches = "jdbc:mysql:.+")
class TicketMessageMySqlTest {
  private static final CurrentSession CREATOR = new CurrentSession("u-admin", "admin", "报修人");
  private static final CurrentSession OLD = new CurrentSession("u-staff", "staff", "原处理人");
  private static final CurrentSession NEXT = new CurrentSession("u-tom", "tom", "新处理人");

  @Test
  void transferAheadOfOldAssigneeSendDeniesWriteAndKeepsHistory() throws Exception {
    try (var context = new AnnotationConfigApplicationContext(DatabaseConfig.class)) {
      var service = context.getBean(TicketMessageService.class);
      String ticketId = insertProcessingTicket(context);
      var history = service.send(CREATOR, ticketId, request("报修补充"));
      try {
        runAfterLock(context, ticketId,
            () -> transfer(context, ticketId),
            () -> service.send(OLD, ticketId, request("原处理人不应再写入")));
        throw new AssertionError("转派后仍允许原处理人写入");
      } catch (ExecutionException error) {
        assertThat(error.getCause()).isInstanceOfSatisfying(
            BusinessException.class, cause -> assertThat(cause.getCode()).isEqualTo(404));
      }
      assertThat(service.list(NEXT, ticketId, null, null, 30).messages()).containsExactly(history);
      assertThatThrownBy(() -> service.list(OLD, ticketId, null, null, 30))
          .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getCode()).isEqualTo(404));
    }
  }

  @Test
  void sendAheadOfTransferPersistsOneMessageForTheNewAssignee() throws Exception {
    try (var context = new AnnotationConfigApplicationContext(DatabaseConfig.class)) {
      var service = context.getBean(TicketMessageService.class);
      String ticketId = insertProcessingTicket(context);
      var draft = request("请补充 E806 错误码");
      runAfterLock(context, ticketId, () -> {
        var first = service.send(OLD, ticketId, draft);
        assertThat(service.send(OLD, ticketId, draft)).isEqualTo(first);
      }, () -> {
        transfer(context, ticketId);
        return null;
      });
      var page = service.list(NEXT, ticketId, null, 0L, 30);
      assertThat(page.messages()).singleElement().satisfies(message -> {
        assertThat(message.content()).isEqualTo(draft.content());
        assertThat(message.authorId()).isEqualTo(OLD.getUserId());
      });
      assertThat(page.hasMore()).isFalse();
    }
  }

  @Test
  void summariesPreserveReadCursorAndDistinguishHandoffFromUnread() {
    try (var context = new AnnotationConfigApplicationContext(DatabaseConfig.class)) {
      var service = context.getBean(TicketMessageService.class);
      String id = insertProcessingTicket(context);
      var first = service.send(OLD, id, request("请补充日志"));
      var second = service.send(OLD, id, request("请补充时间"));
      service.markRead(CREATOR, id, second.id());
      service.markRead(CREATOR, id, first.id());
      assertThat(service.summaries(CREATOR, List.of(id)).get(0).unreadCount()).isZero();

      transfer(context, id);
      assertThat(service.summaries(OLD, List.of(id))).isEmpty();
      var handoff = service.summaries(NEXT, List.of(id)).get(0);
      assertThat(handoff.handoffPending()).isTrue();
      assertThat(handoff.unreadCount()).isZero();

      var after = service.send(CREATOR, id, request("错误码 E806"));
      assertThat(service.summaries(NEXT, List.of(id)).get(0).unreadCount()).isEqualTo(1);
      service.markRead(NEXT, id, after.id());
      var acknowledged = service.summaries(NEXT, List.of(id)).get(0);
      assertThat(acknowledged.handoffPending()).isFalse();
      assertThat(acknowledged.unreadCount()).isZero();
    }
  }

  @Test
  void emitsConversationChangeOnlyForCommittedMessages() {
    try (var context = new AnnotationConfigApplicationContext(DatabaseConfig.class)) {
      var messages = context.getBean(TicketMessageService.class);
      var probe = context.getBean(NotificationProbe.class);
      var transaction = new TransactionTemplate(context.getBean(DataSourceTransactionManager.class));
      String id = insertProcessingTicket(context);

      transaction.executeWithoutResult(status -> {
        messages.send(OLD, id, request("这次发送随后回滚"));
        assertThat(probe.latest).isNull();
        status.setRollbackOnly();
      });
      assertThat(probe.latest).isNull();
      assertThat(messages.list(CREATOR, id, null, null, 30).messages()).isEmpty();

      messages.send(OLD, id, request("发送成功"));
      assertThat(probe.latest.userIds()).containsExactlyInAnyOrder(OLD.getUserId(), CREATOR.getUserId());
    }
  }

  private static class NotificationProbe {
    private TicketConversationChanged latest;

    @TransactionalEventListener
    void change(TicketConversationChanged event) {
      latest = event;
    }
  }

  private static void runAfterLock(
      AnnotationConfigApplicationContext context, String id, Runnable first, Callable<?> second) throws Exception {
    var pool = Executors.newSingleThreadExecutor();
    var started = new CountDownLatch(1);
    try {
      var transaction = new TransactionTemplate(context.getBean(DataSourceTransactionManager.class));
      var competing = transaction.execute(status -> {
        assertThat(context.getBean(TicketMapper.class).lockTicket(id)).isNotNull();
        var future = pool.submit(() -> {
          started.countDown();
          return second.call();
        });
        try {
          assertThat(started.await(4, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException error) {
          Thread.currentThread().interrupt();
          throw new AssertionError(error);
        }
        assertThrows(TimeoutException.class, () -> future.get(250, TimeUnit.MILLISECONDS));
        first.run();
        return future;
      });
      competing.get(6, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
    }
  }

  private static String insertProcessingTicket(AnnotationConfigApplicationContext context) {
    String id = "chat-test-" + UUID.randomUUID();
    var jdbc = new JdbcTemplate(context.getBean(DataSource.class));
    jdbc.update("""
        insert into biz_ticket
          (id, title, description, status, priority, creator_id, assignee_id, created_at, updated_at)
        values (?, '测试工单', '测试描述', 'processing', 'medium', ?, ?, current_timestamp, current_timestamp)
        """, id, CREATOR.getUserId(), OLD.getUserId());
    return id;
  }

  private static void transfer(AnnotationConfigApplicationContext context, String id) {
    var request = new TicketActionRequest();
    request.setAction("transfer");
    request.setAssigneeId(NEXT.getUserId());
    context.getBean(TicketService.class).action(CREATOR, id, request);
  }

  private static SendTicketMessageRequest request(String text) {
    return new SendTicketMessageRequest(UUID.randomUUID().toString(), text);
  }

  @Configuration(proxyBeanMethods = false)
  @EnableTransactionManagement
  static class DatabaseConfig {
    @Bean
    NotificationProbe notifications() {
      return new NotificationProbe();
    }

    @Bean
    DataSource dataSource() {
      return new DriverManagerDataSource(System.getenv("NOVAOPS_TICKET_CHAT_MYSQL_URL"),
          System.getenv("NOVAOPS_TICKET_CHAT_MYSQL_USER"), System.getenv("NOVAOPS_TICKET_CHAT_MYSQL_PASSWORD"));
    }

    @Bean
    DataSourceTransactionManager transactionManager(DataSource dataSource) {
      return new DataSourceTransactionManager(dataSource);
    }

    @Bean
    SqlSessionTemplate sqlSession(DataSource dataSource) throws Exception {
      var factory = new SqlSessionFactoryBean();
      factory.setDataSource(dataSource);
      var settings = new org.apache.ibatis.session.Configuration();
      settings.setMapUnderscoreToCamelCase(true);
      factory.setConfiguration(settings);
      factory.setMapperLocations(new ClassPathResource("mapper/TicketMapper.xml"),
          new ClassPathResource("mapper/TicketMessageMapper.xml"));
      SqlSessionFactory sessionFactory = factory.getObject();
      return new SqlSessionTemplate(sessionFactory);
    }

    @Bean
    TicketMapper ticketMapper(SqlSessionTemplate sqlSession) {
      return sqlSession.getMapper(TicketMapper.class);
    }

    @Bean
    TicketMessageMapper ticketMessageMapper(SqlSessionTemplate sqlSession) {
      return sqlSession.getMapper(TicketMessageMapper.class);
    }

    @Bean
    TicketMessageService ticketMessageService(TicketMapper ticketMapper, TicketMessageMapper messageMapper,
        ApplicationEventPublisher events) {
      return new TicketMessageService(ticketMapper, messageMapper, events);
    }

    @Bean
    TicketService ticketService(TicketMapper ticketMapper, ApplicationEventPublisher events) {
      var auth = mock(AuthService.class);
      var user = new UserRecord();
      user.setId(NEXT.getUserId());
      when(auth.requireEnabledUser(NEXT.getUserId())).thenReturn(user);
      return new TicketService(ticketMapper, auth, mock(TicketAttachmentStorage.class), events);
    }
  }
}
