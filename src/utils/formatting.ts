const MAX_ITEMS = 50;
// Cap huge string payloads (CSV exports, rendered HTML) so a single tool call
// can't flood the model's context window.
const MAX_TEXT_CHARS = 40_000;

interface ErrorResponse {
  _error: true;
  status: number;
  message: string;
  body?: unknown;
}

function isErrorResponse(value: unknown): value is ErrorResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "_error" in value &&
    (value as ErrorResponse)._error === true
  );
}

export type ToolContent =
  | { type: "text"; text: string }
  | {
      type: "resource";
      resource: { uri: string; mimeType: string; blob: string };
    };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
  [key: string]: unknown;
}

export interface FormatOptions {
  // For tools that expose `list_page`: which 50 items of each list longer
  // than 50 to show (1-based). Without it every list shows its first 50.
  listPage?: number;
}

export function formatResponse(
  data: unknown,
  options: FormatOptions = {}
): ToolResult {
  if (isErrorResponse(data)) {
    const parts = [`Error: ${data.message}`];
    if (data.body && typeof data.body === "object") {
      parts.push(JSON.stringify(data.body, null, 2));
    } else if (data.body) {
      parts.push(truncateText(String(data.body)));
    }
    return {
      content: [{ type: "text", text: parts.join("\n\n") }],
      isError: true,
    };
  }

  // Non-JSON payloads (CSV, HTML) come back as plain strings.
  if (typeof data === "string") {
    // A success with no body (204 No Content, or an empty 200/202).
    if (data === "") {
      return {
        content: [
          { type: "text", text: "Done: the API answered success with no body." },
        ],
      };
    }
    return { content: [{ type: "text", text: truncateText(data) }] };
  }

  const text = JSON.stringify(
    truncateArrays(data, MAX_ITEMS, options.listPage),
    null,
    2
  );
  return { content: [{ type: "text", text: truncateText(text) }] };
}

const DEFAULT_TRUNCATION_HINT =
  "Narrow the date range or filters, or ask for a smaller page (per_page, size or limit) if the tool has one.";

function truncateText(text: string, hint = DEFAULT_TRUNCATION_HINT): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return (
    text.slice(0, MAX_TEXT_CHARS) +
    `\n\n[truncated — ${text.length.toLocaleString()} chars total, showing first ${MAX_TEXT_CHARS.toLocaleString()}. ${hint}]`
  );
}

function truncateArrays(
  data: unknown,
  maxItems: number,
  listPage?: number
): unknown {
  if (Array.isArray(data)) {
    if (data.length > maxItems) {
      const page = listPage ?? 1;
      const start = Math.min((page - 1) * maxItems, data.length);
      const shown = data.slice(start, start + maxItems);
      const totalPages = Math.ceil(data.length / maxItems);
      const omitted = data.length - shown.length;
      const message =
        listPage !== undefined && shown.length === 0
          ? `list_page ${page} is past the last page (${totalPages}) of this list of ${data.length} items.`
          : listPage === undefined
          ? `Showing the first ${maxItems} of ${data.length} items; ${omitted} omitted from this output. Narrow the request, or use the tool's paging inputs if it has any.`
          : `Showing items ${shown.length ? start + 1 : 0}-${start + shown.length} of ${data.length} (list_page ${page} of ${totalPages}); ${omitted} omitted from this output. Call again with another list_page to see the rest.`;
      return {
        _meta: {
          total: data.length,
          returned: shown.length,
          omitted,
          has_more: start + shown.length < data.length,
          ...(listPage === undefined ? {} : { list_page: page, list_pages: totalPages }),
          message,
        },
        items: shown.map((v) => truncateArrays(v, maxItems, listPage)),
      };
    }
    return data.map((v) => truncateArrays(v, maxItems, listPage));
  }

  if (typeof data === "object" && data !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      result[key] = truncateArrays(value, maxItems, listPage);
    }
    return result;
  }

  return data;
}

// ---------------------------------------------------------------------------
// Per-number outcome lists: a summary block built from the raw response.
//
// The JSON block of a per-number outcome list can still exceed the
// 40,000-character text cap and be cut. The summary is built from the raw
// response, is never cut, and always follows the JSON block, so the caller
// can tell what happened to every number even when the JSON is cut.
// ---------------------------------------------------------------------------

export type OutcomeKind = "bulk" | "attach" | "detach" | "transfer" | "unlink";

const SUMMARY_CUT_NOTE =
  "Full results truncated; the summary above is complete.";
const JSON_CUT_HINT: Record<OutcomeKind, string> = {
  bulk: "The summary in the next block is complete: it gives the counts, every failed number and every extras outcome that is not ok or queued.",
  attach:
    "The summary in the next block is complete: it gives the counts, the statuses, every moved number and every failed number.",
  detach:
    "The summary in the next block is complete: it gives the counts and every failed number.",
  transfer:
    "The summary in the next block is complete: it gives the counts and every number that was not transferred, by reason.",
  unlink:
    "The summary in the next block is complete: it gives left, the counts and every failed number.",
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x)) : [];
const objList = (v: unknown): Obj[] =>
  Array.isArray(v) ? v.filter(isObj) : [];

