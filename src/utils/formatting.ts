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

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  [key: string]: unknown;
}

export interface FormatOptions {
  // Per-item outcome lists the caller must act on (bulk orders, bulk routing,
  // campaign attach/detach) pass Infinity: every entry is shown, never cut.
  maxItems?: number;
  // Compact JSON keeps a long outcome list inside the text cap.
  compact?: boolean;
}

export function formatResponse(
  data: unknown,
  opts: FormatOptions = {}
): ToolResult {
  const maxItems = opts.maxItems ?? MAX_ITEMS;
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
    return { content: [{ type: "text", text: truncateText(data) }] };
  }

  const truncated = truncateArrays(data, maxItems);
  const text = opts.compact
    ? JSON.stringify(truncated)
    : JSON.stringify(truncated, null, 2);
  return { content: [{ type: "text", text: truncateText(text) }] };
}

function truncateText(text: string): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return (
    text.slice(0, MAX_TEXT_CHARS) +
    `\n\n[truncated — ${text.length.toLocaleString()} chars total, showing first ${MAX_TEXT_CHARS.toLocaleString()}. Narrow the date range or filters to reduce output.]`
  );
}

function truncateArrays(data: unknown, maxItems: number): unknown {
  if (Array.isArray(data)) {
    if (data.length > maxItems) {
      const omitted = data.length - maxItems;
      return {
        _meta: {
          total: data.length,
          returned: maxItems,
          omitted,
          has_more: true,
          message: `Showing the first ${maxItems} of ${data.length} items; ${omitted} omitted from this output. Narrow the request, or use the tool's paging inputs if it has any.`,
        },
        items: data.slice(0, maxItems).map((v) => truncateArrays(v, maxItems)),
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

// For bulk-assign / bulk-route responses ({ data: { results: [{ tn, status,
// error }] } }): one line per failed number, built from the raw response so
// it survives any later shortening of the JSON block. Null when none failed.
export function failedResultsSummary(data: unknown): string | null {
  const root = data as { data?: { results?: unknown }; results?: unknown };
  const results = Array.isArray(root?.data?.results)
    ? root.data.results
    : Array.isArray(root?.results)
      ? root.results
      : null;
  if (!results) return null;
  const failed = results.filter(
    (r): r is { tn?: unknown; error?: unknown } =>
      typeof r === "object" &&
      r !== null &&
      (r as { status?: unknown }).status === "failed"
  );
  if (failed.length === 0) return null;
  const lines = failed.map(
    (r) => `${String(r.tn)}: ${r.error ? String(r.error) : "failed"}`
  );
  return [
    `Failed numbers: ${failed.length} of ${results.length}. Every failure is listed here, even if the JSON above is shortened:`,
    ...lines,
  ].join("\n");
}

export function errorResult(message: string): ToolResult {
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    isError: true,
  };
}
