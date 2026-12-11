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
  if (!supabaseUrl || !anonKey || !serviceKey) return reply(500, { error: "Email service is not configured." });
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
    const requestId = typeof body.requestId === "string" ? body.requestId : "";
    const action = body.action === "rejected" ? "rejected" : "approved";
    if (body.action && body.action !== "approved" && body.action !== "rejected") {
      return reply(400, { error: "A valid edit decision is required." });
    }
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return reply(400, { error: "A valid edit request ID is required." });
    const service = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    logClient = service;
    const { data: edit, error: editError } = await service.from("business_listing_edit_requests")
      .select("id,listing_id,owner_id,status")
      .eq("id", requestId).maybeSingle();
    if (editError) {
      console.error("Edit approval lookup failed.", editError.code || "unknown");
      return reply(500, { error: "Could not look up the edit request." });
    }
    if (!edit) return reply(404, { error: "The edit request was not found." });
    if (edit.status !== action) return reply(409, { error: "The edit request does not match this email status." });

    const [{ data: listing, error: listingError }, { data: ownerResult, error: ownerError }] = await Promise.all([
      service.from("business_listings").select("listing_code").eq("id", edit.listing_id).maybeSingle(),
      service.auth.admin.getUserById(edit.owner_id),
    ]);
    if (listingError || !listing) return reply(500, { error: "Could not look up the listing for this edit request." });
    const recipient = ownerResult?.user?.email || null;
    const code = listing.listing_code || "your listing";
    const eventType = action === "rejected" ? "edit_rejected" : "edit_approved";
    const noRecipientError = ownerError || !recipient ? "The listing owner does not have an email address on their account." : null;
    deliveryLogId = await createDeliveryLog(service, {
      listing_id:edit.listing_id, edit_request_id:edit.id, listing_code:code,
      email_type:eventType, recipient, status:noRecipientError ? "failed" : "sending",
      error_message:noRecipientError, triggered_by:actor.id
    });
    if (noRecipientError) return reply(422, { error: noRecipientError });
    if (!resendKey) {
      const message = "Email sending is not configured. Add RESEND_API_KEY in Supabase Edge Function Secrets.";
      await updateDeliveryLog(service, deliveryLogId, { status:"failed", error_message:message });
      return reply(503, { error: message });
    }

    const siteUrl = (Deno.env.get("SITE_URL") || "https://teamlegacy2.vercel.app").replace(/\/$/, "");
    const declined = action === "rejected";
    const subject = declined
      ? "Update on your ThankYouNext listing change request"
      : "Your ThankYouNext listing changes were approved";
    const summary = declined
      ? `Your requested changes to listing ${code} were not approved. Your current listing remains unchanged.`
      : `Your requested changes to listing ${code} have been approved and are now live.`;
    const nextStep = declined
      ? "You can review your listing and submit a new edit request from your account."
      : "View your updated listing on ThankYouNext.";
    const text = `${summary}\n\n${nextStep}\n\nVisit ${siteUrl}.\n\nThankYouNext`;
    const title = declined ? "Your edit request was not approved" : "Your listing changes are approved";
    const html = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#173b3a;max-width:600px;margin:auto;padding:24px"><h1 style="font-size:24px">${title}</h1><p>${escapeHtml(summary)}</p><p>${escapeHtml(nextStep)}</p><p><a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#167f78;color:white;text-decoration:none;padding:12px 18px;border-radius:6px">View ThankYouNext</a></p><p style="color:#607674;font-size:13px">Thank you for listing with ThankYouNext.</p></div>`;
    const result = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `listing-edit-${action}/${deliveryLogId}`,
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
      await updateDeliveryLog(service, deliveryLogId, { status:"failed", error_message:providerError.slice(0, 1000) });
      console.error(`Resend edit ${action} email failed.`, providerError.slice(0, 1200));
      return reply(502, { error: "The edit decision was saved, but its email could not be sent. Check the Resend error in Supabase logs." });
    }
    const providerResult = await result.json().catch(() => ({}));
    const logged = await updateDeliveryLog(service, deliveryLogId, {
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
    console.error("Edit decision email function failed.", error);
    return reply(500, { error: "The edit decision email could not be sent." });
  }
});
