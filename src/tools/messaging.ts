import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WarpClient } from "../client.js";
import { formatResponse, formatOutcomeList } from "../utils/formatting.js";
import {
  READ_ONLY_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  IDEMPOTENT_WRITE_ANNOTATIONS,
  DESTRUCTIVE_ANNOTATIONS,
} from "../annotations.js";
import { isValidUuid } from "../utils/validation.js";
import { localPagingShape, pageList, listPageShape } from "../utils/paging.js";

const page = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe("Page number, 1-based (default 1)");

const perPage = z
  .number()
  .int()
  .min(1)
  .max(50)
  .optional()
  .describe("Page size, 1-50 (default 20; the API allows 100, this tool shows 50)");

const brandId = z
  .string()
  .describe("Brand ID (messaging-backend UUID, as returned by msg_list_brands / msg_create_brand)");

const campaignId = z
  .string()
  .describe("Campaign ID (messaging-backend UUID, as returned by msg_list_campaigns / msg_create_campaign)");

// 10DLC brand fields, exactly the published BrandPayload (camelCase; the
// gateway binds this body as-is, so snake_case names are silently dropped).
// Shared by msg_create_brand (POST) and msg_update_brand (PUT full replace).
// The spec marks none required; the messaging registry requires displayName,
// legalName and entityType and answers TNIQ_VALIDATION without them.
const brandBodyShape = {
  displayName: z
    .string()
    .optional()
    .describe('Brand display/marketing name, e.g. "Acme Coffee" (required by the registry)'),
  legalName: z
    .string()
    .optional()
    .describe('Legal company name as registered, e.g. "Acme Coffee LLC" (required by the registry)'),
  entityType: z
    .string()
    .optional()
    .describe(
      "Entity type from msg_list_entity_types, e.g. PRIVATE_PROFIT, PUBLIC_PROFIT, NON_PROFIT, GOVERNMENT, SOLE_PROPRIETOR (required by the registry)"
    ),
  companyName: z.string().optional().describe("Company name"),
  taxId: z
    .string()
    .optional()
    .describe('Tax ID / EIN, e.g. "12-3456789"'),
  vertical: z
    .string()
    .optional()
    .describe("Industry vertical code from msg_list_verticals, e.g. RETAIL"),
  website: z
    .string()
    .optional()
    .describe('Brand website URL, e.g. "https://acme.example.com"'),
  brandRelationship: z
    .string()
    .optional()
    .describe("Brand relationship to the registering account, as TCR defines it"),
  country: z.string().optional().describe('Country as 2-letter ISO code, e.g. "US"'),
  state: z.string().optional().describe('State/region code, e.g. "CO"'),
  city: z.string().optional().describe('City, e.g. "Denver"'),
  street: z.string().optional().describe('Street address, e.g. "123 Main St"'),
  postalCode: z.string().optional().describe('Postal/ZIP code, e.g. "80202"'),
  primaryContactName: z.string().optional().describe("Primary contact name"),
  primaryContactEmail: z.string().optional().describe("Primary contact email"),
  primaryContactPhone: z
    .string()
    .optional()
    .describe('Primary contact phone, e.g. "+13035551212"'),
  stockExchange: z
    .string()
    .optional()
    .describe("Stock exchange, e.g. NASDAQ (PUBLIC_PROFIT brands)"),
  stockSymbol: z
    .string()
    .optional()
    .describe("Stock ticker symbol (PUBLIC_PROFIT brands)"),
  altBusinessId: z
    .string()
    .optional()
    .describe("Alternate business identifier, e.g. a DUNS number"),
  altBusinessIdType: z
    .string()
    .optional()
    .describe("Type of the alternate business ID, e.g. DUNS, LEI, GIIN"),
};

