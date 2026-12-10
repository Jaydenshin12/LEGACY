# WhatsApp inquiry notifications

The app saves each buyer inquiry to Supabase first, then calls the notify-inquiry-whatsapp Edge Function. The function verifies the signed-in sender can read that inquiry under the existing row security policy. WhatsApp credentials remain in Supabase Function Secrets; they are never included in browser code.

## Meta setup

1. Create a Meta developer app and add the WhatsApp product.
2. Start with Meta's test sender number. Add the admin's WhatsApp phone as an allowed test recipient and send Meta's test message to verify delivery.
3. Create and get approval for a Utility message template named new_inquiry_admin in English (en_US). Use body text: New inquiry received: {{1}}. Please review the details in the thankyounext admin dashboard. When Meta asks for a sample variable, use generic sample text with no real customer information, such as: A buyer is interested in a business listing.
4. Copy the sender's Phone Number ID and create a long-lived access token with WhatsApp messaging permission. Do not commit or paste the token into chat.
5. In Supabase Dashboard > Edge Functions > Secrets, set WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ADMIN_TO (recipient number with country code, digits only), WHATSAPP_TEMPLATE_NAME, and WHATSAPP_TEMPLATE_LANGUAGE.
6. Deploy notify-inquiry-whatsapp to the existing Supabase project. The function uses Graph API v27.0 by default; WHATSAPP_GRAPH_API_VERSION can override it.

A personal WhatsApp number can receive the alert after it is added as an allowed recipient for Meta's test sender. Production sending requires a WhatsApp Business Platform sender number and a valid token. Since this app initiates the alert, use an approved template outside an open customer-service window. See Meta's WhatsApp Business policy (https://whatsappbusiness.com/policy/) and Graph API version list (https://developers.facebook.com/docs/graph-api/changelog/versions).
