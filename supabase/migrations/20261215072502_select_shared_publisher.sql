-- Requires the installed Fashion Select schema (20261215072501) and GCC's existing Publisher.
-- Changes only authorization. Packet bytes, processing windows and result policy are preserved.
begin;

do $$
begin
  if pg_has_role('grach_moda_publisher','authenticated','MEMBER')
     or not has_schema_privilege('grach_moda_publisher','public','USAGE')
     or to_regprocedure('grach_moda_guard.block_publisher_rest()') is null
     or not EXISTS (
       select from pg_db_role_setting s
       where s.setrole='authenticator'::regrole and s.setdatabase=0
         and 'pgrst.db_pre_request=grach_moda_guard.block_publisher_rest'=any(s.setconfig)
     )
     or exists (select from pg_db_role_setting s, unnest(s.setconfig) as setting
       where s.setdatabase=(select oid from pg_database where datname=current_database())
         and s.setrole in (0,'authenticator'::regrole)
         and setting like 'pgrst.db_pre_request=%'
         and setting<>'pgrst.db_pre_request=grach_moda_guard.block_publisher_rest')
     or exists (select from fashion_select.binding where enabled or worker<>'3f304e3a-fd13-4de8-aefa-5993ee654f18')
  then raise exception 'Unexpected Publisher roles, Data API guard or Select binding'; end if;
end $$;

-- PostgREST sets the target schema as the first search_path entry before the guard.
-- Read that resolved schema, independent of how the client sends profile headers.
create or replace function grach_moda_guard.block_publisher_rest() returns void
language plpgsql security invoker as $$
declare
  claims jsonb:=nullif(pg_catalog.current_setting('request.jwt.claims',true),'')::jsonb;
begin
  if current_user='grach_moda_publisher' or claims->>'sub'='3f304e3a-fd13-4de8-aefa-5993ee654f18' then
    if (current_user='grach_moda_publisher'
      and claims->>'role'='grach_moda_publisher' and claims->>'sub'='3f304e3a-fd13-4de8-aefa-5993ee654f18'
      and pg_catalog.current_setting('request.method',true)='POST'
      and pg_catalog.current_setting('request.path',true)='/rpc/select_facts_v2'
      and pg_catalog.split_part(pg_catalog.current_setting('search_path'),',',1) in ('public','"public"')
    ) is not true then
      raise sqlstate 'PT403' using message='Moda Publisher is restricted to private Storage and the Select RPC';
    end if;
  end if;
end $$;

