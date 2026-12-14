create table if not exists agent_task_lease (
  task_id varchar(64) primary key,
  worker_id varchar(64),
  lease_epoch bigint not null default 0,
  lease_until datetime(3),
  retry_count int not null default 0,
  retry_at datetime(3),
  retry_reason varchar(32)
);
