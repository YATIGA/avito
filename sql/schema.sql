-- Avito Discs. Выполнить один раз в новом проекте Supabase.
-- Все записи изменяются только функцией ledger_write, в одной транзакции.
begin;

create table public.employees (
  id bigint generated always as identity primary key,
  name text not null unique check (length(btrim(name)) > 0),
  active boolean not null default true,
  version integer not null default 1
);

create table public.games (
  code text primary key check (code = upper(btrim(code)) and length(code) > 0),
  platform text not null check (platform in ('PS2','PS3','PS4','PSP','PS Vita')),
  name_en text not null check (length(btrim(name_en)) > 0),
  name_ru text,
  localization text check (localization in ('ru','sub','en')),
  max_buy numeric(12,2) check (max_buy >= 0),
  avg_buy numeric(12,2) check (avg_buy >= 0),
  min_sell numeric(12,2) check (min_sell >= 0),
  avg_sell numeric(12,2) check (avg_sell >= 0),
  version integer not null default 1
);

-- Одна строка = один физический экземпляр, приобретённый до начала учёта.
create table public.opening_stock (
  id bigint generated always as identity primary key,
  game_code text not null references public.games(code) on update cascade on delete restrict,
  condition text not null check (condition in ('used','new')),
  owner_id bigint not null references public.employees(id) on delete restrict,
  price numeric(12,2) not null check (price >= 0),
  version integer not null default 1
);

-- Внутренний порядок фактического движения в пределах дня.
create sequence public.stock_event_seq;

create table public.operations (
  id bigint generated always as identity primary key,
  deal_date date not null check (deal_date <= current_date),
  kind text not null check (kind in ('buy','sell')),
  actor_id bigint not null references public.employees(id) on delete restrict,
  owner_id bigint not null references public.employees(id) on delete restrict,
  partner_id bigint references public.employees(id) on delete restrict,
  condition text not null check (condition in ('used','new')),
  game_code text not null references public.games(code) on update cascade on delete restrict,
  price numeric(12,2) not null check (price >= 0),
  method text not null check (method in ('delivery','meeting')),
  status text not null check (status in ('reserved','delivery','done','cancelled')),
  stock_order bigint not null unique default nextval('public.stock_event_seq'),
  version integer not null default 1,
  check (method = 'delivery' or status <> 'delivery'),
  check (
    (kind = 'buy' and owner_id = actor_id and partner_id is null)
    or (kind = 'sell' and actor_id = owner_id and partner_id is null)
    or (kind = 'sell' and actor_id <> owner_id and partner_id is not null and partner_id = owner_id)
  )
);

-- Служебная таблица: один физический экземпляр не может участвовать
-- в двух отправленных/завершённых продажах. FIFO хранит фактическую себестоимость.
create table public.sale_allocations (
  sale_id bigint primary key references public.operations(id) on delete cascade,
  opening_id bigint unique references public.opening_stock(id) on delete restrict,
  purchase_id bigint unique references public.operations(id) on delete restrict,
  cost numeric(12,2) not null check (cost >= 0),
  check (num_nonnulls(opening_id, purchase_id) = 1)
);

-- Журнал успешных изменений: доступен владельцу базы через SQL Editor.
-- Работники не могут изменить или удалить журнал через API.
create table public.audit_log (
  id bigint generated always as identity primary key,
  changed_at timestamptz not null default now(),
  auth_user_id uuid not null,
  entity text not null,
  action text not null,
  old_key text,
  new_key text,
  prior_version integer,
  payload jsonb
);

create index opening_lookup on public.opening_stock(game_code, condition, owner_id, id);
create index operation_lookup on public.operations(game_code, condition, owner_id, deal_date, stock_order);
create index operation_status on public.operations(kind, status, deal_date, id);

