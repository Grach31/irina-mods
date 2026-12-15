-- Only for the disposable role database in local-server.sql. Not a hosted migration.
-- Execute as the individual login. No elevated function or browser SQL access.
begin;
create function proof(t text) returns text language sql immutable strict as
  $$ select encode(sha256(convert_to(t,'UTF8')),'hex') $$;

create function scoped(q jsonb, v jsonb) returns jsonb language plpgsql stable security invoker as $$
begin
  if (active() and q->>'uid'=actor() and q->>'namespace'='select-pilot'
          and exists(select from members where uid=actor() and node=q->>'node')) is not true
    then raise exception 'inactive'; end if;
  return jsonb_build_object('uid',actor(),'node',q->>'node','namespace','select-pilot','op',q->>'op','value',v);
end $$;

create function select_p_v2(q jsonb) returns jsonb language plpgsql security invoker as $$
declare op text:=q->>'op'; k text:=q->>'id'; v jsonb;
  scope text:=proof('["select-profile","'||actor()||'"]');
begin
  perform scoped(q,null);
  if op='subject' then return scoped(q,to_jsonb(actor())); end if;
  if op='history' then
    select coalesce(jsonb_agg(jsonb_build_object('scope',scope) || coalesce(visible_result,
      jsonb_build_object('request_id',id,'rows',(select jsonb_agg(jsonb_build_object(
        'index',i-1,'url',url,'status',case when ack->>'status'='rejected' then 'rejected'
        when tick()>=expires then case when ack is null then 'expired' else 'expired_after_ack' end
        when ack is null then 'submitted' else 'waiting' end) order by i)
        from jsonb_array_elements_text(convert_from(body,'UTF8')::jsonb->'urls') with ordinality u(url,i))))
        order by issued desc,id),'[]') into v from packets;
    return scoped(q,jsonb_build_object('scope',scope,'offline',true,'groups',v));
  end if;
  if op='authorize' then
    return scoped(q,to_jsonb(exists(select from packets where id=k
      and fingerprint=q->'receipt'->>'request_sha256' and issued<=tick() and tick()<(q->'receipt'->>'expires')::bigint
      and convert_from(body,'UTF8')::jsonb->'urls'->>((q->>'index')::int)=q->>'url'
      and visible_result->'rows'->((q->>'index')::int)->'draft'->'receipt'=q->'receipt')));
  end if;
  if op='put' then
    if (proof(q->>'body')=q->>'sha256' and (q->>'body')::jsonb->>'request_id'=k) is not true
      then raise exception 'input'; end if;
    insert into packets(id,body) values(k,convert_to(q->>'body','UTF8')) on conflict do nothing;
  elsif op is distinct from 'receipt' then raise exception 'operation'; end if;
  select jsonb_build_object('scope',scope,'request_id',id,'sha256',fingerprint,'job_id',ack->'job_id',
    'status',coalesce(ack->>'status',case when tick()>=expires then 'expired' else 'submitted' end))
    into strict v from packets where id=k and fingerprint=q->>'sha256';
  return scoped(q,v);
end $$;

create function select_r_v2(q jsonb) returns jsonb language plpgsql security invoker as $$
declare v jsonb; prefix text:='select-input/'||actor()||'/';
begin
  perform scoped(q,null);
  if q->>'op'='subject' then return scoped(q,to_jsonb(actor())); end if;
  if q->>'op'='list' and q->'pending'='true' and q->'limit'='4' then
    with page as (select id,ticket from packets where not finished and offers<3 and ticket is not null
      and expires>tick() and issued<=tick() order by ticket limit 4 for update skip locked),
    moved as (update packets p set ticket=nextval('turn'),offers=offers+1 from page
              where p.id=page.id returning p.id,page.ticket)
    select coalesce(jsonb_agg(prefix||id||'.json' order by ticket),'[]') into v from moved;
  elsif q->>'op'='read' then
    select jsonb_build_object('subject',uid,'node',q->>'node','issued',issued,'expires',expires,
      'body',convert_from(body,'UTF8'),'sha256',fingerprint)
      into strict v from packets where prefix||id||'.json'=q->>'path';
  else raise exception 'operation'; end if;
  return scoped(q,v);
end $$;

