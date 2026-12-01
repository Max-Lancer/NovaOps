package com.novaops.backend.ops.ticket.mapper;

import static org.assertj.core.api.Assertions.assertThat;

import com.novaops.backend.ops.ticket.model.TicketDeadline;
import com.novaops.backend.ops.ticket.model.TicketRecord;
import java.io.InputStream;
import java.sql.Connection;
import java.sql.Statement;
import java.time.LocalDateTime;
import org.apache.ibatis.builder.xml.XMLMapperBuilder;
import org.apache.ibatis.datasource.unpooled.UnpooledDataSource;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.apache.ibatis.transaction.jdbc.JdbcTransactionFactory;
import org.junit.jupiter.api.Test;

class TicketDeadlineMapperTest {
  @Test
  void dashboardCountAndTicketPageShareDeadlineBoundary() throws Exception {
    var dataSource = new UnpooledDataSource(
        "org.h2.Driver", "jdbc:h2:mem:ticketdeadline;MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "");
    var configuration = new Configuration(new Environment("test", new JdbcTransactionFactory(), dataSource));
    configuration.setMapUnderscoreToCamelCase(true);
    String resource = "mapper/TicketMapper.xml";
    try (InputStream input = getClass().getClassLoader().getResourceAsStream(resource)) {
      new XMLMapperBuilder(input, configuration, resource, configuration.getSqlFragments()).parse();
    }

    try (Connection connection = dataSource.getConnection(); Statement sql = connection.createStatement()) {
      sql.execute("""
          create table biz_ticket (
            id varchar(64) primary key, title varchar(100), description varchar(100), status varchar(20),
            priority varchar(20), assignee_id varchar(40), claimant_id varchar(40), creator_id varchar(40),
            due_date timestamp, created_at timestamp, updated_at timestamp, done_at timestamp
          )
          """);
      sql.execute("create table sys_user (id varchar(40) primary key, display_name varchar(40))");
      sql.execute("""
          insert into biz_ticket (id, status, due_date) values
            ('oldest', 'review', '2026-06-30 08:00:00'),
            ('overdue', 'pending', '2026-07-01 08:59:59'),
            ('now', 'processing', '2026-07-01 09:00:00'),
            ('soon', 'claiming', '2026-07-02 08:59:59'),
            ('tomorrow', 'pending', '2026-07-02 09:00:00'),
            ('closed', 'done', '2026-07-01 08:59:59'),
            ('unscheduled', 'pending', null)
          """);
    }

    try (var session = new SqlSessionFactoryBuilder().build(configuration).openSession()) {
      var mapper = session.getMapper(TicketMapper.class);
      var asOf = LocalDateTime.parse("2026-07-01T09:00:00");
      var overdue = TicketDeadline.forFilter("overdue", asOf);
      var soon = TicketDeadline.forFilter("due-soon", asOf);
      assertThat(mapper.countTickets(null, null, null, null, null, overdue)).isEqualTo(2);
      assertThat(mapper.queryTickets(null, null, null, null, null, overdue, 0, 10))
          .extracting(TicketRecord::getId).containsExactly("oldest", "overdue");
      assertThat(mapper.countTickets(null, null, null, null, null, soon)).isEqualTo(2);
      assertThat(mapper.queryTickets(null, null, null, null, null, soon, 0, 10))
          .extracting(TicketRecord::getId).containsExactly("now", "soon");
    }
  }
}
