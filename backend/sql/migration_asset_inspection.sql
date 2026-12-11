create table if not exists biz_asset_inspection (
  id varchar(64) primary key,
  asset_id varchar(64) not null,
  title varchar(100) not null,
  status varchar(16) not null,
  created_by varchar(64) not null,
  created_at datetime(3) not null,
  completed_by varchar(64) null,
  completed_at datetime(3) null,
  ticket_id varchar(64) null,
  unique key uq_inspection_ticket (ticket_id),
  index idx_asset_inspection_history (asset_id, created_at desc, id desc),
  constraint fk_inspection_asset foreign key (asset_id) references biz_asset (id),
  constraint fk_inspection_creator foreign key (created_by) references sys_user (id),
  constraint fk_inspection_operator foreign key (completed_by) references sys_user (id),
  constraint fk_inspection_ticket foreign key (ticket_id) references biz_ticket (id)
);

create table if not exists biz_asset_inspection_item (
  inspection_id varchar(64) not null,
  item_no int not null,
  name varchar(100) not null,
  result varchar(16) null,
  note varchar(500) null,
  primary key (inspection_id, item_no),
  constraint fk_inspection_item foreign key (inspection_id) references biz_asset_inspection (id)
);

start transaction;

insert ignore into sys_permission (id, code, name)
values ('perm-asset-inspect', 'asset:inspect', '执行资产巡检');

set @inspection_permission_added := row_count();

insert ignore into sys_role_permission (role_id, permission_id)
select r.id, p.id
from sys_role r
join sys_permission p on p.code = 'asset:inspect'
where r.id in ('role-admin', 'role-staff') and @inspection_permission_added = 1;

commit;
