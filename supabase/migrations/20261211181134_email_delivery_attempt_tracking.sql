create table public.email_delivery_logs (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid,
  edit_request_id uuid,
  listing_code text,
  email_type text not null check (email_type in ('listing_approved','edit_approved','edit_rejected')),
  recipient text,
  status text not null default 'sending' check (status in ('sending','accepted','failed')),
  provider_message_id text,
  error_message text,
  triggered_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_delivery_logs_target_check check (
    (email_type = 'listing_approved' and listing_id is not null and edit_request_id is null)
    or (email_type in ('edit_approved','edit_rejected') and listing_id is not null and edit_request_id is not null)
  )
);

create index email_delivery_logs_created_at_idx on public.email_delivery_logs (created_at desc);
create index email_delivery_logs_status_created_at_idx on public.email_delivery_logs (status, created_at desc);

alter table public.email_delivery_logs enable row level security;

revoke all on public.email_delivery_logs from anon, authenticated;
grant select on public.email_delivery_logs to authenticated;
grant all on public.email_delivery_logs to service_role;

create policy email_delivery_logs_admin_select
  on public.email_delivery_logs
  for select
  to authenticated
  using (public.is_marketplace_admin());
