-- MySQL 8. One immutable checkpoint per confirmation, retained after the decision.
create table if not exists agent_task_checkpoint (
  task_id varchar(64) not null,
  step_id varchar(64) not null,
  schema_version int not null,
  state_json mediumtext not null,
  created_at datetime(3) not null default current_timestamp(3),
  primary key (task_id, step_id)
);

create table if not exists agent_task_confirmation (
  id varchar(64) primary key,
  task_id varchar(64) not null,
  step_id varchar(64) not null,
  user_id varchar(64) not null,
  snapshot_hash char(64) not null,
  status varchar(20) not null,
  expires_at datetime(3) not null,
  decided_at datetime(3) null,
  unique key uk_confirmation_step (task_id, step_id),
  index idx_confirmation_pending (task_id, status),
  index idx_confirmation_expiry (status, expires_at)
);
