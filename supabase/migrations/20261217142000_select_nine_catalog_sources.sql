-- Align the permanent Select source contract with GCC #139.
-- Preserve role, RLS, review, expiration, price provenance and photo checks.
set local lock_timeout = '5s';

do $check$
begin
  if (select encode(sha256(convert_to(prosrc,'UTF8')),'hex') from pg_proc
      where oid='fashion_select.permitted(fashion_select.binding,jsonb,boolean)'::regprocedure)
      is distinct from '8586c890c4409e91b9608c30bb2cd5c8ab95e10f0a2cdbd93e2e8cf9fe6e317f'
      or (select encode(sha256(convert_to(prosrc,'UTF8')),'hex') from pg_proc
      where oid='fashion_select.exchange(jsonb)'::regprocedure)
      is distinct from 'f3a81893628b5f52daf803496892f1221bb192e484f9bbcb8d1dbf92a7f511f3'
  then raise exception 'Unexpected Fashion Select baseline; review the migration before applying'; end if;
end $check$;

create or replace function fashion_select.permitted(b fashion_select.binding, m jsonb, archived boolean)
returns boolean language plpgsql stable security invoker set search_path='' as $$
declare
  shop text:=m#>>'{facts,shop}';
  src jsonb:=b.sources->shop;
  old_card boolean:=coalesce(archived and m->'expires'=to_jsonb(b.previous_end) and not m?'official',false);
begin
  if b.ends is not null then return m->'expires'=to_jsonb(b.ends) and not m?'official'; end if;
  if not (b.enabled and b.editorial) then return false; end if;
  if m?'official' or (m?'price_source' and shop in
      ('gate31.ru','2moodstore.com','sela.ru','askent.ru','thecultt.com','bestwatch.ru','glasseslit.com','loverepublic.ru','lamoda.ru')) then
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
      if (item->>'shop' in ('gate31.ru','2moodstore.com','sela.ru','askent.ru','thecultt.com','bestwatch.ru','glasseslit.com','loverepublic.ru','lamoda.ru')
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