-- Непроданные товары (отправленные уже недоступны для повторной продажи).
alter table public.operations add column contact text;
alter table public.operations drop constraint operations_status_check;
alter table public.operations add constraint operations_status_check check(status in ('reserved','delivery','done','cancelled','returning','returned'));
create table public.disc_events(
 id bigint generated always as identity primary key,
 day date not null default current_date,
 type text not null check(type in ('loss','pay','returning','returned')),
 person bigint references public.employees, other bigint references public.employees,
 amount numeric(12,2) check(amount>=0),
 op bigint references public.operations,
 source text, copy bigint, code text references public.games on update cascade,
 state text, event_order bigint default nextval('public.stock_event_seq'),
 unique(op,type)
);
alter table public.disc_events enable row level security;
revoke all on public.disc_events from public,anon,authenticated;
create unique index lost_once on public.disc_events(source,copy) where type='loss';
create view public.available_copies with (security_invoker = true) as
select 'opening'::text as source, s.id as source_id, s.game_code, s.condition, s.owner_id, s.price as cost
from public.opening_stock s
where not exists (select 1 from public.sale_allocations a where a.opening_id = s.id) and not exists (select 1 from public.disc_events e where e.source='opening' and e.copy=s.id and e.type='loss')
union all
select 'purchase', p.id, p.game_code, p.condition, p.owner_id, p.price
from public.operations p
where p.kind = 'buy' and p.status = 'done'
  and not exists (select 1 from public.sale_allocations a where a.purchase_id = p.id) and not exists (select 1 from public.disc_events e where e.source='purchase' and e.copy=p.id and e.type='loss');

create view public.stock_by_owner with (security_invoker = true) as
select game_code, condition, owner_id, count(*)::integer as quantity, sum(cost) as value
from public.available_copies
group by game_code, condition, owner_id;

-- Бронирования мягкие: недостающие экземпляры распределяются по очереди
-- (дата брони, id). При отправке/продаже проверка жёсткая.
create view public.urgent_purchases with (security_invoker = true) as
select r.id as operation_id, r.game_code, r.condition, r.owner_id, r.deal_date
from (
  select o.*, row_number() over (
    partition by game_code, condition, owner_id order by deal_date, id
  ) as queue_number
  from public.operations o where kind = 'sell' and status = 'reserved'
) r
left join public.stock_by_owner s using (game_code, condition, owner_id)
where r.queue_number > coalesce(s.quantity, 0);

-- Пересчёт FIFO после каждой правки истории. Продажа может использовать только
-- начальный остаток или завершённую покупку, совершённую раньше неё.
-- Если проблема обнаружена, вся транзакция откатится.
create or replace function public.rebuild_allocations() returns void
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  sale public.operations%rowtype;
  item record;
begin
  delete from public.sale_allocations as alloc
  using public.operations as op
  where alloc.sale_id = op.id;
  if exists(select 1 from public.disc_events e where type='loss' and not exists(
    select 1 from public.available_copies q where false
    union all select 1 from public.opening_stock x where e.source='opening' and x.id=e.copy and x.price=e.amount and x.owner_id=e.person and x.game_code=e.code and x.condition=e.state
    union all select 1 from public.operations x where e.source='purchase' and x.id=e.copy and x.kind='buy' and x.status='done' and x.price=e.amount and x.owner_id=e.person and x.game_code=e.code and x.condition=e.state
  )) then raise exception 'Экземпляр уже списан';end if;
  for sale in
    select * from public.operations
    where kind = 'sell' and status in ('delivery','done','returning')
    order by deal_date, stock_order
  loop
    select c.source, c.source_id, c.cost into item
    from (
      select 0 as priority, 'opening'::text as source, s.id as source_id,
             date '0001-01-01' as acquired, s.id as event_order, s.price as cost
      from public.opening_stock s
      where s.game_code = sale.game_code and s.condition = sale.condition
        and s.owner_id = sale.owner_id
        and not exists (select 1 from public.sale_allocations a where a.opening_id = s.id) and not exists (select 1 from public.disc_events e where e.source='opening' and e.copy=s.id and e.type='loss') and not exists (select 1 from public.disc_events e where e.source='opening' and e.copy=s.id and e.type='returned' and (sale.deal_date,sale.stock_order)<(e.day,e.event_order))
      union all
      select 1, 'purchase', p.id, p.deal_date, p.stock_order, p.price
      from public.operations p
      where p.kind = 'buy' and p.status = 'done'
        and p.game_code = sale.game_code and p.condition = sale.condition
        and p.owner_id = sale.owner_id
        and (p.deal_date, p.stock_order) < (sale.deal_date, sale.stock_order)
        and not exists (select 1 from public.sale_allocations a where a.purchase_id = p.id) and not exists (select 1 from public.disc_events e where e.source='purchase' and e.copy=p.id and e.type='loss') and not exists (select 1 from public.disc_events e where e.source='purchase' and e.copy=p.id and e.type='returned' and (sale.deal_date,sale.stock_order)<(e.day,e.event_order))
    ) c
    order by c.priority, c.acquired, c.event_order
    limit 1;

    if not found then
      raise exception 'Недостаточно дисков % на дату % для операции №%. Проверьте владельца, состояние и дату покупки.',
        sale.game_code, sale.deal_date, sale.id;
    end if;
    insert into public.sale_allocations(sale_id, opening_id, purchase_id, cost)
    values (sale.id,
            case when item.source = 'opening' then item.source_id end,
            case when item.source = 'purchase' then item.source_id end,
            item.cost);
  end loop;
