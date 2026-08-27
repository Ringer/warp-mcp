# Changelog

## 1.1.0

**Breaking — requires api-gateway at or past the WARP Stage-4 CDR cutover.** Both CDR changes track a breaking change in the WARP Customer API; against an older gateway `cdr_get_details` ignores the new paging inputs and `cdr_export_csv` cannot complete.

- `cdr_get_details` is cursor-paginated. `page` / `per_page` are **removed** and replaced by an opaque `cursor` plus `limit` (1–50, default 50 — the tool caps its own page at the 50 rows it can render, while the WARP API accepts up to 1000 for direct HTTP callers). The response carries `items`, `next_cursor`, `has_more`, and `limit` — there is no `pagination` block and no `total`, because an exact count over the CDR store is not affordable at platform volume. Page forward by passing `next_cursor` back as `cursor`; use `cdr_get_statistics` for counts. A stale cursor is a hard `INVALID_CURSOR` error rather than a silent restart at the first page.
- `cdr_export_csv` submits an asynchronous export job instead of streaming CSV. The tool enqueues the job, polls it for up to 45s, and returns a signed download URL valid 24h — never CSV text. Row cap rises from 10,000 to 500,000; a capped file ends with a `TRUNCATED` marker line. New optional `job_id` input resumes polling an export that outlived the 45s budget (or re-mints a fresh link for a finished one) instead of queueing a duplicate.
- In-server knowledge base (`warp-guide` prompt and server instructions) updated for both contracts: cursor paging, the absent total, the async export handshake, and the REST path table now listing `/v1/cdr/export/jobs/{job_id}`.

## 1.0.0

Initial release.

- 135 tools covering the full WARP Customer API (trunks, porting, messaging/10DLC, numbers, team, billing, CDR analytics, account, network, API-key audit) plus `warp_status`.
- Interactive setup wizard (`warp-mcp setup`) with API-key validation and one-shot registration for Claude Code, Claude Desktop, Cursor, Codex (CLI + Desktop), GitHub Copilot (VS Code), and ChatGPT Desktop.
- Deep in-server knowledge base exposed as the `warp-guide` prompt and server instructions.
- Claude Code plugin packaging (`.claude-plugin/plugin.json` + `.mcp.json`), MCP Registry metadata (`server.json`), and MCPB desktop-extension manifest.
- Accurate tool annotations (read-only / write / idempotent / destructive) on every tool.
