-- Run on an isolated database after editorial/publications.sql and the Select and rejection migrations.
begin;
set local role service_role;
do $$
declare r jsonb; k text:='qa-reject-only'; s text:=repeat('a',32)||'-0'; c jsonb;
begin
 assert not has_function_privilege('anon','public.ms_ep_reject(text,text,text,boolean)','execute');
 assert not has_function_privilege('authenticated','public.ms_ep_reject(text,text,text,boolean)','execute');
 r:=public.ms_ep_reject('fashion',k,repeat('a',64),false);
 assert r->>'status'='rejected';
 assert public.ms_ep_reject('fashion',k,repeat('a',64),false)->>'status'='rejected';
 assert public.ms_ep_claim('fashion',k,repeat('b',64),'[{"kind":"text"}]')->>'error'='rejected';
 assert public.ms_ep_reject('history','private-story',repeat('c',64),true)->>'status'='rejected';
 assert public.ms_ep_claim('history','private-story',repeat('d',64),'[{"kind":"media"}]')->>'error'='rejected';
 assert (select plan#>>'{0,private_history}' from public.myspace_editorial_publications
         where space='history' and source_id='private-story')='true';
 r:=public.ms_ep_reject('select',s,repeat('a',64),false);
 assert r->>'status'='rejected';
 assert public.ms_select_claim(s,repeat('b',64),'9983fe8e-9a69-4ed5-b8ec-f8e056c2f280')->>'error'='already_claimed';
 c:=public.ms_ep_claim('history',k,repeat('a',64),'[{"kind":"text"}]');
 assert c->>'ok'='true';
 assert public.ms_ep_reject('history',k,repeat('a',64),true)->>'error'='rejection_not_available';
 assert public.ms_ep_checkpoint('history',k,(c->>'attempt_id')::uuid,0,'[123]')->>'status'='published';
 assert public.ms_ep_reject('history',k,repeat('a',64),true)->>'error'='rejection_not_available';
 assert (select message_ids from public.myspace_editorial_publications where space='history' and source_id=k)='[123]'::jsonb;
end $$;
rollback;
