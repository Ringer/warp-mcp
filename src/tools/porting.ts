import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WarpClient } from "../client.js";
import {
  formatResponse,
  formatBinary,
  formatOutcomeList,
  errorResult,
  fittingPerPage,
  fitAdvice,
  hasList,
  type ToolResult,
} from "../utils/formatting.js";
import {
  READ_ONLY_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  IDEMPOTENT_WRITE_ANNOTATIONS,
  DESTRUCTIVE_ANNOTATIONS,
} from "../annotations.js";
import { isValidUuid, isValidTn } from "../utils/validation.js";
import { localPagingShape, pageList, listPageShape } from "../utils/paging.js";

// port_respond_action needs a port's customer_actions ids: they are always
// shown whole, as single-line JSON in their own block after the rest of the
// answer, so neither the 50-item list paging nor the 40,000-character cut
// can hide them. Any other answer (an error, another shape) is formatted
// unchanged.
function withCustomerActions(
  res: unknown,
  format: (r: unknown) => ToolResult
): ToolResult {
  const env =
    typeof res === "object" && res !== null && !Array.isArray(res)
      ? (res as Record<string, unknown>)
      : null;
  const data =
    env && typeof env.data === "object" && env.data !== null && !Array.isArray(env.data)
      ? (env.data as Record<string, unknown>)
      : null;
  if (!env || !data || !Array.isArray(data.customer_actions)) return format(res);
  const actions = data.customer_actions;
  const result = format({
    ...env,
    data: {
      ...data,
      customer_actions:
        actions.length === 0
          ? []
          : `All ${actions.length} are in the next block, never cut.`,
    },
  });
  result.content.push({
    type: "text",
    text:
      actions.length === 0
        ? "customer_actions: none."
        : `customer_actions (all ${actions.length}, never cut):\n${JSON.stringify(actions)}`,
  });
  return result;
}
// ---------------------------------------------------------------------------
// port_get_request carrier_group: one carrier group alone.
//
// A cut list's items are shown whole, so a port with many large carrier
// groups has no single list_per_page that shows every number. carrier_group
// narrows the answer, in the tool, to one group (plus the request's fields
// holding no list, that group's group_state and customer_actions), whose
// numbers list_page and list_per_page then page on their own. A number picks
// the group by its 1-based position in groups; a string picks the group
// whose losing SPID (groups[].spid) it equals.
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : null;

function portGroups(res: unknown): unknown[] | null {
  const data = asObj(asObj(res)?.data);
  return data && Array.isArray(data.groups) ? data.groups : null;
}

const groupSpid = (g: unknown): string | undefined => {
  const spid = asObj(g)?.spid;
  return typeof spid === "string" && spid !== "" ? spid : undefined;
};

// The 0-based index of the chosen group, or an error message.
function pickGroup(groups: unknown[], choice: number | string): number | string {
  const listed = groups.map((g, i) => `${i + 1} (${groupSpid(g) ?? "no SPID"})`).join(", ");
  if (typeof choice === "number") {
    if (choice <= groups.length) return choice - 1;
    const past = `carrier_group ${choice} is past the last carrier group (${groups.length}).`;
    // An all-digit SPID sent as a number is read as a position.
    if (groups.some((g) => groupSpid(g) === String(choice))) {
      return `${past} A carrier group has losing SPID ${choice}: to choose it by SPID, send carrier_group as the string "${choice}". Carrier groups by position: ${listed}.`;
    }
    return past;
  }
  const matches = groups.flatMap((g, i) => (groupSpid(g) === choice ? [i] : []));
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) {
    return `No carrier group has losing SPID "${choice}". Carrier groups by position: ${listed}.`;
  }
  return `Carrier groups ${matches.map((i) => i + 1).join(", ")} share losing SPID "${choice}"; choose one by position (a number).`;
}

function groupView(res: unknown, index: number): unknown {
  const env = asObj(res) as Obj;
  const data = asObj(env.data) as Obj;
  const groups = data.groups as unknown[];
  const spid = groupSpid(groups[index]);
  const view: Obj = {};
  for (const [key, value] of Object.entries(data)) {
    if (!hasList(value)) view[key] = value;
  }
  view.carrier_group = {
    position: index + 1,
    of: groups.length,
    spid,
    message: `Only carrier group ${index + 1} of ${groups.length} is shown; call without carrier_group for every group.`,
  };
  view.groups = [groups[index]];
  if (Array.isArray(data.group_state)) {
    view.group_state =
      spid === undefined
        ? []
        : data.group_state.filter((s) => asObj(s)?.losing_spid === spid);
  }
  if ("customer_actions" in data) view.customer_actions = data.customer_actions;
  return { ...env, data: view };
}

const listPageRange = (pages: number) => (pages === 1 ? "list_page 1" : `list_page 1 to ${pages}`);

