import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WarpClient } from "../client.js";
import { formatResponse } from "../utils/formatting.js";
import {
  READ_ONLY_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  DESTRUCTIVE_ANNOTATIONS,
} from "../annotations.js";
import { isValidUuid } from "../utils/validation.js";
import { listPageShape } from "../utils/paging.js";

// /v1/number-operations: previewed bulk changes and single-field inline edits
// to numbers you own, run by a durable worker. The request bodies are the
// spec's numberops / numbermutation schemas, passed through unchanged.

// formatResponse cuts any array over 50 items while next_cursor moves past
// the whole page, so these tools cap their page size at what they can show.
// The API itself accepts up to 100.
const CURSOR_PAGE_CAP = 50;

const uuid = (what: string) =>
  z.string().refine(isValidUuid, "Must be a UUID").describe(what);

const operationId = uuid(
  "Number operation UUID (from num_op_preview, num_op_edit or num_op_list)"
);

const idempotencyKey = z
  .string()
  .min(1)
  .max(255)
  .optional()
  .describe(
    "Sent as the Idempotency-Key header (1-255 characters). Omit on a first attempt: one is generated and returned. To retry a request whose outcome is unknown, pass the key it returned with the same arguments; it is never applied twice"
  );

// Bulk actions (numbermutation.*Action, discriminated on kind).
const setCnam = z
  .object({
    kind: z.literal("set_cnam"),
    name: z
      .string()
      .min(1)
      .describe("Outbound caller name to publish (CNAM rules: up to 15 letters, digits and spaces)"),
  })
  .strict();
const clearCnam = z.object({ kind: z.literal("clear_cnam") }).strict();
const setLookup = z
  .object({
    kind: z.literal("set_lookup"),
    enabled: z.boolean().describe("Turn the inbound caller-name lookup on or off"),
  })
  .strict();
const setTrunk = z
  .object({
    kind: z.literal("set_trunk"),
    trunk_id: uuid("One of your trunks (trunk_list)"),
  })
  .strict();
const setFriendlyName = z
  .object({
    kind: z.literal("set_friendly_name"),
    name: z.string().max(255).describe("Friendly name, up to 255 characters"),
  })
  .strict();
const release = z
  .object({
    kind: z.literal("release"),
    reason: z
      .string()
      .max(200)
      .optional()
      .describe("Optional note recorded with the release, up to 200 characters"),
  })
  .strict();

const bulkAction = z
  .discriminatedUnion("kind", [setCnam, clearCnam, setLookup, setTrunk, release])
  .describe(
    "What to do to every selected number: {kind:set_cnam,name}, {kind:clear_cnam}, {kind:set_lookup,enabled}, {kind:set_trunk,trunk_id} or {kind:release,reason?}"
  );
const inlineAction = z
  .discriminatedUnion("kind", [
    setCnam,
    clearCnam,
    setLookup,
    setTrunk,
    setFriendlyName,
  ])
  .describe(
    "The change: {kind:set_cnam,name}, {kind:clear_cnam}, {kind:set_lookup,enabled}, {kind:set_trunk,trunk_id} or {kind:set_friendly_name,name}. Must concern the field whose token you pass"
  );

const selection = z
  .discriminatedUnion("mode", [
    z
      .object({
        mode: z.literal("explicit"),
        assignment_ids: z
          .array(uuid("Assignment UUID (the id num_list returns)"))
          .min(1)
          .max(10000),
      })
      .strict(),
    z
      .object({
        mode: z.literal("all_matching"),
        filters: z
          .object({
            status: z.enum(["active", "held"]),
            search: z.string().optional(),
            type: z.enum(["did", "tfn"]).optional(),
            voice_configured: z.boolean().optional(),
            sms_configured: z.boolean().optional(),
          })
          .strict()
          .describe("The num_list filters; status is required"),
        excluded_assignment_ids: z
          .array(uuid("Assignment UUID to leave out"))
          .max(10000)
          .describe("Assignment UUIDs to leave out; [] for none"),
      })
      .strict(),
    z
      .object({
        mode: z.literal("list"),
        tns: z
          .array(z.string())
          .min(1)
          .describe(
            "Telephone numbers as E.164, 10 digits, or 11 digits with a leading 1 (spaces and ( ) - . ignored)"
          ),
      })
      .strict(),
  ])
  .describe(
    "Which numbers: {mode:explicit,assignment_ids}, {mode:all_matching,filters,excluded_assignment_ids} (capped at capabilities.max_matching) or {mode:list,tns}"
  );