end;
$$;

-- Единый API изменений. Никакого SQL из браузера, только разрешённые поля.
-- Все сотрудники равноправны, но должны войти в Supabase Auth.
-- Общая транзакционная блокировка проста и достаточна для небольшого бизнеса.
-- Версия строки предотвращает потерю изменений при параллельном редактировании.
create or replace function public.ledger_write(
  p_table text, p_action text, p_data jsonb default '{}'::jsonb,
  p_id text default null, p_version integer default null
) returns void
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  n integer;
  code_new text;
  affected_key text;
begin
  if auth.uid() is null then raise exception 'Необходимо войти в систему.'; end if;
  if p_table not in ('games','employees','opening_stock','operations')
     or p_action not in ('insert','update','delete') then
    raise exception 'Недопустимая операция.';
  end if;
  if p_action <> 'insert' and (p_id is null or p_version is null) then
    raise exception 'Не указана версия записи.';
  end if;

  -- Блокировка до чтения/изменения данных. Следующая транзакция ждёт commit.
  perform pg_advisory_xact_lock(487202601);

  affected_key := case when p_action = 'delete' then null else p_id end;

  if p_table='operations' then
    if p_action<>'delete' and (p_data->>'status') in ('returned','returning') then raise exception 'Используйте кнопку возврата';end if;
    if p_action<>'insert' and exists(select 1 from public.disc_events where op=p_id::bigint) then raise exception 'Операция связана с возвратом';end if;
  end if;
  -- Освободить производные ссылки перед изменением истории.
  -- При ошибке удаление тоже откатывается.
  if p_table in ('operations','opening_stock') and p_action='delete' then
    delete from public.sale_allocations
    where (p_table='operations' and purchase_id=p_id::bigint)
       or (p_table='opening_stock' and opening_id=p_id::bigint);
  end if;

  if p_table = 'games' then
    code_new := upper(btrim(p_data->>'code'));
    if p_action = 'insert' then
      insert into public.games(code,platform,name_en,name_ru,localization,max_buy,avg_buy,min_sell,avg_sell)
      values(code_new,p_data->>'platform',btrim(p_data->>'name_en'),nullif(btrim(p_data->>'name_ru'),''),
        nullif(p_data->>'localization',''),(p_data->>'max_buy')::numeric,(p_data->>'avg_buy')::numeric,
        (p_data->>'min_sell')::numeric,(p_data->>'avg_sell')::numeric) returning code into affected_key;
    elsif p_action = 'update' then
      update public.games set code=code_new, platform=p_data->>'platform',name_en=btrim(p_data->>'name_en'),
        name_ru=nullif(btrim(p_data->>'name_ru'),''),localization=nullif(p_data->>'localization',''),
        max_buy=(p_data->>'max_buy')::numeric,avg_buy=(p_data->>'avg_buy')::numeric,
        min_sell=(p_data->>'min_sell')::numeric,avg_sell=(p_data->>'avg_sell')::numeric,version=version+1
      where code=p_id and version=p_version returning code into affected_key;
    else
      delete from public.games where code=p_id and version=p_version;
    end if;
  elsif p_table = 'employees' then
    if p_action = 'insert' then
      insert into public.employees(name,active) values(btrim(p_data->>'name'),coalesce((p_data->>'active')::boolean,true)) returning id::text into affected_key;
    elsif p_action = 'update' then
      update public.employees set name=btrim(p_data->>'name'),active=coalesce((p_data->>'active')::boolean,true),
        version=version+1 where id=p_id::bigint and version=p_version;
    else
      delete from public.employees where id=p_id::bigint and version=p_version;
    end if;
  elsif p_table = 'opening_stock' then
    if p_action = 'insert' then
      insert into public.opening_stock(game_code,condition,owner_id,price)
      values(p_data->>'game_code',p_data->>'condition',(p_data->>'owner_id')::bigint,(p_data->>'price')::numeric) returning id::text into affected_key;
    elsif p_action = 'update' then
      update public.opening_stock set game_code=p_data->>'game_code',condition=p_data->>'condition',
        owner_id=(p_data->>'owner_id')::bigint,price=(p_data->>'price')::numeric,version=version+1
      where id=p_id::bigint and version=p_version;
    else
      delete from public.opening_stock where id=p_id::bigint and version=p_version;
    end if;
  elsif p_table = 'operations' then
    if p_action = 'insert' then
      insert into public.operations(contact,deal_date,kind,actor_id,owner_id,partner_id,condition,game_code,price,method,status)
      values(p_data->>'contact',(p_data->>'deal_date')::date,p_data->>'kind',(p_data->>'actor_id')::bigint,
        (p_data->>'owner_id')::bigint,(p_data->>'partner_id')::bigint,p_data->>'condition',
        p_data->>'game_code',(p_data->>'price')::numeric,p_data->>'method',p_data->>'status') returning id::text into affected_key;
    elsif p_action = 'update' then
      update public.operations set contact=p_data->>'contact',deal_date=(p_data->>'deal_date')::date,kind=p_data->>'kind',
        actor_id=(p_data->>'actor_id')::bigint,owner_id=(p_data->>'owner_id')::bigint,
        partner_id=(p_data->>'partner_id')::bigint,condition=p_data->>'condition',game_code=p_data->>'game_code',
        price=(p_data->>'price')::numeric,method=p_data->>'method',status=p_data->>'status',
        stock_order=case
          when ((p_data->>'kind' = 'buy' and p_data->>'status' = 'done')
                or (p_data->>'kind' = 'sell' and p_data->>'status' in ('delivery','done')))
               and (kind <> p_data->>'kind'
                    or not ((kind = 'buy' and status = 'done')
                            or (kind = 'sell' and status in ('delivery','done'))))
          then nextval('public.stock_event_seq') else stock_order end,
        version=version+1
      where id=p_id::bigint and version=p_version;
    else
      delete from public.operations where id=p_id::bigint and version=p_version;
    end if;
  end if;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'Запись уже изменена или удалена другим сотрудником. Обновите данные.'; end if;

  if p_table in ('operations','opening_stock') then
    perform public.rebuild_allocations();
  end if;
  insert into public.audit_log(auth_user_id,entity,action,old_key,new_key,prior_version,payload)
  values(auth.uid(),p_table,p_action,p_id,affected_key,p_version,p_data);
