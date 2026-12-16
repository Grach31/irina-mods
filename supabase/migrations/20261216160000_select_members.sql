-- Only the operator provisions individual memberships. There are no default grants.
begin;
do $$
begin
  if exists(select from fashion_select.binding where enabled)
     or exists(select from fashion_select.packet where result is null and issued+ttl>extract(epoch from now()))
  then raise exception 'Drain and disable Select before migration'; end if;
end $$;

create table fashion_select.membership(
  subject uuid primary key,
  valid_from timestamptz not null,
  expires timestamptz not null check(expires>valid_from),
  revoked boolean not null default false
);
alter table fashion_select.membership enable row level security;
revoke all on fashion_select.membership from public,anon,authenticated,service_role,grach_moda_publisher;
grant select on fashion_select.membership to authenticated,grach_moda_publisher;
create policy live_member on fashion_select.membership for select using (
  not revoked and valid_from<=clock_timestamp() and expires>clock_timestamp()
  and (current_user='grach_moda_publisher' or subject::text=current_setting('request.jwt.claims',true)::jsonb->>'sub')
);

-- Previously shared bytes have no individual attribution. Archive them without assigning an author.
alter table fashion_select.packet add column author uuid,
  add column withheld boolean not null default false;
alter table fashion_select.packet alter column author set default auth.uid();
create index select_personal on fashion_select.packet(author,issued desc,id);
create policy own_packet on fashion_select.packet as restrictive for all to authenticated,grach_moda_publisher
  using (not withheld and exists(select from fashion_select.membership m where m.subject=author))
  with check (not withheld and exists(select from fashion_select.membership m where m.subject=author));
