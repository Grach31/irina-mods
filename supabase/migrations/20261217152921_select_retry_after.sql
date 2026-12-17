-- Additive, nullable. Existing failed, publishing and uncertain rows have no retry authority.
begin;
alter table public.myspace_editorial_publications add column select_retry_at timestamptz;
create function public.ms_select_rate_limit(p_id text,p_attempt uuid,p_part integer,p_seconds integer)
returns timestamptz language plpgsql security invoker set search_path='' as $$
declare retry_at timestamptz;
begin
  if (p_seconds>0 and p_part>=0) is not true then raise exception 'invalid_retry'; end if;
  update public.myspace_editorial_publications set status='failed',error_code='telegram_429',
    select_retry_at=clock_timestamp()+make_interval(secs=>p_seconds), updated_at=clock_timestamp()
   where space='select' and source_id=p_id and attempt_id=p_attempt and status='publishing'
     and next_part=p_part and next_part<jsonb_array_length(plan) and plan->0?'copy_revision'
   returning select_retry_at into retry_at;
  return retry_at;
end $$;
revoke all on function public.ms_select_rate_limit(text,uuid,integer,integer) from public,anon,authenticated,grach_moda_publisher;
grant execute on function public.ms_select_rate_limit(text,uuid,integer,integer) to service_role;

