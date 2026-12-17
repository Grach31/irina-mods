-- Disposable PostgreSQL only. Supply the Auth functions and Publisher preconditions
-- used by the real Select migrations, without contacting Supabase.
create role anon;
create role authenticated;
create role service_role bypassrls;
create role grach_moda_publisher;
create role authenticator;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$
 select current_setting('request.jwt.claims',true)::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$
 select (auth.jwt()->>'sub')::uuid
$$;
grant usage on schema auth to authenticated;
create schema grach_moda_guard;
create function grach_moda_guard.block_publisher_rest() returns void language plpgsql as $$begin end$$;
alter role authenticator set pgrst.db_pre_request='grach_moda_guard.block_publisher_rest';