function keyNote(tool: string, key: string): { type: "text"; text: string } {
  return {
    type: "text",
    text: `Idempotency-Key: ${key}. If the outcome is unknown, call ${tool} again with the same arguments and idempotency_key "${key}"; it is never applied twice.`,
  };
}

export function registerNumberOperationTools(
  server: McpServer,
  client: WarpClient
): void {
  server.registerTool(
    "num_op_capabilities",
    {
      title: "Number operation capabilities",
      description:
        "Check what number operations can do right now: available (changes can run), all_matching_enabled and max_matching (the largest all_matching or list selection), and release (bulk release can be submitted). Answers even when changes are switched off. Call before num_op_preview. Errors: NO_ACTIVE_CUSTOMER, FORBIDDEN (403).",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () =>
      formatResponse(await client.get("/v1/number-operations/capabilities"))
  );

  server.registerTool(
    "num_op_list",
    {
      title: "List recent number operations",
      description:
        "List your recent number operations, newest first, each with state (preview, queued, running, completed), action, total, eligible, per-state counts, expires_at and completed_at. Page with cursor: pass next_cursor back until it is null. Up to 50 per page. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: INVALID_PAGE, INVALID_CURSOR (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); INTERNAL_ERROR (500).",
      inputSchema: {
        ...listPageShape,
        cursor: z
          .string()
          .optional()
          .describe("next_cursor from the previous page; omit for the first"),
        size: z
          .number()
          .int()
          .min(1)
          .max(CURSOR_PAGE_CAP)
          .optional()
          .describe(`Operations per page, 1-${CURSOR_PAGE_CAP} (default 20)`),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ list_page, list_per_page, ...query }) =>
      formatResponse(await client.get("/v1/number-operations", query), {
        listPage: list_page ?? 1, listPerPage: list_per_page,
      })
  );

  server.registerTool(
    "num_op_preview",
    {
      title: "Preview a bulk number change",
      description:
        "Step 1 of a bulk change to numbers you own: set or clear the published caller name, turn caller-name lookup on or off, route to a trunk, or release. Nothing changes yet: the answer is an operation in state preview with total, eligible and per-state counts (skipped numbers carry a reason, see num_op_list_items), list_summary for a list selection (matched, duplicates, not_on_account, invalid) and expires_at. Show the user the counts, then call num_op_submit before expires_at. A list_summary list longer than 50 is cut to 50 here; num_op_get with list_page shows the rest. Errors: INVALID_PAYLOAD, INVALID_ACTION, INVALID_SELECTION, EMPTY_SELECTION, INVALID_FILTERS, SELECTION_TOO_LARGE, INVALID_ACTOR, TRUNK_UNAVAILABLE, ASSIGNMENT_UNAVAILABLE (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); REQUEST_TOO_LARGE (413); PREVIEW_BUSY (429, another preview is being built; retry shortly); PREVIEW_UNAVAILABLE (503, also when releasing is not available), PREVIEW_TIMEOUT, GATEWAY_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: { selection, action: bulkAction },
      annotations: WRITE_ANNOTATIONS,
    },
    async (body) =>
      formatResponse(await client.post("/v1/number-operations/previews", body))
  );

  server.registerTool(
    "num_op_submit",
    {
      title: "Submit a previewed number change",
      description:
        "Step 2: run a previewed operation on its eligible numbers. A RELEASE IS IRREVERSIBLE (released numbers leave the account and may not be recoverable) and needs confirm_count equal to the preview's eligible count: confirm that number with the user first. Answers 202 with the operation queued; the work runs in the background (a release about one number per second). Follow it with num_op_get (list_page pages a list_summary list cut at 50), then num_op_list_items or num_op_get_results_csv. Errors: INVALID_ID, INVALID_PAYLOAD, INVALID_IDEMPOTENCY_KEY, INVALID_ACTION, NO_ELIGIBLE_ITEMS, CONFIRM_COUNT_REQUIRED (a release without confirm_count), CONFIRM_COUNT_MISMATCH (details.eligible is the preview's count) (400); NO_ACTIVE_CUSTOMER, FORBIDDEN, STEP_UP_REQUIRED (403, a portal session without recent 2FA; API keys pass); OPERATION_UNAVAILABLE (404); IDEMPOTENCY_CONFLICT (409); PREVIEW_EXPIRED (410, preview again); REQUEST_TOO_LARGE (413); GATEWAY_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: {
        operation_id: operationId,
        confirm_count: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "Required for a release: the preview's eligible count, as confirmed by the user"
          ),
        idempotency_key: idempotencyKey,
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ operation_id, confirm_count, idempotency_key }) => {
      const key = idempotency_key ?? randomUUID();
      const result = formatResponse(
        await client.post(
          `/v1/number-operations/${operation_id}/submit`,
          confirm_count === undefined ? undefined : { confirm_count },
          undefined,
          { headers: { "Idempotency-Key": key } }
        )
      );
      result.content.push(keyNote("num_op_submit", key));
      return result;
    }
  );

  server.registerTool(
    "num_op_get",
    {
      title: "Get a number operation",
      description:
        "Get one number operation: state (preview, queued, running, completed), action, total, eligible, counts per item state (queued, running, succeeded, unchanged, skipped, failed, needs_review), expires_at, completed_at, details_expired (per-number results are kept 90 days) and list_summary. Poll it after num_op_submit or num_op_edit until state is completed. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: INVALID_ID (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); OPERATION_UNAVAILABLE (404); INTERNAL_ERROR (500).",
      inputSchema: { ...listPageShape, operation_id: operationId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ operation_id, list_page, list_per_page }) =>
      formatResponse(
        await client.get(`/v1/number-operations/${operation_id}`),
        { listPage: list_page ?? 1, listPerPage: list_per_page }
      )
  );

  server.registerTool(
    "num_op_list_items",
    {
      title: "List a number operation's numbers",
      description:
        "List the numbers in an operation with each one's state, reason_code (assignment_unavailable, field_changed, unsupported_number_type, trunk_required, trunk_unavailable, publication_rejected, outcome_unknown, service_unavailable, trunk_class_mismatch, poi_locked) and retryable. Filter by state; page with cursor until next_cursor is null. Up to 50 per page. Errors: INVALID_ID, INVALID_PAGE, INVALID_CURSOR, INVALID_STATE (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); OPERATION_UNAVAILABLE (404); RESULTS_EXPIRED (410, per-number results expired; num_op_get still has the summary); INTERNAL_ERROR (500).",
      inputSchema: {
        operation_id: operationId,
        state: z
          .enum([
            "queued",
            "running",
            "succeeded",
            "unchanged",
            "skipped",
            "failed",
            "needs_review",
          ])
          .optional()
          .describe("Only numbers in this state"),
        cursor: z
          .string()
          .optional()
          .describe("next_cursor from the previous page; omit for the first"),
        size: z
          .number()
          .int()
          .min(1)
          .max(CURSOR_PAGE_CAP)
          .optional()
          .describe(`Numbers per page, 1-${CURSOR_PAGE_CAP} (default 20)`),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ operation_id, ...query }) =>
      formatResponse(
        await client.get(`/v1/number-operations/${operation_id}/items`, query)
      )
  );

  server.registerTool(
    "num_op_get_results_csv",
    {
      title: "Get a number operation's results CSV",
      description:
        "Get an operation's results as CSV text (columns TN, Assignment ID, Action, Result, Reason), one row per number; a list selection also gets a row for each entry that matched nothing (Result not_on_account or invalid, empty Assignment ID). Long results are cut at about 40,000 characters: use num_op_list_items to read them in pages. Errors: INVALID_ID (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); OPERATION_UNAVAILABLE (404); RESULTS_EXPIRED (410); RATE_LIMITED (429, CSV capacity busy); GATEWAY_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: { operation_id: operationId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ operation_id }) =>
      formatResponse(
        await client.get(`/v1/number-operations/${operation_id}/results.csv`)
      )
  );

  server.registerTool(
    "num_op_retry_preview",
    {
      title: "Preview a retry of failed numbers",
      description:
        "Build a new preview from an operation's numbers that failed and may be retried, with the same action. Answers 201 with the new operation in state preview: check its counts, then num_op_submit it. A list_summary list longer than 50 is cut to 50 here; num_op_get with list_page shows the rest. Errors: INVALID_ID, INVALID_PAYLOAD, ASSIGNMENT_UNAVAILABLE, INVALID_ACTOR, TRUNK_UNAVAILABLE, SELECTION_TOO_LARGE, EMPTY_SELECTION (400, nothing to retry); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); OPERATION_UNAVAILABLE (404); RESULTS_EXPIRED (410); REQUEST_TOO_LARGE (413); PREVIEW_BUSY (429); PREVIEW_TIMEOUT, PREVIEW_UNAVAILABLE, GATEWAY_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: { operation_id: operationId },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ operation_id }) =>
      formatResponse(
        await client.post(`/v1/number-operations/${operation_id}/retry-preview`)
      )
  );

  server.registerTool(
    "num_op_get_edit_state",
    {
      title: "Read one number field for editing",
      description:
        "Read one field of one number before changing it with num_op_edit: cnam (published caller name), lookup (inbound caller-name lookup), trunk or friendly_name. Returns value, editable (with reason_code when false), routing_type, trunk_name and token, the 64-hex-character version token num_op_edit needs. Errors: INVALID_ID, INVALID_PARAM (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); ASSIGNMENT_UNAVAILABLE (404); INTERNAL_ERROR (500).",
      inputSchema: {
        assignment_id: uuid("Assignment UUID of the number (the id num_list returns)"),
        field: z
          .enum(["cnam", "lookup", "trunk", "friendly_name"])
          .describe("The field to read"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ assignment_id, field }) =>
      formatResponse(
        await client.get(`/v1/number-operations/edit-state/${assignment_id}`, {
          field,
        })
      )
  );

  server.registerTool(
    "num_op_edit",
    {
      title: "Change one field of one number",
      description:
        "Change one field of one number you own, guarded by the token from num_op_get_edit_state: if the field changed since you read it, the edit is refused with FIELD_CHANGED (read it again). Answers 202 with a queued operation; follow it with num_op_get. A list_summary list longer than 50 is cut to 50 here; num_op_get with list_page shows the rest. Errors: EMPTY_SELECTION, INVALID_PAYLOAD, INVALID_TOKEN, INVALID_IDEMPOTENCY_KEY, INVALID_ACTION, INVALID_ACTOR, TRUNK_UNAVAILABLE, ASSIGNMENT_UNAVAILABLE, NO_ELIGIBLE_ITEMS (400); NO_ACTIVE_CUSTOMER, FORBIDDEN (403); OPERATION_UNAVAILABLE (404); IDEMPOTENCY_CONFLICT, FIELD_CHANGED, TRUNK_CLASS_MISMATCH (409, the trunk's number classes exclude the number; details carry tn, trunk_name and missing_class); REQUEST_TOO_LARGE (413); GATEWAY_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: {
        assignment_id: uuid("Assignment UUID of the number"),
        action: inlineAction,
        expected_token: z
          .string()
          .regex(/^[0-9a-fA-F]{64}$/, "Must be 64 hex characters")
          .describe("token from num_op_get_edit_state for the same field"),
        idempotency_key: idempotencyKey,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ idempotency_key, ...body }) => {
      const key = idempotency_key ?? randomUUID();
      const result = formatResponse(
        await client.post("/v1/number-operations/inline", body, undefined, {
          headers: { "Idempotency-Key": key },
        })
      );
      result.content.push(keyNote("num_op_edit", key));
      return result;
    }
  );
}
