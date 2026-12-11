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

async function createDeliveryLog(client: any, values: Record<string, unknown>) {
  const { data, error } = await client.from("email_delivery_logs").insert(values).select("id").single();
  if (error || !data) {
    console.error("Could not create email delivery log.", error?.code || "unknown");
    throw new Error("Could not record the email attempt. No email was sent.");
  }
  return String(data.id);
}

async function updateDeliveryLog(client: any, id: string, values: Record<string, unknown>) {
  try {
    const { error } = await client.from("email_delivery_logs").update({ ...values, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) { console.error("Could not update email delivery log.", error.code || "unknown"); return false; }
    return true;
  } catch (error) { console.error("Could not update email delivery log.", error); return false; }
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

  let deliveryLogId = "";
  let logClient: any = null;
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

    const adminClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    logClient = adminClient;
    const { data: listing, error: listingError } = await adminClient.from("business_listings")
      .select("id,owner_id,listing_code,industry,area,state,publication_status")
      .eq("id", listingId).maybeSingle();
    if (listingError) {
      console.error("Approved listing lookup failed.", listingError.code || "unknown");
      return reply(500, { error: "Could not look up the listing. Please retry or contact support." });
    }
    if (!listing) return reply(404, { error: "No listing matched this request. Refresh the admin page and retry." });
    if (listing.publication_status !== "approved") return reply(409, { error: "This listing has not been approved." });

    const { data: ownerResult, error: ownerError } = await adminClient.auth.admin.getUserById(listing.owner_id);
    const recipient = ownerResult?.user?.email || null;
    const listingLabel = listing.listing_code || "your business";
    const noRecipientError = ownerError || !recipient ? "The listing owner does not have an email address on their account." : null;
    deliveryLogId = await createDeliveryLog(adminClient, {
      listing_id:listing.id, edit_request_id:null, listing_code:listingLabel,
      email_type:"listing_approved", recipient, status:noRecipientError ? "failed" : "sending",
      error_message:noRecipientError, triggered_by:actor.id
    });
    if (noRecipientError) return reply(422, { error: noRecipientError });
    if (!resendKey) {
      const message = "Email sending is not configured yet. The listing is approved and the in-app notification is available.";
      await updateDeliveryLog(adminClient, deliveryLogId, { status:"failed", error_message:message });
      console.error("RESEND_API_KEY is not configured in Supabase Edge Function secrets.");
      return reply(503, { error: message });
    }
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
        "Idempotency-Key": `listing-approved/${deliveryLogId}`,
      },
      body: JSON.stringify({
        from: "ThankYouNext <notifications@thankyounext.my>",
        to: [recipient],
        subject,
        text,
        html,
      }),
    });
    if (!emailResponse.ok) {
      const providerError = await emailResponse.text();
      await updateDeliveryLog(adminClient, deliveryLogId, { status:"failed", error_message:providerError.slice(0, 1000) });
      console.error("Resend email request failed.", providerError.slice(0, 1200));
      return reply(502, { error: "The approval email could not be sent. The in-app notification is still available." });
    }

    const providerResult = await emailResponse.json().catch(() => ({}));
    const logged = await updateDeliveryLog(adminClient, deliveryLogId, {
      status:"accepted",
      provider_message_id:typeof providerResult.id === "string" ? providerResult.id : null,
      error_message:null
    });
    return reply(200, { sent:true, status:"accepted", logged });
  } catch (error) {
    if (logClient && deliveryLogId) {
      const message = error instanceof Error ? error.message : "Unexpected email sending error.";
      await updateDeliveryLog(logClient, deliveryLogId, { status:"failed", error_message:message.slice(0, 1000) });
    }
    console.error("Approval email function failed.", error);
    return reply(500, { error: "The approval email could not be sent." });
  }
});
