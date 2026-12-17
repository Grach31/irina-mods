-- Disposable moderation database only. Simulate a binding whose former horizon has passed.
begin;
update fashion_select.binding set starts=extract(epoch from now())::bigint-9000,
  previous_end=extract(epoch from now())::bigint-3600;
insert into fashion_select.packet(worker_id,id,raw_body,fingerprint,ttl,ack,issued)
select worker,id,raw,encode(sha256(convert_to(raw,'UTF8')),'hex'),3600,'{"status":"queued"}',
       case when n=11 then starts+10 else extract(epoch from now())::bigint end
from fashion_select.binding,generate_series(11,13) n,
lateral (select lpad(n::text,32,'0') id) k,
lateral (select '{"version":2,"request_id":"'||id||'","urls":["https://www.gate31.ru/product/test"]}' raw) r;
insert into fashion_select.card(packet_id,position_no,fingerprint,body)
select id,0,encode(sha256(convert_to(raw,'UTF8')),'hex'),raw
from fashion_select.packet, fashion_select.binding,
lateral (select jsonb_build_object('request_id',id,'index',0,'request_sha256',fingerprint,
 'version','select_card_v3','publication_allowed',false,'title','Original','body','Private',
 'facts',jsonb_build_object('shop','gate31.ru','kind','product'),'photos',jsonb_build_array('synthetic'),
 'source_sha256',repeat('c',64),'price_source',jsonb_build_object('kind','catalog','sha256',repeat('c',64),'live',false))
 || case when right(id,2)='11' then jsonb_build_object('expires',previous_end)
    else jsonb_build_object('expires',null,'official',jsonb_build_object('shop','gate31.ru','review',
      repeat('b',64),'expires',null,'photos',true,'publication',true)) end as raw_json) j,
lateral (select raw_json::text raw) r where right(id,2) in ('11','12','13');
update fashion_select.packet p set result=jsonb_build_object('request_id',p.id,
 'rows',jsonb_build_array(jsonb_build_object('index',0,'status','editorial_confirmed','fingerprint',c.fingerprint)))
 from fashion_select.card c where c.packet_id=p.id and p.result is null;
update fashion_select.packet set withheld=true where right(id,2)='13';

set local role grach_moda_publisher;
set local request.jwt.claims='{"role":"grach_moda_publisher","sub":"3f304e3a-fd13-4de8-aefa-5993ee654f18","is_anonymous":false,"exp":4102444800}';
do $$
declare q jsonb:='{"side":"w","uid":"myspace","namespace":"select-private","op":"sources","node":"3f304e3a-fd13-4de8-aefa-5993ee654f18"}';
  src jsonb:=jsonb_build_object('review',repeat('b',64),'expires',null,'photos',true,'publication',true);
begin
  begin
    perform public.select_facts_v2(q||jsonb_build_object('sources',jsonb_build_object('example.org',src)));
    raise exception 'Unexpected success';
  exception when others then assert sqlerrm='select_sources'; end;
  assert public.select_facts_v2(q||jsonb_build_object('sources',jsonb_build_object('gate31.ru',src)))#>'{value,gate31.ru}'=src;
end $$;
reset role;
set local role authenticated;
set local request.jwt.claims='{"role":"authenticated","sub":"9983fe8e-9a69-4ed5-b8ec-f8e056c2f280","is_anonymous":false,"exp":4102444800}';
do $$ begin
  assert (select count(*) from fashion_select.card where right(packet_id,2) in ('11','12','13'))=2;
  assert (select count(*) from fashion_select.card where right(packet_id,2)='13')=0;
end $$;
insert into fashion_select.copy_revision(packet_id,position_no,revision,fingerprint,title,body)
  select packet_id,0,1,fingerprint,'Edit','New text' from fashion_select.card where right(packet_id,2)='12';
reset role;
update fashion_select.binding set sources=jsonb_set(sources,'{gate31.ru,photos}','false');
set local role authenticated;
do $$ begin
  assert not exists(select from fashion_select.card where right(packet_id,2) in ('11','12','13'));
end $$;
reset role;
-- Restore the test fixture only, keeping withheld unchanged.
update fashion_select.binding set sources=jsonb_set(sources,'{gate31.ru,photos}','true');
select set_config('qa.fingerprint',(select fingerprint from fashion_select.card where right(packet_id,2)='12'),true);
-- The cached projection is still valid, but cannot reserve a send without GCC.
set local role service_role;
select set_config('qa.stale',public.ms_select_check(lpad('12',32,'0')||'-0',repeat('e',64),null)->>'probe',true);
select set_config('qa.probe',public.ms_select_check(lpad('12',32,'0')||'-0',repeat('e',64),null)->>'probe',true);
do $$
declare k text:=lpad('12',32,'0')||'-0'; probe uuid:=current_setting('qa.probe');
begin
  assert public.ms_select_check(k,repeat('e',64),probe)->'confirmed'='false';
  assert public.ms_select_check(lpad('11',32,'0')||'-0',repeat('e',64),probe)->>'error'='unavailable';
  assert public.ms_select_check(k,repeat('c',64),probe)->>'error'='unavailable';
  assert public.ms_select_check(k,repeat('e',64),current_setting('qa.stale')::uuid)->>'error'='unavailable';
  assert public.ms_select_claim(k,repeat('e',64),'9983fe8e-9a69-4ed5-b8ec-f8e056c2f280',
    jsonb_build_array(jsonb_build_object('kind','photo','count',1,'copy_revision',1,
      'fingerprint',current_setting('qa.fingerprint'))),probe)->>'error'='select_sources_changed';
  begin
    perform public.ms_select_claim(k,repeat('e',64),'9983fe8e-9a69-4ed5-b8ec-f8e056c2f280');
    raise exception 'dated claim bypass';
  exception when sqlstate 'PT409' then null; end;
