-- Terminal editorial decision. Reuse the publication ledger; never delete a card.
begin;
alter table public.myspace_editorial_publications
  drop constraint myspace_editorial_publications_status_check,
  add constraint myspace_editorial_publications_status_check
    check(status in ('publishing','published','failed','uncertain','rejected'));

create or replace function public.ms_ep_claim(p_space text,p_id text,p_revision text,p_plan jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.myspace_editorial_publications; token uuid:=gen_random_uuid(); begin
 if p_space not in ('fashion','history','finds') or p_id !~ '^[a-zA-Z0-9_.-]{1,200}$' or p_revision !~ '^[a-f0-9]{64}$'
 or jsonb_typeof(p_plan) is distinct from 'array' or jsonb_array_length(p_plan) not between 1 and 64 then raise exception 'invalid_plan'; end if;
 perform pg_advisory_xact_lock(hashtextextended('editorial:'||p_space||':'||p_id,0));
 select * into r from public.myspace_editorial_publications where space=p_space and source_id=p_id for update;
 if r.status='rejected' then return jsonb_build_object('error','rejected'); end if;
 if r.status in ('published','publishing','uncertain') then return jsonb_build_object('error',case r.status when 'published' then 'already_published' when 'publishing' then 'already_processing' else 'delivery_unconfirmed' end,'message_ids',r.message_ids); end if;
 if r.next_part>0 and (r.revision<>p_revision or r.plan<>p_plan) then return jsonb_build_object('error','partial_revision_changed'); end if;
 insert into public.myspace_editorial_publications(space,source_id,revision,plan,status,attempt_id)
 values(p_space,p_id,p_revision,p_plan,'publishing',token)
 on conflict(space,source_id) do update set revision=p_revision,plan=p_plan,status='publishing',attempt_id=token,error_code=null,updated_at=now();
 select * into r from public.myspace_editorial_publications where space=p_space and source_id=p_id;
 return jsonb_build_object('ok',true,'attempt_id',token,'next_part',r.next_part,'message_ids',r.message_ids);
end $$;

create function public.ms_ep_reject(p_space text,p_id text,p_revision text,p_private_history boolean) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.myspace_editorial_publications;
begin
 if (p_space in ('fashion','history','select') and
     p_id ~ '^[a-zA-Z0-9_.-]{1,200}$' and p_revision ~ '^[a-f0-9]{64}$' and
     p_private_history is not null and (not p_private_history or p_space='history') and
     (p_space<>'select' or p_id ~ '^[0-9a-f]{32}-(0|[1-9]|1[0-9])$')) is not true
 then raise exception 'invalid_rejection'; end if;
 perform pg_advisory_xact_lock(hashtextextended('editorial:'||p_space||':'||p_id,0));
 -- The unique key also serializes against the existing single-use Select claim.
 insert into public.myspace_editorial_publications(space,source_id,revision,plan,status)
 values(p_space,p_id,p_revision,jsonb_build_array(jsonb_build_object('kind','rejection',
   'private_history',case when p_private_history then true else null end,
   'confirmed_at',clock_timestamp())),'rejected')
 on conflict(space,source_id) do nothing;
 select * into r from public.myspace_editorial_publications
 where space=p_space and source_id=p_id for update;
 if r.status='rejected' then return jsonb_build_object('status','rejected'); end if;
 -- Preserve prior failed/ambiguous/partial publication receipts and their audit state.
 return jsonb_build_object('error','rejection_not_available','status',r.status);
end $$;
revoke all on function public.ms_ep_reject(text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.ms_ep_reject(text,text,text,boolean) to service_role;
notify pgrst,'reload schema';
commit;
