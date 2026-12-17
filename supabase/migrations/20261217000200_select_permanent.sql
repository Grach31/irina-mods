-- Upgrade only a drained, disabled Select. Never enable the binding in this migration.
begin;
lock table fashion_select.binding, fashion_select.packet in share row exclusive mode;
do $$
begin
  if exists(select from fashion_select.binding where enabled)
     or exists(select from fashion_select.packet where not withheld and result is null and issued+ttl>extract(epoch from now()))
  then raise exception 'Drain and disable Select before migration'; end if;
end $$;

-- Preserve starts and the exact former horizon for immutable historical objects only.
alter table fashion_select.binding
  alter column ends drop not null,
  add column previous_end bigint,
  add column send_check jsonb,
  add column source_ack uuid,
  add column sources jsonb not null default '{}' check(jsonb_typeof(sources)='object' and octet_length(sources::text)<=4096),
  add constraint select_explicit_mode check (
    (ends is not null and previous_end is null) or
    (editorial and ends is null and previous_end is not null and previous_end>starts+300));
-- Only the installed owner's window. Never convert an unrelated or already expired grant.
update fashion_select.binding set previous_end=ends,ends=null
 where not enabled and editorial and worker='3f304e3a-fd13-4de8-aefa-5993ee654f18'
   and starts=1797324045 and ends=1797928845 and ends>extract(epoch from now());

