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
  // For tools that expose `list_page`: which page of each list longer than
  // the page size to show (1-based). Without it every list shows its first 50.
  listPage?: number;
  // For tools that expose `list_per_page`: the page size for list_page,
  // 1-50 (default 50).
  listPerPage?: number;
  // For list_page tools whose own inputs can narrow the result further:
  // replaces the cut note's advice (which list_per_page and list_page show
  // every item) when the output passes 40,000 characters.
  cutAdvice?: () => string;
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

  if (options.listPage === undefined) {
    const text = JSON.stringify(truncateArrays(data, MAX_ITEMS), null, 2);
    return { content: [{ type: "text", text: truncateText(text) }] };
  }
  const page = options.listPage;
  const perPage = Math.min(options.listPerPage ?? MAX_ITEMS, MAX_ITEMS);
  const shown = pageLists(data, page, perPage);
  const text = JSON.stringify(shown, null, 2);
  if (text.length <= MAX_TEXT_CHARS) {
    return { content: [{ type: "text", text }] };
  }
  return {
    content: [
      {
        type: "text",
        text: truncateText(text, listCutHint(data, shown, text, options.cutAdvice)),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// list_page / list_per_page paging for record tools.
//
// Every list longer than the page size is cut to one page, and list_page
// picks the page. Inside an item of a list that was cut, nothing is cut:
// that item is shown whole, so every item of every list appears on at least
// one list_page (a single list_page index cannot walk an outer and an inner
// list at once). Within an object, fields holding no list come first, so a
// 40,000-character cut only ever removes list items.
// ---------------------------------------------------------------------------

export const hasList = (v: unknown): boolean =>
  Array.isArray(v) ||
  (typeof v === "object" && v !== null && Object.values(v).some(hasList));

function pageLists(data: unknown, page: number, perPage: number): unknown {
  if (Array.isArray(data)) {
    if (data.length <= perPage) {
      return data.map((v) => pageLists(v, page, perPage));
    }
    const totalPages = Math.ceil(data.length / perPage);
    const start = Math.min((page - 1) * perPage, data.length);
    const shown = data.slice(start, start + perPage);
    const omitted = data.length - shown.length;
    const message =
      shown.length === 0
        ? `list_page ${page} is past the last page (${totalPages}) of this list of ${data.length} items.`
        : `Showing items ${start + 1}-${start + shown.length} of ${data.length} (list_page ${page} of ${totalPages}, list_per_page ${perPage}); ${omitted} omitted from this output. Call again with another list_page to see the rest.`;
    return {
      _meta: {
        total: data.length,
        returned: shown.length,
        omitted,
        has_more: start + shown.length < data.length,
        list_page: page,
        list_pages: totalPages,
        list_per_page: perPage,
        message,
      },
      // Items of a cut list are shown whole.
      items: shown,
    };
  }
  if (typeof data === "object" && data !== null) {
    const entries = Object.entries(data);
    const result: Record<string, unknown> = {};
    for (const [key, value] of entries) {
      if (!hasList(value)) result[key] = value;
    }
    for (const [key, value] of entries) {
      if (hasList(value)) result[key] = pageLists(value, page, perPage);
    }
    return result;
  }
  return data;
}

// The number of list_page values needed to show every item of every list at
// this page size.
function listPageCount(data: unknown, perPage: number): number {
  if (Array.isArray(data)) {
    if (data.length > perPage) return Math.ceil(data.length / perPage);
    return Math.max(1, ...data.map((v) => listPageCount(v, perPage)));
  }
  if (typeof data === "object" && data !== null) {
    return Math.max(1, ...Object.values(data).map((v) => listPageCount(v, perPage)));
  }
  return 1;
}

// Of every list_per_page from 1 to 50 at which every list_page fits the text
// cap, the one needing the fewest list_page calls (on a tie, the larger
// page size), or null when none fits. A smaller page size can need fewer
// calls: once an outer list is cut, its items are shown whole.
export function fittingPerPage(data: unknown): { perPage: number; pages: number } | null {
  let best: { perPage: number; pages: number } | null = null;
  for (let k = MAX_ITEMS; k >= 1; k--) {
    const pages = listPageCount(data, k);
    // Only a strictly smaller call count can beat the best so far.
    if (best && pages >= best.pages) continue;
    let fits = true;
    for (let p = 1; p <= pages && fits; p++) {
      fits = JSON.stringify(pageLists(data, p, k), null, 2).length <= MAX_TEXT_CHARS;
    }
    if (fits) best = { perPage: k, pages };
  }
  return best;
}

interface ListSpot {
  path: string;
  index: number; // 0-based position in the whole list
  total: number;
}

// Finds the list item the 40,000-character cut falls in (or, when it falls
// between items, the first item it hides). Serializes exactly as
// JSON.stringify(value, null, 2) does, recording where each item starts.
function locateCut(value: unknown, text: string): ListSpot | null {
  let pos = 0;
  // The first item to end past the cut: an item the cut falls in, or the
  // first item it hides. Inner items finish before the item holding them,
  // so this is the innermost such item.
  let found: ListSpot | null = null;
  const out: string[] = [];
  const emit = (s: string) => {
    out.push(s);
    pos += s.length;
  };
  const walk = (v: unknown, indent: string, path: string): void => {
    const inner = indent + "  ";
    const isPage =
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      "_meta" in v &&
      Array.isArray((v as Obj).items) &&
      isObj((v as Obj)._meta) &&
      typeof ((v as Obj)._meta as Obj).list_page === "number";
    if (Array.isArray(v)) {
      if (v.length === 0) return emit("[]");
      emit("[\n");
      v.forEach((item, i) => {
        emit(inner);
        walk(item, inner, `${path}[${i}]`);
        const spot = { path, index: i, total: v.length };
        if (!found && pos > MAX_TEXT_CHARS) found = spot;
        emit(i < v.length - 1 ? ",\n" : "\n");
      });
      return emit(indent + "]");
    }
    if (typeof v === "object" && v !== null) {
      const entries = Object.entries(v).filter(([, x]) => x !== undefined);
      if (entries.length === 0) return emit("{}");
      emit("{\n");
      entries.forEach(([key, x], i) => {
        emit(`${inner}${JSON.stringify(key)}: `);
        if (isPage && key === "items" && Array.isArray(x)) {
          const meta = (v as Obj)._meta as Obj;
          const offset = ((meta.list_page as number) - 1) * (meta.list_per_page as number);
          const total = meta.total as number;
          if (x.length === 0) {
            emit("[]");
          } else {
            emit("[\n");
            x.forEach((item, j) => {
              emit(inner + "  ");
              walk(item, inner + "  ", `${path}[${offset + j}]`);
              const spot = { path, index: offset + j, total };
              if (!found && pos > MAX_TEXT_CHARS) found = spot;
                    emit(j < x.length - 1 ? ",\n" : "\n");
            });
            emit(inner + "]");
          }
        } else {
          walk(x, inner, path ? `${path}.${key}` : key);
        }
        emit(i < entries.length - 1 ? ",\n" : "\n");
      });
      return emit(indent + "}");
    }
    emit(JSON.stringify(v) ?? "null");
  };
  walk(value, "", "");
  // Only trust the map when it reproduces JSON.stringify exactly.
  if (out.join("") !== text) return null;
  return found;
}

function listCutHint(
  data: unknown,
  shown: unknown,
  text: string,
  advice?: () => string
): string {
  const spot = locateCut(shown, text);
  const where = spot
    ? `The cut falls in ${spot.path || "the top-level list"} at item ${spot.index + 1} of ${spot.total}. `
    : "";
  if (advice) return `${where}${advice()}`;
  return `${where}${fitAdvice(fittingPerPage(data))}`;
}

export function fitAdvice(fit: { perPage: number; pages: number } | null): string {
  if (!fit) {
    return "Even list_per_page 1 does not fit 40,000 characters; narrow the request if the tool allows it.";
  }
  return `Every item of every list is shown, without a cut, with list_per_page ${fit.perPage} and list_page 1 to ${fit.pages}.`;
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

function truncateArrays(data: unknown, maxItems: number): unknown {
  if (Array.isArray(data)) {
    if (data.length > maxItems) {
      const shown = data.slice(0, maxItems);
      const omitted = data.length - shown.length;
      return {
        _meta: {
          total: data.length,
          returned: shown.length,
          omitted,
          has_more: true,
          message: `Showing the first ${maxItems} of ${data.length} items; ${omitted} omitted from this output. Narrow the request, or use the tool's paging inputs if it has any.`,
        },
        items: shown.map((v) => truncateArrays(v, maxItems)),
      };
    }
    return data.map((v) => truncateArrays(v, maxItems));
  }

  if (typeof data === "object" && data !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      result[key] = truncateArrays(value, maxItems);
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
