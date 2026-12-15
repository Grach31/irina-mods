-- One disabled-by-default binding. Existing Auth users only. No Storage grants.
begin;
create schema fashion_select;
revoke all on schema fashion_select from public, anon, authenticated;
create table fashion_select.binding (
  singleton boolean primary key default true check(singleton),
  participant uuid not null, worker uuid not null check(worker<>participant),
  starts bigint not null, ends bigint not null check(ends>starts+300),
  enabled boolean not null default false
);
create table fashion_select.packet (
  owner_id uuid not null, worker_id uuid not null, id text not null check(id ~ '^[0-9a-f]{32}$'),
  primary key(owner_id,id),
  raw_body text not null check(octet_length(raw_body) between 1 and 170240),
  fingerprint text not null, issued bigint not null default floor(extract(epoch from clock_timestamp())), ack jsonb, result jsonb,
  offers int not null default 0 check(offers between 0 and 3),
  ticket bigint generated always as identity
);
alter table fashion_select.binding enable row level security;
alter table fashion_select.packet enable row level security;
revoke all on all tables in schema fashion_select from public,anon,authenticated;
revoke all on all sequences in schema fashion_select from public,anon,authenticated;
-- No privileged function. Only this new non-exposed schema is involved.
-- The operator seeds no rows until both Auth identities have been independently verified.
create policy current_pair on fashion_select.binding for select to authenticated using (
  enabled and starts<=extract(epoch from now()) and ends>extract(epoch from now())
  and auth.jwt()->'is_anonymous'='false' and (auth.jwt()->>'exp')::bigint>extract(epoch from now())
  and ((participant=auth.uid() and auth.jwt()#>>'{app_metadata,select_channel}'='v2')
    or (worker=auth.uid() and auth.jwt()#>>'{app_metadata,select_node}'='v2'))
);
create policy own_packet on fashion_select.packet for select to authenticated using (
  exists(select from fashion_select.binding b where b.participant=owner_id and b.worker=worker_id and issued>=b.starts)
);
create policy own_input on fashion_select.packet for insert to authenticated with check (
  owner_id=auth.uid() and fingerprint=encode(sha256(convert_to(raw_body,'UTF8')),'hex')
  and exists(select from fashion_select.binding b where b.participant=owner_id and b.worker=worker_id
    and issued>=b.starts and issued+300<b.ends)
);
create policy own_confirmation on fashion_select.packet for update to authenticated using (
  worker_id=auth.uid() and result is null and issued+300>extract(epoch from clock_timestamp())
  and exists(select from fashion_select.binding b where b.participant=owner_id and b.worker=worker_id and issued>=b.starts)
) with check (worker_id=auth.uid() and issued+300>extract(epoch from clock_timestamp()));
grant select on fashion_select.binding, fashion_select.packet to authenticated;
grant insert(owner_id,worker_id,id,raw_body,fingerprint),update(ack,result,offers,ticket)
  on fashion_select.packet to authenticated;
create function fashion_select.exchange(q jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  b fashion_select.binding%rowtype;
  p fashion_select.packet%rowtype;
  who uuid:=auth.uid();
  claims jsonb:=auth.jwt();
  epoch bigint:=floor(extract(epoch from clock_timestamp()));
  action text:=q->>'op'; side text:=q->>'side'; k text:=q->>'id';
  owner_key text; prefix text; scope text; v jsonb; a jsonb; g jsonb; data jsonb;
  original text:=q->>'body'; packet_hash text:=q->>'sha256';
  item jsonb; receipt jsonb; detail jsonb; pos integer;
begin
  select * into strict b from fashion_select.binding where enabled
    and starts<=epoch and ends>epoch;
  owner_key:=b.participant::text;
  if (claims->>'role'='authenticated' and claims->'is_anonymous'='false'::jsonb
      and (claims->>'exp')::bigint>epoch and q->>'namespace'='select-private'
      and q->>'uid'=owner_key and q->>'node'=b.worker::text and (
        (side='p' and who=b.participant and claims#>>'{app_metadata,select_channel}'='v2')
        or (side in ('r','w') and who=b.worker and claims#>>'{app_metadata,select_node}'='v2')
      )) is not true then raise exception 'select_scope'; end if;

  prefix:='select-input/'||owner_key||'/';
  scope:=encode(sha256(convert_to('["select-profile","'||owner_key||'"]','UTF8')),'hex');
  if action='subject' then v:=to_jsonb(owner_key);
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
      perform pg_advisory_xact_lock(hashtextextended('fashion_select:'||owner_key,0));
      if not exists(select from fashion_select.packet where owner_id=b.participant and id=k) then
        if epoch+300>=b.ends or (select count(*) from fashion_select.packet where owner_id=b.participant)>=10
          then raise exception 'select_window'; end if;
        insert into fashion_select.packet(owner_id,worker_id,id,raw_body,fingerprint)
          values(b.participant,b.worker,k,original,packet_hash);
      end if;
    end if;
    select jsonb_build_object('scope',scope,'request_id',id,'sha256',fingerprint,'job_id',ack->'job_id',
      'status',coalesce(ack->>'status',case when epoch>=issued+300 then 'expired' else 'submitted' end))
      into strict v from fashion_select.packet where owner_id=b.participant and worker_id=b.worker
      and id=k and fingerprint=packet_hash and (action='receipt' or raw_body=original);
  elsif side='p' and action='history' then
    select coalesce(jsonb_agg(jsonb_build_object('scope',scope)||coalesce(result,
      jsonb_build_object('request_id',id,'rows',(select jsonb_agg(jsonb_build_object('index',i-1,'url',url,
        'status',case when ack->>'status'='rejected' then 'rejected'
        when epoch>=issued+300 then case when ack is null then 'expired' else 'expired_after_ack' end
        when ack is null then 'submitted' else 'waiting' end) order by i)
        from jsonb_array_elements_text(raw_body::jsonb->'urls') with ordinality u(url,i))))
        order by issued desc,id),'[]') into v from fashion_select.packet
        where owner_id=b.participant and worker_id=b.worker and issued>=b.starts;
    v:=jsonb_build_object('scope',scope,'offline',false,'groups',v);
  elsif side='p' and action='authorize' then
    pos:=(q->>'index')::int;
    v:=to_jsonb(exists(select from fashion_select.packet where owner_id=b.participant and worker_id=b.worker
      and issued>=b.starts and id=k and pos between 0 and 19 and fingerprint=q#>>'{receipt,request_sha256}'
      and epoch<(q#>>'{receipt,expires}')::bigint and raw_body::jsonb->'urls'->>pos=q->>'url'
      and result->'rows'->pos->'draft'->'receipt'=q->'receipt'));
  elsif side='r' and action='list' and q->'pending'='true' and q->'limit'='4' then
    with page as (select id,ticket from fashion_select.packet where owner_id=b.participant and worker_id=b.worker
      and issued>=b.starts and issued<=epoch and epoch<issued+300 and result is null and offers<3
      order by ticket limit 4 for update skip locked),
    moved as (update fashion_select.packet h set ticket=default,offers=offers+1 from page
              where h.owner_id=b.participant and h.id=page.id returning h.id,page.ticket)
    select coalesce(jsonb_agg(prefix||id||'.json' order by ticket),'[]') into v from moved;
  elsif side='r' and action='read' then
    select jsonb_build_object('subject',owner_key,'node',b.worker,'issued',issued,'expires',issued+300,
      'body',raw_body,'sha256',fingerprint) into strict v from fashion_select.packet
      where owner_id=b.participant and worker_id=b.worker and prefix||id||'.json'=q->>'path';
  elsif side='w' and action in ('ack','result') then
    select * into strict p from fashion_select.packet where owner_id=b.participant and worker_id=b.worker
      and prefix||id||'.json'=q->>'path' and issued>=b.starts and issued<=epoch and epoch<issued+300 for update;
    if action='ack' then
      a:=(q->'receipt')-'input_path';
      if (q#>>'{receipt,input_path}'=q->>'path' and a->'offline'='false' and a->>'request_id'=p.id
          and a->>'sha256'=p.fingerprint and (p.ack is null or a=p.ack)
          and ((a->>'status'='queued' and a->>'job_id' ~ '^[0-9a-f]{64}$')
            or (a->>'status'='rejected' and a->'job_id'='null'))) is not true then raise exception 'select_ack'; end if;
      if p.ack is null then
        update fashion_select.packet set ack=a,offers=0 where owner_id=b.participant and id=p.id returning ack into strict v;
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
              and detail->'publication_allowed'='false' and detail->'storage_allowed'='false'
              and not detail ?| array['files','photos','photo']) is not true then raise exception 'select_facts'; end if;
        end if;
      end loop;
      if p.result is null then
        update fashion_select.packet set result=g where owner_id=b.participant and id=p.id returning result into strict v;
      else v:=p.result; end if;
    end if;
  else raise exception 'select_action'; end if;
  return jsonb_build_object('uid',owner_key,'node',b.worker,'namespace','select-private','op',action,'value',v);
end $$;
revoke all on function fashion_select.exchange(jsonb) from public,anon,authenticated;
grant usage on schema fashion_select to authenticated;
grant execute on function fashion_select.exchange(jsonb) to authenticated;
create function public.select_facts_v2(q jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select fashion_select.exchange(q) $$;
revoke all on function public.select_facts_v2(jsonb) from public,anon,authenticated;
grant execute on function public.select_facts_v2(jsonb) to authenticated;
commit;
