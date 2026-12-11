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