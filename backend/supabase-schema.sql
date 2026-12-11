-- CampusSpace Supabase / Postgres persistence schema
-- Run this SQL once in your Supabase SQL Editor, then set:
--   SUPABASE_URL=https://<project-ref>.supabase.co
--   SUPABASE_SERVICE_ROLE_KEY=<your-service-role-key>
-- in your deployment environment variables (e.g. Vercel Project Settings).

create table if not exists public.campusspace_collections (
  collection_name text primary key,
  records jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists idx_campusspace_collections_updated_at
  on public.campusspace_collections (updated_at desc);

-- Enable Row Level Security with no anon/authenticated policies so only
-- backend service-role requests can read or write collection state.
alter table public.campusspace_collections enable row level security;

revoke all on table public.campusspace_collections from anon, authenticated;
grant select, insert, update, delete on table public.campusspace_collections to service_role;
