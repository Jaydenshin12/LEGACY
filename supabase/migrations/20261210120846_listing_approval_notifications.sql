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
