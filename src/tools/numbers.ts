import { randomUUID } from "node:crypto";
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
import { isValidTn, isValidUuid } from "../utils/validation.js";

// TN path parameter: WARP accepts 10-digit NANP or 11-digit with leading 1.
const tn = z
  .string()
  .refine(
    (v) => isValidTn(v) || /^1\d{10}$/.test(v),
    "Must be a 10-digit NANP telephone number (or 11 digits with leading 1)"
  )
  .describe(
    'Telephone number, 10 digits (e.g. "3035551234") or 11 digits with leading 1'
  );

// Forward destination: WARP accepts only a phone number of 7 to 15 digits
// with an optional leading "+", after trimming surrounding whitespace; a SIP
// URI is refused with 400 INVALID_REQUEST.
const isForwardPhone = (v: string): boolean => /^\+?[0-9]{7,15}$/.test(v.trim());

// formatResponse cuts any array over 50 items, so a larger page would show
// the model 50 rows and skip the rest; page-based tools cap their own size.
const LIST_PAGE_CAP = 50;

// Idempotency keys: a UUID other than the all-zero UUID, which WARP treats as
// no request id (it never replays).
const NIL_UUID = "00000000-0000-0000-0000-000000000000";
const isUsableKey = (v: string): boolean =>
  isValidUuid(v) && v.toLowerCase() !== NIL_UUID;
const KEY_MESSAGE = "Must be a UUID other than the all-zero UUID";

