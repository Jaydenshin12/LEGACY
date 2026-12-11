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