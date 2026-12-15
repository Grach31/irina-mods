-- Shared Select only. Apply with the binding disabled. Old packets retain their original lifetime.
begin;
do $$
begin
  if exists(select from fashion_select.binding where enabled) then
    raise exception 'Disable Select before migration';
  end if;
end $$;

alter table fashion_select.binding add column editorial boolean not null default false;
alter table fashion_select.packet add column ttl integer not null default 300 check(ttl in (300,3600));
grant insert(ttl) on fashion_select.packet to authenticated;
alter policy space_input on fashion_select.packet with check (
  fingerprint=encode(sha256(convert_to(raw_body,'UTF8')),'hex')
  and exists(select from fashion_select.binding b where b.worker=worker_id and auth.uid()<>b.worker
    and issued>=b.starts and issued+ttl<b.ends and ttl=case when b.editorial then 3600 else 300 end)
);
alter policy space_read on fashion_select.packet to authenticated, grach_moda_publisher using (
  exists(select from fashion_select.binding b where b.worker=worker_id and issued>=b.starts
    and (current_user='authenticated' or issued+ttl>extract(epoch from now())))
);
alter policy own_confirmation on fashion_select.packet to grach_moda_publisher using (
  result is null and issued+ttl>extract(epoch from clock_timestamp())
  and exists(select from fashion_select.binding b where b.worker=worker_id and issued>=b.starts)
) with check (
  issued+ttl>extract(epoch from clock_timestamp())
  and exists(select from fashion_select.binding b where b.worker=worker_id and issued>=b.starts)
);

-- Immutable editorial cards. Additional product payloads live in piece. Never put JPEGs into the history page.
create table fashion_select.card (
  packet_id text not null references fashion_select.packet(id),
  position_no integer not null check(position_no between 0 and 19),
  fingerprint text not null,
  body text not null check(octet_length(body) between 1 and 3650000),
  primary key(packet_id,position_no),
  check (fingerprint=encode(sha256(convert_to(body,'UTF8')),'hex'))
);
alter table fashion_select.card enable row level security;
revoke all on fashion_select.card from public,anon,authenticated,service_role,grach_moda_publisher;
grant select on fashion_select.card to authenticated,grach_moda_publisher;
grant insert on fashion_select.card to grach_moda_publisher;
create policy stage_card on fashion_select.card for insert to grach_moda_publisher with check (
  exists(select from fashion_select.packet p join fashion_select.binding b on b.worker=p.worker_id
    where p.id=packet_id and b.editorial and p.ttl=3600 and p.result is null and p.ack->>'status'='queued'
      and p.issued+p.ttl>extract(epoch from clock_timestamp())
      and position_no=(body::jsonb->>'index')::integer and p.fingerprint=body::jsonb->>'request_sha256'
      and p.raw_body::jsonb->'urls'->>position_no=body::jsonb->>'url')
);
create policy read_card on fashion_select.card for select to authenticated,grach_moda_publisher using (
  exists(select from fashion_select.packet p join fashion_select.binding b on b.worker=p.worker_id
    where p.id=packet_id and b.editorial and p.ttl=3600 and p.fingerprint=body::jsonb->>'request_sha256'
      and p.issued>=b.starts and (body::jsonb->>'expires')::bigint=b.ends
      and (current_user='grach_moda_publisher' or (
        p.result->'rows'->position_no->>'status'='editorial_confirmed'
        and p.result->'rows'->position_no->>'fingerprint'=card.fingerprint)))
);

-- A group owns the first product and an ordered commitment to each other product.
-- Keep large JPEG payloads independently readable without duplicating any copy.
create unique index one_selection on fashion_select.card(packet_id)
  where body::jsonb#>>'{facts,kind}'='product';
