# Connect thankyounext to Supabase

The site remains in demo mode until a Supabase project is created and its public project URL and publishable key are added to `supabase-config.js`.

## Setup

1. Create a Supabase project and open **SQL Editor**.
2. Run the contents of [`supabase/schema.sql`](supabase/schema.sql).
3. In **Authentication > URL Configuration**, add `https://teamlegacy2.vercel.app` as a Site URL and allowed redirect URL. Add your local development URL too if needed.
4. Copy the Project URL and **publishable key** from the Supabase Connect/API Keys page into `supabase-config.js`.
5. Commit and push the three Supabase files plus `index.html` to the branch connected to Vercel, then sign up with a normal buyer account and submit a test inquiry/listing.
6. To grant the first administrator, sign up normally, then run this in SQL Editor with that account's UUID from **Authentication > Users**:

   ```sql
   insert into public.marketplace_admins (user_id)
   values ('YOUR_AUTH_USER_UUID');
   ```

   Never add an administrator option to public sign-up. The browser integration intentionally has no admin sign-up choice.

The browser key is public by design; the database policies in `schema.sql` enforce access. Never place a Supabase secret or service-role key in this site. Seller identity details and uploaded documents use private tables/storage; approved listing photos can be signed for display. The database starts with no real listings, so add/approve a real listing before treating the marketplace as live.

Buyer profiles, verification/identity documents, matching, messaging, and NDA workflows still need to be moved from their current in-memory demo state in a later phase.

