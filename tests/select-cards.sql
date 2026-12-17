-- Synthetic V9 history, already delivered before the moderation migration.
insert into fashion_select.binding(worker,starts,ends,enabled,editorial)
values ('3f304e3a-fd13-4de8-aefa-5993ee654f18',extract(epoch from now())::bigint-60,
        extract(epoch from now())::bigint+7200,true,true);
insert into fashion_select.packet(worker_id,id,raw_body,fingerprint,ttl,ack)
select worker,id,raw,encode(sha256(convert_to(raw,'UTF8')),'hex'),3600,'{"status":"queued"}'
from fashion_select.binding,generate_series(1,10) n,
lateral (select lpad(n::text,32,'0') id) k,
lateral (select '{"version":2,"request_id":"'||id||'","urls":["https://shop.example/item"]}' raw) r;
insert into fashion_select.card(packet_id,position_no,fingerprint,body)
select id,0,encode(sha256(convert_to(raw,'UTF8')),'hex'),raw
from fashion_select.packet, fashion_select.binding,
lateral (select jsonb_build_object('request_id',id,'index',0,'request_sha256',fingerprint,
 'version','select_card_v3','expires',ends,'publication_allowed',false,'title','Original','body','Private')::text raw) r;
update fashion_select.packet p set result=jsonb_build_object('request_id',p.id,
 'rows',jsonb_build_array(jsonb_build_object('index',0,'url','https://shop.example/item',
 'status','editorial_confirmed','fingerprint',c.fingerprint)))
from fashion_select.card c where c.packet_id=p.id;

select public.ms_select_claim(repeat('f',32)||'-0',repeat('c',64),'9983fe8e-9a69-4ed5-b8ec-f8e056c2f280');
select public.ms_ep_checkpoint(space,source_id,attempt_id,0,'[321]')
from public.myspace_editorial_publications where space='select';
create table public.qa_before as select * from public.myspace_editorial_publications;