end;
$$;

-- Единый согласованный снимок базы. Без ограничения числа строк REST-таблицы.

create function public.ledger_snapshot() returns jsonb
language sql stable security definer
set search_path = pg_catalog, public
as $$
  select case when auth.uid() is null then null else jsonb_build_object(
    'events',coalesce((select jsonb_agg(e order by e.id desc) from public.disc_events e),'[]'::jsonb),
    'copies',coalesce((select jsonb_agg(to_jsonb(q)||jsonb_build_object('price',q.cost,'deal_date',o.deal_date)) from public.available_copies q left join public.operations o on q.source='purchase' and q.source_id=o.id),'[]'::jsonb),
    'games', coalesce((select jsonb_agg(g order by g.platform,g.name_en,g.code) from public.games g),'[]'::jsonb),
    'employees', coalesce((select jsonb_agg(e order by e.name) from public.employees e),'[]'::jsonb),
    'opening_stock', coalesce((select jsonb_agg(s order by s.id desc) from public.opening_stock s),'[]'::jsonb),
    'operations', coalesce((select jsonb_agg(o order by o.deal_date desc,o.id desc) from public.operations o),'[]'::jsonb),
    'allocations', coalesce((select jsonb_agg(a order by a.sale_id) from public.sale_allocations a),'[]'::jsonb),
    'stock', coalesce((select jsonb_agg(s order by s.game_code,s.condition,s.owner_id) from public.stock_by_owner s),'[]'::jsonb),
    'urgent', coalesce((select jsonb_agg(u order by u.deal_date,u.operation_id) from public.urgent_purchases u),'[]'::jsonb)
  ) end;
$$;

create function public.disc_event(item jsonb) returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 t text:=item->>'type'; a bigint:=(item->>'person')::bigint; b bigint:=(item->>'other')::bigint;
 v numeric(12,2):=(item->>'amount')::numeric; debt numeric; c record; o public.operations%rowtype;
 src text; cid bigint;
