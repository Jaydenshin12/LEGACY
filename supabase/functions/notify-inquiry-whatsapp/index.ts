const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply(405, { error: "Method not allowed" });

  const authorization = request.headers.get("Authorization");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  let publishableKeySet: Record<string, string> = {};
  try {
    publishableKeySet = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
  } catch {
    publishableKeySet = {};
  }
  const supabaseKey = Deno.env.get("SUPABASE_ANON_KEY") ||
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || publishableKeySet.default;
  const accessToken = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  const recipient = Deno.env.get("WHATSAPP_ADMIN_TO");
  const templateName = Deno.env.get("WHATSAPP_TEMPLATE_NAME") || "new_inquiry_admin";
  const templateLanguage = Deno.env.get("WHATSAPP_TEMPLATE_LANGUAGE") || "en_US";
  const graphVersion = Deno.env.get("WHATSAPP_GRAPH_API_VERSION") || "v27.0";

  if (!authorization || !supabaseUrl || !supabaseKey) return reply(401, { error: "Sign in is required." });
  if (!accessToken || !phoneNumberId || !recipient) return reply(503, { error: "WhatsApp is not configured yet." });

  let body: { inquiryId?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(400, { error: "Invalid request." });
  }

  const inquiryId = String(body.inquiryId || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(inquiryId)) {
    return reply(400, { error: "Invalid inquiry ID." });
  }

  const authResponse = await fetch(supabaseUrl + "/auth/v1/user", {
    headers: { apikey: supabaseKey, Authorization: authorization }
  });
  if (!authResponse.ok) return reply(401, { error: "Your sign-in has expired. Please sign in again." });

  const authenticatedUser = await authResponse.json();
  const inquiryUrl = new URL(supabaseUrl + "/rest/v1/buyer_inquiries");
  inquiryUrl.searchParams.set("id", "eq." + inquiryId);
  inquiryUrl.searchParams.set("select", "id,sender_id,message");
  const inquiryResponse = await fetch(inquiryUrl, {
    headers: { apikey: supabaseKey, Authorization: authorization }
  });
  if (!inquiryResponse.ok) return reply(502, { error: "Could not verify the saved inquiry." });

  const inquiries = await inquiryResponse.json();
  const inquiry = Array.isArray(inquiries) ? inquiries[0] : null;
  if (!inquiry || inquiry.sender_id !== authenticatedUser.id) return reply(404, { error: "Inquiry not found." });

  const message = String(inquiry.message || "").trim().slice(0, 800) || "A buyer sent an inquiry.";
  const sendResponse = await fetch("https://graph.facebook.com/" + graphVersion + "/" + phoneNumberId + "/messages", {
    method: "POST",
    headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: recipient,
      type: "template",
      template: {
        name: templateName,
        language: { code: templateLanguage },
        components: [{ type: "body", parameters: [{ type: "text", text: message }] }]
      }
    })
  });

  if (!sendResponse.ok) {
    console.error("WhatsApp notification delivery failed with status", sendResponse.status);
    return reply(502, { error: "WhatsApp notification could not be delivered." });
  }

  return reply(200, { ok: true });
});
