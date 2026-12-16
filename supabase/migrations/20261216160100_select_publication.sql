-- Reuse the editorial ledger and its idempotent checkpoint / uncertain transitions.
-- Claims for Select are single-use, even across a revision change. Never store private copy in plan.
begin;
alter table public.myspace_editorial_publications
  drop constraint myspace_editorial_publications_space_check,
  add constraint myspace_editorial_publications_space_check check(space in ('fashion','history','finds','select'));
create function public.ms_select_claim(p_id text,p_revision text,p_actor uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare t uuid;
begin
  if (p_id ~ '^[0-9a-f]{32}-(0|[1-9]|1[0-9])$' and p_revision ~ '^[a-f0-9]{64}$'
      and p_actor='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280') is not true then
    raise exception 'select_publication_scope';
  end if;
  insert into public.myspace_editorial_publications(space,source_id,revision,plan,status)
    values('select',p_id,p_revision,jsonb_build_array(jsonb_build_object(
      'actor',p_actor,'target','@stamboi','kind','text','confirmed_at',clock_timestamp())),'publishing')
    on conflict(space,source_id) do nothing returning attempt_id into t;
  if t is null then return jsonb_build_object('error','already_claimed'); end if;
  return jsonb_build_object('attempt_id',t);
end $$;
revoke all on function public.ms_select_claim(text,text,uuid) from public,anon,authenticated;
grant execute on function public.ms_select_claim(text,text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
