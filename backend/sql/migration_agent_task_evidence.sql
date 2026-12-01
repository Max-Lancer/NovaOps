-- 已有数据库升级：保存任务工具的完整返回，避免步骤展示截断丢失证据。
create table if not exists agent_task_evidence (
  id varchar(100) primary key,
  task_id varchar(64) not null,
  seq int not null,
  tool_name varchar(100) not null,
  observation_json longtext not null,
  confirmed tinyint not null default 0,
  created_at datetime not null default current_timestamp,
  unique key uk_agent_task_evidence_step (task_id, seq)
);
