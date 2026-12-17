package com.novaops.backend;

import java.nio.file.Path;
import org.springframework.core.io.FileSystemResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.testcontainers.containers.MySQLContainer;

/** Opt in with -Dnovaops.mysql.container=true. Never initialize an externally supplied schema. */
public final class IsolatedMySql {
  private static final boolean CONTAINER = Boolean.getBoolean("novaops.mysql.container");
  private static final String AGENT = "NOVAOPS_AGENT_TEST_MYSQL_";
  private static final String CHAT = "NOVAOPS_TICKET_CHAT_MYSQL_";

  private IsolatedMySql() {}

  public static boolean agentEnabled() { return enabled(AGENT); }
  public static boolean chatEnabled() { return enabled(CHAT); }

  private static boolean enabled(String prefix) {
    String url = System.getenv(prefix + "URL");
    return CONTAINER || (url != null && url.startsWith("jdbc:mysql:"));
  }

  public static DriverManagerDataSource agent() { return source(AGENT); }
  public static DriverManagerDataSource chat() { return source(CHAT); }

  private static DriverManagerDataSource source(String prefix) {
    if (CONTAINER) return Holder.SOURCE;
    return new DriverManagerDataSource(System.getenv(prefix + "URL"),
        System.getenv(prefix + "USER"), System.getenv(prefix + "PASSWORD"));
  }

  public static void configureChild(ProcessBuilder process) {
    var db = agent();
    process.environment().put(AGENT + "URL", db.getUrl());
    process.environment().put(AGENT + "USER", db.getUsername());
    process.environment().put(AGENT + "PASSWORD", db.getPassword());
  }

  // One database per test JVM. The crash-test child only inherits the connection settings.
  private static final class Holder {
    private static final MySQLContainer<?> MYSQL = new MySQLContainer<>("mysql:8.0.45")
        .withDatabaseName("novaops_test").withUrlParam("allowPublicKeyRetrieval", "true")
        .withUrlParam("serverTimezone", "Asia/Shanghai");
    private static final DriverManagerDataSource SOURCE = initialize();

    private static DriverManagerDataSource initialize() {
      MYSQL.start();
      Runtime.getRuntime().addShutdownHook(new Thread(MYSQL::stop));
      var source = new DriverManagerDataSource(MYSQL.getJdbcUrl(), MYSQL.getUsername(), MYSQL.getPassword());
      var db = new JdbcTemplate(source);
      var init = new FileSystemResource(Path.of("sql/novaops_init.sql"));
      var migration = new FileSystemResource(Path.of("sql/migration_agent_recovery.sql"));
      new ResourceDatabasePopulator(init).execute(source);
      // Simulate an older schema, repeat the upgrade, roll back a failed transaction, then
      // check that the previous version can still read its data with the new table retained.
      db.execute("drop table agent_task_event");
      db.update("insert into agent_task(id,user_id,goal,status) values('upgrade','test','upgrade','DONE')");
      new ResourceDatabasePopulator(migration, migration).execute(source);
      var tx = new org.springframework.transaction.support.TransactionTemplate(
          new org.springframework.jdbc.datasource.DataSourceTransactionManager(source));
      tx.executeWithoutResult(status -> {
        db.update("insert into agent_task_event(task_id,event_version,event_type) values('upgrade',1,'DONE')");
        status.setRollbackOnly();
      });
      if (!"DONE".equals(db.queryForObject("select status from agent_task where id='upgrade'", String.class))
          || db.queryForObject("select count(*) from agent_task_event", Integer.class) != 0) {
        throw new IllegalStateException("Agent migration or transaction rollback failed");
      }
      db.update("delete from agent_task where id='upgrade'");
      return source;
    }
  }
}
