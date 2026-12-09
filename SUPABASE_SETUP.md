# Connect thankyounext to Supabase

The production site is connected to Supabase. The project URL and public publishable key are in `supabase-config.js`.

## Setup

1. Create a Supabase project and open **SQL Editor**.
2. For a new Supabase project, run the contents of [`supabase/schema.sql`](supabase/schema.sql). The buyer-profile migration is also stored in `supabase/migrations/` and has been applied to the current project.
3. In **Authentication > URL Configuration**, add `https://teamlegacy2.vercel.app` as a Site URL and allowed redirect URL. Add your local development URL too if needed.
4. Copy the Project URL and **publishable key** from the Supabase Connect/API Keys page into `supabase-config.js`.
5. Commit and push the three Supabase files plus `index.html` to the branch connected to Vercel, then sign up with a normal buyer account and submit a test inquiry/listing.
6. To grant the first administrator, sign up normally, then run this in SQL Editor with that account's UUID from **Authentication > Users**:

   ```sql
   insert into public.marketplace_admins (user_id)
   values ('YOUR_AUTH_USER_UUID');
   ```

   Never add an administrator option to public sign-up. The browser integration intentionally has no admin sign-up choice.

The browser key is public by design; the database policies in `schema.sql` enforce access. Never place a Supabase secret or service-role key in this site. Seller identity details and uploaded documents use private tables/storage; approved listing photos can be signed for display. Buyer profiles now persist in Supabase. A buyer's name is stored separately from the seller-visible profile fields, and public profiles can be switched to private.

Identity verification, matching, messaging, and NDA workflows still need to be moved from their current in-memory demo state in a later phase.