create table fashion_select.piece (
  packet_id text not null,
  position_no integer not null check(position_no between 1 and 19),
  anchor integer not null check(anchor>=0 and anchor<position_no),
  fingerprint text not null,
  body text not null check(octet_length(body) between 1 and 3650000),
  primary key(packet_id,position_no),
  foreign key(packet_id,anchor) references fashion_select.card(packet_id,position_no),
  check (fingerprint=encode(sha256(convert_to(body,'UTF8')),'hex'))
);
alter table fashion_select.piece enable row level security;
revoke all on fashion_select.piece from public,anon,authenticated,service_role,grach_moda_publisher;
grant select on fashion_select.piece to authenticated,grach_moda_publisher;
grant insert on fashion_select.piece to grach_moda_publisher;
create policy stage_piece on fashion_select.piece for insert to grach_moda_publisher with check (
  exists(select from fashion_select.card c join fashion_select.packet p on c.packet_id=p.id
    where c.packet_id=piece.packet_id and c.position_no=piece.anchor and p.result is null
      and p.ack->>'status'='queued' and p.issued+p.ttl>extract(epoch from clock_timestamp())
      and c.body::jsonb->>'version'='select_group_v4'
      and p.fingerprint=piece.body::jsonb->>'request_sha256'
      and p.raw_body::jsonb->'urls'->>piece.position_no=piece.body::jsonb->>'url'
      and c.body::jsonb->'members' @> jsonb_build_array(jsonb_build_object(
        'index',piece.position_no,'url',piece.body::jsonb->>'url','fingerprint',piece.fingerprint)))
);
create policy read_piece on fashion_select.piece for select to authenticated,grach_moda_publisher using (
  exists(select from fashion_select.card c join fashion_select.packet p on p.id=c.packet_id
    where c.packet_id=piece.packet_id and c.position_no=piece.anchor
      and c.body::jsonb->'expires'=piece.body::jsonb->'expires'
      and (current_user='grach_moda_publisher' or (
        p.result->'rows'->piece.position_no->>'status'='editorial_member'
        and p.result->'rows'->piece.position_no->'parent'=to_jsonb(piece.anchor)
        and p.result->'rows'->piece.position_no->>'fingerprint'=piece.fingerprint)))
);
create view fashion_select.objects with (security_invoker=true) as
  select packet_id,position_no,fingerprint,body from fashion_select.card
  union all select packet_id,position_no,fingerprint,body from fashion_select.piece;
