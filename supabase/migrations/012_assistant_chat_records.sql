begin;
create table public.assistant_record_reminders (
  record_id uuid primary key references public.records(id) on delete cascade,
  org_id uuid not null,
  actor uuid not null,
  notify_on date not null,
  foreign key (org_id, actor) references public.intelligence_reminders(org_id,actor) on delete cascade
);
alter table public.assistant_record_reminders enable row level security;
revoke all on public.assistant_record_reminders from public,anon,authenticated;

create function public.assistant_save_records(p_org uuid, p_operation uuid, p_rows jsonb)
returns uuid[] language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor_id uuid := auth.uid();
  prior public.intelligence_operations;
  entry jsonb;
  metadata jsonb;
  ids uuid[] := '{}';
  saved public.records;
  previous_actor uuid;
  previous_date date;
  kind text;
  entry_id uuid;
  reminder date;
  due date;
  reminder_actor uuid;
begin
  if actor_id is null or not exists (select 1 from public.memberships where org_id=p_org and user_id=actor_id and active) then
    raise exception 'Sem permissão para salvar';
  end if;
  if p_operation is null or jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Operação inválida'; end if;
  if jsonb_array_length(p_rows) not between 1 and 300 or octet_length(p_rows::text)>200000 then
    raise exception 'Limite de registros por operação excedido';
  end if;
  insert into public.intelligence_operations(org_id,actor,id,request) values(p_org,actor_id,p_operation,p_rows) on conflict do nothing;
  select * into prior from public.intelligence_operations where org_id=p_org and actor=actor_id and id=p_operation for update;
  if prior.request is distinct from p_rows then raise exception 'Esta confirmação já foi utilizada. Atualize os registros antes de tentar novamente.'; end if;
  if cardinality(prior.record_ids)>0 then return prior.record_ids; end if;

  -- Keep batch inserts atomic and preserve the locking order of save_record.
  perform 1 from public.organizations where id=p_org for update;
  for entry in select value from jsonb_array_elements(p_rows) loop
    kind := entry->>'kind';
    if kind is null or kind not in ('client','supplier','quote','proposal','contract','order','income','expense','product','ticket')
       or not public.allowed(p_org,kind,true) then raise exception 'Sem permissão para gravar este registro'; end if;
    entry_id := nullif(entry->>'id','')::uuid;
    due := nullif(entry->>'due_date','')::date;
    metadata := coalesce(entry->'data','{}'::jsonb) - 'assistant_reminder_actor';
    if nullif(metadata->>'supplier_id','') is not null and not exists (
      select 1 from public.records r where r.org_id=p_org and r.kind='supplier' and not r.archived and r.id=(metadata->>'supplier_id')::uuid
    ) then raise exception 'Fornecedor inválido'; end if;
    reminder := nullif(metadata->>'assistant_reminder_date','')::date;
    if reminder is not null then
      if kind not in ('income','expense') or due is null or reminder>due
        or not exists(select 1 from public.subscriptions where org_id=p_org and plan in ('profissional','empresarial')) then
        raise exception 'Data de lembrete ou plano inválido';
      end if;
      select r.actor,r.notify_on into previous_actor,previous_date from public.assistant_record_reminders r
        where r.org_id=p_org and r.record_id=entry_id;
      reminder_actor := case when previous_date=reminder then previous_actor else actor_id end;
      metadata := metadata || jsonb_build_object('assistant_reminder_date',reminder);
      insert into public.intelligence_reminders(org_id,actor,days_before,enabled)
        values(p_org,reminder_actor,2,false) on conflict(org_id,actor) do nothing;
    end if;
    saved := public.save_record(p_org,kind,entry->>'name',entry->>'status',
      coalesce((entry->>'amount')::numeric,0),coalesce((entry->>'paid')::numeric,0),due,
      metadata,entry_id,(entry->>'version')::integer);
    if reminder is not null then
      insert into public.assistant_record_reminders(record_id,org_id,actor,notify_on)
        values(saved.id,p_org,reminder_actor,reminder) on conflict(record_id)
        do update set actor=excluded.actor,notify_on=excluded.notify_on;
    else
      delete from public.assistant_record_reminders where org_id=p_org and record_id=saved.id;
    end if;
    ids := array_append(ids,saved.id);
  end loop;
  update public.intelligence_operations set record_ids=ids where org_id=p_org and actor=actor_id and id=p_operation;
  return ids;
end
$$;
revoke execute on function public.assistant_save_records(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.assistant_save_records(uuid,uuid,jsonb) to authenticated;

create or replace function public.intelligence_run_reminders()
returns void language sql security definer set search_path = public, pg_temp as $$
  with current_day as (select (now() at time zone 'America/Sao_Paulo')::date as today)
  insert into public.intelligence_notifications(org_id,actor,record_id,due_date)
  select p.org_id,p.actor,r.id,r.due_date
  from public.intelligence_reminders p
  join public.memberships m on m.org_id=p.org_id and m.user_id=p.actor and m.active
  join public.subscriptions s on s.org_id=p.org_id and s.plan in ('profissional','empresarial')
  join public.records r on r.org_id=p.org_id
  left join public.assistant_record_reminders rr on rr.org_id=p.org_id and rr.actor=p.actor and rr.record_id=r.id
  cross join current_day d
  where public.entitled(p.org_id)
    and m.role in ('owner','manager','finance','viewer')
    and r.kind in ('income','expense') and not r.archived and r.amount>r.paid
    and r.due_date>=d.today
    and case when rr.record_id is not null then rr.notify_on<=d.today
      else p.enabled and r.due_date<=d.today+p.days_before
    end
  on conflict do nothing
$$;
commit;
