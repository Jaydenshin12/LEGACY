-- Assign stable public listing codes and record buyer Contact us clicks for My Interests.
create sequence if not exists public.business_listing_code_seq;

alter table public.business_listings
  add column if not exists listing_code text;

with ranked_listings as (
  select id, row_number() over (order by created_at, id) as code_number
  from public.business_listings
  where listing_code is null
)
update public.business_listings as listing
set listing_code = 'TN-' || lpad(ranked_listings.code_number::text, 6, '0')
from ranked_listings
where listing.id = ranked_listings.id;

select setval(
  'public.business_listing_code_seq'::regclass,
  coalesce((select count(*) from public.business_listings), 1),
  coalesce((select count(*) from public.business_listings), 0) > 0
);

alter table public.business_listings
  alter column listing_code set not null;

create unique index if not exists business_listings_listing_code_key
  on public.business_listings (listing_code);

create or replace function public.assign_business_listing_code()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  next_code text;
begin
  next_code := nextval('public.business_listing_code_seq'::regclass)::text;
  new.listing_code := 'TN-' || case when length(next_code) < 6 then lpad(next_code, 6, '0') else next_code end;
  return new;
end;
$$;

drop trigger if exists business_listings_assign_code on public.business_listings;
create trigger business_listings_assign_code
before insert on public.business_listings
for each row execute function public.assign_business_listing_code();

grant usage, select on sequence public.business_listing_code_seq to authenticated;

create table if not exists public.buyer_listing_interests (
  buyer_id uuid not null references auth.users(id) on delete cascade,
  listing_id uuid not null references public.business_listings(id) on delete cascade,
  contacted_at timestamptz not null default now(),
  primary key (buyer_id, listing_id)
);
create index if not exists buyer_listing_interests_buyer_contacted_idx
  on public.buyer_listing_interests (buyer_id, contacted_at desc);

alter table public.buyer_listing_interests enable row level security;

drop policy if exists "buyers read own listing interests" on public.buyer_listing_interests;
create policy "buyers read own listing interests" on public.buyer_listing_interests for select to authenticated
using (buyer_id = (select auth.uid()));

drop policy if exists "buyers record own listing contacts" on public.buyer_listing_interests;
create policy "buyers record own listing contacts" on public.buyer_listing_interests for insert to authenticated with check (
  buyer_id = (select auth.uid())
  and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role in ('Buyer','Both'))
  and exists (select 1 from public.business_listings l where l.id = listing_id and l.publication_status = 'approved')
);

drop policy if exists "buyers update own listing contacts" on public.buyer_listing_interests;
create policy "buyers update own listing contacts" on public.buyer_listing_interests for update to authenticated
using (buyer_id = (select auth.uid()))
with check (buyer_id = (select auth.uid()));

grant select, insert, update on public.buyer_listing_interests to authenticated;
