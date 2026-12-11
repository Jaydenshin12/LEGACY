-- thankyounext MVP database. Run once in Supabase Dashboard > SQL Editor.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  role text not null default 'Buyer' check (role in ('Buyer','Seller','Both')),
  created_at timestamptz not null default now()
);

create or replace function public.create_profile_for_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name, role)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), split_part(new.email, '@', 1)),
    case when new.raw_user_meta_data->>'requested_role' in ('Buyer','Seller','Both') then new.raw_user_meta_data->>'requested_role' else 'Buyer' end
  ) on conflict (id) do nothing;
  return new;
end;
$$;
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile after insert on auth.users
for each row execute procedure public.create_profile_for_new_user();

create table if not exists public.marketplace_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.marketplace_admins enable row level security;

create or replace function public.is_marketplace_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.marketplace_admins where user_id = (select auth.uid()));
$$;
revoke all on function public.is_marketplace_admin() from public;
grant execute on function public.is_marketplace_admin() to authenticated;

create sequence if not exists public.business_listing_code_seq;

create table if not exists public.business_listings (
  id uuid primary key default gen_random_uuid(),
  listing_code text not null unique,
  owner_id uuid not null references auth.users(id) on delete cascade,
  anonymous_title text not null,
  industry text not null,
  state text not null,
  area text not null,
  asking_price numeric(14,2) not null check (asking_price > 0),
  annual_revenue numeric(14,2) not null check (annual_revenue > 0),
  annual_profit numeric(14,2) not null,
  employees integer check (employees is null or employees >= 0),
  years_operating numeric(5,1) not null default 0 check (years_operating >= 0),
  description text not null default '',
  publication_status text not null default 'pending' check (publication_status in ('pending','approved','rejected','withdrawn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create or replace function public.assign_business_listing_code()
returns trigger
language plpgsql
set search_path = ''
as $
declare
  next_code text;
begin
  next_code := nextval('public.business_listing_code_seq'::regclass)::text;
  new.listing_code := 'TN-' || case when length(next_code) < 6 then lpad(next_code, 6, '0') else next_code end;
  return new;
end;
$;

drop trigger if exists business_listings_assign_code on public.business_listings;
create trigger business_listings_assign_code
before insert on public.business_listings
for each row execute function public.assign_business_listing_code();
grant usage, select on sequence public.business_listing_code_seq to authenticated;

create index if not exists business_listings_status_created_idx on public.business_listings (publication_status, created_at desc);
create index if not exists business_listings_owner_idx on public.business_listings (owner_id, created_at desc);

create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  listing_id uuid references public.business_listings(id) on delete cascade,
  notification_type text not null check (notification_type in ('listing_approved')),
  title text not null,
  message text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists user_notifications_user_created_idx on public.user_notifications (user_id, created_at desc);
alter table public.user_notifications enable row level security;
drop policy if exists "users read own notifications" on public.user_notifications;
create policy "users read own notifications" on public.user_notifications for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "users mark own notifications read" on public.user_notifications;
create policy "users mark own notifications read" on public.user_notifications for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select on public.user_notifications to authenticated;
grant update (read_at) on public.user_notifications to authenticated;

create or replace function public.notify_listing_approved()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.publication_status is distinct from 'approved' and new.publication_status = 'approved' then
    insert into public.user_notifications (user_id, listing_id, notification_type, title, message)
    values (
      new.owner_id,
      new.id,
      'listing_approved',
      'Your listing is approved',
      'Your ' || new.industry || ' listing in ' || new.area || ', ' || new.state || ' has been approved and is now visible to buyers.'
    );
  end if;
  return new;
end;
$$;
revoke all on function public.notify_listing_approved() from public;
drop trigger if exists business_listing_approved_notification on public.business_listings;
create trigger business_listing_approved_notification
after update of publication_status on public.business_listings
for each row execute function public.notify_listing_approved();

-- Sensitive business identity is kept in a separate table with stricter access.
create table if not exists public.business_listing_private (
  listing_id uuid primary key references public.business_listings(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  business_name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.listing_files (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.business_listings(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  file_kind text not null check (file_kind in ('photo','business_document')),
  document_kind text check (document_kind is null or document_kind in ('biz_reg','biz_fin','biz_other')),
  storage_path text not null unique,
  original_name text not null,
  created_at timestamptz not null default now()
);
create index if not exists listing_files_listing_idx on public.listing_files (listing_id, file_kind);

create table if not exists public.buyer_listing_interests (
  buyer_id uuid not null references auth.users(id) on delete cascade,
  listing_id uuid not null references public.business_listings(id) on delete cascade,
  contacted_at timestamptz not null default now(),
  primary key (buyer_id, listing_id)
);
create index if not exists buyer_listing_interests_buyer_contacted_idx
  on public.buyer_listing_interests (buyer_id, contacted_at desc);

create table if not exists public.buyer_inquiries (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid references public.business_listings(id) on delete set null,
  sender_id uuid not null references auth.users(id) on delete cascade,
  message text not null check (char_length(trim(message)) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index if not exists buyer_inquiries_sender_idx on public.buyer_inquiries (sender_id, created_at desc);

alter table public.profiles enable row level security;
alter table public.business_listings enable row level security;
alter table public.business_listing_private enable row level security;
alter table public.listing_files enable row level security;
alter table public.buyer_inquiries enable row level security;
alter table public.buyer_listing_interests enable row level security;

drop policy if exists "profile read own" on public.profiles;
create policy "profile read own" on public.profiles for select to authenticated using (id = (select auth.uid()));
drop policy if exists "profile update own name" on public.profiles;
create policy "profile update own name" on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;

drop policy if exists "approved listings are public" on public.business_listings;
create policy "approved listings are public" on public.business_listings for select to anon, authenticated using (publication_status = 'approved');
drop policy if exists "owners and admins read listings" on public.business_listings;
create policy "owners and admins read listings" on public.business_listings for select to authenticated using (owner_id = (select auth.uid()) or public.is_marketplace_admin());
drop policy if exists "users create pending listings" on public.business_listings;
create policy "users create pending listings" on public.business_listings for insert to authenticated with check (owner_id = (select auth.uid()) and publication_status = 'pending');
drop policy if exists "owners remove pending listings" on public.business_listings;
create policy "owners remove pending listings" on public.business_listings for delete to authenticated using (owner_id = (select auth.uid()) and publication_status in ('pending','rejected'));
drop policy if exists "admins update listing status" on public.business_listings;
create policy "admins update listing status" on public.business_listings for update to authenticated using (public.is_marketplace_admin()) with check (public.is_marketplace_admin());
grant select on public.business_listings to anon, authenticated;
grant insert, delete on public.business_listings to authenticated;
grant update (publication_status, updated_at) on public.business_listings to authenticated;

drop policy if exists "private listing owner and admin" on public.business_listing_private;
create policy "private listing owner and admin" on public.business_listing_private for select to authenticated using (owner_id = (select auth.uid()) or public.is_marketplace_admin());
drop policy if exists "owner adds private listing details" on public.business_listing_private;
create policy "owner adds private listing details" on public.business_listing_private for insert to authenticated with check (owner_id = (select auth.uid()) and exists (select 1 from public.business_listings l where l.id = listing_id and l.owner_id = (select auth.uid())));
grant select, insert on public.business_listing_private to authenticated;

drop policy if exists "listing files owner admin or approved photos" on public.listing_files;
create policy "listing files owner admin or approved photos" on public.listing_files for select to anon, authenticated using (
  (file_kind = 'photo' and exists (select 1 from public.business_listings l where l.id = listing_id and l.publication_status = 'approved'))
  or (auth.uid() is not null and (owner_id = (select auth.uid()) or public.is_marketplace_admin()))
);
drop policy if exists "owner adds own listing files" on public.listing_files;
create policy "owner adds own listing files" on public.listing_files for insert to authenticated with check (owner_id = (select auth.uid()) and exists (select 1 from public.business_listings l where l.id = listing_id and l.owner_id = (select auth.uid())));
grant select, insert on public.listing_files to anon, authenticated;

drop policy if exists "buyer reads own inquiries" on public.buyer_inquiries;
drop policy if exists "participants and admins read inquiries" on public.buyer_inquiries;
create policy "participants and admins read inquiries" on public.buyer_inquiries for select to authenticated using (
  sender_id = (select auth.uid()) or public.is_marketplace_admin()
  or exists (select 1 from public.business_listings l where l.id = listing_id and l.owner_id = (select auth.uid()))
);
drop policy if exists "signed in buyers submit inquiries" on public.buyer_inquiries;
create policy "signed in buyers submit inquiries" on public.buyer_inquiries for insert to authenticated with check (
  sender_id = (select auth.uid()) and (listing_id is null or exists (select 1 from public.business_listings l where l.id = listing_id and l.publication_status = 'approved'))
);
grant select, insert on public.buyer_inquiries to authenticated;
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

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('seller-submissions','seller-submissions',false,5242880,array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf'];

drop policy if exists "owners upload seller submission files" on storage.objects;
create policy "owners upload seller submission files" on storage.objects for insert to authenticated with check (
  bucket_id = 'seller-submissions' and (storage.foldername(name))[1] = (select auth.uid())::text
);
drop policy if exists "owners admins and approved photos read seller files" on storage.objects;
create policy "owners admins and approved photos read seller files" on storage.objects for select to anon, authenticated using (
  bucket_id = 'seller-submissions' and exists (
    select 1 from public.listing_files f join public.business_listings l on l.id = f.listing_id
    where f.storage_path = name and (
      (f.file_kind = 'photo' and l.publication_status = 'approved')
      or (auth.uid() is not null and (f.owner_id = (select auth.uid()) or public.is_marketplace_admin()))
    )
  )
);
drop policy if exists "owners remove own seller files" on storage.objects;
create policy "owners remove own seller files" on storage.objects for delete to authenticated using (
  bucket_id = 'seller-submissions' and (storage.foldername(name))[1] = (select auth.uid())::text
);

-- Buyer profiles expose only buyer preferences and a display headline. Names stay private.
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
grant select, insert, update on public.buyer_profiles to authenticated;
grant usage on sequence public.buyer_profiles_buyer_number_seq to authenticated;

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

-- Seller edit request approvals.
create table if not exists public.business_listing_edit_requests (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.business_listings(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  proposed_changes jsonb not null check (jsonb_typeof(proposed_changes) = 'object'),
  license_storage_path text not null,
  license_original_name text not null,
  photo_files jsonb not null default '[]'::jsonb check (jsonb_typeof(photo_files) = 'array'),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  admin_note text not null default '',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null
);

create unique index if not exists business_listing_edit_one_pending_per_listing_idx
  on public.business_listing_edit_requests (listing_id) where status = 'pending';
create index if not exists business_listing_edit_requests_owner_created_idx
  on public.business_listing_edit_requests (owner_id, created_at desc);
create index if not exists business_listing_edit_requests_status_created_idx
  on public.business_listing_edit_requests (status, created_at desc);

alter table public.business_listing_edit_requests enable row level security;
drop policy if exists "listing owners and admins read edit requests" on public.business_listing_edit_requests;
create policy "listing owners and admins read edit requests"
  on public.business_listing_edit_requests for select to authenticated
  using (owner_id = (select auth.uid()) or public.is_marketplace_admin());
drop policy if exists "owners submit listing edit requests" on public.business_listing_edit_requests;
create policy "owners submit listing edit requests"
  on public.business_listing_edit_requests for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and status = 'pending'
    and exists (
      select 1 from public.business_listings l
      where l.id = listing_id and l.owner_id = (select auth.uid()) and l.publication_status = 'approved'
    )
  );
grant select, insert on public.business_listing_edit_requests to authenticated;

drop policy if exists "owners admins and approved photos read seller files" on storage.objects;
create policy "owners admins and approved photos read seller files"
  on storage.objects for select to anon, authenticated using (
    bucket_id = 'seller-submissions' and (
      exists (
        select 1 from public.listing_files f join public.business_listings l on l.id = f.listing_id
        where f.storage_path = name and (
          (f.file_kind = 'photo' and l.publication_status = 'approved')
          or (auth.uid() is not null and (f.owner_id = (select auth.uid()) or public.is_marketplace_admin()))
        )
      )
      or (
        auth.uid() is not null and exists (
          select 1 from public.business_listing_edit_requests r
          where (r.owner_id = (select auth.uid()) or public.is_marketplace_admin())
            and (
              r.license_storage_path = name
              or exists (
                select 1 from jsonb_array_elements(r.photo_files) as p(item)
                where p.item->>'storage_path' = name
              )
            )
        )
      )
    )
  );

create or replace function public.review_business_listing_edit(
  p_request_id uuid,
  p_action text,
  p_admin_note text default ''
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  edit_request public.business_listing_edit_requests%rowtype;
  changes jsonb;
begin
  if not public.is_marketplace_admin() then
    raise exception 'Administrator access is required';
  end if;

  select * into edit_request
  from public.business_listing_edit_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Edit request was not found';
  end if;
  if edit_request.status <> 'pending' then
    raise exception 'Edit request has already been reviewed';
  end if;

  if p_action = 'approve' then
    changes := edit_request.proposed_changes;
    update public.business_listings
    set industry = changes->>'industry',
        state = changes->>'location',
        area = changes->>'area',
        asking_price = (changes->>'price')::numeric,
        annual_revenue = (changes->>'revenue')::numeric,
        annual_profit = (changes->>'profit')::numeric,
        employees = nullif(nullif(changes->>'employees', 'N/A'), '')::integer,
        years_operating = coalesce(nullif(changes->>'age', '')::numeric, 0),
        description = coalesce(changes->>'desc', ''),
        updated_at = now()
    where id = edit_request.listing_id and publication_status = 'approved';

    if not found then
      raise exception 'The listing is no longer approved';
    end if;

    update public.business_listing_private
    set business_name = changes->>'name'
    where listing_id = edit_request.listing_id and owner_id = edit_request.owner_id;

    if jsonb_array_length(edit_request.photo_files) > 0 then
      delete from public.listing_files
      where listing_id = edit_request.listing_id and file_kind = 'photo';

      insert into public.listing_files
        (listing_id, owner_id, file_kind, document_kind, storage_path, original_name)
      select edit_request.listing_id, edit_request.owner_id, 'photo', null,
             p.item->>'storage_path', p.item->>'original_name'
      from jsonb_array_elements(edit_request.photo_files) as p(item);
    end if;

    update public.business_listing_edit_requests
    set status = 'approved', admin_note = coalesce(p_admin_note, ''),
        reviewed_at = now(), reviewed_by = (select auth.uid())
    where id = p_request_id;
  elsif p_action = 'reject' then
    update public.business_listing_edit_requests
    set status = 'rejected', admin_note = coalesce(p_admin_note, ''),
        reviewed_at = now(), reviewed_by = (select auth.uid())
    where id = p_request_id;
  else
    raise exception 'Action must be approve or reject';
  end if;
end;
$$;

revoke all on function public.review_business_listing_edit(uuid, text, text) from public;
grant execute on function public.review_business_listing_edit(uuid, text, text) to authenticated;

-- Constrain edit request uploads to the submitting owner's private folder.
alter table public.business_listing_edit_requests
  drop constraint if exists business_listing_edit_photo_count_check;
alter table public.business_listing_edit_requests
  add constraint business_listing_edit_photo_count_check
  check (jsonb_array_length(photo_files) = 0 or jsonb_array_length(photo_files) between 2 and 8);

drop policy if exists "owners submit listing edit requests" on public.business_listing_edit_requests;
create policy "owners submit listing edit requests"
  on public.business_listing_edit_requests for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and status = 'pending'
    and split_part(license_storage_path, '/', 1) = owner_id::text
    and nullif(trim(license_original_name), '') is not null
    and not exists (
      select 1 from jsonb_array_elements(photo_files) as p(item)
      where coalesce(split_part(p.item->>'storage_path', '/', 1), '') <> owner_id::text
        or nullif(trim(p.item->>'original_name'), '') is null
    )
    and exists (
      select 1 from public.business_listings l
      where l.id = listing_id and l.owner_id = (select auth.uid()) and l.publication_status = 'approved'
    )
  );
