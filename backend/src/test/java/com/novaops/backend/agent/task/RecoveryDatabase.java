package com.novaops.backend.agent.task;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.novaops.backend.agent.task.mapper.AgentAuditMapper;
import com.novaops.backend.agent.task.mapper.AgentTaskMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.mybatis.spring.SqlSessionFactoryBean;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;

/** Recreate the application services and MyBatis session factory against the same isolated database. */
final class RecoveryDatabase {
  final DriverManagerDataSource source;
  final JdbcTemplate db;
  final AgentTaskMapper tasks;
  final AgentAuditMapper audits;
  final ConfirmationStore store;
  final RuntimeStore runtime;

  ToolExecutionStore writes(com.novaops.backend.auth.service.AuthService auth) {
    return new ToolExecutionStore(db, new TransactionTemplate(new DataSourceTransactionManager(source)),
        new ObjectMapper(), auth, runtime);
  }

  void expireLease(String id) {
    db.update("update agent_task_lease set lease_until=timestampadd(second,-1,current_timestamp(3)) where task_id=?", id);
  }

  void makeDue(String id) {
    db.update("update agent_task_lease set retry_at=timestampadd(second,-1,current_timestamp(3)) where task_id=?", id);
  }

  static RecoveryDatabase fresh() {
    var source = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID()
        + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "");
    return new RecoveryDatabase(source, true);
  }

  RecoveryDatabase(DriverManagerDataSource source, boolean initialize) {
    this.source = source;
    db = new JdbcTemplate(source);
    try {
      if (initialize) {
        String sql = Files.readString(Path.of("sql/novaops_init.sql"));
        String tables = sql.substring(sql.indexOf("create table agent_task ("), sql.indexOf("create table biz_ticket ("));
        run(tables);
        run(Files.readString(Path.of("sql/migration_agent_recovery.sql")));
        run(Files.readString(Path.of("sql/migration_agent_lease.sql")));
        run(Files.readString(Path.of("sql/migration_agent_confirmation.sql")));
        run(Files.readString(Path.of("sql/migration_agent_execution.sql")));
      }
      var factory = new SqlSessionFactoryBean();
      factory.setDataSource(source);
      var config = new org.apache.ibatis.session.Configuration();
      config.setMapUnderscoreToCamelCase(true);
      factory.setConfiguration(config);
      factory.setMapperLocations(new ClassPathResource("mapper/AgentTaskMapper.xml"),
          new ClassPathResource("mapper/AgentAuditMapper.xml"));
      var session = new SqlSessionTemplate(factory.getObject());
      tasks = session.getMapper(AgentTaskMapper.class);
      audits = session.getMapper(AgentAuditMapper.class);
      runtime = new RuntimeStore(db, new TransactionTemplate(new DataSourceTransactionManager(source)),
          new ObjectMapper());
      store = new ConfirmationStore(db, new TransactionTemplate(new DataSourceTransactionManager(source)),
          new ObjectMapper(), tasks, runtime);
    } catch (Exception ex) {
      throw new IllegalStateException(ex);
    }
  }

  private void run(String sql) {
    for (String statement : sql.split(";")) {
      if (!statement.isBlank()) db.execute(statement);
    }
  }
}