// The cut note's advice without carrier_group: of the two plans that show
// every number, the one with fewer calls (each with its own fewest): one
// list_per_page for the whole port, or, per run of groups that page alike,
// the carrier_group, list_per_page and list_page values. A tie goes to the
// whole port.
function groupsAdvice(res: unknown, count: number): string {
  const whole = fittingPerPage(res);
  const runs: Array<{ from: number; to: number; fit: ReturnType<typeof fittingPerPage> }> = [];
  for (let i = 0; i < count; i++) {
    const fit = fittingPerPage(groupView(res, i));
    const last = runs[runs.length - 1];
    if (last && last.fit?.perPage === fit?.perPage && last.fit?.pages === fit?.pages) {
      last.to = i + 1;
    } else {
      runs.push({ from: i + 1, to: i + 1, fit });
    }
  }
  const parts = runs.map(({ from, to, fit }) => {
    const which = from === to ? `carrier_group ${from}` : `carrier_group ${from} to ${to}`;
    return fit
      ? `${which} with list_per_page ${fit.perPage} and ${listPageRange(fit.pages)}`
      : `${which}: even list_per_page 1 does not fit 40,000 characters`;
  });
  const perGroupCalls = runs.every((r) => r.fit)
    ? runs.reduce((sum, r) => sum + (r.to - r.from + 1) * (r.fit?.pages ?? 0), 0)
    : Infinity;
  if (whole && whole.pages <= perGroupCalls) return fitAdvice(whole);
  return runs.every((r) => r.fit)
    ? `Every number is shown, without a cut, one carrier group at a time: ${parts.join("; ")}.`
    : `One carrier group at a time: ${parts.join("; ")}. A group where even list_per_page 1 does not fit cannot be shown without a cut.`;
}

function groupAdvice(view: unknown, position: number): string {
  const fit = fittingPerPage(view);
  return fit
    ? `With carrier_group ${position}, every number of this group is shown, without a cut, with list_per_page ${fit.perPage} and ${listPageRange(fit.pages)}.`
    : fitAdvice(null);
}


const portRequestId = z
  .string()
  .refine(isValidUuid, "Must be a UUID")
  .describe(
    "Port request UUID (from port_list_requests or port_create_request)"
  );

const tnList = z
  .array(
    z
      .string()
      .refine(isValidTn, "Must be a 10-digit NANP number")
      .describe("10-digit NANP telephone number, e.g. 3035551234")
  )
  .describe("List of 10-digit telephone numbers");

