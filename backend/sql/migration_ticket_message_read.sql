create table if not exists biz_ticket_message_read (
  ticket_id varchar(64) not null,
  user_id varchar(64) not null,
  last_read_id bigint not null default 0,
  handoff_pending boolean not null default false,
  primary key (ticket_id, user_id),
  constraint fk_ticket_message_read_ticket foreign key (ticket_id) references biz_ticket (id),
  constraint fk_ticket_message_read_user foreign key (user_id) references sys_user (id)
);
