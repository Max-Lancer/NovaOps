create table if not exists agent_task_event (
  task_id varchar(64) not null,
  event_version bigint not null,
  event_type varchar(32) not null,
  step_id varchar(64),
  retry_reason varchar(32),
  created_at datetime(3) not null default current_timestamp(3),
  primary key (task_id, event_version),
  index idx_task_event_type (task_id, event_type)
);