// 10DLC campaign fields, exactly the published CampaignPayload (camelCase).
// Shared by msg_create_campaign (POST) and msg_update_campaign (PUT full
// replace). The registry requires brandId, useCase, description (40+ chars),
// messageFlow (40+ chars) and 1 to 5 sampleMessages.
const campaignBodyShape = {
  brandId: z
    .string()
    .optional()
    .describe(
      "Parent brand ID (messaging-backend UUID from msg_list_brands); the brand must be held by your account"
    ),
  useCase: z
    .string()
    .optional()
    .describe(
      "Use case code from msg_list_use_cases, e.g. MARKETING, 2FA (check msg_get_use_case_requirements first)"
    ),
  subUseCases: z
    .array(z.string())
    .optional()
    .describe("Sub-use-case codes (MIXED / LOW_VOLUME campaigns)"),
  description: z
    .string()
    .optional()
    .describe("What this campaign sends and to whom, 40+ characters (reviewed by carriers)"),
  messageFlow: z
    .string()
    .optional()
    .describe("How subscribers opt in (the consent flow), 40+ characters"),
  sampleMessages: z
    .array(z.string())
    .optional()
    .describe("1 to 5 representative outbound messages"),
  resellerId: z.string().optional().describe("TCR reseller ID, when one applies"),
  subscriberOptin: z.boolean().optional().describe("Subscribers opt in by keyword"),
  subscriberOptout: z.boolean().optional().describe("Subscribers opt out by keyword (STOP)"),
  subscriberHelp: z.boolean().optional().describe("Subscribers get help by keyword (HELP)"),
  optinKeywords: z.string().optional().describe('Comma-separated opt-in keywords, e.g. "START,SUBSCRIBE"'),
  optinMessage: z.string().optional().describe("Reply sent after a subscriber opts in"),
  optoutKeywords: z.string().optional().describe('Comma-separated opt-out keywords, e.g. "STOP,UNSUBSCRIBE"'),
  optoutMessage: z.string().optional().describe("Reply sent after a subscriber opts out"),
  helpKeywords: z.string().optional().describe('Comma-separated help keywords, e.g. "HELP,INFO"'),
  helpMessage: z.string().optional().describe("Reply sent to a help keyword"),
  embeddedLink: z.boolean().optional().describe("Messages may contain links"),
  embeddedPhone: z.boolean().optional().describe("Messages may contain phone numbers"),
  numberPool: z.boolean().optional().describe("The campaign uses a number pool (50+ numbers)"),
  ageGated: z.boolean().optional().describe("Content is age-gated (alcohol, gambling, etc.)"),
  directLending: z.boolean().optional().describe("Content relates to direct lending"),
  affiliateMarketing: z.boolean().optional().describe("Content involves affiliate marketing"),
  autoRenewal: z.boolean().optional().describe("Renew the campaign automatically"),
  privacyPolicyUrl: z.string().optional().describe("Privacy policy URL"),
  termsUrl: z.string().optional().describe("Terms and conditions URL"),
};

const claimRequestId = z
  .string()
  .refine(isValidUuid, "Must be a UUID")
  .describe("Access request UUID (from msg_list_brand_access_requests / msg_list_campaign_access_requests)");

// Every brand and campaign record carries `sharing`; said once here so each
// description stays short.
const SHARING_NOTE =
  "Each record carries `sharing` (`role` primary|claimant, `shared`, `holder_count`, `primary_company`; the primary also gets `holders`); records never carry `metadata`, and carry `customer_id` only when it is your own.";