// Bulk-assign / bulk-route: { data: { results: [{ tn, status, error,
// extras }], total, succeeded, failed, cnam_listing_operation_id } }.
function bulkSummary(data: unknown): string[] | null {
  const root = isObj(data) && isObj(data.data) ? data.data : data;
  if (!isObj(root) || !Array.isArray(root.results)) return null;
  const results = objList(root.results);
  const failed = results.filter((r) => r.status === "failed");
  const count = (key: string, fallback: number): number =>
    typeof root[key] === "number" ? (root[key] as number) : fallback;
  const lines = [
    `Summary of every result (built from the full response, never shortened): total ${count("total", results.length)}, succeeded ${count("succeeded", results.length - failed.length)}, failed ${count("failed", failed.length)}.`,
  ];
  if (failed.length > 0) {
    lines.push(`Failed numbers (all ${failed.length}):`);
    for (const r of failed) {
      lines.push(`${String(r.tn)}: ${r.error ? String(r.error) : "failed"}`);
    }
  } else {
    lines.push("Failed numbers: none.");
  }
  // Extras outcomes other than ok/queued, grouped by key and value.
  const groups = new Map<string, string[]>();
  for (const r of results) {
    if (!isObj(r.extras)) continue;
    for (const [key, value] of Object.entries(r.extras)) {
      const v = String(value);
      if (v === "ok" || v === "queued") continue;
      const label = `${key} = ${v}`;
      const tns = groups.get(label) ?? [];
      tns.push(String(r.tn));
      groups.set(label, tns);
    }
  }
  if (groups.size > 0) {
    lines.push(
      "Extras outcomes that are not ok or queued (outcome (count): numbers):"
    );
    for (const [label, tns] of groups) {
      lines.push(`${label} (${tns.length}): ${tns.join(", ")}`);
    }
  } else {
    lines.push("Extras outcomes that are not ok or queued: none.");
  }
  if (typeof root.cnam_listing_operation_id === "string") {
    lines.push(`cnam_listing_operation_id: ${root.cnam_listing_operation_id}`);
  }
  return lines;
}

// Attach/detach failures grouped by reason, retryable flag and message, so
// a mass failure is one line with its numbers rather than one line (and one
// copy of the message) per number.
function failedGroupLines(failed: Obj[]): string[] {
  const groups = new Map<string, { head: string; message: string; tns: string[] }>();
  for (const f of failed) {
    const reason = f.reason ? String(f.reason) : "failed";
    const retry =
      f.retryable === true
        ? "retryable"
        : f.retryable === false
          ? "not retryable"
          : "retryable not stated";
    const message = f.message ? String(f.message) : "";
    const key = JSON.stringify([reason, retry, message]);
    const group = groups.get(key) ?? {
      head: `${reason}, ${retry}`,
      message,
      tns: [],
    };
    group.tns.push(String(f.tn));
    groups.set(key, group);
  }
  return [...groups.values()].map(
    (g) =>
      `${g.head} (${g.tns.length}): ${g.tns.join(", ")}.${g.message ? ` Message: ${g.message}` : ""}`
  );
}

function movedLine(m: Obj): string {
  if (m.moved_from_other_account === true) {
    return `${String(m.tn)} (from another account)`;
  }
  if (isObj(m.moved_from)) {
    const from = m.moved_from;
    const id = from.campaign_id ? String(from.campaign_id) : "unknown";
    const extra = [from.description, from.usecase, from.status]
      .filter((v) => typeof v === "string" && v !== "")
      .join(", ");
    return `${String(m.tn)} (from your campaign ${id}${extra ? `: ${extra}` : ""})`;
  }
  return String(m.tn);
}

// Campaign attach: { assigned, statuses, moved, failed } (no envelope).
// Campaign detach: { removed, failed } (no envelope).
function campaignSummary(data: unknown, kind: "attach" | "detach"): string[] | null {
  if (!isObj(data)) return null;
  const doneKey = kind === "attach" ? "assigned" : "removed";
  if (!Array.isArray(data[doneKey]) && !Array.isArray(data.failed)) return null;
  const done = strList(data[doneKey]);
  const failed = objList(data.failed);
  const lines: string[] = [];
  if (kind === "attach") {
    const moved = objList(data.moved);
    lines.push(
      `Summary of every result (built from the full response, never shortened): assigned ${done.length}, moved ${moved.length}, failed ${failed.length}.`
    );
    if (isObj(data.statuses)) {
      const byStatus = new Map<string, number>();
      for (const v of Object.values(data.statuses)) {
        byStatus.set(String(v), (byStatus.get(String(v)) ?? 0) + 1);
      }
      const parts = [...byStatus.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([status, n]) => `${status} ${n}`);
      if (parts.length > 0) lines.push(`statuses: ${parts.join(", ")}`);
    }
    if (moved.length > 0) {
      lines.push(
        `Moved from another campaign (all ${moved.length}): ${moved
          .map(movedLine)
          .join("; ")}`
      );
    }
  } else {
    lines.push(
      `Summary of every result (built from the full response, never shortened): removed ${done.length}, failed ${failed.length}.`
    );
  }
  if (failed.length > 0) {
    lines.push(
      `Failed numbers (all ${failed.length}), by reason (reason, retryable (count): numbers. Message):`
    );
    lines.push(...failedGroupLines(failed));
  } else {
    lines.push("Failed numbers: none.");
  }
  return lines;
}

