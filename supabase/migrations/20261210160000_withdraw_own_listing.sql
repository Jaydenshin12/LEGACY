create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create or replace function private.withdraw_own_listing(p_listing_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid := auth.uid();
  v_updated_id uuid;
begin
  if v_owner_id is null then
    raise exception using errcode = '42501', message = 'Authentication required';
  end if;

  update public.business_listings
  set publication_status = 'withdrawn',
      updated_at = now()
  where id = p_listing_id
    and owner_id = v_owner_id
    and publication_status in ('pending', 'approved', 'rejected')
  returning id into v_updated_id;

  if v_updated_id is null then
    raise exception using errcode = 'P0002', message = 'Listing not found or already cancelled';
  end if;
end;
$$;

revoke all on function private.withdraw_own_listing(uuid) from public, anon, authenticated;
grant execute on function private.withdraw_own_listing(uuid) to authenticated;

create or replace function public.withdraw_own_listing(p_listing_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  select private.withdraw_own_listing(p_listing_id);
$$;

revoke all on function public.withdraw_own_listing(uuid) from public, anon, authenticated;
grant execute on function public.withdraw_own_listing(uuid) to authenticated;
notify pgrst, 'reload schema';
