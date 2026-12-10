import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply(405, { error: "Method not allowed." });

  const authorization = request.headers.get("Authorization");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendKey = Deno.env.get("RESEND_API_KEY");
  if (!supabaseUrl || !anonKey || !serviceKey) {
    console.error("Supabase function environment is incomplete.");
    return reply(500, { error: "Email service is not configured." });
  }
  if (!authorization?.startsWith("Bearer ")) return reply(401, { error: "Sign in as an administrator." });

  try {
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user: actor }, error: authError } = await userClient.auth.getUser();
    if (authError || !actor) return reply(401, { error: "Your session is invalid or expired." });

    const { data: isAdmin, error: adminError } = await userClient.rpc("is_marketplace_admin");
    if (adminError || isAdmin !== true) return reply(403, { error: "Administrator access is required." });

    const body = await request.json().catch(() => ({}));
    const listingId = typeof body.listingId === "string" ? body.listingId : "";
    if (!/^[0-9a-f-]{36}$/i.test(listingId)) return reply(400, { error: "A valid listing ID is required." });

    if (!resendKey) {
      console.error("RESEND_API_KEY is not configured in Supabase Edge Function secrets.");
      return reply(503, { error: "Email sending is not configured yet. The listing is approved and the in-app notification is available." });
    }

    const adminClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const [{ data: listing, error: listingError }, { data: notification, error: notificationError }] = await Promise.all([
      adminClient.from("business_listings")
        .select("id,owner_id,listing_code,industry,area,state,publication_status")
        .eq("id", listingId).maybeSingle(),
      adminClient.from("user_notifications")
        .select("id")
        .eq("listing_id", listingId)
        .eq("notification_type", "listing_approved")
        .order("created_at", { ascending: false })
        .limit(1).maybeSingle(),
    ]);
    if (listingError || !listing) return reply(404, { error: "The approved listing could not be found." });
    if (listing.publication_status !== "approved") return reply(409, { error: "This listing has not been approved." });
    if (notificationError || !notification) return reply(409, { error: "The approval notification could not be found." });

    const { data: ownerResult, error: ownerError } = await adminClient.auth.admin.getUserById(listing.owner_id);
    const recipient = ownerResult?.user?.email;
    if (ownerError || !recipient) return reply(422, { error: "The listing owner does not have an email address on their account." });

    const listingLabel = listing.listing_code || "your business";
    const location = [listing.area, listing.state].filter(Boolean).join(", ");
    const siteUrl = (Deno.env.get("SITE_URL") || "https://teamlegacy2.vercel.app").replace(/\/$/, "");
    const subject = "Your ThankYouNext listing is approved";
    const text = `Good news — your ThankYouNext listing (${listingLabel}) has been approved and is now visible to buyers.\n\nView ThankYouNext: ${siteUrl}\n\nThankYouNext`;
    const html = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#173b3a;max-width:600px;margin:auto;padding:24px"><h1 style="font-size:24px">Your listing is approved</h1><p>Good news — your ThankYouNext listing <strong>${escapeHtml(listingLabel)}</strong> has been approved and is now visible to buyers.</p><p>${escapeHtml(listing.industry)} business in ${escapeHtml(location)}</p><p><a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#167f78;color:white;text-decoration:none;padding:12px 18px;border-radius:6px">View ThankYouNext</a></p><p style="color:#607674;font-size:13px">Thank you for listing with ThankYouNext.</p></div>`;

    const emailResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `listing-approved/${notification.id}`,
      },
      body: JSON.stringify({
        from: "ThankYouNext <notifications@thankyounext.com>",
        to: [recipient],
        subject,
        text,
        html,
      }),
    });
    if (!emailResponse.ok) {
      const providerError = await emailResponse.text();
      console.error("Resend email request failed.", providerError.slice(0, 1200));
      return reply(502, { error: "The approval email could not be sent. The in-app notification is still available." });
    }

    return reply(200, { sent: true, to: recipient });
  } catch (error) {
    console.error("Approval email function failed.", error);
    return reply(500, { error: "The approval email could not be sent." });
  }
});