// On-net transfer: { data: [{ tn, transferred, reason }] }.
function transferSummary(data: unknown): string[] | null {
  const items = isObj(data) && Array.isArray(data.data) ? objList(data.data) : null;
  if (!items) return null;
  const failed = items.filter((i) => i.transferred !== true);
  const lines = [
    `Summary of every result (built from the full response, never shortened): total ${items.length}, transferred ${items.length - failed.length}, failed ${failed.length}.`,
  ];
  if (failed.length === 0) {
    lines.push("Numbers not transferred: none.");
    return lines;
  }
  const byReason = new Map<string, string[]>();
  for (const f of failed) {
    const reason = f.reason ? String(f.reason) : "failed";
    const tns = byReason.get(reason) ?? [];
    tns.push(String(f.tn));
    byReason.set(reason, tns);
  }
  lines.push(`Numbers not transferred (all ${failed.length}), by reason (reason (count): numbers):`);
  for (const [reason, tns] of byReason) {
    lines.push(`${reason} (${tns.length}): ${tns.join(", ")}`);
  }
  return lines;
}

// Brand/campaign unlink: { data: { left, message, removed, failed, truncated } }.
function unlinkSummary(data: unknown): string[] | null {
  const root = isObj(data) && isObj(data.data) ? data.data : null;
  if (!root) return null;
  const lines = campaignSummary(root, "detach");
  if (!lines) return null;
  lines.splice(
    1,
    0,
    `left: ${String(root.left)}${root.left === false ? " (this account still shares the record; try again)" : ""}.`
  );
  if (typeof root.message === "string" && root.message !== "") {
    lines.splice(2, 0, `message: ${root.message}`);
  }
  if (root.truncated === true) {
    lines.push("truncated: true (the API listed only part of the numbers; see message).");
  }
  return lines;
}

// Formats a per-number outcome list: the JSON block (never cut at 50
// items, single-line so more entries fit, still subject to the 40,000-
// character text cap) followed by a summary
// block built from the raw response that is never cut. When the JSON block
// is cut, both blocks say so. Error responses are returned unchanged.
export function formatOutcomeList(data: unknown, kind: OutcomeKind): ToolResult {
  if (isErrorResponse(data) || typeof data === "string") {
    return formatResponse(data);
  }
  const lines =
    kind === "bulk"
      ? bulkSummary(data)
      : kind === "transfer"
        ? transferSummary(data)
        : kind === "unlink"
          ? unlinkSummary(data)
          : campaignSummary(data, kind);
  const text = JSON.stringify(truncateArrays(data, Infinity));
  if (!lines) {
    return { content: [{ type: "text", text: truncateText(text) }] };
  }
  const cut = text.length > MAX_TEXT_CHARS;
  if (cut) lines.push(SUMMARY_CUT_NOTE);
  return {
    content: [
      { type: "text", text: truncateText(text, JSON_CUT_HINT[kind]) },
      { type: "text", text: lines.join("\n") },
    ],
  };
}

export function errorResult(message: string): ToolResult {
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    isError: true,
  };
}

// Largest file a tool returns inline. A port document may be 25 MB; base64
// grows it by a third, which is more than an MCP client should be handed in
// one tool result.
const MAX_BINARY_BYTES = 10 * 1024 * 1024;

function isBinaryBody(
  value: unknown
): value is { _binary: true; contentType: string; bytes: Uint8Array } {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { _binary?: unknown })._binary === true
  );
}

// Formats a binary download as an embedded MCP resource (base64 blob with its
// MIME type) plus a one-line text note. Errors format as usual.
export function formatBinary(data: unknown, uri: string): ToolResult {
  if (!isBinaryBody(data)) return formatResponse(data);
  const size = data.bytes.byteLength;
  if (size > MAX_BINARY_BYTES) {
    return errorResult(
      `The file is ${size.toLocaleString()} bytes, more than the ${MAX_BINARY_BYTES.toLocaleString()} bytes this tool returns inline. Download it in the WARP portal instead.`
    );
  }
  return {
    content: [
      {
        type: "text",
        text: `${data.contentType}, ${size.toLocaleString()} bytes, attached as ${uri}.`,
      },
      {
        type: "resource",
        resource: {
          uri,
          mimeType: data.contentType,
          blob: Buffer.from(data.bytes).toString("base64"),
        },
      },
    ],
  };
}
