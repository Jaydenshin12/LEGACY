-- PostgREST upserts require table-level privileges. RLS still confines writes to the signed-in owner.
grant select, insert, update on public.buyer_profiles to authenticated;
grant usage on sequence public.buyer_profiles_buyer_number_seq to authenticated;

