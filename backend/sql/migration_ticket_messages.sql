create table if not exists biz_ticket_message (
  id bigint not null auto_increment primary key,
  ticket_id varchar(64) not null,
  author_id varchar(64) not null,
  client_message_id char(36) not null,
  content varchar(2000) not null,
  created_at datetime(3) not null,
  index idx_ticket_message_history (ticket_id, id),
  unique key uq_ticket_message_client (ticket_id, author_id, client_message_id),
  constraint fk_ticket_message_ticket foreign key (ticket_id) references biz_ticket (id),
  constraint fk_ticket_message_author foreign key (author_id) references sys_user (id)
);