alter policy current_node on fashion_select.binding to authenticated, grach_moda_publisher using (
  enabled and worker='3f304e3a-fd13-4de8-aefa-5993ee654f18'
  and starts<=extract(epoch from now()) and (ends is null or ends>extract(epoch from now()))
  and exists (
    select from (select nullif(current_setting('request.jwt.claims',true),'')::jsonb as claims) as jwt
    where claims->'is_anonymous'='false' and (claims->>'exp')::bigint>extract(epoch from now())
      and ((current_user='authenticated' and claims->>'role'='authenticated'
            and claims->>'sub'='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
            and claims#>>'{app_metadata,select_node}' is null)
        or (current_user='grach_moda_publisher' and claims->>'role'='grach_moda_publisher' and claims->>'sub'=worker::text))
  )
);
alter policy space_input on fashion_select.packet with check (
  fingerprint=encode(sha256(convert_to(raw_body,'UTF8')),'hex')
  and exists(select from fashion_select.binding b where b.worker=worker_id and auth.uid()<>b.worker
    and issued>=b.starts and (b.ends is null or issued+ttl<b.ends) and ttl=case when b.editorial then 3600 else 300 end)
);
-- Rights are a projection from the existing GCC Publisher, not client declarations.
grant update(sources,source_ack) on fashion_select.binding to grach_moda_publisher;
create policy publisher_sources on fashion_select.binding for update to grach_moda_publisher
  using (enabled and editorial and ends is null and worker='3f304e3a-fd13-4de8-aefa-5993ee654f18'
         and worker::text=current_setting('request.jwt.claims',true)::jsonb->>'sub'
         and current_setting('request.jwt.claims',true)::jsonb->>'role'='grach_moda_publisher'
         and current_setting('request.jwt.claims',true)::jsonb->'is_anonymous'='false'
         and (current_setting('request.jwt.claims',true)::jsonb->>'exp')::bigint>extract(epoch from now()))
  with check (enabled and editorial and ends is null and worker::text=current_setting('request.jwt.claims',true)::jsonb->>'sub');

-- Called both at delivery and by the read policies. A supplier deadline always wins.
create function fashion_select.permitted(b fashion_select.binding, m jsonb, archived boolean)
returns boolean language plpgsql stable security invoker set search_path='' as $$
declare
  shop text:=m#>>'{facts,shop}';
  src jsonb:=b.sources->shop;
  old_card boolean:=coalesce(archived and m->'expires'=to_jsonb(b.previous_end) and not m?'official',false);
begin
  if b.ends is not null then return m->'expires'=to_jsonb(b.ends) and not m?'official'; end if;
  if not (b.enabled and b.editorial) then return false; end if;
  if m?'official' or (m?'price_source' and shop in
      ('gate31.ru','2moodstore.com','sela.ru','askent.ru','thecultt.com','bestwatch.ru','glasseslit.com')) then
    return (m#>>'{facts,kind}'='product' and m#>>'{price_source,kind}'='catalog'
      and m#>>'{price_source,sha256}'=m->>'source_sha256' and m#>'{price_source,live}'='false'
      and src is not null and (src->'expires'='null' or (src->>'expires')::bigint>extract(epoch from now()))
      and (jsonb_array_length(m->'photos')=0 or src->'photos'='true')
      and (old_card or (m#>>'{official,shop}'=shop and m#>>'{official,review}'=src->>'review'
        and m#>'{official,expires}'=src->'expires' and m->'expires'=src->'expires'
        and (archived or ((m->'official')-'shop')=src)))) is true;
  end if;
  return old_card or m->'expires'='null' or (m->'expires'<>to_jsonb(b.previous_end) and jsonb_typeof(m->'expires')='number'
          and (m->>'expires')::bigint>extract(epoch from now()));
end $$;
revoke all on function fashion_select.permitted(fashion_select.binding,jsonb,boolean) from public,anon,service_role;
grant execute on function fashion_select.permitted(fashion_select.binding,jsonb,boolean) to authenticated,grach_moda_publisher;

alter policy read_card on fashion_select.card to authenticated,grach_moda_publisher using (
  exists(select from fashion_select.packet p join fashion_select.binding b on b.worker=p.worker_id
    where p.id=packet_id and b.editorial and p.ttl=3600 and p.fingerprint=body::jsonb->>'request_sha256'
      and p.issued>=b.starts and fashion_select.permitted(b,body::jsonb,true)
      and (current_user='grach_moda_publisher' or (
        p.result->'rows'->position_no->>'status'='editorial_confirmed'
        and p.result->'rows'->position_no->>'fingerprint'=card.fingerprint)))
);
alter policy read_piece on fashion_select.piece to authenticated,grach_moda_publisher using (
  exists(select from fashion_select.card c join fashion_select.packet p on p.id=c.packet_id join fashion_select.binding b on b.worker=p.worker_id
    where c.packet_id=piece.packet_id and c.position_no=piece.anchor
      and fashion_select.permitted(b,piece.body::jsonb,true)
      and (current_user='grach_moda_publisher' or (
        p.result->'rows'->piece.position_no->>'status'='editorial_member'
        and p.result->'rows'->piece.position_no->'parent'=to_jsonb(piece.anchor)
        and p.result->'rows'->piece.position_no->>'fingerprint'=piece.fingerprint)))
);
create policy current_card on fashion_select.card as restrictive for insert to grach_moda_publisher
  with check (exists(select from fashion_select.binding b where fashion_select.permitted(b,body::jsonb,false)));
create policy current_piece on fashion_select.piece as restrictive for insert to grach_moda_publisher
  with check (exists(select from fashion_select.binding b where fashion_select.permitted(b,body::jsonb,false)));

-- Keep the existing invoker RPC and its full packet, receipt and identity checks.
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
    and starts<=epoch and (ends is null or ends>epoch);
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
  if action='subject' then
    v:=to_jsonb(space_key);
    if side='r' and q->'check_sources'='true' and b.editorial and b.ends is null
       and b.source_ack is null and (b.send_check->>'deadline')::timestamptz>clock_timestamp() then
      v:=jsonb_build_object('subject',space_key,'probe',b.send_check->>'probe');
    end if;
  elsif side='w' and action='sources' and b.editorial and b.ends is null then
    if (q-array['uid','namespace','node','side','op','sources','probe']='{}'::jsonb
        and jsonb_typeof(q->'sources')='object' and octet_length((q->'sources')::text)<=4096) is not true
    then raise exception 'select_sources'; end if;
    for item in select jsonb_build_object('shop',key,'grant',value) from jsonb_each(q->'sources') loop
      detail:=item->'grant';
      if (item->>'shop' in ('gate31.ru','2moodstore.com','sela.ru','askent.ru','thecultt.com','bestwatch.ru','glasseslit.com')
          and detail-array['review','photos','publication','expires']='{}'::jsonb
          and jsonb_typeof(detail->'review')='string' and detail->>'review' ~ '^[0-9a-f]{64}$'
          and jsonb_typeof(detail->'photos')='boolean' and jsonb_typeof(detail->'publication')='boolean'
          and (detail->'expires'='null' or (jsonb_typeof(detail->'expires')='number'
               and detail->>'expires' ~ '^[0-9]{1,15}$' and (detail->>'expires')::bigint>epoch))) is not true
      then raise exception 'select_sources'; end if;
    end loop;
    -- An ordinary sync can invalidate a reply, never acknowledge a send.
    update fashion_select.binding set sources=q->'sources',source_ack=(q->>'probe')::uuid
      where worker=b.worker and (not (q?'probe') or
        (source_ack is null and send_check->>'probe'=q->>'probe'
         and (send_check->>'deadline')::timestamptz>clock_timestamp()))
      returning sources into strict v;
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
        if (b.ends is not null and epoch+lifetime>=b.ends) or (select count(*) from fashion_select.packet where issued+ttl>epoch)>=10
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
          and fashion_select.permitted(b,detail,false) and (detail->>'observed')::bigint between p.issued and epoch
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
  select * into b from fashion_select.binding where enabled and starts<=epoch and (ends is null or ends>epoch);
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
    if b.editorial and b.ends is null then
      return subject||jsonb_build_object('permanent',true,'editing_until',null,'previous_end',b.previous_end,'sources',b.sources);
    end if;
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

-- One outstanding send check for this single-owner binding. A new confirmation always
-- replaces the previous challenge. Its RPC timeout never limits Select or supplier rights.
create function public.ms_select_check(p_id text,p_revision text,p_probe uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare challenge uuid; ack uuid;
begin
  if (p_id ~ '^[0-9a-f]{32}-(0|[1-9]|1[0-9])$' and p_revision ~ '^[a-f0-9]{64}$') is not true
  then raise exception 'select_publication_scope'; end if;
  if exists(select from public.myspace_editorial_publications where space='select' and source_id=p_id)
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
create function public.ms_select_claim(p_id text,p_revision text,p_actor uuid,p_parts jsonb,p_probe uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare t uuid; part jsonb;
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
revoke all on function public.ms_select_claim(text,text,uuid,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.ms_select_claim(text,text,uuid,jsonb,uuid) to service_role;

-- The existing rejection/edit lock also serializes the final revision check.
create or replace function fashion_select.lock_publication() returns trigger
language plpgsql security definer set search_path='' as $$
declare k text:=split_part(new.source_id,'-',1); pos int:=split_part(new.source_id,'-',2)::int;
begin
  perform pg_advisory_xact_lock(hashtextextended('editorial:select:'||new.source_id,0));
  if exists(select from public.myspace_editorial_publications where space='select' and source_id=new.source_id)
  then return null; end if;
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
notify pgrst,'reload schema';
commit;
