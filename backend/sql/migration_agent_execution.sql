-- MySQL 8. Apply after migration_agent_confirmation.sql.
create table if not exists agent_task_runtime (
  task_id varchar(64) primary key,
  schema_version int not null,
  state_json mediumtext not null,
  state_hash char(64) not null,
  updated_at datetime(3) not null default current_timestamp(3)
);

-- Receipts are inserted only on success, in the same transaction as the ticket write.
create table if not exists agent_tool_execution (
  task_id varchar(64) not null,
  step_id varchar(64) not null,
  tool_name varchar(100) not null,
  snapshot_hash char(64) not null,
  result_json mediumtext not null,
  result_hash char(64) not null,
  finished_at datetime(3) not null default current_timestamp(3),
  primary key (task_id, step_id)
);