begin
 if auth.uid() is null then raise exception 'Требуется вход'; end if;
 perform pg_advisory_xact_lock(487202601);
 if t='pay' then
 select coalesce(sum(case when x.actor_id=a then 1 else -1 end*(x.price-trunc((x.price-z.cost)/2,2))),0)
 into debt from public.operations x join public.sale_allocations z on z.sale_id=x.id
 where x.status='done' and ((x.actor_id=a and x.owner_id=b) or (x.actor_id=b and x.owner_id=a));
 debt:=debt-(select coalesce(sum(case when person=a then amount else -amount end),0) from public.disc_events
 where type='pay' and ((person=a and other=b) or (person=b and other=a)));
 if a is null or b is null or a=b or v is null or v<=0 or v>debt then raise exception 'Недопустимая сумма выплаты';end if;
 insert into public.disc_events(type,person,other,amount) values(t,a,b,v);
 elsif t='loss' then
 select * into c from public.available_copies where source=item->>'source' and source_id=(item->>'copy')::bigint;
 if not found or c.cost is distinct from v or c.owner_id is distinct from a or c.game_code is distinct from (item->>'code') or c.condition is distinct from (item->>'state') then raise exception 'Экземпляр недоступен или изменён'; end if;
 insert into public.disc_events(type,person,amount,source,copy,code,state) values(t,a,v,c.source,c.source_id,c.game_code,c.condition);
 elsif t in ('returning','returned') then
 select * into o from public.operations where id=(item->>'op')::bigint and version=(item->>'version')::int;
 if not found or o.status not in ('delivery','done','returning') or (t='returning' and (o.status='returning' or o.method<>'delivery')) then raise exception 'Проверьте этап и версию операции';end if;
 if o.kind='buy' and o.status='done' and not exists(select 1 from public.available_copies where source='purchase' and source_id=o.id) then raise exception 'Диск уже выбыл';end if;
 if o.kind='sell' then
 select case when opening_id is null then 'purchase' else 'opening' end,coalesce(opening_id,purchase_id) into src,cid from public.sale_allocations where sale_id=o.id;
 end if;
 insert into public.disc_events(type,op,source,copy,amount,person,code,state) values(t,o.id,src,cid,o.price,o.owner_id,o.game_code,o.condition);
 update public.operations set status=t,version=version+1 where id=o.id;
 else raise exception 'Неизвестный тип'; end if;
 perform public.rebuild_allocations();
 insert into public.audit_log(auth_user_id,entity,action,payload) values(auth.uid(),'disc_events',t,item);
end;
$$;
revoke all on function public.disc_event(jsonb) from public,anon,authenticated;
grant execute on function public.disc_event(jsonb) to authenticated;
-- Закрываем прямой доступ: нельзя обойти транзакцию прямым INSERT/UPDATE.
alter table public.employees enable row level security;
alter table public.games enable row level security;
alter table public.opening_stock enable row level security;
alter table public.operations enable row level security;
alter table public.sale_allocations enable row level security;
alter table public.audit_log enable row level security;
revoke all on public.employees, public.games, public.opening_stock, public.operations,
  public.sale_allocations, public.audit_log, public.available_copies, public.stock_by_owner, public.urgent_purchases
  from public, anon, authenticated;
revoke all on sequence public.stock_event_seq from public, anon, authenticated;
revoke all on function public.rebuild_allocations() from public, anon, authenticated;
revoke all on function public.ledger_write(text,text,jsonb,text,integer) from public, anon, authenticated;
revoke all on function public.ledger_snapshot() from public, anon, authenticated;
grant execute on function public.ledger_write(text,text,jsonb,text,integer) to authenticated;
grant execute on function public.ledger_snapshot() to authenticated;
create function public.import_opening(items jsonb) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null then raise exception 'Требуется вход'; end if;
 if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items)=0 then raise exception 'Нужен массив'; end if;
 perform pg_advisory_xact_lock(487202601);
 insert into public.opening_stock(game_code,owner_id,condition,price)
 select game_code,owner_id,condition,price from jsonb_to_recordset(items)
 as r(game_code text,owner_id bigint,condition text,price numeric);
 perform public.rebuild_allocations();
 insert into public.audit_log(auth_user_id,entity,action,payload) values(auth.uid(),'opening_stock','import',items);
end;
$$;
revoke all on function public.import_opening(jsonb) from public,anon,authenticated;
grant execute on function public.import_opening(jsonb) to authenticated;