alter policy current_node on fashion_select.binding to authenticated, grach_moda_publisher using (
  enabled and worker='3f304e3a-fd13-4de8-aefa-5993ee654f18'
  and starts<=extract(epoch from now()) and ends>extract(epoch from now())
  and exists (
    select from (select nullif(current_setting('request.jwt.claims',true),'')::jsonb as claims) as jwt
    where claims->'is_anonymous'='false' and (claims->>'exp')::bigint>extract(epoch from now())
      and ((current_user='authenticated' and claims->>'role'='authenticated'
            and claims->>'sub'='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
            and claims#>>'{app_metadata,select_node}' is null)
        or (current_user='grach_moda_publisher' and claims->>'role'='grach_moda_publisher' and claims->>'sub'=worker::text))
  )
);
alter policy space_read on fashion_select.packet to authenticated, grach_moda_publisher using (
  exists(select from fashion_select.binding b where b.worker=worker_id and issued>=b.starts
    and (current_user='authenticated' or issued+300>extract(epoch from now())))
);
alter policy own_confirmation on fashion_select.packet to grach_moda_publisher using (
  result is null and issued+300>extract(epoch from clock_timestamp())
  and exists(select from fashion_select.binding b where b.worker=worker_id and issued>=b.starts)
) with check (
  issued+300>extract(epoch from clock_timestamp())
  and exists(select from fashion_select.binding b where b.worker=worker_id and issued>=b.starts)
);
revoke update(ack,result,offers,ticket) on fashion_select.packet from authenticated;
grant usage on schema fashion_select to grach_moda_publisher;
grant select on fashion_select.binding, fashion_select.packet to grach_moda_publisher;
grant update(ack,result,offers,ticket) on fashion_select.packet to grach_moda_publisher;

create or replace function fashion_select.exchange(q jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  b fashion_select.binding%rowtype;
  p fashion_select.packet%rowtype;
  claims jsonb:=nullif(current_setting('request.jwt.claims',true),'')::jsonb;
  who text:=claims->>'sub';
  epoch bigint:=floor(extract(epoch from clock_timestamp()));
  action text:=q->>'op'; side text:=q->>'side'; k text:=q->>'id';
  space_key constant text:='myspace'; prefix text; scope text; v jsonb; a jsonb; g jsonb; data jsonb;
  original text:=q->>'body'; packet_hash text:=q->>'sha256';
  item jsonb; receipt jsonb; detail jsonb; pos integer;
begin
  select * into b from fashion_select.binding where enabled
    and starts<=epoch and ends>epoch;
  if not found then raise sqlstate 'PT403' using message='Select binding is inactive'; end if;
  if (claims->'is_anonymous'='false'::jsonb and (claims->>'exp')::bigint>epoch
      and q->>'namespace'='select-private' and q->>'node'=b.worker::text and (
        (side='p' and current_user='authenticated' and claims->>'role'='authenticated'
          and who='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
          and claims#>>'{app_metadata,select_node}' is null)
        or (side in ('r','w') and current_user='grach_moda_publisher' and claims->>'role'='grach_moda_publisher'
          and who='3f304e3a-fd13-4de8-aefa-5993ee654f18' and who=b.worker::text)
      )) is not true then raise exception 'select_scope'; end if;
  if q->>'uid' is distinct from space_key then raise exception 'select_scope'; end if;
  prefix:='select-input/'||space_key||'/';
  scope:=encode(sha256(convert_to('["select-profile","'||space_key||'"]','UTF8')),'hex');
  if action='subject' then v:=to_jsonb(space_key);
  elsif side='p' and action in ('put','receipt') then
    if action='put' then
      if (octet_length(original)<=170240 and encode(sha256(convert_to(original,'UTF8')),'hex')=packet_hash)
        is not true then raise exception 'select_bytes'; end if;
      data:=original::jsonb;
      if (data->'version'='2'::jsonb and data->>'request_id'=k and jsonb_typeof(data->'request_id')='string'
          and data-array['version','request_id','urls','wishes']='{}'::jsonb
          and (not data?'wishes' or (jsonb_typeof(data->'wishes')='string' and octet_length(data->>'wishes')<=1024))
          and jsonb_array_length(data->'urls') between 1 and 20
          and not exists(select from jsonb_array_elements(data->'urls') u where jsonb_typeof(u)<>'string'))
        is not true then raise exception 'select_input'; end if;
      -- Reconstruct the v2 sender's compact wire format even for direct authenticated RPC.
      if original is distinct from '{"version":2,"request_id":'||(data->'request_id')::text||
         ',"urls":['||(select string_agg(x::text,',' order by i)
           from jsonb_array_elements(data->'urls') with ordinality u(x,i))||']'||
         (case when data?'wishes' then ',"wishes":'||(data->'wishes')::text else '' end)||'}'
        then raise exception 'select_canonical'; end if;
      perform pg_advisory_xact_lock(hashtextextended('fashion_select:'||space_key,0));
      if not exists(select from fashion_select.packet where id=k) then
        if epoch+300>=b.ends or (select count(*) from fashion_select.packet where issued+300>epoch)>=10
          then raise exception 'select_window'; end if;
        insert into fashion_select.packet(worker_id,id,raw_body,fingerprint)
          values(b.worker,k,original,packet_hash);
      end if;
    end if;
    select jsonb_build_object('scope',scope,'request_id',id,'sha256',fingerprint,'job_id',ack->'job_id',
      'status',coalesce(ack->>'status',case when epoch>=issued+300 then 'expired' else 'submitted' end))
      into strict v from fashion_select.packet where worker_id=b.worker
      and id=k and fingerprint=packet_hash and (action='receipt' or raw_body=original);
  elsif side='p' and action='history' then
    select coalesce(jsonb_agg(jsonb_build_object('scope',scope)||coalesce(result,
      jsonb_build_object('request_id',id,'rows',(select jsonb_agg(jsonb_build_object('index',i-1,'url',url,
        'status',case when ack->>'status'='rejected' then 'rejected'
        when epoch>=issued+300 then case when ack is null then 'expired' else 'expired_after_ack' end
        when ack is null then 'submitted' else 'waiting' end) order by i)
        from jsonb_array_elements_text(raw_body::jsonb->'urls') with ordinality u(url,i))))
        order by issued desc,id),'[]') into v from (select * from fashion_select.packet where worker_id=b.worker and issued>=b.starts order by issued desc,id limit 10) recent;
    v:=jsonb_build_object('scope',scope,'offline',false,'groups',v);
  elsif side='p' and action='authorize' then
    pos:=(q->>'index')::int;
    v:=to_jsonb(exists(select from fashion_select.packet where worker_id=b.worker
      and issued>=b.starts and id=k and pos between 0 and 19 and fingerprint=q#>>'{receipt,request_sha256}'
      and epoch<(q#>>'{receipt,expires}')::bigint and raw_body::jsonb->'urls'->>pos=q->>'url'
      and result->'rows'->pos->'draft'->'receipt'=q->'receipt'));
  elsif side='r' and action='list' and q->'pending'='true' and q->'limit'='4' then
    with page as (select id,ticket from fashion_select.packet where worker_id=b.worker
      and issued>=b.starts and issued<=epoch and epoch<issued+300 and result is null and offers<3
      order by ticket limit 4 for update skip locked),
    moved as (update fashion_select.packet h set ticket=default,offers=offers+1 from page
              where h.id=page.id returning h.id,page.ticket)
    select coalesce(jsonb_agg(prefix||id||'.json' order by ticket),'[]') into v from moved;
  elsif side='r' and action='read' then
    select jsonb_build_object('subject',space_key,'node',b.worker,'issued',issued,'expires',issued+300,
      'body',raw_body,'sha256',fingerprint) into strict v from fashion_select.packet
      where worker_id=b.worker and prefix||id||'.json'=q->>'path';
  elsif side='w' and action in ('ack','result') then
    select * into strict p from fashion_select.packet where worker_id=b.worker
      and prefix||id||'.json'=q->>'path' and issued>=b.starts and issued<=epoch and epoch<issued+300 for update;
    if action='ack' then
      a:=(q->'receipt')-'input_path';
      if (q#>>'{receipt,input_path}'=q->>'path' and a->'offline'='false' and a->>'request_id'=p.id
          and a->>'sha256'=p.fingerprint and (p.ack is null or a=p.ack)
          and ((a->>'status'='queued' and a->>'job_id' ~ '^[0-9a-f]{64}$')
            or (a->>'status'='rejected' and a->'job_id'='null'))) is not true then raise exception 'select_ack'; end if;
      if p.ack is null then
        update fashion_select.packet set ack=a,offers=0 where id=p.id returning ack into strict v;
      else v:=p.ack; end if;
    else
      g:=q#>'{projection,groups,0}';
      if (p.ack is not null and packet_hash=p.fingerprint and q#>>'{projection,scope}'=scope
          and q#>'{projection,offline}'='false' and jsonb_array_length(q#>'{projection,groups}')=1
          and g->>'request_id'=p.id and (p.result is null or p.result=g)
          and jsonb_array_length(g->'rows')=jsonb_array_length(p.raw_body::jsonb->'urls')
          and octet_length(g::text)<=350000) is not true then raise exception 'select_result'; end if;
      for item,pos in select x,i-1 from jsonb_array_elements(g->'rows') with ordinality u(x,i) loop
        if (item->>'index'=pos::text and item->>'url'=p.raw_body::jsonb->'urls'->>pos
            and item->>'status' not in ('private_confirmed','fixture_confirmed'))
          is not true then raise exception 'select_row'; end if;
        if item?'draft' then
          receipt:=item#>'{draft,receipt}';
          detail:=(item#>>'{draft,body}')::jsonb;
          if (receipt->>'version'='select_link_facts_v1' and receipt->>'recipient'=scope
              and receipt->>'request_sha256'=p.fingerprint and receipt->'offline'='false'
              and receipt->>'sha256'=encode(sha256(convert_to(item#>>'{draft,body}','UTF8')),'hex')
              and (receipt->>'expires')::bigint=b.ends and item#>'{draft,jpeg}'='null'
              and detail->>'url'=item->>'url' and detail->'accepted'='false'
              and detail->>'recipient'=scope and detail->>'request_sha256'=p.fingerprint
              and detail->>'index'=pos::text and detail->>'status'=item->>'status'
              and detail->>'reason'=item->>'reason' and detail#>>'{facts,url}'=item->>'url'
              and detail->'publication_allowed'='false' and detail->'storage_allowed'='false'
              and not detail ?| array['files','photos','photo']) is not true then raise exception 'select_facts'; end if;
        end if;
      end loop;
      if p.result is null then
        update fashion_select.packet set result=g where id=p.id returning result into strict v;
      else v:=p.result; end if;
    end if;
  else raise exception 'select_action'; end if;
  return jsonb_build_object('uid',space_key,'node',b.worker,'namespace','select-private','op',action,'value',v);
end $$;
revoke execute on function fashion_select.exchange(jsonb), public.select_facts_v2(jsonb)
  from public, anon, service_role;
grant execute on function fashion_select.exchange(jsonb), public.select_facts_v2(jsonb)
  to authenticated, grach_moda_publisher;
notify pgrst, 'reload schema';
commit;
