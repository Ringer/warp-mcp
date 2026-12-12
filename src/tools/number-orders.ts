import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WarpClient } from "../client.js";
import { errorResult, formatResponse } from "../utils/formatting.js";
import {
  READ_ONLY_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  IDEMPOTENT_WRITE_ANNOTATIONS,
  DESTRUCTIVE_ANNOTATIONS,
} from "../annotations.js";
import { isValidUuid } from "../utils/validation.js";
import { listPageShape, LIST_PAGE_NOTE } from "../utils/paging.js";

// /v1/number-orders: bulk orders for many local (did) or toll-free (tfn)
// numbers, run in the background (ringer-warp#467 and its follow-ups: pinned
// numbers, a per-order configuration, orders by rate center, place or LATA).
// Distinct from num_bulk_order, which buys a list of numbers synchronously.
//
// The per-order limit is capabilities.max_quantity. It changes, so no
// description names a number. Configuration content (a caller name's
// letters, a campaign's state) is the API's to judge: a quote lists its
// problems in configuration_problems and keeps the price, so only shapes
// are checked here.

const TOLL_FREE_PREFIXES = ["800", "833", "844", "855", "866", "877", "888"] as const;
const SETTINGS = ["routing", "caller_name", "label", "campaign"] as const;

const uuid = (what: string) =>
  z.string().refine(isValidUuid, "Must be a UUID").describe(what);

const orderId = uuid("Order UUID (from num_order_submit or num_order_list)");

const orderType = z
  .enum(["did", "tfn"])
  .describe("did for local numbers, tfn for toll-free");

const quantity = z
  .number()
  .int()
  .min(1)
  .describe(
    "Total numbers, pinned ones included; 1 to max_quantity (num_order_capabilities)"
  );

// NumberOrderCriteria. Fields of the other type are ignored by the API.
const criteria = z
  .object({
    npa: z
      .string()
      .regex(/^[2-9][0-9]{2}$/, "Must be a three-digit local area code")
      .optional()
      .describe("Local: area code, e.g. 303"),
    nxx: z
      .string()
      .regex(/^[0-9]{3}$/, "Must be three digits")
      .optional()
      .describe("Local: three-digit exchange; needs npa"),
    rate_center: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe(
        "Local: a city or rate center (e.g. ERIE, Colorado Springs), up to 40 characters; with state it can stand in for npa"
      ),
    state: z
      .string()
      .regex(/^[A-Za-z]{2}$/, "Must be a two-letter state code")
      .optional()
      .describe("Local: two-letter state; needed with rate_center when there is no npa. With lata, only that state"),
    include_nearby: z
      .boolean()
      .optional()
      .describe(
        "Local, with rate_center: also take numbers from nearby rate centers (same state and LATA, within 50 miles) after the matching ones (default false)"
      ),
    lata: z
      .string()
      .regex(/^[0-9]{3}$/, "Must be three digits")
      .optional()
      .describe(
        "Local: a 3-digit LATA, alone or with npa, state or rate_center; every number WARP picks is in it"
      ),
    prefix: z
      .enum(TOLL_FREE_PREFIXES)
      .optional()
      .describe("Toll-free: one prefix; not with pattern"),
    pattern: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Toll-free: a 10-character mask or vanity pattern matched from the first digit, * any digit, letters for their keypad digits (e.g. 855***RING); not with prefix"
      ),
  })
  .strict()
  .optional()
  .describe(
    "How WARP picks numbers. A did order needs npa, rate_center with state, or lata; a tfn order may give prefix or pattern, or nothing. Ignored when quantity equals the count of numbers"
  );

const pinned = z
  .array(
    z
      .string()
      .regex(
        /^(\+1)?[2-9][0-9]{2}[2-9][0-9]{6}$/,
        "Must be 10 digits or +1 and 10 digits"
      )
  )
  .max(100)
  .optional()
  .describe(
    "Specific numbers to buy first (10 digits or +1 E.164, at most 100, each of the order's type, none twice), e.g. from num_search; counted in quantity. One that cannot be bought is never replaced"
  );

const providerByTn = z
  .record(z.string(), z.string())
  .optional()
  .describe(
    "For pinned numbers: the provider num_search returned for each, keyed by the number (absent = the default source)"
  );