revoke all on fashion_select.objects from public,anon,service_role;
grant select on fashion_select.objects to authenticated,grach_moda_publisher;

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
  lifetime integer;
  item jsonb; receipt jsonb; detail jsonb; pos integer; member jsonb; last_pos integer;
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
  lifetime:=case when b.editorial then 3600 else 300 end;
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
        if epoch+lifetime>=b.ends or (select count(*) from fashion_select.packet where issued+ttl>epoch)>=10
          then raise exception 'select_window'; end if;
        insert into fashion_select.packet(worker_id,id,raw_body,fingerprint,ttl)
          values(b.worker,k,original,packet_hash,lifetime);
      end if;
    end if;
    select jsonb_build_object('scope',scope,'request_id',id,'sha256',fingerprint,'job_id',ack->'job_id',
      'status',coalesce(ack->>'status',case when epoch>=issued+ttl then 'expired' else 'submitted' end))
      into strict v from fashion_select.packet where worker_id=b.worker
      and id=k and fingerprint=packet_hash and (action='receipt' or raw_body=original);
  elsif b.editorial and side='p' and action='card' then
    pos:=(q->>'index')::integer;
    select to_jsonb(c.body) into v from fashion_select.objects c
      where c.packet_id=k and c.position_no=pos and c.fingerprint=q->>'fingerprint';
    if not found then raise sqlstate 'PT403' using message='Select card unavailable'; end if;
  elsif b.editorial and ((side='r' and action='card') or (side='w' and action='stage')) then
    pos:=(q->>'index')::integer;
    select * into strict p from fashion_select.packet where worker_id=b.worker and ttl=3600
      and prefix||id||'.json'=q->>'path' and issued>=b.starts and issued<=epoch and issued+ttl>epoch
      and fingerprint=packet_hash and ack->>'status'='queued';
    if action='card' then
      select to_jsonb(c.body) into v from fashion_select.objects c where c.packet_id=p.id and c.position_no=pos;
    else
      detail:=original::jsonb;
      if (p.result is null and detail->>'version' in ('select_card_v3','select_group_v4','select_piece_v4')
          and detail->>'recipient'=scope
          and detail->>'request_id'=p.id and detail->>'request_sha256'=p.fingerprint
          and detail->'index'=to_jsonb(pos) and pos between 0 and jsonb_array_length(p.raw_body::jsonb->'urls')-1
          and detail->>'url'=p.raw_body::jsonb->'urls'->>pos and detail#>>'{facts,url}'=detail->>'url'
          and detail#>>'{facts,kind}' in ('product','news') and detail->'publication_allowed'='false'
          and (detail->>'expires')::bigint=b.ends and (detail->>'observed')::bigint between p.issued and epoch
          and case when detail->>'version'='select_piece_v4' then
            not detail ?| array['title','body','members'] and detail#>>'{facts,kind}'='product'
            and jsonb_typeof(detail->'parent')='number' and (detail->>'parent')::int between 0 and pos-1
          else not detail?'parent' and length(detail->>'title') between 1 and 200
            and length(detail->>'body') between 60 and 6000 end
          and jsonb_array_length(detail->'photos') between 0 and 3
          and not exists(select from jsonb_array_elements(detail->'photos') ph
            where ph->>'owner' is distinct from detail->>'url' or ph->>'jpeg_sha256' is distinct from
                  encode(sha256(decode(ph->>'jpeg','base64')),'hex'))
          and q->>'fingerprint'=encode(sha256(convert_to(original,'UTF8')),'hex'))
        is not true then raise exception 'select_card'; end if;
      if detail->>'version'='select_piece_v4' then
        insert into fashion_select.piece(packet_id,position_no,anchor,fingerprint,body)
          values(p.id,pos,(detail->>'parent')::int,q->>'fingerprint',original);
      else
        if detail->>'version'='select_group_v4' then
          if (detail#>>'{facts,kind}'='product' and jsonb_array_length(detail->'members') between 1 and 19)
            is not true then raise exception 'select_group'; end if;
          last_pos:=pos;
          for member in select value from jsonb_array_elements(detail->'members') loop
            if (member->'index'=to_jsonb((member->>'index')::int)
                and (member->>'index')::int>last_pos and member->>'fingerprint' ~ '^[0-9a-f]{64}$'
                and member->>'url'=p.raw_body::jsonb->'urls'->>((member->>'index')::int)
                and member->>'url'<>detail->>'url')
              is not true then raise exception 'select_member'; end if;
            last_pos:=(member->>'index')::int;
          end loop;
          if (select count(distinct value->>'url') from jsonb_array_elements(detail->'members'))
             <>jsonb_array_length(detail->'members') then raise exception 'select_duplicate'; end if;
        elsif detail?'members' then raise exception 'select_group'; end if;
        insert into fashion_select.card(packet_id,position_no,fingerprint,body)
          values(p.id,pos,q->>'fingerprint',original);
      end if;
      v:='true';
    end if;
  elsif side='p' and action='history' then
    select coalesce(jsonb_agg(jsonb_build_object('scope',scope)||coalesce(result,
      jsonb_build_object('request_id',id,'rows',(select jsonb_agg(jsonb_build_object('index',i-1,'url',url,
        'status',case when ack->>'status'='rejected' then 'rejected'
        when epoch>=issued+ttl then case when ack is null then 'expired' else 'expired_after_ack' end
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
      and issued>=b.starts and issued<=epoch and epoch<issued+ttl and result is null and ttl=lifetime and (offers<3 or ttl=3600)
      order by ticket limit 4 for update skip locked),
    moved as (update fashion_select.packet h set ticket=default,offers=least(3,offers+1) from page
              where h.id=page.id returning h.id,page.ticket)
    select coalesce(jsonb_agg(prefix||id||'.json' order by ticket),'[]') into v from moved;
  elsif side='r' and action='read' then
    select jsonb_build_object('subject',space_key,'node',b.worker,'issued',issued,'expires',issued+ttl,
      'body',raw_body,'sha256',fingerprint) into strict v from fashion_select.packet
      where worker_id=b.worker and ttl=lifetime and prefix||id||'.json'=q->>'path';
  elsif side='w' and action in ('ack','result') then
    select * into strict p from fashion_select.packet where worker_id=b.worker
      and prefix||id||'.json'=q->>'path' and issued>=b.starts and issued<=epoch and ttl=lifetime and epoch<issued+ttl for update;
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
        if item->>'status'='editorial_confirmed' then
          if not b.editorial or p.ttl<>3600 or item?'draft' or not exists(
             select from fashion_select.card c where c.packet_id=p.id and c.position_no=pos
             and c.fingerprint=item->>'fingerprint')
            then raise exception 'select_card_missing'; end if;
          select c.body::jsonb into strict detail from fashion_select.card c
            where c.packet_id=p.id and c.position_no=pos;
          if item?'parent' then raise exception 'select_parent'; end if;
          if detail->>'version'='select_group_v4' then
            for member in select value from jsonb_array_elements(detail->'members') loop
              if (g->'rows'->((member->>'index')::int) @> jsonb_build_object(
                  'status','editorial_member','parent',pos,'fingerprint',member->>'fingerprint',
                  'url',member->>'url')) is not true then raise exception 'select_incomplete'; end if;
            end loop;
          end if;
        elsif item->>'status'='editorial_member' then
          if not b.editorial or p.ttl<>3600 or item?'draft' or not exists(
            select from fashion_select.piece x where x.packet_id=p.id and x.position_no=pos
              and item->'parent'=to_jsonb(x.anchor) and item->>'fingerprint'=x.fingerprint
              and g->'rows'->x.anchor->>'status'='editorial_confirmed')
            then raise exception 'select_piece_missing'; end if;
        elsif item ?| array['fingerprint','parent'] then raise exception 'select_card_status';
        elsif item?'draft' then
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