export function registerMessagingTools(
  server: McpServer,
  client: WarpClient
): void {
  // ---------------------------------------------------------------------
  // Messages (SMS/MMS send + history)
  // ---------------------------------------------------------------------

  server.registerTool(
    "msg_list",
    {
      title: "List messages",
      description:
        "List your SMS/MMS messages (inbound and outbound), most recent first, optionally filtered by direction or delivery status. Paged: page (default 1) and per_page (default 20, up to 50); data.pagination carries the totals. For one message use msg_get; for counts use msg_get_stats. Errors: NO_ACTIVE_CUSTOMER, UNAUTHORIZED (401); INTERNAL_ERROR (500).",
      inputSchema: {
        page,
        per_page: perPage,
        direction: z
          .enum(["INBOUND", "OUTBOUND"])
          .optional()
          .describe("Filter by message direction"),
        status: z
          .string()
          .optional()
          .describe(
            "Filter by delivery status, e.g. queued, sent, delivered, failed"
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page, direction, status }) =>
      formatResponse(
        await client.get("/v1/messages", { page, per_page, direction, status })
      )
  );

  server.registerTool(
    "msg_send",
    {
      title: "Send an SMS message",
      description:
        "SENDS A REAL SMS TEXT MESSAGE to a real phone number; the recipient's device receives it immediately and there is no test mode, so confirm the destination and body first. The `from` number must be assigned to your account AND enrolled in an approved 10DLC campaign with carrier setup complete (msg_list_numbers shows messaging_status active). With an idempotency_key, a repeat returns the original message (HTTP 200) instead of sending again; a first send is 201. status_callback is recorded but NOT delivered today: poll msg_get for status. Errors: INVALID_PAYLOAD, MISSING_PARAM, INVALID_TO (400); NO_ACTIVE_CUSTOMER, UNAUTHORIZED (401); FROM_NOT_OWNED (403, `from` is not assigned to your account); CAMPAIGN_NOT_APPROVED (403, `from` is not on an approved campaign, or its carrier setup is pending or failed); INTERNAL_ERROR (500).",
      inputSchema: {
        from: z
          .string()
          .describe(
            'Sending telephone number in NANP format, e.g. "13039813633". Must be assigned to your account and active on an approved 10DLC campaign (see msg_list_numbers).'
          ),
        to: z
          .string()
          .describe(
            'Destination telephone number in E.164 / NANP format, e.g. "13125551212". A real device receives the message.'
          ),
        body: z
          .string()
          .describe(
            'Message text, e.g. "Your verification code is 123456". Encoding (GSM-7 vs UCS-2) and segment count are computed automatically.'
          ),
        status_callback: z
          .string()
          .optional()
          .describe(
            "Webhook URL recorded against the message. Nothing posts status webhooks to it today; poll msg_get for status."
          ),
        idempotency_key: z
          .string()
          .optional()
          .describe(
            "Sent as the Idempotency-Key header: a repeat with the same key returns the original message instead of sending a duplicate. Strongly recommended."
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ from, to, body, status_callback, idempotency_key }) =>
      formatResponse(
        await client.post(
          "/v1/messages",
          { from, to, body, status_callback },
          undefined,
          idempotency_key
            ? { headers: { "Idempotency-Key": idempotency_key } }
            : undefined
        )
      )
  );

  server.registerTool(
    "msg_get",
    {
      title: "Get a message",
      description:
        "Get a single SMS/MMS message by its WARP message UUID, including delivery status (queued, sent, delivered, undeliverable or failed) and error_code. Use after msg_send or msg_list. Errors: INVALID_ID (400); NO_ACTIVE_CUSTOMER (403); NOT_FOUND (404); INTERNAL_ERROR (500).",
      inputSchema: {
        id: z
          .string()
          .refine(isValidUuid, "Must be a UUID")
          .describe("WARP message UUID"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) => formatResponse(await client.get(`/v1/messages/${id}`))
  );

  server.registerTool(
    "msg_get_stats",
    {
      title: "Get message statistics",
      description:
        "Get aggregate message counts for your account: totals (total, inbound, outbound, delivered, failed) plus a per-campaign breakdown (by_campaign). Use for a quick health check of messaging volume and delivery. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: NO_ACTIVE_CUSTOMER, UNAUTHORIZED (401); INTERNAL_ERROR (500).",
      inputSchema: { ...listPageShape },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ list_page, list_per_page }) => formatResponse(await client.get("/v1/messages/stats"), { listPage: list_page ?? 1, listPerPage: list_per_page })
  );

  // ---------------------------------------------------------------------
  // 10DLC brands (TCR)
  // ---------------------------------------------------------------------

  server.registerTool(
    "msg_list_brands",
    {
      title: "List 10DLC brands",
      description: `List the 10DLC brands your account holds or shares (snake_case TCR brand objects in data.items, paged: page default 1, per_page default 20, up to 50). A brand is step 1 of the 10DLC flow (brand, then campaign, then numbers); use this to find an existing brand before creating campaigns. ${SHARING_NOTE} Errors: TNIQ_ERROR (502).`,
      inputSchema: { page, per_page: perPage },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page }) =>
      formatResponse(
        await client.get("/v1/messaging/brands", { page, per_page })
      )
  );

  server.registerTool(
    "msg_create_brand",
    {
      title: "Create 10DLC brand",
      description:
        "Register a new 10DLC brand with TCR (The Campaign Registry) for your account. STEP 1 of the 10DLC flow: create brand, then msg_create_campaign, then msg_assign_numbers. Field names are camelCase, exactly as the API takes them; the registry requires displayName, legalName and entityType (see msg_list_entity_types and msg_list_verticals). Registration may incur TCR fees. data is the created snake_case brand object. Errors: INVALID_PAYLOAD, TNIQ_VALIDATION (400); TNIQ_ERROR (502).",
      inputSchema: brandBodyShape,
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) =>
      formatResponse(await client.post("/v1/messaging/brands", args))
  );

  server.registerTool(
    "msg_get_brand",
    {
      title: "Get 10DLC brand",
      description: `Get one of your 10DLC brands by its messaging-backend UUID (snake_case TCR brand object, including identity status and trust score). For a brand not in this account use msg_lookup_brand with the TCR brand ID. ${SHARING_NOTE} Errors: NOT_FOUND (404, includes another account's brand); TNIQ_ERROR (502).`,
      inputSchema: { id: brandId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(await client.get(`/v1/messaging/brands/${id}`))
  );

  server.registerTool(
    "msg_update_brand",
    {
      title: "Update 10DLC brand",
      description:
        "Full replace (PUT) of one of your 10DLC brands: supply the complete brand (camelCase fields, as msg_create_brand), not just the changed fields; an omitted field is cleared. Correcting identity details may trigger TCR re-verification. data is the updated snake_case brand object. Errors: INVALID_PAYLOAD (400); NOT_FOUND (404); TNIQ_ERROR (502).",
      inputSchema: { id: brandId, ...brandBodyShape },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ id, ...body }) =>
      formatResponse(await client.put(`/v1/messaging/brands/${id}`, body))
  );

  server.registerTool(
    "msg_delete_brand",
    {
      title: "Delete 10DLC brand",
      description:
        "Permanently delete a 10DLC brand your account holds; its campaigns become unusable. When other accounts share the brand or are asking to, the delete is refused with CLAIM_HOLDERS_PRESENT (details.holder_count = the accounts sharing it) until it is repeated with confirm_holders=true, which needs a fresh 2FA step-up on a portal session; their access then ends and they are emailed. An account that only shares the brand cannot delete it: use msg_unlink_brand. Returns 204 with no body. Errors: CLAIM_NOT_PRIMARY (403); STEP_UP_REQUIRED (403); NOT_FOUND (404); CLAIM_HOLDERS_PRESENT (409); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: {
        id: brandId,
        confirm_holders: z
          .boolean()
          .optional()
          .describe(
            "Delete although other accounts share the brand (their access ends). Only after a CLAIM_HOLDERS_PRESENT refusal and the user's confirmation."
          ),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id, confirm_holders }) =>
      formatResponse(
        await client.delete(`/v1/messaging/brands/${id}`, { confirm_holders })
      )
  );

  server.registerTool(
    "msg_link_brand",
    {
      title: "Link existing TCR brand",
      description:
        "Link a brand that already exists at TCR into this account, instead of creating one with msg_create_brand; check it first with msg_lookup_brand. data is the linked snake_case brand; an account that already shares it gets it back unchanged. When another WARP account holds the brand nothing is linked: an access request goes to that account and data is {status: \"pending\", object_type: \"brand\", tcr_id, request_id} (HTTP 202); linking again returns the same open request, and msg_list_claim_requests follows it. Errors: INVALID_PAYLOAD (400); NOT_FOUND (404); CONFLICT (409: the brand is registered outside this platform, changed while it was being linked (refresh and try again), or cannot be requested right now); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: {
        tcr_brand_id: z
          .string()
          .describe('TCR brand ID to link into this account, e.g. "BABC123"'),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ tcr_brand_id }) =>
      formatResponse(
        await client.post("/v1/messaging/brands/link", { tcr_brand_id })
      )
  );

  server.registerTool(
    "msg_lookup_brand",
    {
      title: "Look up TCR brand",
      description:
        "Read a brand from TCR by TCR brand ID, whether or not it is in this account. data.access says what you may do with it: holder (your account holds it), linkable (no WARP account holds it; msg_link_brand can link it) or held_by_another_account (linking sends that account an access request). Only the holder receives the full snake_case brand plus access; anyone else gets {tcr_brand_id, access}, plus request_state (pending or denied) when another account holds it and you have an open or declined request. Errors: NOT_FOUND (404, the brand does not exist at TCR); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: {
        tcr_brand_id: z.string().describe('TCR brand ID, e.g. "BABC123"'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ tcr_brand_id }) =>
      formatResponse(
        await client.get(`/v1/messaging/brands/lookup/${tcr_brand_id}`)
      )
  );

  server.registerTool(
    "msg_list_brand_access_requests",
    {
      title: "List requests to share a brand",
      description:
        "List the requests other WARP accounts made to share one of your brands: every open request and the last 20 decided ones, newest first. Each row: id, object_type, tcr_id, state (pending, granted, denied, revoked, left), requesting_company, requested_by_email (null when made with an API key or by Ringer support), requested_by_ringer (true when Ringer support made the request on the requesting account's behalf), created_at, decided_at. Only the account that holds the brand sees them. Answer one with msg_grant_claim_request or msg_deny_claim_request. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NOT_FOUND (404); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: { ...localPagingShape, id: brandId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, page, per_page }) =>
      formatResponse(
        pageList(await client.get(`/v1/messaging/brands/${id}/access-requests`), page, per_page)
      )
  );

  server.registerTool(
    "msg_unlink_brand",
    {
      title: "Stop sharing a brand",
      description:
        "End your account's shared access to a brand another account holds. Every campaign under it that you share is unlinked first, which takes your numbers off those campaigns. data: left, removed (numbers taken off), failed (numbers that could not come off, each with reason and message), message, truncated. When left is false you still share the brand: try again. A failed number has already stopped sending unless its reason is write_error (message then says how many may still send). Every result is shown, never cut at 50; a summary block after the JSON lists the counts and every failed number by reason. Errors: NO_ACTIVE_CUSTOMER (400); NOT_FOUND (404); CLAIM_PRIMARY_CANNOT_UNLINK (409, your account holds the brand or a campaign under it; use msg_delete_brand); CONFLICT (409); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: { id: brandId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id }) =>
      formatOutcomeList(
        await client.post(`/v1/messaging/brands/${id}/unlink`),
        "unlink"
      )
  );

  // ---------------------------------------------------------------------
  // 10DLC campaigns (TCR)
  // ---------------------------------------------------------------------

  server.registerTool(
    "msg_list_campaigns",
    {
      title: "List 10DLC campaigns",
      description: `List the 10DLC campaigns your account holds or shares (snake_case TCR campaign objects in data.items, paged: page default 1, per_page default 20, up to 50), optionally filtered by parent brand. A number must be attached to an approved campaign (msg_assign_numbers) before msg_send will send from it. ${SHARING_NOTE}`,
      inputSchema: {
        page,
        per_page: perPage,
        brand_id: z
          .string()
          .optional()
          .describe("Filter by parent brand ID (messaging-backend UUID)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page, brand_id }) =>
      formatResponse(
        await client.get("/v1/messaging/campaigns", {
          page,
          per_page,
          brand_id,
        })
      )
  );

  server.registerTool(
    "msg_create_campaign",
    {
      title: "Create 10DLC campaign",
      description:
        "Register a new 10DLC campaign under a brand your account holds. STEP 2 of the 10DLC flow: msg_create_brand, then create campaign, then msg_assign_numbers. Field names are camelCase, exactly as the API takes them; the registry requires brandId, useCase, description and messageFlow (each 40+ characters) and 1 to 5 sampleMessages. Check msg_get_use_case_requirements for the use case first. Carrier review can take days (msg_get_mno_status); registration incurs recurring TCR fees. data is the created snake_case campaign. Errors: INVALID_PAYLOAD, TNIQ_VALIDATION (400); NOT_FOUND (404, the brand is missing or not held by your account); TNIQ_ERROR (502).",
      inputSchema: campaignBodyShape,
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) =>
      formatResponse(await client.post("/v1/messaging/campaigns", args))
  );

  server.registerTool(
    "msg_get_campaign",
    {
      title: "Get 10DLC campaign",
      description: `Get one of your 10DLC campaigns by its messaging-backend UUID (snake_case TCR campaign object, including registration status). For a campaign not in this account use msg_lookup_campaign with the TCR campaign ID. ${SHARING_NOTE} Errors: NOT_FOUND (404, includes another account's campaign); TNIQ_ERROR (502).`,
      inputSchema: { id: campaignId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(await client.get(`/v1/messaging/campaigns/${id}`))
  );

  server.registerTool(
    "msg_update_campaign",
    {
      title: "Update 10DLC campaign",
      description:
        "Full replace (PUT) of one of your 10DLC campaigns: supply the complete campaign (camelCase fields, as msg_create_campaign); an omitted field is cleared. Typically used to fix sample messages or the opt-in flow after a carrier rejection, then msg_resubmit_campaign. data is the updated snake_case campaign. Errors: INVALID_PAYLOAD (400); NOT_FOUND (404); TNIQ_ERROR (502).",
      inputSchema: { id: campaignId, ...campaignBodyShape },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ id, ...body }) =>
      formatResponse(await client.put(`/v1/messaging/campaigns/${id}`, body))
  );

  server.registerTool(
    "msg_resubmit_campaign",
    {
      title: "Resubmit 10DLC campaign",
      description:
        "Resubmit a 10DLC campaign for carrier review, typically after fixing rejection reasons with msg_update_campaign. Check current per-carrier status with msg_get_mno_status first. Errors: NOT_FOUND (404), TNIQ_ERROR (502).",
      inputSchema: { id: campaignId },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(
        await client.put(`/v1/messaging/campaigns/${id}/resubmit`)
      )
  );

  server.registerTool(
    "msg_elect_cnp",
    {
      title: "Elect connectivity partner (CNP)",
      description:
        "Elect a Connectivity Partner / DCA for one of your campaigns (see msg_list_dcas). The body is a required free-form JSON object passed through to the messaging backend; data is the resulting snake_case campaign. Follow progress with msg_get_sharing_status. Errors: INVALID_PAYLOAD (400); NOT_FOUND (404); TNIQ_ERROR (502).",
      inputSchema: {
        id: campaignId,
        body: z
          .record(z.string(), z.unknown())
          .describe(
            "CNP election payload, a JSON object passed through to the messaging backend unchanged"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, body }) =>
      formatResponse(
        await client.post(`/v1/messaging/campaigns/${id}/cnp`, body)
      )
  );

  server.registerTool(
    "msg_nudge_cnp",
    {
      title: "Nudge connectivity partner",
      description:
        "Prompt the elected Connectivity Partner to re-review one of your campaigns, e.g. when msg_get_sharing_status shows a review pending for too long. The body is optional. Returns 202 Accepted with no body. Errors: NOT_FOUND (404); TNIQ_ERROR (502).",
      inputSchema: {
        id: campaignId,
        body: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Optional JSON object passed through to the messaging backend"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, body }) =>
      formatResponse(
        await client.post(`/v1/messaging/campaigns/${id}/nudge`, body)
      )
  );

  server.registerTool(
    "msg_get_mno_status",
    {
      title: "Get campaign MNO status",
      description:
        "Get per-mobile-carrier (MNO) registration status for one of your campaigns — shows whether AT&T, T-Mobile, Verizon, etc. have approved it. Use after msg_create_campaign or msg_resubmit_campaign to track carrier approval. Errors: NOT_FOUND (404), TNIQ_ERROR (502).",
      inputSchema: { id: campaignId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(
        await client.get(`/v1/messaging/campaigns/${id}/mno-status`)
      )
  );

  server.registerTool(
    "msg_get_sharing_status",
    {
      title: "Get campaign sharing status",
      description:
        "Get the connectivity-partner (CNP) sharing status for one of your campaigns — whether the campaign has been shared with and accepted by the elected CNP/DCA. Use after msg_elect_cnp; if stuck, try msg_nudge_cnp. Errors: NOT_FOUND (404), TNIQ_ERROR (502).",
      inputSchema: { id: campaignId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(
        await client.get(`/v1/messaging/campaigns/${id}/sharing`)
      )
  );

  server.registerTool(
    "msg_link_campaign",
    {
      title: "Link existing TCR campaign",
      description:
        "Link a campaign that already exists at TCR into this account, instead of creating one with msg_create_campaign; check it first with msg_lookup_campaign. data is the linked snake_case campaign; an account that already shares it gets it back unchanged. When another WARP account holds the campaign nothing is linked: an access request goes to that account and data is {status: \"pending\", object_type: \"campaign\", tcr_id, request_id}, plus brand_request_id when you do not hold the campaign's brand (a request for the brand is sent too) (HTTP 202); linking again returns the same open requests, and msg_list_claim_requests follows them. Errors: INVALID_PAYLOAD (400); NOT_FOUND (404); CONFLICT (409: registered outside this platform, changed while it was being linked (refresh and try again), or cannot be requested right now); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: {
        tcr_campaign_id: z
          .string()
          .describe('TCR campaign ID to link into this account, e.g. "CABC123"'),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ tcr_campaign_id }) =>
      formatResponse(
        await client.post("/v1/messaging/campaigns/link", { tcr_campaign_id })
      )
  );

  server.registerTool(
    "msg_lookup_campaign",
    {
      title: "Look up TCR campaign",
      description:
        "Read a campaign from TCR by TCR campaign ID, whether or not it is in this account. data.access says what you may do with it: holder (your account holds it), linkable (no WARP account holds it; msg_link_campaign can link it) or held_by_another_account (linking sends that account an access request). Only the holder receives the full snake_case campaign plus access; anyone else gets {tcr_campaign_id, access}, plus request_state (pending or denied) when another account holds it and you have an open or declined request. Errors: NOT_FOUND (404, the campaign does not exist at TCR); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: {
        tcr_campaign_id: z
          .string()
          .describe('TCR campaign ID, e.g. "CABC123"'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ tcr_campaign_id }) =>
      formatResponse(
        await client.get(`/v1/messaging/campaigns/lookup/${tcr_campaign_id}`)
      )
  );

  server.registerTool(
    "msg_list_campaign_access_requests",
    {
      title: "List requests to share a campaign",
      description:
        "List the requests other WARP accounts made to share one of your campaigns: every open request and the last 20 decided ones, newest first. Each row: id, object_type, tcr_id, state (pending, granted, denied, revoked, left), requesting_company, requested_by_email (null when made with an API key or by Ringer support), requested_by_ringer (true when Ringer support made the request on the requesting account's behalf), created_at, decided_at. Only the account that holds the campaign sees them. Answer one with msg_grant_claim_request or msg_deny_claim_request. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NOT_FOUND (404); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: { ...localPagingShape, id: campaignId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, page, per_page }) =>
      formatResponse(
        pageList(await client.get(`/v1/messaging/campaigns/${id}/access-requests`), page, per_page)
      )
  );

  server.registerTool(
    "msg_unlink_campaign",
    {
      title: "Stop sharing a campaign",
      description:
        "End your account's shared access to a campaign another account holds. Your numbers on it come off first. data: left, removed (numbers taken off), failed (numbers that could not come off, each with reason and message), message, truncated. When left is false you still share the campaign: try again. A failed number has already stopped sending unless its reason is write_error (message then says how many may still send). Every result is shown, never cut at 50; a summary block after the JSON lists the counts and every failed number by reason. Errors: NO_ACTIVE_CUSTOMER (400); NOT_FOUND (404); CLAIM_PRIMARY_CANNOT_UNLINK (409, your account holds the campaign); CONFLICT (409); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: { id: campaignId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id }) =>
      formatOutcomeList(
        await client.post(`/v1/messaging/campaigns/${id}/unlink`),
        "unlink"
      )
  );

  // ---------------------------------------------------------------------
  // Shared 10DLC records: access requests this account made or received
  // ---------------------------------------------------------------------

  server.registerTool(
    "msg_list_claim_requests",
    {
      title: "List my requests to share records",
      description:
        "List the requests your account made to share a 10DLC brand or campaign another WARP account holds (made by msg_link_brand / msg_link_campaign), newest first. Each row names the record by its TCR ID only: id, object_type (brand or campaign), tcr_id, state, created_at, decided_at. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: INVALID_PARAM (400); NO_ACTIVE_CUSTOMER (400); INTERNAL_ERROR (500).",
      inputSchema: {
        ...localPagingShape,
        state: z
          .string()
          .optional()
          .describe(
            'Comma-separated states to include from pending, granted, denied, revoked, left (default "pending,denied")'
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ state, page, per_page }) =>
      formatResponse(
        pageList(await client.get("/v1/messaging/claim-requests", { state }), page, per_page)
      )
  );

  server.registerTool(
    "msg_grant_claim_request",
    {
      title: "Share a brand or campaign",
      description:
        "Grant another WARP account's pending request to share a brand or campaign your account holds (from msg_list_brand_access_requests / msg_list_campaign_access_requests). A grant cannot be undone by your account: only a WARP administrator can end a share, so confirm with the user first. A campaign is granted only to an account that holds its brand; with include_brand, that account's open request for the brand is granted first. data is the granted request. Errors: INVALID_ID (400); INVALID_PAYLOAD (400); CLAIM_NOT_PRIMARY (403, your account does not hold the record); NOT_FOUND (404); CLAIM_BRAND_NOT_HELD (409); CLAIM_STATE_CHANGED (409, decided meanwhile); CONFLICT (409); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: {
        id: claimRequestId,
        include_brand: z
          .boolean()
          .optional()
          .describe(
            "Also grant the requester's open request for the campaign's brand, when your account holds the brand"
          ),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id, include_brand }) =>
      formatResponse(
        await client.post(`/v1/messaging/claim-requests/${id}/grant`, {
          include_brand,
        })
      )
  );

  server.registerTool(
    "msg_deny_claim_request",
    {
      title: "Decline a request to share",
      description:
        "Decline another WARP account's pending request to share a brand or campaign your account holds. data is the denied request. Errors: INVALID_ID (400); CLAIM_NOT_PRIMARY (403, your account does not hold the record); NOT_FOUND (404); CLAIM_STATE_CHANGED (409, decided meanwhile; it may have been granted); TNIQ_ERROR (502); INTERNAL_ERROR (500).",
      inputSchema: { id: claimRequestId },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(
        await client.post(`/v1/messaging/claim-requests/${id}/deny`)
      )
  );

  // ---------------------------------------------------------------------
  // Campaign number assignment
  // ---------------------------------------------------------------------

  server.registerTool(
    "msg_list_campaign_numbers",
    {
      title: "List campaign numbers",
      description:
        "List the numbers attached to one of your 10DLC campaigns; only numbers you own are listed. Each item: phone_number (E.164); assigned_at, when the number was added to the campaign; messaging_status, failure_reason and retryable as on msg_list_numbers (pending until carrier setup completes, then active; only active numbers can send), or messaging_status unknown when no attach of the number to this campaign is recorded; ready_at, when carrier setup was confirmed (null until then). assigned_at and ready_at are RFC 3339 or null; WARP began recording them on 25 November 2026. assigned_at is null for numbers attached before then; for a number active before then ready_at may be null, or the later date WARP first confirmed it. is_active is always true (every listed number is on the campaign) and is kept for older clients: read messaging_status for whether it can send. Paged: page, per_page up to 50; data.pagination has total and total_pages. Errors: NOT_FOUND (404); INTERNAL_ERROR (500); TNIQ_ERROR (502).",
      inputSchema: {
        id: campaignId,
        page,
        per_page: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Numbers per page, 1-50 (default 50; the API allows 500, this tool shows 50)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, page, per_page }) =>
      formatResponse(
        await client.get(`/v1/messaging/campaigns/${id}/numbers`, {
          page,
          per_page,
        })
      )
  );

  server.registerTool(
    "msg_assign_numbers",
    {
      title: "Attach numbers to campaign",
      description:
        "Attach telephone numbers you own to one of your 10DLC campaigns (required before msg_send can send from it). WARP records a number only when the messaging registry accepts it. Returns 200, NOT the standard envelope: `assigned`, `statuses` (pending until carrier setup completes, then active, or failed; an already active number stays active), `moved` (moved from another campaign; `moved_from` only when that campaign is yours, else `moved_from_other_account`), `failed` (each with `reason`, `message`, `retryable`; a summary after the JSON lists them by reason); a failed number is retried by attaching it again only when its `retryable` flag (msg_list_numbers) is true. Failure reasons: not_found, not_owned, lookup_error, write_error, assigned_to_other_campaign, ownership_disputed, number_sync_error, campaign_unavailable_for_number, campaign_cnp_mismatch, number_not_ready, upstream_refused, upstream_busy, upstream_unavailable. Errors: INVALID_PAYLOAD (400), NOT_FOUND (404, campaign not owned), TNIQ_ERROR (502).",
      inputSchema: {
        id: campaignId,
        phone_numbers: z
          .array(z.string())
          .min(1)
          .describe(
            'Telephone numbers to attach (at least one), NANP format, e.g. ["13039813633"]'
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, phone_numbers }) =>
      formatOutcomeList(
        await client.post(`/v1/messaging/campaigns/${id}/numbers`, {
          phone_numbers,
        }),
        "attach"
      )
  );

  server.registerTool(
    "msg_remove_numbers",
    {
      title: "Detach numbers from campaign",
      description:
        "Detach telephone numbers from one of your 10DLC campaigns. WARP clears the local association for each owned number that names this campaign, so the number stops sending, even when the messaging registry is busy or does not confirm the removal; those numbers are reported in `failed` as upstream_busy or upstream_unavailable (retryable), and trying again finishes the removal at the registry. Returns 200 with `removed` and `failed` lists (NOT wrapped in the standard envelope). Each `failed` entry carries `reason`, a human-readable `message` and `retryable`. Failure reasons: not_found, not_owned, lookup_error, write_error, not_on_campaign, upstream_busy, upstream_unavailable. Errors: INVALID_PAYLOAD (400), NOT_FOUND (404, campaign not owned), TNIQ_ERROR (502).",
      inputSchema: {
        id: campaignId,
        phone_numbers: z
          .array(z.string())
          .min(1)
          .describe(
            'Telephone numbers to detach (at least one), NANP format, e.g. ["13039813633"]'
          ),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id, phone_numbers }) =>
      formatOutcomeList(
        await client.delete(`/v1/messaging/campaigns/${id}/numbers`, undefined, {
          phone_numbers,
        }),
        "detach"
      )
  );

  server.registerTool(
    "msg_list_numbers",
    {
      title: "List messaging-enabled numbers",
      description:
        "List every active number you own with its campaign/brand, messaging status, MMS enablement and has_webhook (inbound webhook set). messaging_status is one of pending, active, failed, suspended, quarantined or rejected (empty when no campaign is attached). A newly attached number is pending until carrier setup completes (then active) or fails; only active numbers can send. When setup fails the status is failed and failure_reason says why (setup_registry_failed, setup_carrier_failed, setup_registry_removed, setup_not_listed, setup_timeout, setup_failed); empty otherwise. retryable is true only when the number is failed and attaching it to the campaign again can succeed; when it is false, contact support instead. ready_at is when carrier setup was confirmed, or null. number_type is did or tfn; requires_sinch_cnp: only a campaign whose CNP is Sinch can take it. This tool pages the full list (data.pagination.total counts all). Errors: NO_ACTIVE_CUSTOMER, UNAUTHORIZED (401); INTERNAL_ERROR (500).",
      inputSchema: {
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Page of the list to show, 1-based (default 1). Paged by this tool, not the API."),
        per_page: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Numbers per page (default 50, max 50)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page }) =>
      formatResponse(
        pageList(await client.get("/v1/messaging/numbers"), page, per_page, "items")
      )
  );

  // ---------------------------------------------------------------------
  // 10DLC reference data
  // ---------------------------------------------------------------------

  server.registerTool(
    "msg_list_carriers",
    {
      title: "List mobile carriers (MNOs)",
      description:
        "List the mobile network operators (MNOs) relevant to 10DLC registration (AT&T, T-Mobile, Verizon, etc.). Reference data for interpreting msg_get_mno_status results.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/messaging/carriers"))
  );

  server.registerTool(
    "msg_list_dcas",
    {
      title: "List connectivity partners (DCAs/CNPs)",
      description:
        "List the Direct Connect Aggregators / connectivity partners (CNPs) that WARP elects against (only the common ones, not the full upstream list). Use before msg_elect_cnp to pick a partner.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/messaging/dcas"))
  );

  server.registerTool(
    "msg_list_entity_types",
    {
      title: "List brand entity types",
      description:
        "List the valid 10DLC brand entity types (e.g. PRIVATE_PROFIT, NON_PROFIT). Reference data — check before msg_create_brand.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/messaging/entity-types"))
  );

  server.registerTool(
    "msg_list_use_cases",
    {
      title: "List campaign use cases",
      description:
        "List the valid 10DLC campaign use cases (e.g. MARKETING, 2FA). Reference data — check before msg_create_campaign, then fetch details with msg_get_use_case_requirements.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/messaging/use-cases"))
  );

  server.registerTool(
    "msg_get_use_case_requirements",
    {
      title: "Get use case requirements",
      description:
        "Get the submission requirements for a specific 10DLC campaign use case: required sample-message count, opt-in rules, approval difficulty, and notes. Use before msg_create_campaign to build a compliant submission. Errors: MISSING_PARAM/INVALID_USE_CASE (400).",
      inputSchema: {
        use_case: z
          .string()
          .describe(
            "Use case code from msg_list_use_cases, e.g. MARKETING, 2FA"
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ use_case }) =>
      formatResponse(
        await client.get("/v1/messaging/use-case-requirements", { use_case })
      )
  );

  server.registerTool(
    "msg_list_verticals",
    {
      title: "List industry verticals",
      description:
        "List the valid 10DLC brand industry verticals. Reference data — check before msg_create_brand or msg_update_brand.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/messaging/verticals"))
  );

  server.registerTool(
    "msg_get_throughput_estimate",
    {
      title: "Get throughput estimate",
      description:
        "Estimate messaging throughput (messages/sec, daily cap) and get a recommendation for a brand given its trust score and vetting status. Use after msg_get_brand (which includes the trust score) to understand sending capacity and whether external vetting would help. Errors: MISSING_PARAM/INVALID_PARAM (400).",
      inputSchema: {
        trust_score: z
          .number()
          .int()
          .min(0)
          .max(100)
          .describe("Brand trust score, 0-100 (from the TCR brand object)"),
        vetted: z
          .boolean()
          .optional()
          .describe("Whether the brand is externally vetted"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trust_score, vetted }) =>
      formatResponse(
        await client.get("/v1/messaging/throughput-estimate", {
          trust_score,
          vetted,
        })
      )
  );
}
