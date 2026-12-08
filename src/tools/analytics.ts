import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WarpClient } from "../client.js";
import { formatResponse, errorResult } from "../utils/formatting.js";
import { READ_ONLY_ANNOTATIONS } from "../annotations.js";
import { isValidDate, isValidUuid } from "../utils/validation.js";
import { localPagingShape, pageList } from "../utils/paging.js";

// formatResponse truncates any array over 50 items, while next_cursor advances
// past the WHOLE page the server built. A larger limit would therefore show the
// model 50 rows and then hand it a cursor that has silently consumed the rest,
// so this client caps its own page size at what it can actually display. The
// WARP API itself accepts up to 1000 for direct callers.
const TOOL_PAGE_CAP = 50;

// cdr_export_csv submits an async job and waits on it inside the tool call, so
// the model gets a download URL from a single invocation whenever the export
// finishes quickly. Past the budget the job keeps running server-side and the
// caller resumes with job_id.
//
// The budget must stay clear of the MCP client's own call timeout
// (DEFAULT_REQUEST_TIMEOUT_MSEC = 60s in the SDK): a 60s budget races it, and a
// client-side abort would swallow the job_id the caller needs to resume.
const EXPORT_POLL_INTERVAL_MS = 2_000;
const EXPORT_POLL_BUDGET_MS = 45_000;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// Transport/HTTP failures come back from WarpClient as a tagged object rather
// than a throw (see client.ts request()).
function isTransportError(value: unknown): boolean {
  return typeof value === "object" && value !== null && "_error" in value;
}