// NumberOrderRouting, one shape per type, as the API refuses the others.
const routing = z
  .discriminatedUnion("type", [
    z
      .object({
        type: z.literal("trunk"),
        trunk_id: uuid("One of your trunks (trunk_list)"),
      })
      .strict(),
    z
      .object({
        type: z.literal("forward"),
        forward_to: z
          .string()
          .optional()
          .describe("Phone number calls are forwarded to"),
        forward_preserve_ani: z
          .boolean()
          .optional()
          .describe("Show the caller's number on forwarded calls (default true)"),
      })
      .strict(),
    z.object({ type: z.literal("reject") }).strict(),
  ])
  .describe(
    "Voice routing: {type:trunk,trunk_id}, {type:forward,forward_to,forward_preserve_ani?} or {type:reject}"
  );

const configurationShape = z
  .object({
    routing: routing.optional(),
    cnam_lookup: z
      .boolean()
      .optional()
      .describe("Caller-name lookup on incoming calls (trunk routing only; billed per call)"),
    caller_name: z
      .string()
      .optional()
      .describe(
        "Outbound caller name (local only; up to 15 characters A-Z, 0-9 and spaces, with a letter; billed monthly per number)"
      ),
    label: z.string().max(255).optional().describe("Label for each number, up to 255 characters"),
    campaign_id: z
      .string()
      .optional()
      .describe(
        "A 10DLC campaign on your account (local only); needs messaging:campaigns:write"
      ),
  })
  .strict();

const configuration = configurationShape
  .optional()
  .describe(
    "Setup each delivered number gets as it arrives: routing, cnam_lookup, caller_name, label, campaign_id"
  );

const idempotencyKey = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "Sent as the Idempotency-Key header (1-200 characters). Omit on a first attempt: one is generated and returned. To retry an order whose outcome is unknown, pass the key it returned with the same arguments; it never orders twice, and a different key is a new order"
  );

function keyNote(key: string): { type: "text"; text: string } {
  return {
    type: "text",
    text: `Idempotency-Key: ${key}. If the outcome is unknown, call num_order_submit again with the same arguments and idempotency_key "${key}": it answers with the order the first request created and never orders twice.`,
  };
}