create or replace function public.ms_select_check(p_id text,p_revision text,p_probe uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare challenge uuid; ack uuid;
begin
  if (p_id ~ '^[0-9a-f]{32}-(0|[1-9]|1[0-9])$' and p_revision ~ '^[a-f0-9]{64}$') is not true
  then raise exception 'select_publication_scope'; end if;
  if exists(select from public.myspace_editorial_publications where space='select' and source_id=p_id
    and (status='failed' and error_code='telegram_429' and select_retry_at<=clock_timestamp()
         and revision=p_revision and next_part<jsonb_array_length(plan)) is not true)
  then return jsonb_build_object('error','already_claimed'); end if;
  if p_probe is null then
    challenge:=gen_random_uuid();
    update fashion_select.binding set source_ack=null,
      send_check=jsonb_build_object('id',p_id,'digest',p_revision,'probe',challenge,
                                   'deadline',clock_timestamp()+interval '20 seconds')
      where worker='3f304e3a-fd13-4de8-aefa-5993ee654f18' and enabled and editorial and ends is null
        and starts<=extract(epoch from clock_timestamp());
  else
    select source_ack,(send_check->>'probe')::uuid into ack,challenge from fashion_select.binding
      where worker='3f304e3a-fd13-4de8-aefa-5993ee654f18' and enabled and editorial and ends is null
        and starts<=extract(epoch from clock_timestamp())
        and send_check->>'id'=p_id and send_check->>'digest'=p_revision and send_check->>'probe'=p_probe::text
        and (send_check->>'deadline')::timestamptz>clock_timestamp();
  end if;
  if not found then return jsonb_build_object('error','unavailable'); end if;
  return jsonb_build_object('probe',challenge,'confirmed',coalesce(ack=challenge,false));
end $$;
revoke all on function public.ms_select_check(text,text,uuid) from public,anon,authenticated,grach_moda_publisher;
grant execute on function public.ms_select_check(text,text,uuid) to service_role;

-- Same single-use claim and checkpoints as text delivery. Only the server can reserve a plan.
-- Store part types, counts and commitments, never copy or image bytes.
-- The sixth argument fences a new confirmation. Old callers cannot replay part zero.
drop function public.ms_select_claim(text,text,uuid,jsonb,uuid);
create function public.ms_select_claim(p_id text,p_revision text,p_actor uuid,p_parts jsonb,p_probe uuid,
 p_resume timestamptz default null) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare t uuid; part jsonb; prior public.myspace_editorial_publications; expected jsonb;
begin
  if (p_id ~ '^[0-9a-f]{32}-(0|[1-9]|1[0-9])$' and p_revision ~ '^[a-f0-9]{64}$'
      and p_actor='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
      and p_probe is not null and jsonb_typeof(p_parts)='array' and jsonb_array_length(p_parts) between 1 and 64) is not true
  then raise exception 'select_publication_scope'; end if;
  for part in select value from jsonb_array_elements(p_parts) loop
    if (part-array['kind','count','copy_revision','fingerprint']='{}'::jsonb
       and part->>'fingerprint' ~ '^[0-9a-f]{64}$' and part->>'copy_revision' ~ '^[0-9]{1,10}$'
       and jsonb_typeof(part->'copy_revision')='number' and jsonb_typeof(part->'count')='number'
       and part->'copy_revision'=p_parts#>'{0,copy_revision}' and part->'fingerprint'=p_parts#>'{0,fingerprint}'
       and ((part->>'kind'='text' and part->'count'='0') or (part->>'kind'='photo' and part->'count'='1')
         or (part->>'kind'='album' and (part->>'count')::int between 2 and 10))) is not true
    then raise exception 'select_publication_plan'; end if;
  end loop;
  perform pg_advisory_xact_lock(hashtextextended('editorial:select:'||p_id,0));
  if p_resume is not null then
    select * into prior from public.myspace_editorial_publications
     where space='select' and source_id=p_id and revision=p_revision and status='failed'
       and error_code='telegram_429' and select_retry_at=p_resume and select_retry_at<=clock_timestamp()
       and next_part<jsonb_array_length(plan) for update;
    if not found then return jsonb_build_object('error','already_claimed'); end if;
    select jsonb_agg(value-array['actor','target','confirmed_at'] order by i) into expected
      from jsonb_array_elements(prior.plan) with ordinality as x(value,i);
    if expected is distinct from p_parts or exists(select from jsonb_array_elements(prior.plan)
        where value->>'actor' is distinct from p_actor::text or value->>'target' is distinct from '@stamboi')
    then return jsonb_build_object('error','partial_revision_changed'); end if;
    -- The same trigger consumes a fresh GCC probe. Preserve publication key, plan and receipts.
    update public.myspace_editorial_publications set status='publishing',attempt_id=gen_random_uuid(),
      plan=jsonb_set(prior.plan,'{0,probe}',to_jsonb(p_probe)),select_retry_at=null,
      error_code=null,updated_at=clock_timestamp()
     where space='select' and source_id=p_id and attempt_id=prior.attempt_id
     returning attempt_id into t;
    if t is null then return jsonb_build_object('error','already_claimed'); end if;
    return jsonb_build_object('attempt_id',t,'next_part',prior.next_part,'message_ids',prior.message_ids);
  end if;
  -- The BEFORE trigger consumes this field under the same lock as edits and rejections.
  p_parts:=jsonb_set(p_parts,'{0,probe}',to_jsonb(p_probe));
  insert into public.myspace_editorial_publications(space,source_id,revision,plan,status)
    values('select',p_id,p_revision,(select jsonb_agg(value||jsonb_build_object(
      'actor',p_actor,'target','@stamboi','confirmed_at',statement_timestamp()) order by i)
      from jsonb_array_elements(p_parts) with ordinality as x(value,i)),'publishing')
    on conflict(space,source_id) do nothing returning attempt_id into t;
  if t is null then return jsonb_build_object('error','already_claimed'); end if;
  return jsonb_build_object('attempt_id',t);
exception when sqlstate 'PT409' then return jsonb_build_object('error','select_sources_changed');
end $$;
revoke all on function public.ms_select_claim(text,text,uuid,jsonb,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.ms_select_claim(text,text,uuid,jsonb,uuid,timestamptz) to service_role;

-- The existing rejection/edit lock also serializes the final revision check.
create or replace function fashion_select.lock_publication() returns trigger
language plpgsql security definer set search_path='' as $$
declare k text:=split_part(new.source_id,'-',1); pos int:=split_part(new.source_id,'-',2)::int;
begin
  perform pg_advisory_xact_lock(hashtextextended('editorial:select:'||new.source_id,0));
  if tg_op='INSERT' and exists(select from public.myspace_editorial_publications where space='select' and source_id=new.source_id)
  then return null; end if;
  if tg_op='UPDATE' and (old.status='failed' and old.error_code='telegram_429'
      and old.select_retry_at<=clock_timestamp() and new.revision=old.revision
      and new.next_part=old.next_part and new.message_ids=old.message_ids
      and (new.plan #- '{0,probe}')=old.plan and new.plan->0?'copy_revision') is not true
  then raise sqlstate 'PT409' using message='Select retry denied'; end if;
  if new.plan->0?'copy_revision' then
    update fashion_select.binding set send_check=null,source_ack=null
      where worker='3f304e3a-fd13-4de8-aefa-5993ee654f18' and enabled and editorial and ends is null
        and starts<=extract(epoch from clock_timestamp())
        and send_check->>'id'=new.source_id and send_check->>'digest'=new.revision
        and send_check->>'probe'=source_ack::text and source_ack::text=new.plan#>>'{0,probe}'
        and (send_check->>'deadline')::timestamptz>clock_timestamp();
    if not found then raise sqlstate 'PT409' using message='Select confirmation required'; end if;
    new.plan:=new.plan #- '{0,probe}';
    if current_setting('transaction_isolation')<>'read committed' or not exists(
      select from fashion_select.card c join fashion_select.packet p on c.packet_id=p.id
        join fashion_select.binding b on b.worker=p.worker_id
      where c.packet_id=k and c.position_no=pos and c.fingerprint=new.plan#>>'{0,fingerprint}'
        and b.enabled and b.editorial and b.ends is null and not p.withheld and p.issued>=b.starts
        and b.worker='3f304e3a-fd13-4de8-aefa-5993ee654f18'
        and p.result->'rows'->pos->>'status'='editorial_confirmed' and p.result->'rows'->pos->>'fingerprint'=c.fingerprint
        and fashion_select.permitted(b,c.body::jsonb,true)
        and c.body::jsonb#>>'{facts,kind}'='product' and c.body::jsonb#>>'{price_source,kind}'='catalog'
        and (b.sources->(c.body::jsonb#>>'{facts,shop}'))->'publication'='true'
        and coalesce((select max(revision) from fashion_select.copy_revision
            where packet_id=k and position_no=pos),0)=(new.plan#>>'{0,copy_revision}')::int)
    then raise sqlstate 'PT409' using message='Select revision conflict'; end if;
  elsif exists(select from fashion_select.binding where ends is null) then
    raise sqlstate 'PT409' using message='Select confirmation required';
  end if;
  return new;
end $$;
revoke all on function fashion_select.lock_publication() from public,anon,authenticated,service_role,grach_moda_publisher;

create trigger select_publication_resume before update of status on public.myspace_editorial_publications
 for each row when (new.space='select' and new.status='publishing' and old.status<>'publishing')
 execute function fashion_select.lock_publication();

-- Validate the ordered receipt prefix before accepting a Select checkpoint. Other editors are unchanged.
create function fashion_select.check_select_receipt() returns trigger
language plpgsql security invoker set search_path='' as $$
declare required integer;
begin
  required:=greatest(1,(old.plan->old.next_part->>'count')::int);
  if (new.next_part=old.next_part+1 and old.next_part<jsonb_array_length(old.plan)
      and jsonb_array_length(new.message_ids)=jsonb_array_length(old.message_ids)+required
      and not exists(select from jsonb_array_elements(new.message_ids) v
        where jsonb_typeof(v)<>'number' or v::text!~'^[1-9][0-9]*$')
      and (select count(distinct value) from jsonb_array_elements(new.message_ids))=jsonb_array_length(new.message_ids)
      and not exists(select from jsonb_array_elements(old.message_ids) with ordinality as x(v,i)
        where new.message_ids->(i::int-1) is distinct from v)) is not true
  then raise exception 'select_invalid_receipt'; end if;
  return new;
end $$;
revoke all on function fashion_select.check_select_receipt() from public,anon,authenticated,service_role,grach_moda_publisher;
create trigger select_receipt before update of next_part,message_ids on public.myspace_editorial_publications
 for each row when (old.space='select' and old.plan->0?'copy_revision')
 execute function fashion_select.check_select_receipt();
-- Select must acknowledge the exact ordered suffix, never a subset of historical IDs.
create or replace function public.ms_ep_checkpoint(p_space text,p_id text,p_attempt uuid,p_part integer,p_ids jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.myspace_editorial_publications; begin
 if jsonb_typeof(p_ids) is distinct from 'array' or jsonb_array_length(p_ids)=0
 or exists(select 1 from jsonb_array_elements(p_ids) n where jsonb_typeof(n)<>'number') then raise exception 'invalid_message_ids'; end if;
 update public.myspace_editorial_publications set next_part=next_part+1,message_ids=message_ids||p_ids,
 status=case when next_part+1=jsonb_array_length(plan) then 'published' else 'publishing' end,updated_at=now()
 where space=p_space and source_id=p_id and attempt_id=p_attempt and status='publishing' and next_part=p_part returning * into r;
 if not found then
 -- A lost HTTP acknowledgement may retry this exact stored checkpoint safely.
 select * into r from public.myspace_editorial_publications where space=p_space and source_id=p_id
 and attempt_id=p_attempt and next_part=p_part+1 and message_ids @> p_ids and status in ('publishing','published')
 and (space<>'select' or not (plan->0?'copy_revision') or (
   jsonb_array_length(p_ids)=greatest(1,(plan->p_part->>'count')::int)
   and p_ids=(select jsonb_agg(value order by i)
     from jsonb_array_elements(message_ids) with ordinality as x(value,i)
     where i>jsonb_array_length(message_ids)-jsonb_array_length(p_ids))));
 if not found then return jsonb_build_object('error','checkpoint_rejected'); end if;
 end if;
 return jsonb_build_object('ok',true,'status',r.status,'message_ids',r.message_ids,'next_part',r.next_part);
end $$;

notify pgrst,'reload schema';
commit;