end $$;
reset role;
set local role grach_moda_publisher;
set local request.jwt.claims='{"role":"grach_moda_publisher","sub":"3f304e3a-fd13-4de8-aefa-5993ee654f18","is_anonymous":false,"exp":4102444800}';
do $$
declare q jsonb:='{"side":"w","uid":"myspace","namespace":"select-private","op":"sources","node":"3f304e3a-fd13-4de8-aefa-5993ee654f18"}';
  src jsonb:=(select sources from fashion_select.binding);
  r jsonb:=q||'{"op":"subject","side":"r","check_sources":true}';
begin
  perform public.select_facts_v2(q||jsonb_build_object('sources',src));
  assert public.select_facts_v2(r)#>>'{value,probe}'=current_setting('qa.probe');
  begin
    perform public.select_facts_v2(q||jsonb_build_object('sources','{}'::jsonb,'probe',current_setting('qa.stale')));
    raise exception 'late answer accepted';
  exception when no_data_found then null; end;
  assert (select source_ack is null and sources=src from fashion_select.binding);
  perform public.select_facts_v2(q||jsonb_build_object('sources',src,'probe',current_setting('qa.probe')));
  assert public.select_facts_v2(r)->>'value'='myspace';
  -- An unsolicited sync between check and claim invalidates the response.
  perform public.select_facts_v2(q||jsonb_build_object('sources',src));
  assert (select source_ack is null from fashion_select.binding);
  perform public.select_facts_v2(q||jsonb_build_object('sources',src,'probe',current_setting('qa.probe')));
end $$;
reset role;
-- Simulate a delayed server call without sleeping. No effect on the permanent binding.
savepoint delayed;
update fashion_select.binding set send_check=jsonb_set(send_check,'{deadline}',to_jsonb(now()-interval '1 second'));
set local role service_role;
do $$
declare k text:=lpad('12',32,'0')||'-0'; probe uuid:=current_setting('qa.probe');
begin
  assert public.ms_select_check(k,repeat('e',64),probe)->>'error'='unavailable';
  assert public.ms_select_claim(k,repeat('e',64),'9983fe8e-9a69-4ed5-b8ec-f8e056c2f280',
    jsonb_build_array(jsonb_build_object('kind','photo','count',1,'copy_revision',1,
      'fingerprint',current_setting('qa.fingerprint'))),probe)->>'error'='select_sources_changed';
end $$;
rollback to delayed;
set local role service_role;
do $$
declare
  k text:=lpad('12',32,'0')||'-0'; actor uuid:='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280';
  spec jsonb:=jsonb_build_object('copy_revision',1,'fingerprint',current_setting('qa.fingerprint'));
  parts jsonb:=jsonb_build_array(spec||'{"kind":"text","count":0}',spec||'{"kind":"album","count":2}');
  attempt uuid; probe uuid:=current_setting('qa.probe');
begin
  assert public.ms_select_check(k,repeat('e',64),probe)->'confirmed'='true';
  assert public.ms_select_claim(k,repeat('e',64),actor,parts,gen_random_uuid())->>'error'='select_sources_changed';
  assert public.ms_select_claim(k,repeat('a',64),actor,parts,probe)->>'error'='select_sources_changed';
  assert public.ms_select_claim(k,repeat('e',64),actor,jsonb_set(jsonb_set(parts,'{0,copy_revision}','0'),'{1,copy_revision}','0'),probe)->>'error'='select_sources_changed';
  assert not exists(select from public.myspace_editorial_publications where source_id=k);
  attempt:=(public.ms_select_claim(k,repeat('e',64),actor,parts,probe)->>'attempt_id')::uuid;
  assert attempt is not null;
  assert public.ms_select_check(k,repeat('e',64),null)->>'error'='already_claimed';
  assert public.ms_select_claim(k,repeat('e',64),actor,parts,probe)->>'error'='already_claimed';
  assert (select not (plan->0?'probe') from public.myspace_editorial_publications where source_id=k);
  assert public.ms_ep_checkpoint('select',k,attempt,0,'[21]')->>'status'='publishing';
  assert public.ms_ep_checkpoint('select',k,attempt,0,'[21]')->>'status'='publishing';
  assert public.ms_ep_checkpoint('select',k,attempt,1,'[22,23]')->>'status'='published';
  assert (select message_ids from public.myspace_editorial_publications where source_id=k)='[21,22,23]';
end $$;
reset role;
do $$ begin assert (select source_ack is null and send_check is null from fashion_select.binding); end $$;
update fashion_select.binding set enabled=false;
set local role authenticated;
do $$ begin
  assert not exists(select from fashion_select.packet);
  assert not exists(select from fashion_select.card);
end $$;
rollback;