create function select_w_v2(q jsonb) returns jsonb language plpgsql security invoker as $$
declare a jsonb:=(q->'receipt')-'input_path'; v jsonb; g jsonb:=q->'projection'->'groups'->0;
begin
  perform scoped(q,null);
  if q->>'op'='subject' then return scoped(q,to_jsonb(actor())); end if;
  if q->>'op'='ack' and a->'offline'='true' and q->'receipt'->>'input_path'=q->>'path'
     and a->>'status' in ('queued','rejected') then
    if (case a->>'status' when 'queued' then a->>'job_id' ~ '^[0-9a-f]{64}$'
        else a->'job_id'='null' end) is not true then raise exception 'receipt'; end if;
    select ack into strict v from packets where 'select-input/'||uid||'/'||id||'.json'=q->>'path'
      and fingerprint=a->>'sha256';
    if v=a then return scoped(q,v); end if;
    update packets set ack=a,offers=0 where 'select-input/'||uid||'/'||id||'.json'=q->>'path'
      and fingerprint=a->>'sha256' and (ack is null or ack=a) returning ack into strict v;
  elsif q->>'op'='result' and q->'projection'->'offline'='true'
    and q->'projection'->>'scope'=proof('["select-profile","'||actor()||'"]')
    and jsonb_typeof(g->'rows')='array'
    and jsonb_array_length(q->'projection'->'groups')=1 then
    update packets set result=g where 'select-input/'||uid||'/'||id||'.json'=q->>'path'
      and id=g->>'request_id' and fingerprint=q->>'sha256' and ack is not null
      returning result into strict v;
  else raise exception 'operation'; end if;
  return scoped(q,v);
end $$;

create function select_o_v2(q jsonb) returns jsonb language plpgsql security invoker as $$
declare k text:=q->>'id'; slot int:=(q->>'index')::int; v jsonb; data bytea; m jsonb;
  grp text:=proof('["my_space/fashion_select","select-input/'||actor()||'/'||k||'.json","select_moda"]');
  card text:=proof('["'||grp||'",'||slot::text||']');
  folder text:='select-pilot/'||proof('"'||actor()||'"')||'/'||card;
  fname text:=q->>'name';
begin
  perform scoped(q,null);
  if q->>'op'='subject' then return scoped(q,to_jsonb(actor())); end if;
  if (k ~ '^[0-9a-f]{32}$' and slot between 0 and 19 and q->>'mode'='select_moda' and q->>'folder'=folder)
    is not true then raise exception 'folder'; end if;
  if q->>'op'='list' and q->'offset'='0' then
    select coalesce(jsonb_agg(jsonb_build_object('name',split_part(name,'/',4)) order by name),'[]')
      into v from objects where id=k and starts_with(name,folder||'/');
  elsif (fname ~ '^(manifest[.]json|[0-9a-f]{64}[.]jpg)$') is not true then raise exception 'name';
  elsif q->>'op'='get' then
    select to_jsonb(encode(bytes,'hex')) into v from objects where id=k and name=folder||'/'||fname;
  elsif q->>'op'='put' then
    data:=decode(q->>'hex','hex');
    if fname='manifest.json' then
      m:=convert_from(data,'UTF8')::jsonb;
      if (m->>'version'='select_private_v1' and m->>'card_id'=card and m->'offline'='true'
        and m->>'destination'='select-pilot/'||proof('"'||actor()||'"')
        and m->>'recipient'=proof('["select-profile","'||actor()||'"]')
        and m->'storage_allowed'='false' and m->'publication_allowed'='false'
        and m->>'publication_status'='unpublished') is not true then raise exception 'manifest'; end if;
    elsif fname<>encode(sha256(data),'hex')||'.jpg' then raise exception 'bytes'; end if;
    insert into objects(id,name,bytes) values(k,folder||'/'||fname,data);
    v:='true';
  else raise exception 'operation'; end if;
  return scoped(q,v);
end $$;
revoke all on function select_p_v2(jsonb),select_r_v2(jsonb),select_w_v2(jsonb),select_o_v2(jsonb) from public;
grant execute on function select_p_v2(jsonb) to participant;
grant execute on function select_r_v2(jsonb) to collector;
grant execute on function select_w_v2(jsonb) to confirmer;
grant execute on function select_o_v2(jsonb) to publisher;
commit;
