# Changelog

## 1.2.0

**Requires the WARP API release of 2026-12-07 or later** (per-number bulk outcome codes, `TN_ALREADY_OWNED`, and single-number replay by Idempotency-Key). Against an older api-gateway, a same-key `num_order` retry after a timeout answers 409 `TN_ALREADY_ASSIGNED` even when the number is on your account, and the bulk per-number codes below are not emitted.

Number purchases are safe to retry (Ringer/warp-mcp#9; tracks WARP teliax/ringer-warp#454, #455, #456).

- `num_order` now sends an `Idempotency-Key` header on every call. New optional `idempotency_key` input (UUID); when omitted the tool generates one per call and returns it in the result, on success and on every error including timeouts and network failures. The key identifies the purchase: when the outcome is unknown (an interrupted request, a timeout, `IDEMPOTENCY_IN_PROGRESS` or a 500), calling again with the same tn, arguments and key returns that number's record if it was bought under the key, and never buys it twice. A different key, or none, is a new order.
- `num_order` description names the current outcomes: 409 `TN_ALREADY_OWNED` (already on your account, not bought again), 409 `TN_ALREADY_ASSIGNED` (held elsewhere, not on your account), `TN_UNAVAILABLE`, `PROVIDER_UPSTREAM_ERROR` (was `TNIQ_UPSTREAM_ERROR`), 409 `IDEMPOTENCY_IN_PROGRESS`, and 500 `INTERNAL_ERROR`, whose same-key resend is safe. It also says `num_order` buys TNIQ numbers only; an Inteliquent `num_search` candidate is bought with `num_bulk_order`.
- `num_bulk_order` description names the per-number `error` values: `already_owned`, `already_reserved`, `unconfirmed` (bought but not confirmed on the account; kept, so check your numbers before ordering again), `mirror_write_failed` (bought, not recorded, given back) and `not_returned` (bought, not recorded, and giving it back failed; not on the account; support reconciles it). The list is not exhaustive. The description also names the whole-request `TRUNK_CLASS_MISMATCH` and `IDEMPOTENCY_IN_PROGRESS` errors and the same-key resend after an interrupted request. It already required an idempotency key; unchanged.
- `num_bulk_order` input schema now matches WARP's customer spec for `POST /v1/numbers/bulk-assign`:
  - **New optional inputs:** `provider_by_tn` (TN → `TNIQ` | `INTELIQUENT`, from each number's `num_search` provider), `cnam_enabled`, `cnam_display_name` (1–15 chars), `campaign_id`, `routing_type` (`trunk` | `forward` | `reject`), `forward_to_number`, `forward_preserve_ani`.
  - **Changed shapes (breaking for callers of the old ones):** `per_tn_overrides` is TN → trunk-group UUID, not an object, and `tn_metadata` is TN → `{ locality, state }`, not batch-wide metadata. The old shapes never matched the API.
  - **Rejected by the tool before calling the API, as the API would refuse them:** an empty `tns`, and a non-UUID `default_trunk_id`.
- `num_release` description: `PROVIDER_UPSTREAM_ERROR` replaces `TNIQ_UPSTREAM_ERROR`, and it adds `ASSIGNMENT_BUSY` (503) and `PUBLICATION_UNRESOLVED` (409).
- Every tool description stays within 1,024 characters (OpenAI Chat Completions rejects longer function descriptions); a test enforces it. The detail moved into parameter descriptions and the knowledge base.
- In-server knowledge base (`warp-guide` prompt and server instructions) updated with the same outcomes, retry rule, bulk inputs and the `PROVIDER_UPSTREAM_ERROR` code.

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
