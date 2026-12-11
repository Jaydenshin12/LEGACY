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
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]!);
}
Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply(405, { error: "Method not allowed." });

  const authorization = request.headers.get("Authorization");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendKey = Deno.env.get("RESEND_API_KEY");
  if (!supabaseUrl || !anonKey || !serviceKey) return reply(500, { error: "Email service is not configured." });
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
    const requestId = typeof body.requestId === "string" ? body.requestId : "";
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return reply(400, { error: "A valid edit request ID is required." });
    if (!resendKey) return reply(503, { error: "Email sending is not configured. Add RESEND_API_KEY in Supabase Edge Function Secrets." });

    const service = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: edit, error: editError } = await service.from("business_listing_edit_requests")
      .select("id,listing_id,owner_id,status")
      .eq("id", requestId).maybeSingle();
    if (editError) {
      console.error("Edit approval lookup failed.", editError.code || "unknown");
      return reply(500, { error: "Could not look up the edit request." });
    }
    if (!edit) return reply(404, { error: "The edit request was not found." });
    if (edit.status !== "approved") return reply(409, { error: "The edit request is not approved." });

    const [{ data: listing, error: listingError }, { data: ownerResult, error: ownerError }] = await Promise.all([
      service.from("business_listings").select("listing_code").eq("id", edit.listing_id).maybeSingle(),
      service.auth.admin.getUserById(edit.owner_id),
    ]);
    if (listingError || !listing) return reply(500, { error: "Could not look up the approved listing." });
    const recipient = ownerResult?.user?.email;
    if (ownerError || !recipient) return reply(422, { error: "The listing owner does not have an email address on their account." });

    const siteUrl = (Deno.env.get("SITE_URL") || "https://teamlegacy2.vercel.app").replace(/\/$/, "");
    const code = listing.listing_code || "your listing";
    const subject = "Your ThankYouNext listing changes were approved";
    const text = `Your requested changes to listing ${code} have been approved and are now live.\n\nView your listing at ${siteUrl}.\n\nThankYouNext`;
    const html = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#173b3a;max-width:600px;margin:auto;padding:24px"><h1 style="font-size:24px">Your listing changes are approved</h1><p>Your requested changes to listing <strong>${escapeHtml(code)}</strong> have been approved and are now live.</p><p><a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#167f78;color:white;text-decoration:none;padding:12px 18px;border-radius:6px">View ThankYouNext</a></p><p style="color:#607674;font-size:13px">Thank you for listing with ThankYouNext.</p></div>`;

    const result = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `listing-edit-approved/${edit.id}`,
      },
      body: JSON.stringify({
        from: "ThankYouNext <notifications@thankyounext.my>",
        to: [recipient],
        subject,
        text,
        html,
      }),
    });
    if (!result.ok) {
      const providerError = await result.text();
      console.error("Resend edit approval email failed.", providerError.slice(0, 1200));
      return reply(502, { error: "The edit was approved, but its email could not be sent. Check the Resend error in Supabase logs." });
    }
    return reply(200, { sent: true });
  } catch (error) {
    console.error("Edit approval email function failed.", error);
    return reply(500, { error: "The edit approval email could not be sent." });
  }
});