export function registerPortingTools(
  server: McpServer,
  client: WarpClient
): void {
  // ---------------------------------------------------------------------
  // Preview / list / create / get / delete
  // ---------------------------------------------------------------------

  server.registerTool(
    "port_preview",
    {
      title: "Preview a port-in",
      description:
        "Run an instant Telique-backed portability preview for a free-form list of TNs, grouped by current losing-carrier SPID. No project is created — use this BEFORE port_create_request to see which carriers hold the numbers and whether they are portable. For numbers already on-net (WARP-to-WARP), use port_preview_transfer instead. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: NO_ACTIVE_CUSTOMER, INVALID_PAYLOAD, VALIDATION_ERROR, GATEWAY_UNAVAILABLE.",
      inputSchema: {
        ...listPageShape,
        tns: tnList.describe(
          "Free-form list of 10-digit telephone numbers to check for portability, e.g. [\"3035551234\", \"7205556789\"]"
        ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ tns, list_page, list_per_page }) =>
      formatResponse(await client.post("/v1/porting/preview", { tns }), {
        listPage: list_page ?? 1, listPerPage: list_per_page,
      })
  );

  server.registerTool(
    "port_list_requests",
    {
      title: "List port-in requests",
      description:
        "List the active customer's port-in requests, most-recent first. Use to find an existing port request's UUID before calling port_get_request or any other per-request tool. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NO_ACTIVE_CUSTOMER, INTERNAL_ERROR.",
      inputSchema: { ...localPagingShape },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page }) => formatResponse(pageList(await client.get("/v1/porting/requests"), page, per_page))
  );

  server.registerTool(
    "port_create_request",
    {
      title: "Create a port-in draft",
      description:
        "Create a draft port-in request (TNIQ project + WARP mirror row). Step 1 of the port-in lifecycle: create the draft, port_add_tns (which starts validation), port_set_group_details for each losing-carrier group, an LOA per group (port_generate_loa or port_upload_loa), port_submit_request, then follow port_get_request (answer any customer_actions with port_respond_action) and port_activate. Run port_preview first to check portability. desired_due_date must clear the losing carrier's minimum notice window; too soon returns PORT_WINDOW_VIOLATION with error.details.earliest_date. Errors: NO_ACTIVE_CUSTOMER, INVALID_PAYLOAD, PORT_WINDOW_VIOLATION, TNIQ_ERROR, INTERNAL_ERROR, GATEWAY_UNAVAILABLE.",
      inputSchema: {
        name: z
          .string()
          .optional()
          .describe("Human-friendly name for the port request"),
        desired_due_date: z
          .string()
          .describe(
            "Desired port due date (FOC date), ISO 8601 date, e.g. 2026-08-01. Required"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ name, desired_due_date }) =>
      formatResponse(
        await client.post("/v1/porting/requests", { name, desired_due_date })
      )
  );

  server.registerTool(
    "port_get_request",
    {
      title: "Get a port-in request",
      description:
        "Get one port-in request: the WARP mirror row, the live TNIQ project, the off-net carrier groups with their state, customer_actions (things you must answer with port_respond_action, each with its allowed_response) and resume (the earliest incomplete step). Also reconciles any ACTIVATED TNs into inventory (idempotent). Use this as the primary status view for a port; for the lighter progress snapshot use port_get_progress. customer_actions are shown whole in their own block after the JSON, never cut. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. carrier_group shows one carrier group alone, its numbers paged by list_page and list_per_page. If the output is cut at 40,000 characters, the cut note names the list_per_page and list_page values (per carrier_group when no single list_per_page fits, or when that takes fewer calls) that show every number, unless one number's record alone does not fit. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, CONFLICT.",
      inputSchema: {
        ...listPageShape,
        id: portRequestId,
        carrier_group: z
          .union([z.number().int().min(1), z.string().min(1)])
          .optional()
          .describe(
            "Show one carrier group alone, its numbers paged by list_page and list_per_page: a number is its 1-based position in groups, a string its losing SPID (groups[].spid). Applied by the tool, never sent to the API."
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, carrier_group, list_page, list_per_page }) => {
      const res = await client.get(`/v1/porting/requests/${id}`);
      const groups = portGroups(res);
      const paging = { listPage: list_page ?? 1, listPerPage: list_per_page };
      if (carrier_group === undefined || asObj(res)?._error === true) {
        return withCustomerActions(res, (r) =>
          formatResponse(r, {
            ...paging,
            cutAdvice:
              groups && groups.length > 0 ? () => groupsAdvice(r, groups.length) : undefined,
          })
        );
      }
      if (!groups || groups.length === 0) {
        return errorResult("This port request has no carrier groups; call without carrier_group.");
      }
      const index = pickGroup(groups, carrier_group);
      if (typeof index === "string") return errorResult(index);
      return withCustomerActions(res, (r) => {
        const view = groupView(r, index);
        return formatResponse(view, {
          ...paging,
          cutAdvice: () => groupAdvice(view, index + 1),
        });
      });
    }
  );

  server.registerTool(
    "port_delete_draft",
    {
      title: "Delete a port-in draft",
      description:
        "Delete a pre-submission draft port request (TNIQ project + WARP mirror row). Only allowed in states with zero submitted TNs — after submission use port_cancel_request instead. Requires step-up MFA. Errors: NOT_FOUND, CONFLICT (already submitted), TNIQ_ERROR, INTERNAL_ERROR.",
      inputSchema: { id: portRequestId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(await client.delete(`/v1/porting/requests/${id}`))
  );

  // ---------------------------------------------------------------------
  // TNs, validation, submission, activation lifecycle
  // ---------------------------------------------------------------------

  server.registerTool(
    "port_add_tns",
    {
      title: "Add TNs to a port-in request",
      description:
        "Normalise a free-form TN list and upload it to the draft port request's TNIQ project. Step 2 of the port-in lifecycle, after port_create_request and before port_set_group_details / port_validate_request. Errors: INVALID_PAYLOAD, VALIDATION_ERROR, NOT_FOUND, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        tns: tnList.describe(
          "Free-form list of 10-digit telephone numbers to add to the port request"
        ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, tns }) =>
      formatResponse(
        await client.post(`/v1/porting/requests/${id}/tns`, { tns })
      )
  );

  server.registerTool(
    "port_validate_request",
    {
      title: "Validate a port-in request",
      description:
        "DEPRECATED compatibility call: adding TNs (port_add_tns) already starts validation, so this only acknowledges the request (202) and launches no new validation pass. To revalidate, use port_revalidate_tns; inspect failures with port_get_error_groups. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, CONFLICT, GATEWAY_UNAVAILABLE, INTERNAL_ERROR.",
      inputSchema: { id: portRequestId },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(await client.post(`/v1/porting/requests/${id}/validate`))
  );

  server.registerTool(
    "port_revalidate_tns",
    {
      title: "Revalidate selected port-in TNs",
      description:
        "Send a REVALIDATE bulk action for selected (or all) TNs in the port request. Use after fixing individual TN errors when you don't need the full re-validation of port_validate_request. Errors: NOT_FOUND, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        tns: tnList
          .optional()
          .describe(
            "Optional subset of 10-digit TNs to revalidate; omit to revalidate all TNs in the request"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, tns }) =>
      formatResponse(
        await client.post(`/v1/porting/requests/${id}/revalidate`, { tns })
      )
  );

  server.registerTool(
    "port_submit_request",
    {
      title: "Submit a port-in request",
      description:
        "Submit the port to NPAC. Gated on (1) every off-net SPID group having a current LOA (generate one with port_generate_loa or upload with port_upload_document) and (2) the project being submittable (validate first with port_validate_request). Requires step-up MFA. On the LOA gate a 409 CONFLICT is returned whose error.details has reason=\"loa_required\" and groups=[{spid, tn_count, reason: \"missing\"|\"stale\"}]; other 409s carry error.details.reason from the submit blocker. After submitting, track with port_get_progress and port_get_statistics. customer_actions are shown whole in their own block after the JSON, never cut. Errors: NOT_FOUND, CONFLICT, TNIQ_ERROR.",
      inputSchema: { id: portRequestId },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id }) =>
      withCustomerActions(
        await client.post(`/v1/porting/requests/${id}/submit`),
        (r) => formatResponse(r)
      )
  );

  server.registerTool(
    "port_respond_action",
    {
      title: "Answer a port customer action",
      description:
        "Complete one of a port's current customer_actions (port_get_request), using exactly its allowed_response as response_type: UPLOAD_REPLACEMENT_DOCUMENT with document_id (a document you uploaded, e.g. with port_upload_loa); UPDATE_FIELDS with fields (keys accountNumber, pin, endUserName, businessName, serviceAddress); CHANGE_DUE_DATE with desired_due_date (YYYY-MM-DD); ACKNOWLEDGE with acknowledged true. Returns the managed port state with its remaining customer_actions. A portal session needs step-up MFA. customer_actions are shown whole in their own block after the JSON, never cut. Errors: INVALID_ID, INVALID_PAYLOAD (400); CONFLICT (409, the response does not fit the action or the action is no longer current; details.reason when known); TNIQ_ERROR (502); GATEWAY_UNAVAILABLE (503).",
      inputSchema: {
        id: portRequestId,
        action_id: z
          .string()
          .refine(isValidUuid, "Must be a UUID")
          .describe("Customer action UUID (from port_get_request's customer_actions)"),
        response_type: z
          .enum([
            "UPLOAD_REPLACEMENT_DOCUMENT",
            "UPDATE_FIELDS",
            "CHANGE_DUE_DATE",
            "ACKNOWLEDGE",
          ])
          .describe("The action's allowed_response"),
        document_id: z
          .string()
          .refine(isValidUuid, "Must be a UUID")
          .optional()
          .describe("For UPLOAD_REPLACEMENT_DOCUMENT: the uploaded document's id"),
        fields: z
          .partialRecord(
            z.enum(["accountNumber", "pin", "endUserName", "businessName", "serviceAddress"]),
            z.string()
          )
          .optional()
          .describe("For UPDATE_FIELDS: the corrected values"),
        desired_due_date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD")
          .optional()
          .describe("For CHANGE_DUE_DATE: the new due date, YYYY-MM-DD"),
        acknowledged: z
          .literal(true)
          .optional()
          .describe("For ACKNOWLEDGE: true"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, action_id, ...body }) =>
      withCustomerActions(
        await client.post(
          `/v1/porting/requests/${id}/actions/${action_id}/respond`,
          body
        ),
        (r) => formatResponse(r)
      )
  );

  server.registerTool(
    "port_resubmit_request",
    {
      title: "Resubmit a port-in request",
      description:
        "Resubmit a port that is in an error, rejection or exception state (for example after fixing issues with port_auto_fix or port_set_group_details), for all its TNs or a subset. Only valid from those states; a CONFLICT is returned otherwise. Errors: NOT_FOUND, CONFLICT, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        tns: tnList
          .optional()
          .describe("Optional subset of 10-digit TNs; omit for every eligible TN"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, tns }) =>
      formatResponse(
        await client.post(
          `/v1/porting/requests/${id}/resubmit`,
          tns === undefined ? undefined : { tns }
        )
      )
  );

  server.registerTool(
    "port_activate",
    {
      title: "Activate ported numbers",
      description:
        "Activate numbers that have reached FOC (the final step of the port-in lifecycle), all of them or a subset. Gated on the project being activatable; check port_get_progress first. A portal session needs step-up MFA. To have this happen automatically instead, use port_set_auto_activation. Errors: INVALID_PAYLOAD, NOT_FOUND, CONFLICT (not activatable), TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        tns: tnList
          .optional()
          .describe("Optional subset of 10-digit TNs; omit for every eligible TN"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, tns }) =>
      formatResponse(
        await client.post(
          `/v1/porting/requests/${id}/activate`,
          tns === undefined ? undefined : { tns }
        )
      )
  );

  server.registerTool(
    "port_set_auto_activation",
    {
      title: "Set auto-activation policy",
      description:
        "Update the port project's auto-activation mode so numbers activate without a manual port_activate call. Modes: DISABLED (manual only), ASAP (activate as soon as FOC is reached), SCHEDULED (activate at scheduled_at, which is required for that mode). Errors: INVALID_PAYLOAD, NOT_FOUND, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        mode: z
          .enum(["DISABLED", "ASAP", "SCHEDULED"])
          .describe(
            "Auto-activation mode: DISABLED | ASAP | SCHEDULED (SCHEDULED requires scheduled_at)"
          ),
        scheduled_at: z
          .string()
          .optional()
          .describe(
            "ISO 8601 timestamp for SCHEDULED mode, e.g. 2026-08-01T14:00:00Z; required when mode=SCHEDULED"
          ),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ id, mode, scheduled_at }) =>
      formatResponse(
        await client.put(`/v1/porting/requests/${id}/auto-activation`, {
          mode,
          scheduled_at,
        })
      )
  );

  server.registerTool(
    "port_cancel_request",
    {
      title: "Cancel a port-in request",
      description:
        "Cancel a submitted port: omit tns (or pass []) to cancel the whole project, or pass a subset to cancel only those eligible TNs. Gated on the project being cancellable; a CONFLICT is returned otherwise. For unsubmitted drafts use port_delete_draft instead. A portal session needs step-up MFA. Errors: INVALID_PAYLOAD, NOT_FOUND, CONFLICT, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        tns: tnList
          .optional()
          .describe("Optional subset of 10-digit TNs; omit for every eligible TN"),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id, tns }) =>
      formatResponse(
        await client.post(
          `/v1/porting/requests/${id}/cancel`,
          tns === undefined ? undefined : { tns }
        )
      )
  );

  server.registerTool(
    "port_supplement_due_date",
    {
      title: "Supplement the due date",
      description:
        "Change the desired due date of a submitted port (SUP_DDD), optionally for a subset of TNs. Only valid before activation; a CONFLICT is returned otherwise. The new date must clear the losing carrier's minimum notice window; too soon returns PORT_WINDOW_VIOLATION with error.details.earliest_date. Errors: INVALID_PAYLOAD, PORT_WINDOW_VIOLATION, NOT_FOUND, CONFLICT, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        new_ddd: z
          .string()
          .describe(
            "New desired due date (FOC date), ISO 8601 date, e.g. 2026-08-15"
          ),
        tns: tnList
          .optional()
          .describe(
            "Optional subset of 10-digit TNs to supplement; omit to apply to all TNs"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, new_ddd, tns }) =>
      formatResponse(
        await client.post(`/v1/porting/requests/${id}/supplement`, {
          new_ddd,
          tns,
        })
      )
  );

  // ---------------------------------------------------------------------
  // Errors, auto-fix, carrier-group details
  // ---------------------------------------------------------------------

  server.registerTool(
    "port_get_error_groups",
    {
      title: "Get port-in error groups",
      description:
        "Get the TNIQ validation/port error groups for the project. Use after port_validate_request or a rejected submission to see what's blocking the port, then resolve with port_auto_fix (pass an error_group_id) or port_set_group_details. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: NOT_FOUND, TNIQ_ERROR.",
      inputSchema: { ...listPageShape, ...localPagingShape, id: portRequestId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, page, per_page, list_page, list_per_page }) =>
      formatResponse(
        pageList(await client.get(`/v1/porting/requests/${id}/error-groups`), page, per_page),
        { listPage: list_page ?? 1, listPerPage: list_per_page }
      )
  );

  server.registerTool(
    "port_auto_fix",
    {
      title: "Auto-fix port-in errors",
      description:
        "Apply TNIQ auto-fixes to the project, optionally scoped to one error group (from port_get_error_groups) or a TN subset. After fixing, run port_revalidate_tns or port_resubmit_request as appropriate. Errors: NOT_FOUND, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        error_group_id: z
          .string()
          .optional()
          .describe(
            "Error group ID (from port_get_error_groups) to scope the fix to"
          ),
        tns: tnList
          .optional()
          .describe(
            "Optional subset of 10-digit TNs to fix; omit to fix all affected TNs"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, error_group_id, tns }) =>
      formatResponse(
        await client.post(`/v1/porting/requests/${id}/auto-fix`, {
          error_group_id,
          tns,
        })
      )
  );

  server.registerTool(
    "port_set_group_details",
    {
      title: "Apply carrier-group details",
      description:
        "Apply complete losing-carrier details to EVERY TN in one SPID group. Required: end_user_name, business_name, btn, and service_address in \"numeric street, city, ST ZIP\" form; account_number too unless credentials already cover the unchanged TN set. losing_carrier_name is optional here but required to generate the LOA. Group membership is recomputed from live TNIQ details, not client-supplied. Get SPID groups from port_get_request. Errors: INVALID_PAYLOAD, INVALID_PARAM, NOT_FOUND, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        spid: z
          .string()
          .describe("Losing-carrier SPID (from port_get_request's SPID groups)"),
        account_number: z
          .string()
          .optional()
          .describe("Account number with the losing carrier"),
        btn: z
          .string()
          .describe("Billing telephone number (10-digit) on the losing account"),
        business_name: z
          .string()
          .describe("Business name on the losing account"),
        end_user_name: z
          .string()
          .describe("End-user name on the losing account"),
        pin: z
          .string()
          .optional()
          .describe("Account PIN/passcode with the losing carrier"),
        losing_carrier_name: z
          .string()
          .optional()
          .describe("Losing carrier's name; required before port_generate_loa"),
        service_address: z
          .string()
          .describe(
            'Service address on file with the losing carrier, "numeric street, city, ST ZIP", e.g. "123 Main St, Denver, CO 80202"'
          ),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ id, spid, ...body }) =>
      formatResponse(
        await client.put(
          `/v1/porting/requests/${id}/groups/${spid}/details`,
          body
        )
      )
  );

  server.registerTool(
    "port_generate_loa",
    {
      title: "Generate a Letter of Authorization",
      description:
        "Render a WARP-branded LOA PDF for one off-net SPID group and upload it to the project, superseding prior LOAs for that group. Only valid BEFORE the port is submitted; every off-net group needs a current LOA before port_submit_request will succeed. Requires attestation=true plus all authorizing-party, losing-carrier, and signer fields. Requires step-up MFA. Alternatively upload an existing signed LOA with port_upload_document. Errors: INVALID_PAYLOAD (error.details.fields lists missing fields), INVALID_PARAM, CONFLICT (already submitted), TNIQ_ERROR, INTERNAL_ERROR, GATEWAY_UNAVAILABLE.",
      inputSchema: {
        id: portRequestId,
        spid: z
          .string()
          .describe("Losing-carrier SPID (from port_get_request's SPID groups)"),
        attestation: z
          .boolean()
          .describe(
            "Must be true — attests the signer is authorized to port the numbers"
          ),
        authorizing_party: z
          .object({
            address: z
              .string()
              .optional()
              .describe("Authorizing party's address"),
            company: z
              .string()
              .optional()
              .describe("Authorizing party's company name"),
            contact: z
              .string()
              .optional()
              .describe("Authorizing party's contact (name/phone/email)"),
          })
          .optional()
          .describe("Authorizing party details for the LOA"),
        losing_carrier: z
          .object({
            account_number: z
              .string()
              .optional()
              .describe("Account number with the losing carrier"),
            btn: z
              .string()
              .optional()
              .describe("Billing telephone number on the losing account"),
            name: z
              .string()
              .optional()
              .describe("Losing carrier's name"),
          })
          .optional()
          .describe("Losing-carrier account details for the LOA"),
        signer: z
          .object({
            name: z.string().optional().describe("Signer's full name"),
            title: z.string().optional().describe("Signer's job title"),
          })
          .optional()
          .describe("Signer details for the LOA"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, spid, attestation, authorizing_party, losing_carrier, signer }) =>
      formatResponse(
        await client.post(`/v1/porting/requests/${id}/groups/${spid}/loa`, {
          attestation,
          authorizing_party,
          losing_carrier,
          signer,
        })
      )
  );

  // ---------------------------------------------------------------------
  // Documents
  // ---------------------------------------------------------------------

  server.registerTool(
    "port_list_documents",
    {
      title: "List port documents",
      description:
        "List the port project's documents (LOAs, bills, CSRs, others), optionally filtered by doc_type or TN. signer_ip is present only for operator callers. Use to verify LOA coverage before port_submit_request. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NOT_FOUND, TNIQ_ERROR.",
      inputSchema: {
        ...localPagingShape,
        id: portRequestId,
        doc_type: z
          .string()
          .optional()
          .describe("Filter by document type, e.g. LOA, BILL, CSR or OTHER"),
        tn: z
          .string()
          .optional()
          .describe("Filter by 10-digit telephone number"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, doc_type, tn, page, per_page }) =>
      formatResponse(
        pageList(await client.get(`/v1/porting/requests/${id}/documents`, {
          doc_type,
          tn,
        }), page, per_page)
      )
  );

  server.registerTool(
    "port_upload_document",
    {
      title: "Upload a port document",
      description:
        "Upload a supporting document (bill copy, CSR or other; max 25MB) to the port's TNIQ project from a local file. A signed LOA goes through port_upload_loa instead, so its carrier-group coverage and replacement history are kept; to have WARP generate the LOA, use port_generate_loa. Errors: INVALID_PAYLOAD, NOT_FOUND, TNIQ_VALIDATION, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        doc_type: z
          .enum(["BILL", "CSR", "OTHER"])
          .describe("Document type: BILL | CSR | OTHER"),
        file_path: z
          .string()
          .describe("Absolute path to the local file to upload (max 25MB)"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, doc_type, file_path }) =>
      formatResponse(
        await client.postForm(
          `/v1/porting/requests/${id}/documents`,
          { doc_type },
          { field: "file", filePath: file_path }
        )
      )
  );

  server.registerTool(
    "port_upload_loa",
    {
      title: "Upload a signed carrier-group LOA",
      description:
        "Upload a customer-signed Letter of Authorization for one losing-carrier (SPID) group from a local file (max 25MB). It becomes the group's current LOA; an earlier one is kept as a replaced revision. A portal session needs step-up MFA. Get SPID groups from port_get_request; to have WARP render the LOA instead, use port_generate_loa. Errors: INVALID_PAYLOAD (400, missing signer_name, signed_at not RFC3339, no file; 413 over 25MB), INVALID_PARAM (400, no TNs belong to this group), CONFLICT (409, an LOA cannot be replaced now), TNIQ_ERROR (502), INTERNAL_ERROR.",
      inputSchema: {
        id: portRequestId,
        spid: z
          .string()
          .describe("Losing-carrier SPID (from port_get_request's carrier groups)"),
        file_path: z
          .string()
          .describe("Absolute path to the signed LOA file (max 25MB)"),
        signer_name: z.string().min(1).describe("Name of the authorized signer"),
        signed_at: z
          .string()
          .refine((v) => !Number.isNaN(Date.parse(v)) && /T/.test(v), "Must be an RFC3339 timestamp")
          .describe("When the LOA was signed, RFC3339, e.g. 2026-12-08T15:04:05Z"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, spid, file_path, signer_name, signed_at }) =>
      formatResponse(
        await client.postForm(
          `/v1/porting/requests/${id}/groups/${spid}/loa/upload`,
          { signer_name, signed_at },
          { field: "file", filePath: file_path }
        )
      )
  );

  server.registerTool(
    "port_download_document",
    {
      title: "Download a port document",
      description:
        "Download one port document. The file comes back as an embedded resource with its own Content-Type (a PDF, an image), up to 10 MB; larger files are downloaded in the WARP portal. Get document IDs from port_list_documents. Errors (JSON): NOT_FOUND, TNIQ_VALIDATION, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        doc_id: z.string().describe("Document ID (from port_list_documents)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, doc_id }) =>
      formatBinary(
        await client.getBinary(
          `/v1/porting/requests/${id}/documents/${doc_id}`
        ),
        `warp://porting/${id}/documents/${doc_id}`
      )
  );

  server.registerTool(
    "port_delete_document",
    {
      title: "Delete a port document",
      description:
        "Delete a document from the port project. Get document IDs from port_list_documents. Deleting a group's only current LOA will re-block port_submit_request for that group. Errors: NOT_FOUND, TNIQ_VALIDATION, TNIQ_ERROR.",
      inputSchema: {
        id: portRequestId,
        doc_id: z.string().describe("Document ID (from port_list_documents)"),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id, doc_id }) =>
      formatResponse(
        await client.delete(`/v1/porting/requests/${id}/documents/${doc_id}`)
      )
  );

  // ---------------------------------------------------------------------
  // Tracking: progress, statistics, history, notes
  // ---------------------------------------------------------------------

  server.registerTool(
    "port_get_progress",
    {
      title: "Get port-in progress",
      description:
        "Get the live TNIQ progress snapshot for the port project. Use to track a submitted port (per-TN states, FOC readiness) and to check whether it is activatable before port_activate. For aggregate counts use port_get_statistics. Errors: NOT_FOUND, TNIQ_ERROR.",
      inputSchema: { id: portRequestId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(await client.get(`/v1/porting/requests/${id}/progress`))
  );

  server.registerTool(
    "port_get_statistics",
    {
      title: "Get port-in statistics",
      description:
        "Get the live TNIQ statistics for the port project (also opportunistically refreshes the WARP snapshot). Use for aggregate TN state counts; for per-TN detail use port_get_progress. Errors: NOT_FOUND, TNIQ_ERROR.",
      inputSchema: { id: portRequestId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(
        await client.get(`/v1/porting/requests/${id}/statistics`)
      )
  );

  server.registerTool(
    "port_get_history",
    {
      title: "Get port-in audit history",
      description:
        "Get the audit timeline for the port request (tenant-scoped, newest-first). Use to see who did what and when — submissions, cancels, document uploads, state changes. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { ...localPagingShape, id: portRequestId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, page, per_page }) =>
      formatResponse(pageList(await client.get(`/v1/porting/requests/${id}/history`), page, per_page))
  );

  server.registerTool(
    "port_list_notes",
    {
      title: "List port-in notes",
      description:
        "List the port request's notes. Operators also see internal notes; customers see only customer-visibility notes. Add notes with port_add_note. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { ...localPagingShape, id: portRequestId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id, page, per_page }) =>
      formatResponse(pageList(await client.get(`/v1/porting/requests/${id}/notes`), page, per_page))
  );

  server.registerTool(
    "port_add_note",
    {
      title: "Add a port-in note",
      description:
        "Add a note to the port request. visibility=\"internal\" is operator-only (customers get FORBIDDEN); customers may only post \"customer\" notes. Read notes with port_list_notes. Errors: INVALID_PAYLOAD, FORBIDDEN, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: {
        id: portRequestId,
        body: z.string().describe("Note text"),
        visibility: z
          .enum(["customer"])
          .optional()
          .describe(
            "Note visibility: \"customer\" (the default). \"internal\" notes are operator-only and refused with FORBIDDEN"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ id, body, visibility }) =>
      formatResponse(
        await client.post(`/v1/porting/requests/${id}/notes`, {
          body,
          visibility,
        })
      )
  );

  // ---------------------------------------------------------------------
  // On-net transfers
  // ---------------------------------------------------------------------

  server.registerTool(
    "port_preview_transfer",
    {
      title: "Preview an on-net transfer",
      description:
        "For a free-form TN list, report which numbers are on-net (an active WARP assignment) and eligible for on-net transfer between WARP tenants (no NPAC port needed). The owning customer's BAN is masked. Per-TN ineligibility reasons: not_in_warp_inventory, already_yours, poi_locked, lookup_failed. Use before port_execute_transfer; for off-net numbers use port_preview instead. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: NO_ACTIVE_CUSTOMER, INVALID_PAYLOAD, VALIDATION_ERROR.",
      inputSchema: {
        ...listPageShape,
        tns: tnList.describe(
          "Free-form list of 10-digit telephone numbers to check for on-net transfer eligibility"
        ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ tns, list_page, list_per_page }) =>
      formatResponse(
        await client.post("/v1/porting/transfer/preview", { tns }),
        { listPage: list_page ?? 1, listPerPage: list_per_page }
      )
  );

  server.registerTool(
    "port_execute_transfer",
    {
      title: "Execute an on-net transfer",
      description:
        "Transfer on-net numbers between WARP tenants without an NPAC port. Each item authorizes with the current owner's port-out PIN; items succeed or fail INDEPENDENTLY within an HTTP 200 response — check per-TN results (data: tn, transferred, reason). Every result is shown, never cut at 50; a summary block after the JSON lists the counts and every number not transferred by reason. Per-TN failure reasons: not_in_warp_inventory, already_yours, poi_locked, invalid_pin, pin_locked, lookup_failed, transfer_failed, invalid_tn. Preview eligibility first with port_preview_transfer. Requires step-up MFA. Errors: NO_ACTIVE_CUSTOMER, INVALID_PAYLOAD.",
      inputSchema: {
        items: z
          .array(
            z.object({
              tn: z
                .string()
                .refine(isValidTn, "Must be a 10-digit NANP number")
                .describe("10-digit telephone number to transfer"),
              pin: z
                .string()
                .describe("Current owner's port-out PIN authorizing this TN"),
            })
          )
          .describe(
            "Numbers to transfer, each with the owning tenant's port-out PIN"
          ),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ items }) =>
      formatOutcomeList(
        await client.post("/v1/porting/transfer", { items }),
        "transfer"
      )
  );

  // ---------------------------------------------------------------------
  // TinComply entity verification (used during the port-in flow)
  // ---------------------------------------------------------------------

  server.registerTool(
    "port_lookup_company_details",
    {
      title: "Lookup company details by name and address",
      description:
        "Retrieve detailed company information from TinComply by company name and optional address. Used during the port-in flow for entity verification (e.g. before drafting an LOA). See also port_lookup_ein (by EIN) and port_verify_tin_name (TIN/name match). Errors: INVALID_REQUEST, COMPANY_NAME_REQUIRED, TINCOMPLY_ERROR, LOOKUP_FAILED.",
      inputSchema: {
        company_name: z.string().describe("Legal company name to look up"),
        street: z.string().optional().describe("Street address"),
        city: z.string().optional().describe("City"),
        state: z
          .string()
          .optional()
          .describe("State, 2-letter code, e.g. CO"),
        zip_code: z.string().optional().describe("ZIP code, e.g. 80202"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ company_name, street, city, state, zip_code }) =>
      formatResponse(
        await client.post("/v1/tincomply/lookup-company-details", {
          company_name,
          street,
          city,
          state,
          zip_code,
        })
      )
  );

  server.registerTool(
    "port_lookup_ein",
    {
      title: "Lookup company by EIN",
      description:
        "Retrieve company information from TinComply by EIN/Tax ID. Used during the port-in flow for entity verification. Validate the format first with port_validate_ein_format if unsure. Errors: EIN_REQUIRED, INVALID_EIN, TINCOMPLY_ERROR, LOOKUP_FAILED.",
      inputSchema: {
        ein: z
          .string()
          .describe(
            "EIN/Tax ID, 9 digits with or without hyphen, e.g. 12-3456789 or 123456789"
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ ein }) =>
      formatResponse(await client.get("/v1/tincomply/lookup-ein", { ein }))
  );

  server.registerTool(
    "port_validate_ein_format",
    {
      title: "Validate EIN format",
      description:
        "Check whether an EIN is well-formed (9 digits) WITHOUT calling the external TinComply API. Use as a cheap pre-check before port_lookup_ein or port_verify_tin_name. Errors: EIN_REQUIRED.",
      inputSchema: {
        ein: z.string().describe("EIN to validate, e.g. 12-3456789"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ ein }) =>
      formatResponse(
        await client.get("/v1/tincomply/validate-ein-format", { ein })
      )
  );

  server.registerTool(
    "port_verify_tin_name",
    {
      title: "Verify TIN and company name match",
      description:
        "Verify that a TIN matches the provided company name via IRS TIN-Name matching. Used during the port-in flow to confirm the authorizing entity before submission. See also port_lookup_ein and port_lookup_company_details. Errors: INVALID_REQUEST, INVALID_TIN, COMPANY_NAME_REQUIRED, TINCOMPLY_ERROR, VERIFICATION_FAILED.",
      inputSchema: {
        tin: z
          .string()
          .describe("TIN/EIN to verify, 9 digits, e.g. 123456789"),
        company_name: z
          .string()
          .describe("Legal company name to match against the TIN"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ tin, company_name }) =>
      formatResponse(
        await client.post("/v1/tincomply/verify-tin-name", {
          tin,
          company_name,
        })
      )
  );
}
