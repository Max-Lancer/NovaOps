create table if not exists biz_ticket_retrospective (
  ticket_id varchar(64) primary key,
  version int not null,
  summary text not null,
  resolution text not null,
  follow_up text not null,
  source_json text not null,
  edited_by varchar(64) not null,
  reviewed_by varchar(64) null,
  document_id varchar(64) null unique,
  updated_at datetime(3) not null,
  constraint fk_retrospective_ticket foreign key (ticket_id) references biz_ticket(id),
  constraint fk_retrospective_document foreign key (document_id) references kb_document(id)
);
