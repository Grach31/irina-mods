-- V9, shared auth_space. Keep the existing binding, current_node and space_read policies.
-- No account creation, individual membership or change to the installed worker protocol.
begin;
do $$
begin
  if exists(select from fashion_select.binding where enabled)
     or exists(select from fashion_select.packet where result is null and issued+ttl>extract(epoch from now()))
  then raise exception 'Drain and disable Select before migration'; end if;
end $$;

-- No historical attribution. Only future authenticated submissions get the account ID.
alter table fashion_select.packet add column submitted_by uuid;
alter table fashion_select.packet alter column submitted_by set default auth.uid();
alter table fashion_select.packet add column if not exists withheld boolean not null default false;
create policy available_packet on fashion_select.packet as restrictive for all to authenticated,grach_moda_publisher
  using (not withheld) with check (not withheld);
create policy submission_account on fashion_select.packet as restrictive for insert to authenticated
  with check (submitted_by=auth.uid());
create index select_shared_history on fashion_select.packet(worker_id,issued desc,id) where not withheld;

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
create policy account_copy on fashion_select.copy_revision for all to authenticated using (
  editor=auth.uid() and exists(select from fashion_select.card c
    where c.packet_id=copy_revision.packet_id and c.position_no=copy_revision.position_no
      and c.fingerprint=copy_revision.fingerprint)
);

-- Delegate the existing proof, card, delivery and receipt protocol to the installed function.
-- Its subject check enforces the original JWT, binding, node, namespace, role and shared UID.
create or replace function public.select_facts_v2(q jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  b fashion_select.binding%rowtype;
  epoch bigint:=floor(extract(epoch from clock_timestamp()));
  action text:=q->>'op'; k text:=q->>'id';
  space_key constant text:='myspace'; scope text; v jsonb; subject jsonb;
  pos integer; curs fashion_select.packet%rowtype;
  last_copy fashion_select.copy_revision%rowtype;
begin
  if current_user='grach_moda_publisher' then
    return fashion_select.exchange(q);
  end if;
  select * into b from fashion_select.binding where enabled and starts<=epoch and ends>epoch;
  if not found or (current_user='authenticated' and auth.uid()='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
      and q->>'side'='p' and q->>'namespace'='select-private'
      and q->>'node'=b.worker::text and q->>'uid'=space_key) is not true
  then raise sqlstate 'PT403' using message='Shared Select unavailable'; end if;
  if action not in ('subject','history','copy','edit') then
    begin
      return fashion_select.exchange(q);
    exception when no_data_found then
      raise sqlstate 'PT403' using message='Select receipt unavailable';
    end;
  end if;
  subject:=fashion_select.exchange(q||jsonb_build_object('op','subject'));
  if subject->>'value' is distinct from space_key then
    raise sqlstate 'PT403' using message='Shared Select unavailable';
  end if;
  scope:=encode(sha256(convert_to('["select-profile","'||space_key||'"]','UTF8')),'hex');
  if action='subject' then
    if b.editorial then return subject||jsonb_build_object('editing_until',b.ends); end if;
    return subject;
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
  else raise sqlstate 'PT403' using message='Select operation unavailable'; end if;
  return jsonb_build_object('uid',space_key,'node',b.worker,'namespace','select-private','op',action,'value',v);
end $$;
revoke execute on function public.select_facts_v2(jsonb) from public,anon,service_role;
grant execute on function public.select_facts_v2(jsonb) to authenticated,grach_moda_publisher;
notify pgrst, 'reload schema';
commit;