alter policy current_node on fashion_select.binding using (
  enabled and worker='3f304e3a-fd13-4de8-aefa-5993ee654f18'
  and starts<=extract(epoch from now()) and ends>extract(epoch from now())
  and exists (
    select from (select nullif(current_setting('request.jwt.claims',true),'')::jsonb as claims) as jwt
    where claims->'is_anonymous'='false' and (claims->>'exp')::bigint>extract(epoch from now())
      and ((current_user='authenticated' and claims->>'role'='authenticated'
            and claims->>'sub'<>worker::text and claims#>>'{app_metadata,select_node}' is null
            and (claims->>'sub'='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
                 or claims#>>'{app_metadata,select_channel}'='v2')
            and exists(select from fashion_select.membership m where m.subject::text=claims->>'sub'))
        or (current_user='grach_moda_publisher' and claims->>'role'='grach_moda_publisher'
            and claims->>'sub'=worker::text))
  )
);

-- Append-only edits. A revision never rewrites GCC evidence, prices, URLs, photos or a receipt.
create table fashion_select.copy_revision (
  packet_id text not null, position_no int not null, revision int not null check(revision>0),
  fingerprint text not null, editor uuid not null default auth.uid(),
  saved_at timestamptz not null default now(), title text not null, body text not null,
  primary key(packet_id,position_no,revision),
  foreign key(packet_id,position_no) references fashion_select.card(packet_id,position_no),
  check (length(btrim(title)) between 1 and 200 and length(btrim(body)) between 1 and 6000
    and title !~ '[[:cntrl:]]' and (title||' '||body) !~* '(https?[:/]|www[.]|[<>@₽$€]|[[:digit:]]|рубл|наличи|артикул|[[:<:]](rub|usd|eur)[[:>:]])')
);
alter table fashion_select.copy_revision enable row level security;
revoke all on fashion_select.copy_revision from public,anon,authenticated,service_role,grach_moda_publisher;
grant select,insert(packet_id,position_no,revision,fingerprint,title,body) on fashion_select.copy_revision to authenticated;
create policy own_copy on fashion_select.copy_revision for all to authenticated using (
  editor=auth.uid() and exists(select from fashion_select.card c
    where c.packet_id=copy_revision.packet_id and c.position_no=copy_revision.position_no
      and c.fingerprint=copy_revision.fingerprint)
);

-- Preserve the installed worker protocol, queue, JPEG proof and result assembly verbatim.
alter function fashion_select.exchange(jsonb) rename to publisher_exchange;
revoke execute on function fashion_select.publisher_exchange(jsonb) from authenticated,public,anon,service_role;

create function fashion_select.exchange(q jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  b fashion_select.binding%rowtype;
  who uuid;
  epoch bigint:=floor(extract(epoch from clock_timestamp()));
  action text:=q->>'op'; k text:=q->>'id';
  space_key constant text:='myspace'; scope text; v jsonb; data jsonb;
  original text:=q->>'body'; packet_hash text:=q->>'sha256';
  lifetime integer; pos integer; curs fashion_select.packet%rowtype;
  last_copy fashion_select.copy_revision%rowtype;
begin
  if current_user='grach_moda_publisher' then
    return fashion_select.publisher_exchange(q);
  end if;
  who:=auth.uid();
  select * into b from fashion_select.binding where enabled and starts<=epoch and ends>epoch;
  if not found or (current_user='authenticated' and who<>b.worker and q->>'side'='p'
     and q->>'namespace'='select-private' and q->>'node'=b.worker::text and q->>'uid'=space_key
     and exists(select from fashion_select.membership where subject=who)) is not true
  then raise sqlstate 'PT403' using message='Select membership required'; end if;
  lifetime:=case when b.editorial then 3600 else 300 end;
  scope:=encode(sha256(convert_to('["select-profile","'||space_key||'"]','UTF8')),'hex');
  if action='subject' then v:=to_jsonb(space_key);
  elsif action='member' then
    select jsonb_build_object('subject',who,'expires',least(b.ends,floor(extract(epoch from expires))::bigint))
      into strict v from fashion_select.membership where subject=who;
  elsif action in ('put','receipt') then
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
      perform pg_advisory_xact_lock(hashtextextended('fashion_select:'||who::text,0));
      if not exists(select from fashion_select.packet where id=k) then
        if epoch+lifetime>=b.ends or (select count(*) from fashion_select.packet where issued+ttl>epoch)>=10
          then raise exception 'select_window'; end if;
        insert into fashion_select.packet(worker_id,id,raw_body,fingerprint,ttl)
          values(b.worker,k,original,packet_hash,lifetime);
      end if;
    end if;
    select jsonb_build_object('scope',scope,'request_id',id,'sha256',fingerprint,'job_id',ack->'job_id',
      'status',coalesce(ack->>'status',case when epoch>=issued+ttl then 'expired' else 'submitted' end))
      into v from fashion_select.packet where worker_id=b.worker
      and id=k and fingerprint=packet_hash and (action='receipt' or raw_body=original);
    if not found then raise sqlstate 'PT403' using message='Select receipt unavailable'; end if;
  elsif b.editorial and action='card' then
    pos:=(q->>'index')::integer;
    select to_jsonb(c.body) into v from fashion_select.objects c
      where c.packet_id=k and c.position_no=pos and c.fingerprint=q->>'fingerprint';
    if not found then raise sqlstate 'PT403' using message='Select card unavailable'; end if;
  elsif b.editorial and action in ('copy','edit') then
    pos:=(q->>'index')::integer;
    perform pg_advisory_xact_lock(hashtextextended('select-copy:'||k||':'||pos,0));
    if not exists(select from fashion_select.card c where c.packet_id=k and c.position_no=pos
                  and c.fingerprint=q->>'fingerprint')
    then raise sqlstate 'PT403' using message='Select card unavailable'; end if;
    select * into last_copy from fashion_select.copy_revision where packet_id=k and position_no=pos
      order by revision desc limit 1;
    if action='edit' then
      if (q-array['uid','namespace','node','side','op','id','index','fingerprint','revision','title','body']='{}'::jsonb
          and jsonb_typeof(q->'title')='string' and jsonb_typeof(q->'body')='string'
          and q->'revision'=to_jsonb(coalesce(last_copy.revision,0))) is not true
      then raise sqlstate 'PT409' using message='Select revision conflict'; end if;
      insert into fashion_select.copy_revision(packet_id,position_no,revision,fingerprint,title,body)
        values(k,pos,coalesce(last_copy.revision,0)+1,q->>'fingerprint',q->>'title',q->>'body')
        returning * into last_copy;
    end if;
    v:=jsonb_build_object('revision',coalesce(last_copy.revision,0),'title',last_copy.title,'body',last_copy.body);
  elsif action='history' then
    if q?'after' then
      select * into curs from fashion_select.packet where id=q->>'after';
      if not found then raise sqlstate 'PT403' using message='Select history unavailable'; end if;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('scope',scope)||coalesce(result,
      jsonb_build_object('request_id',id,'rows',(select jsonb_agg(jsonb_build_object('index',i-1,'url',url,
        'status',case when ack->>'status'='rejected' then 'rejected'
        when epoch>=issued+ttl then case when ack is null then 'expired' else 'expired_after_ack' end
        when ack is null then 'submitted' else 'waiting' end) order by i)
        from jsonb_array_elements_text(raw_body::jsonb->'urls') with ordinality u(url,i))))
        order by issued desc,id),'[]') into v from (select * from fashion_select.packet where worker_id=b.worker and issued>=b.starts
          and (curs.id is null or issued<curs.issued or (issued=curs.issued and id>curs.id))
          order by issued desc,id limit 10) recent;
    v:=jsonb_build_object('scope',scope,'offline',false,'groups',v,
                          'next',case when jsonb_array_length(v)=10 then v->9->>'request_id' end);
  elsif action='authorize' then
    pos:=(q->>'index')::int;
    v:=to_jsonb(exists(select from fashion_select.packet where worker_id=b.worker
      and issued>=b.starts and id=k and pos between 0 and 19 and fingerprint=q#>>'{receipt,request_sha256}'
      and epoch<(q#>>'{receipt,expires}')::bigint and raw_body::jsonb->'urls'->>pos=q->>'url'
      and result->'rows'->pos->'draft'->'receipt'=q->'receipt'));
  else raise exception 'select_action'; end if;
  return jsonb_build_object('uid',space_key,'node',b.worker,'namespace','select-private','op',action,'value',v);
end $$;
revoke execute on function fashion_select.exchange(jsonb) from public,anon,service_role;
grant execute on function fashion_select.exchange(jsonb) to authenticated,grach_moda_publisher;
create or replace function public.select_facts_v2(q jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select fashion_select.exchange(q) $$;
notify pgrst, 'reload schema';
commit;
