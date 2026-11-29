-- Owner-reviewed rights to publish exact Moda product photos in the public Telegram channel.
-- A row grants one photo (by SHA-256 of its bytes) for one product URL. Without an
-- 'allowed' row for every item of a draft, myspace-publish offers only the text version.
-- Rows are written by the owner in the Supabase dashboard; no client role can read or write them.
create table if not exists public.myspace_moda_photo_rights (
 photo_sha256 text primary key check (photo_sha256 ~ '^[a-f0-9]{64}$'),
 product_url text not null check (product_url ~ '^https://' and length(product_url) <= 2048),
 decision text not null check (decision in ('allowed', 'denied')),
 reviewed_on date not null, -- myspace-publish ignores reviews dated in the future
 reason text not null check (length(trim(reason)) between 20 and 2000),
 evidence jsonb not null check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) between 1 and 12),
 recorded_at timestamptz not null default now()
);
alter table public.myspace_moda_photo_rights enable row level security;
revoke all on public.myspace_moda_photo_rights from public, anon, authenticated;
grant select on public.myspace_moda_photo_rights to service_role;