export function registerNumberTools(
  server: McpServer,
  client: WarpClient
): void {
  server.registerTool(
    "num_list",
    {
      title: "List your numbers",
      description:
        "List the telephone numbers you own, with each number's voice/SMS configuration state. Use to browse or audit your DID/TFN inventory; filter by status, type, search text or configuration flags, and sort by an inventory column. data carries numbers, page, size and total_elements: page through with page (1-based) until page x size reaches total_elements. Up to 50 numbers per page. To find NEW purchasable numbers use num_search instead; to inspect one owned number use num_get.",
      inputSchema: {
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Page number, 1-based (default 1)"),
        size: z
          .number()
          .int()
          .min(1)
          .max(LIST_PAGE_CAP)
          .optional()
          .describe(`Results per page, 1-${LIST_PAGE_CAP} (default 50)`),
        status: z
          .enum(["active", "held", "released", "all"])
          .optional()
          .describe("Filter by number status"),
        type: z
          .enum(["did", "tfn"])
          .optional()
          .describe("Filter by number type: did (local) or tfn (toll-free)"),
        search: z
          .string()
          .optional()
          .describe("Free-text search on TN digits or metadata"),
        voice_configured: z
          .boolean()
          .optional()
          .describe("Filter to numbers with (true) or without (false) voice configuration"),
        sms_configured: z
          .boolean()
          .optional()
          .describe("Filter to numbers with (true) or without (false) SMS configuration"),
        order_id: z
          .string()
          .refine(isValidUuid, "Must be a UUID")
          .optional()
          .describe("Only numbers bought by this bulk number order (num_order_list)"),
        configuration: z
          .enum(["needs_attention"])
          .optional()
          .describe(
            "needs_attention: only numbers on which a setting of the bulk number order that bought them failed"
          ),
        sort_by: z
          .enum([
            "tn",
            "friendly_name",
            "number_type",
            "voice",
            "sms",
            "cnam_enabled",
            "e911_enabled",
            "cnam_display_name",
            "acquired_at",
          ])
          .optional()
          .describe("Inventory column to sort by"),
        sort_order: z
          .enum(["asc", "desc"])
          .optional()
          .describe("Sort direction (default asc)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => formatResponse(await client.get("/v1/numbers", args))
  );

  server.registerTool(
    "num_search",
    {
      title: "Search available numbers",
      description:
        "Search upstream inventory for PURCHASABLE telephone numbers by area code, city or rate center, LATA, or pattern. Returns a page of candidates you do not yet own; each names the provider that supplies it. Use this before ordering; then buy a candidate with num_order (TNIQ only) or many with num_bulk_order (pass each provider in provider_by_tn). For numbers you already own use num_list. Toll-free (type tfn): numbers already held by Ringer come first; the rest come from the toll-free registry, which returns at most 10 numbers per search. When the registry was searched the response carries per_search_limit=10: the results are a sample rather than the available stock, total_elements counts only the numbers returned, page has no effect, and repeating the search usually returns other numbers. When the registry cannot be searched, the answer is the numbers Ringer holds if there are any, otherwise 503 PROVIDER_UPSTREAM_ERROR; a pattern the registry refuses returns an empty list. Errors: PROVIDER_UPSTREAM_ERROR.",
      inputSchema: {
        type: z
          .enum(["did", "tfn"])
          .optional()
          .describe('Number type: "did" (local, default) or "tfn" (toll-free)'),
        npa: z
          .string()
          .optional()
          .describe(
            "Area code (NPA), 3 digits, e.g. \"303\". Toll-free: used only when it is a toll-free code (such as 800, 833, 844, 855, 866, 877, 888); with no npa, nxx, last_4_prefix or pattern, every toll-free prefix is searched"
          ),
        nxx: z
          .string()
          .optional()
          .describe(
            "Exchange (NXX), 3 digits, e.g. \"629\". Toll-free: narrows the exchange"
          ),
        state: z
          .string()
          .optional()
          .describe(
            "2-letter state code, e.g. \"CO\". Does not apply to toll-free"
          ),
        city: z
          .string()
          .optional()
          .describe("City name. Does not apply to toll-free"),
        locality: z
          .string()
          .optional()
          .describe("Locality name. Does not apply to toll-free"),
        rate_center: z
          .string()
          .optional()
          .describe(
            "LERG rate center name, e.g. \"DENVER\". Does not apply to toll-free"
          ),
        lata: z
          .string()
          .regex(/^[0-9]{3}$/, "Must be three digits")
          .optional()
          .describe(
            "LATA, 3 digits (local only): alone, numbers in every state of the LATA (state, npa and nxx narrow it); with a place, limits the place to that LATA"
          ),
        pattern: z
          .string()
          .optional()
          .describe(
            "Digit pattern. Toll-free: 10 characters at most, matched position by position from the first digit ('*' any digit, letters stand for their keypad digits; '855***RING' is 855 numbers ending in 7464); it replaces npa, nxx and last_4_prefix"
          ),
        last_4_prefix: z
          .string()
          .optional()
          .describe(
            "Prefix the last 4 digits must start with (toll-free: the ending digits)"
          ),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "Page number, 1-based (default 1). Has no effect on a toll-free search that reached the registry (per_search_limit in the response)"
          ),
        size: z
          .number()
          .int()
          .min(1)
          .max(LIST_PAGE_CAP)
          .optional()
          .describe(`Results per page, 1-${LIST_PAGE_CAP} (default 25)`),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({
      type,
      npa,
      nxx,
      state,
      city,
      locality,
      rate_center,
      lata,
      pattern,
      last_4_prefix,
      page,
      size,
    }) =>
      formatResponse(
        await client.get("/v1/numbers/search", {
          type,
          npa,
          nxx,
          state,
          city,
          locality,
          rate_center,
          lata,
          pattern,
          last_4_prefix,
          page,
          size,
        })
      )
  );

  server.registerTool(
    "num_get",
    {
      title: "Get a number",
      description:
        "Get one telephone number you own, including its voice and SMS usage configuration. When sms_usage.messaging_status is failed, messaging_failure_reason says why carrier setup failed, and messaging_failure_retryable false means attaching it again cannot help (absent: a retry may help). Use after num_list to inspect a TN before updating it with num_update_voice, num_update_sms or num_update_metadata. Errors: TN_NOT_OWNED (404).",
      inputSchema: { tn },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ tn: tnValue }) =>
      formatResponse(await client.get(`/v1/numbers/${tnValue}`))
  );

  server.registerTool(
    "num_get_pricing",
    {
      title: "Get number pricing",
      description:
        "Get your effective monthly price for a local DID and for a toll-free number: your plan's price, else your customer override, else the list price (the same order billing uses). Each entry carries sku_code and monthly_rate (null when no price is configured). Use before num_order / num_bulk_order to tell the user what a number will cost each month. Errors: NO_ACTIVE_CUSTOMER (403), INTERNAL_ERROR (500).",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/numbers/pricing"))
  );

  server.registerTool(
    "num_update_metadata",
    {
      title: "Update number metadata",
      description:
        "Update the friendly name and/or description on a number you own. Use to label numbers for humans; for routing/E911/CNAM use num_update_voice, for messaging use num_update_sms. Errors: INVALID_REQUEST (400), TN_NOT_OWNED (404), ASSIGNMENT_BUSY (503 with Retry-After: another change to the number is running; retry).",
      inputSchema: {
        tn,
        friendly_name: z
          .string()
          .optional()
          .describe('Human-friendly label for the number, e.g. "Support line"'),
        description: z
          .string()
          .optional()
          .describe("Longer free-text description of the number's purpose"),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ tn: tnValue, friendly_name, description }) =>
      formatResponse(
        await client.patch(`/v1/numbers/${tnValue}`, {
          friendly_name,
          description,
        })
      )
  );

  server.registerTool(
    "num_order",
    {
      title: "Order (assign) a number",
      description:
        "Buy one telephone number and assign it to your account. THIS COSTS MONEY — purchase and recurring charges, so confirm the TN with the user first. TNIQ numbers only: buy a num_search candidate whose provider is INTELIQUENT with num_bulk_order. For many numbers, or to have WARP pick them, use num_order_quote. Sends an Idempotency-Key (returned). If the outcome is unknown (timeout, interrupted request, IDEMPOTENCY_IN_PROGRESS, 500), retry with the same tn, arguments and key: the number is never bought twice. Errors: TN_ALREADY_OWNED (409: already on your account; not bought again), TN_ALREADY_ASSIGNED (409: held elsewhere, not on your account), TN_UNAVAILABLE, PROVIDER_UPSTREAM_ERROR, IDEMPOTENCY_IN_PROGRESS (409: the same key is still running), IDEMPOTENCY_MISMATCH (409: the key already completed a different request within 24 hours; nothing was done), INTERNAL_ERROR (500: not assigned, or bought but not confirmed on your account; a same-key resend is safe; you are only billed for numbers on your account).",
      inputSchema: {
        tn,
        idempotency_key: z
          .string()
          .refine(isUsableKey, KEY_MESSAGE)
          .optional()
          .describe(
            "UUID sent as the Idempotency-Key header; it identifies this purchase. Omit on a first attempt: one is generated and returned in the result. To retry an order whose outcome is unknown, pass the key the earlier attempt returned, with the same tn and arguments; a same-key retry never buys the number twice, and a different key is a new order"
          ),
        friendly_name: z
          .string()
          .optional()
          .describe("Human-friendly label to set on the new number"),
        description: z
          .string()
          .optional()
          .describe("Free-text description to set on the new number"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ tn: tnValue, idempotency_key, friendly_name, description }) => {
      const key = idempotency_key ?? randomUUID();
      const result = formatResponse(
        await client.post(
          `/v1/numbers/${tnValue}/assign`,
          { friendly_name, description },
          undefined,
          { headers: { "Idempotency-Key": key } }
        )
      );
      result.content.push({
        type: "text",
        text: `Idempotency-Key for this order: ${key}. If this order's outcome is unknown (a timeout, an interrupted request, IDEMPOTENCY_IN_PROGRESS or a 500), call num_order again with the same tn and arguments and idempotency_key "${key}": if the number was bought under this key you get that number's record, and it is never bought twice. A different key is a new order.`,
      });
      return result;
    }
  );

  server.registerTool(
    "num_bulk_order",
    {
      title: "Bulk order (assign) numbers",
      description:
        "Buy and assign up to 200 numbers you chose; for WARP to find many, use num_order_quote. THIS COSTS MONEY (purchase and recurring charges per number): confirm the list with the user first. After an interruption, resend the same body and idempotency_key: numbers already bought under it report ok, not bought twice. Failures do not abort the batch; a summary after the JSON lists counts, failures and non-ok extras. Per-number errors include already_owned (on your account; not bought again), already_reserved (held elsewhere), unconfirmed (bought, not confirmed on your account, kept: check num_list before reordering), mirror_write_failed (bought, not recorded, given back), not_returned (bought, not recorded, return failed: not on your account; support reconciles it). Request errors: INVALID_REQUEST, MISSING_IDEMPOTENCY_KEY, INVALID_IDEMPOTENCY_KEY, TRUNK_UNOWNED (403), TRUNK_CLASS_MISMATCH (409; nothing bought), IDEMPOTENCY_IN_PROGRESS (409), IDEMPOTENCY_MISMATCH (409: key used with another body; nothing bought).",
      inputSchema: {
        idempotency_key: z
          .string()
          .refine(isUsableKey, KEY_MESSAGE)
          .describe(
            "UUID idempotency key for the batch (sent as the Idempotency-Key header and reused as procurement_request_id). To retry after an interrupted request, resend the same body with the same key"
          ),
        tns: z
          .array(
            z
              .string()
              .describe("Telephone number, 10 digits (or 11 with leading 1)")
          )
          .min(1)
          .max(200)
          .describe(
            "Telephone numbers to procure and assign (1 to 200). The keys of per_tn_overrides, tn_metadata and provider_by_tn must be written exactly as here"
          ),
        default_trunk_id: z
          .string()
          .refine(isValidUuid, "Must be a trunk-group UUID")
          .optional()
          .describe(
            "Trunk-group UUID to route all assigned numbers to (whole-request 403 TRUNK_UNOWNED if not yours)"
          ),
        per_tn_overrides: z
          .record(
            z.string(),
            z.string().refine(isValidUuid, "Must be a trunk-group UUID")
          )
          .optional()
          .describe(
            "Routes single numbers to a different trunk than default_trunk_id. Each key is a number exactly as written in tns; each value is the UUID of one of your own trunks. A value that is not a UUID fails the whole request with 400 INVALID_REQUEST; a trunk that is not yours fails only that number with per-number error trunk_unowned, and that number is not bought. Its trunks are not used when routing_type is forward or reject (a value that is not a UUID is still refused)"
          ),
        tn_metadata: z
          .record(
            z.string(),
            z.object({
              locality: z.string().optional(),
              state: z.string().optional(),
            })
          )
          .optional()
          .describe(
            "Map of TN -> that number's optional { locality, state } metadata (e.g. from num_search results). Each key is a number exactly as written in tns"
          ),
        provider_by_tn: z
          .record(z.string(), z.enum(["TNIQ", "INTELIQUENT"]))
          .optional()
          .describe(
            'Map of TN -> the DID provider that should fulfill it ("TNIQ" | "INTELIQUENT"); copy each number\'s provider from its num_search result. Each key must be a number exactly as written in tns: a missing entry, or a key written differently, defaults to TNIQ. A wrong provider does not have that TN in its inventory, so that number fails rather than being bought elsewhere'
          ),
        note: z
          .string()
          .optional()
          .describe("Free-text note recorded on the procurement request"),
        cnam_enabled: z
          .boolean()
          .optional()
          .describe(
            "Turn on the inbound caller-name dip on every assigned TN (requires the TN to be routed to a trunk; trunkless TNs report skipped_no_trunk in extras.cnam_dip). Best-effort: never fails the batch"
          ),
        cnam_display_name: z
          .string()
          .min(1)
          .max(15)
          .optional()
          .describe(
            "One outbound CNAM listing name (1–15 chars A–Z, 0–9, spaces; DIDs only) set on every TN in the batch. Best-effort, queued as a number operation: outcome in extras.cnam_listing, progress via the returned cnam_listing_operation_id"
          ),
        campaign_id: z
          .string()
          .optional()
          .describe(
            "10DLC messaging campaign to attach all assigned TNs to (on a same-key resend it is applied again to numbers already bought); each number is pending until carrier setup is confirmed, usually minutes. Best-effort: outcome in extras.campaign, never fails the batch"
          ),
        routing_type: z
          .enum(["trunk", "forward", "reject"])
          .optional()
          .describe(
            'Batch-level voice routing: "trunk" (default when trunk fields are present), "forward", or "reject". Voicemail is not yet available and 400s. Forward and reject do not use the trunk fields (a trunk id that is not a UUID is still refused)'
          ),
        forward_to_number: z
          .string()
          .refine(isForwardPhone, "Must be a phone number of 7 to 15 digits, optional leading +")
          .optional()
          .describe(
            'The phone number calls are forwarded to when routing_type is forward, where it is required; ignored otherwise. After surrounding whitespace is trimmed it must be a phone number of 7 to 15 digits with an optional leading "+" (for example +13035550100; the country code is not checked). Anything else, a SIP URI included, fails the whole request with 400 INVALID_REQUEST before any number is bought'
          ),
        forward_preserve_ani: z
          .boolean()
          .optional()
          .describe(
            "For routing_type forward: keeps the original caller's number on the forwarded call (true) or presents your number that was called instead (false). Defaults to true when omitted. Ignored otherwise"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ idempotency_key, ...body }) =>
      formatOutcomeList(
        await client.post("/v1/numbers/bulk-assign", body, undefined, {
          headers: { "Idempotency-Key": idempotency_key },
        }),
        "bulk"
      )
  );

  server.registerTool(
    "num_bulk_route",
    {
      title: "Bulk route numbers to a trunk",
      description:
        "Assign up to 200 HELD numbers you already own to a single voice trunk-group in one request (idempotent at the SQL level). Use after num_bulk_order to bring purchased numbers into service, or to re-home existing numbers. A number the trunk's number classes exclude (toll-free without TOLLFREE; geographic without INTERSTATE, INTRASTATE or LOCAL) is not routed and fails with per-number error trunk_class_mismatch (TRUNK_CLASS_MISMATCH); the rest of the batch proceeds. A summary block after the JSON gives the counts and every failed number. For per-number routing details use num_update_voice. Errors: INVALID_REQUEST, TRUNK_UNOWNED (whole-request 403).",
      inputSchema: {
        tns: z
          .array(
            z
              .string()
              .describe("Telephone number, 10 digits (or 11 with leading 1)")
          )
          .max(200)
          .describe("Held telephone numbers to route (max 200)"),
        trunk_id: z
          .string()
          .describe("Voice trunk-group UUID to route all listed numbers to"),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ tns, trunk_id }) =>
      formatOutcomeList(
        await client.post("/v1/numbers/bulk-route", { tns, trunk_id }),
        "bulk"
      )
  );

  server.registerTool(
    "num_release",
    {
      title: "Release a number",
      description:
        "Release a telephone number you own back to inventory. IRREVERSIBLE from your account's perspective — the number leaves your inventory and may be picked up by others, so confirm with the user first. Every call sends an Idempotency-Key (see idempotency_key) and the result returns it; a resend with the same tn, arguments and key within 24 hours of a successful release replays that response. Errors: TN_NOT_OWNED, POI_LOCKED (number is a POI fallback ANI), PROVIDER_UPSTREAM_ERROR, ASSIGNMENT_BUSY (503 with Retry-After), PUBLICATION_UNRESOLVED (nonretryable 409), IDEMPOTENCY_IN_PROGRESS (409: the same Idempotency-Key is still running; retry shortly), IDEMPOTENCY_MISMATCH (409: this Idempotency-Key already completed a different request in the last 24 hours, for another number or with a different body; nothing was done).",
      inputSchema: {
        tn,
        idempotency_key: z
          .string()
          .refine(isUsableKey, KEY_MESSAGE)
          .optional()
          .describe(
            "UUID sent as the Idempotency-Key header. Omit on a first attempt: one is generated and returned in the result. If the outcome is unknown, resend with the key the earlier attempt returned and the same tn and arguments: within 24 hours of a successful release it replays that response"
          ),
        reason: z
          .string()
          .optional()
          .describe("Free-text reason for releasing the number (for audit)"),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ tn: tnValue, idempotency_key, reason }) => {
      const key = idempotency_key ?? randomUUID();
      const result = formatResponse(
        await client.post(
          `/v1/numbers/${tnValue}/release`,
          { reason },
          undefined,
          { headers: { "Idempotency-Key": key } }
        )
      );
      result.content.push({
        type: "text",
        text: `Idempotency-Key for this release: ${key}. If this release's outcome is unknown (a timeout, an interrupted request or IDEMPOTENCY_IN_PROGRESS), call num_release again with the same tn and arguments and idempotency_key "${key}": within 24 hours of a successful release it replays that response. A different key is a new request.`,
      });
      return result;
    }
  );

  server.registerTool(
    "num_update_voice",
    {
      title: "Update voice configuration",
      description:
        "Set or update voice routing, E911, inbound CNAM dip (cnam_enabled), outbound CNARG listing (cnam_display_name: omit = unchanged, empty = clear), and forward routing (forward_to_number, forward_preserve_ani) on a number you own. Use after ordering a number (num_order) to bring it into voice service, or to change routing later. To disable voice entirely use num_delete_voice_config; to route many numbers to one trunk use num_bulk_route. ASSIGNMENT_BUSY returns 503 with Retry-After; PUBLICATION_UNRESOLVED returns a nonretryable 409. Moving the number to a trunk whose number classes exclude it returns 409 TRUNK_CLASS_MISMATCH (a toll-free number needs TOLLFREE; a geographic number needs INTERSTATE, INTRASTATE or LOCAL); details carry tn, trunk_name and missing_class. A trunk_id that is not one of your trunks returns 403 TRUNK_UNOWNED. Errors: INVALID_REQUEST, TN_NOT_OWNED, TRUNK_UNOWNED, TRUNK_CLASS_MISMATCH, CNAM_LISTING_NOT_AVAILABLE, TNIQ_ERROR, PROVIDER_UPSTREAM_ERROR.",
      inputSchema: {
        tn,
        trunk_id: z
          .string()
          .optional()
          .describe("Voice trunk-group UUID to route inbound calls to"),
        voice_routing_type: z
          .string()
          .optional()
          .describe(
            'Routing type for inbound voice (e.g. "trunk", or "forward" with forward_to_number)'
          ),
        voice_destination: z
          .string()
          .optional()
          .describe(
            "A SIP URI every call to this number is sent to, used exactly as written as the request URI: the dialed number is not added to it and the trunk's inbound number format does not apply. Used when voice_routing_type is trunk or unset, where it takes precedence over the trunk's endpoints and registered devices (they are not tried); with routing unset it delivers calls on its own. Not used for forward or reject. Not checked when saved: a value that cannot be read as a SIP URI fails every call to the number (503 when it has no scheme). Omitted leaves it unchanged; an empty string (or only spaces) clears it, after which the trunk's endpoints or registered devices receive the calls; a number with no trunk then has no delivery and calls are refused. Example: sip:+13035550100@pbx.example.com:5060"
          ),
        e911_enabled: z
          .boolean()
          .optional()
          .describe("Enable or disable E911 emergency service on this number"),
        e911_address_id: z
          .string()
          .optional()
          .describe("Validated E911 address record ID to associate with this number"),
        cnam_enabled: z
          .boolean()
          .optional()
          .describe("Turn the inbound caller-name (CNAM) dip on or off for calls to this number"),
        cnam_display_name: z
          .string()
          .optional()
          .describe(
            "Outbound CNARG listing name for this number. Omit to leave it unchanged; an empty string clears it"
          ),
        forward_to_number: z
          .string()
          .refine(
            (v) => v.trim() === "" || isForwardPhone(v),
            "Must be a phone number of 7 to 15 digits, optional leading +"
          )
          .optional()
          .describe(
            'The phone number calls are forwarded to when voice_routing_type is forward. Switching to forward needs one in this request or already stored, else 400. After surrounding whitespace is trimmed it must be a phone number of 7 to 15 digits with an optional leading "+" (for example +13035550100; the country code is not checked); anything else, a SIP URI included, is 400 INVALID_REQUEST. A switch to forward that relies on a stored value that is not such a phone number is also 400 INVALID_REQUEST: send forward_to_number with it. Omitted or an empty string leaves the stored value unchanged: there is no way to clear it here; switch voice_routing_type away from forward instead'
          ),
        forward_preserve_ani: z
          .boolean()
          .optional()
          .describe(
            "For voice_routing_type forward: keeps the original caller's number on the forwarded call (true) or presents your number that was called instead (false). Omitted on a request that switches the number to forward from any other routing (or from none) sets true; omitted on a number that already forwards leaves its stored value unchanged"
          ),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({
      tn: tnValue,
      trunk_id,
      voice_routing_type,
      voice_destination,
      e911_enabled,
      e911_address_id,
      cnam_enabled,
      cnam_display_name,
      forward_to_number,
      forward_preserve_ani,
    }) =>
      formatResponse(
        await client.patch(`/v1/numbers/${tnValue}/voice`, {
          trunk_id,
          voice_routing_type,
          voice_destination,
          e911_enabled,
          e911_address_id,
          cnam_enabled,
          cnam_display_name,
          forward_to_number,
          forward_preserve_ani,
        })
      )
  );

  server.registerTool(
    "num_delete_voice_config",
    {
      title: "Clear voice configuration",
      description:
        "Remove the voice usage row from a number you own, DISABLING voice routing on it (inbound calls will stop routing). To change routing instead of removing it, use num_update_voice. Errors: TN_NOT_OWNED (404), ASSIGNMENT_BUSY (503 with Retry-After: another change to the number is running; retry).",
      inputSchema: { tn },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ tn: tnValue }) =>
      formatResponse(await client.delete(`/v1/numbers/${tnValue}/voice`))
  );

  server.registerTool(
    "num_update_sms",
    {
      title: "Update SMS configuration",
      description:
        "Update the customer-owned SMS fields on a number you own: inbound webhook URL/secret, fallback URL, and MMS toggle. Requests containing tniq-owned fields are rejected. To remove SMS entirely use num_delete_sms_config. Errors: INVALID_REQUEST, TN_NOT_OWNED.",
      inputSchema: {
        tn,
        inbound_webhook_url: z
          .string()
          .optional()
          .describe(
            'HTTPS URL that receives inbound SMS webhooks, e.g. "https://example.com/sms"'
          ),
        inbound_webhook_secret: z
          .string()
          .optional()
          .describe("Shared secret used to sign inbound webhook deliveries"),
        fallback_inbound_url: z
          .string()
          .optional()
          .describe("Fallback URL used when the primary inbound webhook fails"),
        mms_enabled: z
          .boolean()
          .optional()
          .describe("Enable or disable MMS on this number"),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({
      tn: tnValue,
      inbound_webhook_url,
      inbound_webhook_secret,
      fallback_inbound_url,
      mms_enabled,
    }) =>
      formatResponse(
        await client.patch(`/v1/numbers/${tnValue}/sms`, {
          inbound_webhook_url,
          inbound_webhook_secret,
          fallback_inbound_url,
          mms_enabled,
        })
      )
  );

  server.registerTool(
    "num_delete_sms_config",
    {
      title: "Clear SMS configuration",
      description:
        "Remove the SMS usage row from a number you own, disabling SMS on it. To change SMS settings instead of removing them, use num_update_sms. Errors: TN_NOT_OWNED (404).",
      inputSchema: { tn },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ tn: tnValue }) =>
      formatResponse(await client.delete(`/v1/numbers/${tnValue}/sms`))
  );

  server.registerTool(
    "num_get_port_out_pin",
    {
      title: "Get port-out PIN status",
      description:
        "Check whether a port-out PIN is set on a number you own, and if verification attempts locked it out, when the lock expires (locked_until). The PIN itself is never returned. Set a PIN with num_set_port_out_pin; clear it with num_remove_port_out_pin. Errors: TN_NOT_OWNED.",
      inputSchema: { tn },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ tn: tnValue }) =>
      formatResponse(await client.get(`/v1/numbers/${tnValue}/port-out-pin`))
  );

  server.registerTool(
    "num_set_port_out_pin",
    {
      title: "Set port-out PIN",
      description:
        "Set the customer-chosen 4-10 digit port-out PIN on a number you own (hashed at rest; also resets the failed-attempt lock). Requires step-up MFA on the session. Check current state with num_get_port_out_pin; clear with num_remove_port_out_pin. Errors: INVALID_REQUEST, INVALID_PIN, TN_NOT_OWNED.",
      inputSchema: {
        tn,
        pin: z
          .string()
          .regex(/^\d{4,10}$/, "PIN must be 4-10 digits")
          .describe('Port-out PIN, 4-10 digits, e.g. "482913"'),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ tn: tnValue, pin }) =>
      formatResponse(
        await client.put(`/v1/numbers/${tnValue}/port-out-pin`, { pin })
      )
  );

  server.registerTool(
    "num_remove_port_out_pin",
    {
      title: "Clear port-out PIN",
      description:
        "Clear the port-out PIN on a number you own (idempotent), removing PIN protection against port-outs. Requires step-up MFA. Returns 204 No Content on success. Check state with num_get_port_out_pin; set a new PIN with num_set_port_out_pin. Errors: TN_NOT_OWNED.",
      inputSchema: { tn },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ tn: tnValue }) =>
      formatResponse(
        await client.delete(`/v1/numbers/${tnValue}/port-out-pin`)
      )
  );
}
