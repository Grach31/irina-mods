-- Disposable, empty, network-disabled Supabase Postgres only. No project migration.
begin;
create role participant;
create role collector;
create role confirmer;
create role publisher;
create role p_alice login in role participant;
create role p_bob login in role participant;
create role p_other login in role participant;
create role r_alice login in role collector;
create role r_bob login in role collector;
create role w_alice login in role confirmer;
create role w_bob login in role confirmer;
create role o_alice login in role publisher;
create role o_bob login in role publisher;

create table ticks(t bigint primary key);
insert into ticks values (0);
grant select on ticks to participant, collector, confirmer, publisher;
create function tick() returns bigint language sql stable as 'select t from ticks';
create function actor() returns text language sql stable as
  $$ select split_part(current_user,'_',2) $$;
create table members(uid text primary key, node text not null);
insert into members values ('alice','node'),('bob','node');
alter table members enable row level security;
create policy mine on members for select using(uid=actor() and node='node');
grant select on members to participant, collector, confirmer, publisher;
create function active() returns boolean language sql stable as
  $$ select exists(select from members) $$;

-- Only the isolated data owner can withdraw a stored JPEG or gallery rule. Do not edit the sealed
-- package or issue a replacement receipt. Affected rows keep their original link.
create function visible_history(package jsonb, withdrawn text[]) returns jsonb
language sql immutable strict as $$
  select case when cardinality(withdrawn)=0 then package else
    jsonb_set(package,'{rows}',(
      select jsonb_agg(case
        when ((entry->'draft'->>'body')::jsonb->'files') ?| withdrawn
          or ((entry->'draft'->>'body')::jsonb->'photo'->>'jpeg_sha256')=any(withdrawn)
          or ((entry->'draft'->>'body')::jsonb->'manifest'->'evidence'->>'rule')=any(withdrawn)
        then (entry-'draft')||jsonb_build_object('status','rejected','reason','media_denied')
        else entry end order by position)
      from jsonb_array_elements(package->'rows') with ordinality as items(entry,position)
    )) end
$$;

create sequence turn;
create table packets(
  uid text default actor(), id text check(id ~ '^[0-9a-f]{32}$'),
  body bytea not null check(octet_length(body) between 1 and 170240),
  fingerprint text generated always as (encode(sha256(body),'hex')) stored,
  issued bigint not null default tick(),
  expires bigint generated always as (issued+300) stored,
  ticket bigint default nextval('turn'), offers int not null default 0 check(offers between 0 and 3),
  ack jsonb, result jsonb,
  withdrawn text[] not null default '{}',
  visible_result jsonb generated always as (visible_history(result,withdrawn)) stored,
  admitted boolean generated always as (ack->>'status'='queued') stored,
  finished boolean generated always as (result is not null) stored,
  primary key(uid,id),
  check (ack is null or (ack->>'request_id'=id and ack->>'sha256'=fingerprint)),
  check (result is null or (ack is not null and result->>'request_id'=id))
);
create index pending on packets(uid,expires,ticket) where not finished and offers<3 and ticket is not null;
alter table packets enable row level security;
create policy view_own on packets for select using(uid=actor() and active());
create policy submit on packets for insert to participant with check(uid=actor() and active());
create policy offer on packets for update to collector, confirmer
  using(uid=actor() and active() and tick()>=issued and tick()<expires and result is null)
  with check(uid=actor() and active() and tick()>=issued and tick()<expires);
grant usage on sequence turn to participant,collector;
grant insert(id,body) on packets to participant;
grant select(uid,id,body,fingerprint,issued,expires,ack,visible_result) on packets to participant;
grant select(uid,id,body,fingerprint,issued,expires,offers,ticket,finished) on packets to collector;
grant update(ticket,offers) on packets to collector;
grant select(uid,id,ack,fingerprint,result,expires,issued) on packets to confirmer;
grant update(ack,result,offers) on packets to confirmer;
grant select(uid,id,admitted,finished,expires,issued) on packets to publisher;
create function fixed_receipt() returns trigger language plpgsql as $$
begin
  if old.ack is not null and old.ack is distinct from new.ack then
    raise exception 'fixed receipt';
  end if;
  return new;
end $$;
create trigger immutable_ack before update on packets for each row execute function fixed_receipt();

-- Test bytes only. No access to storage.objects, no update or delete capability.
create table objects(
  uid text default actor(), id text not null, name text not null, bytes bytea not null,
  primary key(uid,name), foreign key(uid,id) references packets(uid,id)
);
alter table objects enable row level security;
create policy read_private on objects for select to publisher using(uid=actor() and active());
create policy add_private on objects for insert to publisher with check(
  uid=actor() and active() and exists(select from packets p where p.uid=objects.uid
    and p.id=objects.id and p.admitted and not p.finished and tick()>=p.issued and tick()<p.expires)
);
grant select,insert(id,name,bytes) on objects to publisher;
commit;