create or replace function public.import_games(items jsonb) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null then raise exception 'Требуется вход'; end if;
 if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items)=0 then
    raise exception 'Нужен непустой массив игр';
 end if;
 perform pg_advisory_xact_lock(487202601);
 insert into public.games(code,platform,name_en,name_ru,localization,max_buy,avg_buy,min_sell,avg_sell)
 select upper(btrim(g.code)),g.platform,btrim(g.name_en),nullif(btrim(g.name_ru),''),nullif(g.localization,''),g.max_buy,g.avg_buy,g.min_sell,g.avg_sell
 from jsonb_to_recordset(items) as g(code text,platform text,name_en text,name_ru text,localization text,max_buy numeric,avg_buy numeric,min_sell numeric,avg_sell numeric);
 insert into public.audit_log(auth_user_id,entity,action,payload) values(auth.uid(),'games','import',items);
end;
$$;
revoke all on function public.import_games(jsonb) from public,anon,authenticated;
grant execute on function public.import_games(jsonb) to authenticated;
commit;

-- Для работающей V4. Повторный запуск допустим.
begin;
create table if not exists public.disc_sync (
 id integer primary key check (id=1),
 revision bigint not null default 0
);
insert into public.disc_sync(id) values(1) on conflict(id) do nothing;
alter table public.disc_sync enable row level security;
revoke all on public.disc_sync from public,anon,authenticated;
grant select on public.disc_sync to authenticated;
drop policy if exists disc_sync_read on public.disc_sync;
create policy disc_sync_read on public.disc_sync for select to authenticated using (id=1);
create or replace function public.notify_disc_change() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
 update public.disc_sync set revision=revision+1 where id=1;
 return null;
end;
$$;
revoke all on function public.notify_disc_change() from public,anon,authenticated;
drop trigger if exists disc_sync_after_write on public.audit_log;
create trigger disc_sync_after_write after insert on public.audit_log
for each statement execute function public.notify_disc_change();
do $$
begin
 if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='disc_sync') then
   alter publication supabase_realtime add table public.disc_sync;
 end if;
end;
$$;
commit;
select pubname,tablename from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='disc_sync';
-- V5 -> V6. Только установка функций. Не вызывает очистку.
begin;
create or replace function public.disc_backup() returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
 t text; rows_json text; result jsonb:='{}'; seqs jsonb:='{}'; seq_name text; state jsonb;
begin
 if auth.uid() is null or coalesce((auth.jwt()->>'is_anonymous')::boolean,false) then raise exception 'Требуется вход'; end if;
 perform pg_advisory_xact_lock(487202601);
 foreach t in array array['employees','games','opening_stock','operations','sale_allocations','disc_events','audit_log','disc_sync'] loop
   execute format('select coalesce(jsonb_agg(to_jsonb(r) order by r.%I),''[]''::jsonb)::text from public.%I r',
      case t when 'sale_allocations' then 'sale_id' when 'games' then 'code' else 'id' end,t) into rows_json;
   result:=result||jsonb_build_object(t,rows_json);
 end loop;
 foreach seq_name in array array['employees_id_seq','opening_stock_id_seq','operations_id_seq','disc_events_id_seq','audit_log_id_seq','stock_event_seq'] loop
   execute format('select jsonb_build_array(last_value::text,is_called) from public.%I',seq_name) into state;
   seqs:=seqs||jsonb_build_object(seq_name,state);
 end loop;
 result:=jsonb_build_object('tables',result,'sequences',seqs);
 return result||jsonb_build_object('stamp',encode(sha256(convert_to(result::text,'UTF8')),'hex'));
end;
$$;
create or replace function public.disc_reset(expected_stamp text,confirmation text) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if auth.uid() is null or confirmation is distinct from 'DELETE ALL' then raise exception 'Нет подтверждения';end if;
 perform pg_advisory_xact_lock(487202601);
 lock table public.employees, public.games, public.opening_stock, public.operations, public.sale_allocations, public.disc_events, public.audit_log, public.disc_sync in access exclusive mode;
 if expected_stamp is distinct from (public.disc_backup()->>'stamp') then
   raise exception 'База изменилась. Выполните Export заново.';
 end if;
 truncate table public.sale_allocations,public.disc_events,public.operations,public.opening_stock,public.games,public.employees,public.audit_log restart identity;
 alter sequence public.stock_event_seq restart with 1;
 update public.disc_sync set revision=0 where id=1;
end;
$$;
revoke all on function public.disc_backup(),public.disc_reset(text,text) from public,anon,authenticated;
grant execute on function public.disc_backup(),public.disc_reset(text,text) to authenticated;
commit;
