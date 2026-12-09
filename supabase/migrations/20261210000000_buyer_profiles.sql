-- Persist buyer profiles while keeping each buyer's name private.
create table if not exists public.buyer_profiles (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  buyer_number bigint generated always as identity unique,
  headline text not null check (char_length(trim(headline)) between 1 and 60),
  min_budget numeric(14,2) not null check (min_budget >= 0),
  max_budget numeric(14,2) not null check (max_budget >= min_budget),
  experience text not null,
  funding text not null,
  timeline text not null,
  industries text[] not null check (cardinality(industries) > 0),
  locations text[] not null check (cardinality(locations) > 0),
  about text not null default '' check (char_length(about) <= 280),
  is_public boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists buyer_profiles_public_idx on public.buyer_profiles (is_public, created_at desc);

create table if not exists public.buyer_profile_private (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (char_length(trim(full_name)) between 1 and 120),
  updated_at timestamptz not null default now()
);

alter table public.buyer_profiles enable row level security;
alter table public.buyer_profile_private enable row level security;

drop policy if exists "public and own buyer profiles" on public.buyer_profiles;
create policy "public and own buyer profiles" on public.buyer_profiles for select to anon, authenticated
using (is_public or owner_id = (select auth.uid()));
drop policy if exists "buyers create own profile" on public.buyer_profiles;
create policy "buyers create own profile" on public.buyer_profiles for insert to authenticated
with check (owner_id = (select auth.uid()));
drop policy if exists "buyers update own profile" on public.buyer_profiles;
create policy "buyers update own profile" on public.buyer_profiles for update to authenticated
using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
revoke all on public.buyer_profiles from anon, authenticated;
grant select (buyer_number, headline, min_budget, max_budget, experience, funding, timeline, industries, locations, about, is_public, created_at) on public.buyer_profiles to anon;
grant select (owner_id, buyer_number, headline, min_budget, max_budget, experience, funding, timeline, industries, locations, about, is_public, created_at) on public.buyer_profiles to authenticated;
grant insert (owner_id, headline, min_budget, max_budget, experience, funding, timeline, industries, locations, about, is_public, updated_at) on public.buyer_profiles to authenticated;
grant update (headline, min_budget, max_budget, experience, funding, timeline, industries, locations, about, is_public, updated_at) on public.buyer_profiles to authenticated;

drop policy if exists "buyers read own private profile" on public.buyer_profile_private;
create policy "buyers read own private profile" on public.buyer_profile_private for select to authenticated
using (owner_id = (select auth.uid()));
drop policy if exists "buyers create own private profile" on public.buyer_profile_private;
create policy "buyers create own private profile" on public.buyer_profile_private for insert to authenticated
with check (owner_id = (select auth.uid()));
drop policy if exists "buyers update own private profile" on public.buyer_profile_private;
create policy "buyers update own private profile" on public.buyer_profile_private for update to authenticated
using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
revoke all on public.buyer_profile_private from anon, authenticated;
grant select, insert, update on public.buyer_profile_private to authenticated;