// Customer endpoints wrap payloads as { success, data }. Export job responses
// are read field-by-field here, so unwrap defensively rather than casting.
function envelopeData(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  const data = (value as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  return data as Record<string, unknown>;
}

function stringField(
  data: Record<string, unknown> | null,
  key: string
): string | undefined {
  const value = data?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

const startDate = z
  .string()
  .refine(isValidDate, "Must be YYYY-MM-DD")
  .optional()
  .describe("Start date (YYYY-MM-DD)");
const endDate = z
  .string()
  .refine(isValidDate, "Must be YYYY-MM-DD")
  .optional()
  .describe("End date (YYYY-MM-DD, inclusive)");
const tzOffset = z
  .number()
  .int()
  .optional()
  .describe(
    "Operator timezone offset in minutes, as returned by JS getTimezoneOffset() (e.g. 420 for US Mountain in summer)"
  );
const direction = z
  .enum(["inbound", "outbound"])
  .optional()
  .describe("Filter by call direction");
const disposition = z
  .string()
  .optional()
  .describe("Filter by call disposition (e.g. ANSWERED, NO ANSWER, BUSY, FAILED)");
const ani = z
  .string()
  .optional()
  .describe("Filter by ANI (calling number); matches a substring");
const dni = z
  .string()
  .optional()
  .describe("Filter by DNI (called number); matches a substring");

export function registerAnalyticsTools(
  server: McpServer,
  client: WarpClient
): void {
  server.registerTool(
    "cdr_get_details",
    {
      title: "List call detail records",
      description:
        "List call detail records (CDRs) for a date range with optional filters, newest first. Use to investigate specific calls, verify traffic, or debug call failures. Pagination is cursor-based: pass the previous response's next_cursor back as cursor, and stop when has_more is false. There is no page number and no total count (use cdr_get_statistics for totals, cdr_get_trends for chart data). Up to 50 records per page; the WARP API itself accepts up to 1000 for direct callers. ani and dni match substrings. A call appears within seconds of ending, but billed_seconds and total_charge read 0 until it is rated, normally within minutes. trunk_id / trunk_name are your own trunk; wholesale vendor and margin fields are never included. Errors: INVALID_DATE, INVALID_CURSOR (a bad cursor is a hard error, never a silent restart), CDR_QUERY_TOO_BROAD (422: the search would read too much data; narrow the date range), CDR_QUERY_FAILED.",
      inputSchema: {
        start_date: startDate,
        end_date: endDate,
        tz_offset_minutes: tzOffset,
        cursor: z
          .string()
          .optional()
          .describe(
            "Opaque cursor from a previous call's next_cursor. Omit for the first page."
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(TOOL_PAGE_CAP)
          .optional()
          .describe(
            `Rows per page (1-${TOOL_PAGE_CAP}, default ${TOOL_PAGE_CAP})`
          ),
        direction,
        disposition,
        ani,
        dni,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) =>
      formatResponse(
        await client.get("/v1/cdr/details", {
          start_date: args.start_date,
          end_date: args.end_date,
          tz_offset_minutes: args.tz_offset_minutes,
          cursor: args.cursor,
          // Backstop behind the schema's max: even if a caller reaches this
          // handler with a larger limit, the request must never ask the server
          // for more rows than the response can display, or the cursor would
          // skip the difference.
          limit:
            args.limit === undefined
              ? undefined
              : Math.min(args.limit, TOOL_PAGE_CAP),
          direction: args.direction,
          disposition: args.disposition,
          ani: args.ani,
          dni: args.dni,
        })
      )
  );

  server.registerTool(
    "cdr_export_csv",
    {
      title: "Export CDRs as CSV",
      description:
        "Start an asynchronous CSV export of call detail records for a date range and wait for the download link. The export runs server-side and the tool returns a signed download URL valid 24h; it never returns CSV text, so hand the URL to the user. An export spans at most 93 days, and at most 3 exports per account may be pending or running at once. A file ending with a TRUNCATED marker line was capped: narrow the date range or filters. Use only when the user wants a file; for browsing or analysis use cdr_get_details / cdr_get_statistics. This tool polls for up to 45s; if the job is still running it returns its job_id: call the tool again with that job_id (filters are ignored then) to keep waiting on the same export, and again on a done job for a fresh 24h link. Errors: INVALID_DATE, VALIDATION_ERROR, NO_ACTIVE_CUSTOMER, RATE_LIMITED (3 exports already running), INVALID_ID, NOT_FOUND (unknown or another account's job_id), CDR_EXPORT_FAILED, EXPORT_TIMEOUT, CDR_EXPORT_UNAVAILABLE.",
      inputSchema: {
        start_date: startDate,
        end_date: endDate,
        tz_offset_minutes: tzOffset,
        direction,
        disposition,
        ani,
        dni,
        job_id: z
          .string()
          .refine(isValidUuid, "Must be a UUID")
          .optional()
          .describe(
            "Resume polling an export job returned by an earlier call instead of starting a new one. When set, the filter parameters are ignored."
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      let jobId = args.job_id;

      if (!jobId) {
        const submitted = await client.get("/v1/cdr/export", {
          start_date: args.start_date,
          end_date: args.end_date,
          tz_offset_minutes: args.tz_offset_minutes,
          direction: args.direction,
          disposition: args.disposition,
          ani: args.ani,
          dni: args.dni,
        });
        if (isTransportError(submitted)) return formatResponse(submitted);

        jobId = stringField(envelopeData(submitted), "job_id");
        if (!jobId) {
          return errorResult(
            "Export was accepted but the response carried no job_id: " +
              JSON.stringify(submitted)
          );
        }
      }

      const deadline = Date.now() + EXPORT_POLL_BUDGET_MS;
      let status: string | undefined;

      for (;;) {
        const polled = await client.get(
          `/v1/cdr/export/jobs/${encodeURIComponent(jobId)}`
        );
        if (isTransportError(polled)) return formatResponse(polled);

        const job = envelopeData(polled);
        status = stringField(job, "status");

        if (status === "done") {
          const url = stringField(job, "url");
          if (!url) {
            return errorResult(
              "Export finished but no download URL was returned: " +
                JSON.stringify(polled)
            );
          }
          return formatResponse({
            status: "done",
            job_id: jobId,
            url,
            expires_at: stringField(job, "expires_at"),
            note: "Signed download URL, valid 24h from when it was issued. Give it to the user; re-run this tool with the same job_id to mint a fresh link after it expires.",
          });
        }

        if (status === "error") {
          return errorResult(
            `CDR export job ${jobId} failed: ${
              stringField(job, "error_code") ?? "CDR_EXPORT_FAILED"
            }`
          );
        }

        if (Date.now() + EXPORT_POLL_INTERVAL_MS >= deadline) break;
        await sleep(EXPORT_POLL_INTERVAL_MS);
      }

      return formatResponse({
        status: status ?? "pending",
        job_id: jobId,
        note: `Still exporting after ${EXPORT_POLL_BUDGET_MS / 1000}s. The job continues server-side — call cdr_export_csv again with job_id="${jobId}" to resume waiting and collect the download URL. Do not re-submit the same filters; that would queue a second export.`,
      });
    }
  );

  server.registerTool(
    "cdr_get_statistics",
    {
      title: "Get call statistics",
      description:
        "Get aggregated CDR metrics for a date range: total, answered, inbound and outbound calls, minutes, ASR, ACD, total_charge, and disposition and call-type breakdowns. quality (average MOS, packet loss, jitter, PDD and sample count) is present only when the server reads the CDR rollup; otherwise it is omitted. Wholesale cost and margin are never included. Use for summary questions like 'how many calls last week'; for individual calls use cdr_get_details. Errors: INVALID_DATE, CDR_QUERY_FAILED.",
      inputSchema: {
        start_date: startDate,
        end_date: endDate,
        tz_offset_minutes: tzOffset,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) =>
      formatResponse(
        await client.get("/v1/cdr/statistics", {
          start_date: args.start_date,
          end_date: args.end_date,
          tz_offset_minutes: args.tz_offset_minutes,
        })
      )
  );

  server.registerTool(
    "cdr_get_trends",
    {
      title: "Get call trend data",
      description:
        "Get time-bucketed CDR aggregates for a date range, suitable for charts and spotting traffic patterns over time. Choose hour granularity for a single day, day for weeks, week for months. Wholesale margin is never included. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: INVALID_DATE, INVALID_GRANULARITY, CDR_QUERY_FAILED.",
      inputSchema: {
        ...localPagingShape,
        start_date: startDate,
        end_date: endDate,
        tz_offset_minutes: tzOffset,
        granularity: z
          .enum(["hour", "day", "week"])
          .optional()
          .describe("Bucket size (default day)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) =>
      formatResponse(
        pageList(await client.get("/v1/cdr/trends", {
          start_date: args.start_date,
          end_date: args.end_date,
          tz_offset_minutes: args.tz_offset_minutes,
          granularity: args.granularity,
        }), args.page, args.per_page)
      )
  );
}