export function registerNumberOrderTools(
  server: McpServer,
  client: WarpClient
): void {
  server.registerTool(
    "num_order_capabilities",
    {
      title: "Bulk number ordering capabilities",
      description:
        "Check bulk number ordering before quoting: max_quantity, the most numbers one order may ask for (read it here; it changes), and for toll_free and local whether each can be ordered now (available, with reason ordering_paused while bulk ordering is paused for a short while, orders already placed keep going; or provider_unconfigured) and its per-number setup and monthly price (null = billed at your plan's rate). Errors: NO_ACTIVE_CUSTOMER, FORBIDDEN (403); INTERNAL_ERROR (500).",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/number-orders/capabilities"))
  );

  const orderShape = {
    type: orderType,
    quantity,
    numbers: pinned,
    provider_by_tn: providerByTn,
    criteria,
    configuration,
  };

  server.registerTool(
    "num_order_quote",
    {
      title: "Quote a bulk number order",
      description:
        "Step 1 of a bulk order for many local (did) or toll-free (tfn) numbers. No side effects; nothing is held. WARP picks numbers by criteria; numbers pins ones you chose, counted in quantity (at most max_quantity). Returns deliverable (with up_to true a ceiling, not a promise), pinned, to_pick, setup and monthly price per number and in total (null = your plan's rate), caller_name_monthly, lookup_billed_per_call, monthly_from (monthly charges start then; setup is charged as each number is delivered), expected_seconds, place (how a rate_center matched; nearby_available counts nearby rate centers, taken only with include_nearby), configuration_problems (by setting; submit is refused while any remain) and blockers (e.g. order_in_progress, insufficient_balance, only_n_match, over_limit, place_not_found). Show the user what can be delivered and what it costs before num_order_submit. Errors: VALIDATION_ERROR (details.field), INVALID_PAYLOAD (400); PROVIDER_UPSTREAM_ERROR (503, this type cannot be ordered now).",
      inputSchema: orderShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (body) =>
      formatResponse(await client.post("/v1/number-orders/quote", body))
  );

  server.registerTool(
    "num_order_submit",
    {
      title: "Place a bulk number order",
      description:
        "Step 2, after num_order_quote. THIS COSTS MONEY. Runs in the background; numbers arrive as they are ready. The customer pays only for numbers delivered: setup as each is delivered, monthly from the quote's monthly_from. Never call an unknown outcome uncharged. confirm_count must equal quantity (at most max_quantity): confirm the count with the user first. Pinned numbers are bought first; one that cannot be bought is never replaced. One order per type that picks numbers can be in progress. A configuration problem refuses the whole order. Sends an Idempotency-Key (generated when omitted, returned): on an unknown outcome resend the same arguments and key; it returns the original order. Follow with num_order_get. Errors: VALIDATION_ERROR (details.field or setting), CONFIRM_COUNT_MISMATCH, ORDER_QUANTITY_INVALID (400); INSUFFICIENT_BALANCE (402); ACCOUNT_ON_HOLD, TRUNK_UNOWNED, FORBIDDEN (403); ORDER_IN_PROGRESS, IDEMPOTENCY_MISMATCH, TRUNK_CLASS_MISMATCH (409); ORDERING_PAUSED, PROVIDER_UPSTREAM_ERROR (503).",
      inputSchema: {
        ...orderShape,
        confirm_count: z
          .number()
          .int()
          .min(1)
          .describe("Must equal quantity: the count the user confirmed"),
        idempotency_key: idempotencyKey,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ idempotency_key, ...body }) => {
      const key = idempotency_key ?? randomUUID();
      const result = formatResponse(
        await client.post("/v1/number-orders", body, undefined, {
          headers: { "Idempotency-Key": key },
        })
      );
      result.content.push(keyNote(key));
      return result;
    }
  );

  server.registerTool(
    "num_order_list",
    {
      title: "List bulk number orders",
      description:
        `List your 50 most recent bulk number orders, newest first: id, type, status (queued, running, cancelling, completed, partial, failed, cancelled), reason, quantity, pinned, criteria, counts, configuration_status (none, applying, done, needs_attention), placed_by, waiting_for, queue_position (place in the toll-free reserve queue), delayed, stalled, created_at and finished_at. ${LIST_PAGE_NOTE} Errors: NO_ACTIVE_CUSTOMER, FORBIDDEN (403); INTERNAL_ERROR (500).`,
      inputSchema: { ...listPageShape },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ list_page, list_per_page }) =>
      formatResponse(await client.get("/v1/number-orders"), {
        listPage: list_page ?? 1,
        listPerPage: list_per_page,
      })
  );

  server.registerTool(
    "num_order_get",
    {
      title: "Get a bulk number order",
      description:
        "Follow one bulk number order: status, reason, counts, waiting_for, queue_position (toll-free reserve queue), delayed (over twice the usual time; nothing needs doing), stalled (no progress for six hours; WARP's team has been alerted), pinned_numbers, configuration, configuration_status and configuration_counts, and numbers: a page of up to 200 of its numbers with state, reason, picked_by, delivered_at and each setting's state and reason. numbers.items longer than list_per_page (default 50) is cut with _meta: show every list_page up to _meta.list_pages before passing numbers.next_cursor as cursor, or numbers are skipped. state filters to delivered or failed numbers. A needs_attention setting: fix the cause, then num_order_retry_configuration, or num_order_set_configuration. Errors: INVALID_ID, INVALID_STATE, INVALID_CURSOR (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); NOT_FOUND (404); INTERNAL_ERROR (500).",
      inputSchema: {
        ...listPageShape,
        order_id: orderId,
        state: z
          .enum(["delivered", "failed"])
          .optional()
          .describe("Only numbers in this state"),
        cursor: z
          .string()
          .optional()
          .describe("numbers.next_cursor from the previous page; omit for the first"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ order_id, list_page, list_per_page, ...query }) =>
      formatResponse(await client.get(`/v1/number-orders/${order_id}`, query), {
        listPage: list_page ?? 1,
        listPerPage: list_per_page,
      })
  );

  server.registerTool(
    "num_order_cancel",
    {
      title: "Cancel a bulk number order",
      description:
        "Cancel a bulk number order; confirm with the user first. An order nothing has started on is cancelled at once. Otherwise it becomes cancelling: numbers already being added finish, stay on the account and are billed; the rest are given back; then it is cancelled. Cancelling a cancelling order returns it unchanged. Errors: INVALID_ID (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); NOT_FOUND (404); ORDER_NOT_CANCELLABLE (409, the order has finished); INTERNAL_ERROR (500).",
      inputSchema: { order_id: orderId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ order_id }) =>
      formatResponse(await client.post(`/v1/number-orders/${order_id}/cancel`))
  );

  server.registerTool(
    "num_order_set_configuration",
    {
      title: "Change a bulk number order's configuration",
      description:
        "Replace a bulk number order's whole configuration with configuration: send every setting to keep; {} clears it. Only settings that change are applied again, to delivered numbers and to those still arriving. Clearing a setting stops it for numbers still arriving; numbers already set keep it (change those number by number). A changed setting is checked as at submit. The same configuration again changes nothing. Accepted up to 30 days after the order finished; setting, changing or clearing campaign_id needs messaging:campaigns:write. Returns changed (settings changed) and order. Errors: VALIDATION_ERROR (details.setting or field), INVALID_PAYLOAD (400); TRUNK_UNOWNED, FORBIDDEN (details.scope) (403); NOT_FOUND (404); TRUNK_CLASS_MISMATCH, ORDER_TOO_OLD, CONFLICT (409: the order's setup changed meanwhile; read it and send again); PROVIDER_UPSTREAM_ERROR (503, the campaign can't be checked now).",
      inputSchema: {
        order_id: orderId,
        configuration: configurationShape.describe(
          "The whole new configuration: routing, cnam_lookup, caller_name, label, campaign_id. {} clears it"
        ),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ order_id, configuration }) =>
      formatResponse(
        await client.put(`/v1/number-orders/${order_id}/configuration`, configuration)
      )
  );

  server.registerTool(
    "num_order_retry_configuration",
    {
      title: "Retry a bulk number order's failed settings",
      description:
        "Try a bulk number order's failed settings again on its delivered numbers: every failed setting, only setting, or with reasons only the numbers whose setting failed with one of them. Use when configuration_status is needs_attention and the cause is fixed. Returns queued (how many numbers) and order. Retrying when nothing failed changes nothing. Accepted up to 30 days after the order finished; retrying the campaign (or everything, when the order sets one) needs messaging:campaigns:write. Errors: VALIDATION_ERROR (details.field setting or reasons), INVALID_PAYLOAD (400); FORBIDDEN (details.scope) (403); NOT_FOUND (404); ORDER_TOO_OLD (409).",
      inputSchema: {
        order_id: orderId,
        setting: z
          .enum(SETTINGS)
          .optional()
          .describe("Only this setting (default every failed setting)"),
        reasons: z
          .array(z.string().min(1))
          .max(10)
          .optional()
          .describe(
            "Needs setting: only numbers whose setting failed with one of these reasons (configuration.<setting>.reason in num_order_get), at most 10"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ order_id, setting, reasons }) => {
      if (reasons !== undefined && setting === undefined) {
        return errorResult("reasons needs setting: name the setting the reasons belong to.");
      }
      const body =
        setting === undefined ? undefined : { setting, ...(reasons ? { reasons } : {}) };
      return formatResponse(
        await client.post(`/v1/number-orders/${order_id}/configuration/retry`, body)
      );
    }
  );

  server.registerTool(
    "num_order_numbers_csv",
    {
      title: "Get a bulk number order's delivered numbers CSV",
      description:
        "Get the numbers a bulk order has delivered so far as CSV text, one per row: number (E.164), delivered_at (RFC 3339, UTC) and picked_by (customer for a number you chose, warp for one WARP picked). Long output is cut at about 40,000 characters; num_order_get with state delivered pages through them. Errors: INVALID_ID (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); NOT_FOUND (404); INTERNAL_ERROR (500).",
      inputSchema: { order_id: orderId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ order_id }) =>
      formatResponse(await client.get(`/v1/number-orders/${order_id}/numbers.csv`))
  );
}
