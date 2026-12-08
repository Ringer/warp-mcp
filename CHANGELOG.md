# Changelog

## 1.3.0

Every tool now matches WARP's published customer OpenAPI spec (`warp-customer.openapi.json`, 171 operations, ringer-warp `b6abc1bd`). Before this release several tools sent fields the API ignores, so a call could look successful while doing nothing. The tool count rises from 135 to 169. Two operations get no tool: `POST /v1/billing/payment-methods/session` and `POST /v1/billing/payment-methods`. They exist for the portal's card form, which sends the card number straight to the card vault; adding a card stays in the portal.

**Requires api-gateway `v0.0.0-b6abc1b` or later** (ringer-warp `b6abc1bd`, teliax/ringer-warp#463, which ships the campaign-number readiness items). Against an older api-gateway, `msg_list_campaign_numbers` returns bare number strings rather than the item objects described below; the other tools need at least `v0.0.0-fc08256` (ringer-warp `bce3db644`).

### Breaking changes

- **Brand and campaign inputs are camelCase.** `msg_create_brand`, `msg_update_brand`, `msg_create_campaign` and `msg_update_campaign` take the published `BrandPayload` / `CampaignPayload` field names, for example `displayName`, `companyName`, `entityType`, `taxId`, `primaryContactEmail`, `brandId`, `useCase`, `subUseCases`, `messageFlow` and `sampleMessages`. The old snake_case inputs (`display_name`, `ein`, `usecase`, `sample1`..`sample5`, ...) were bound by nothing in the API and were silently dropped. The new fields `legalName`, `brandRelationship`, `primaryContactName`, `primaryContactPhone`, `affiliateMarketing`, `privacyPolicyUrl`, `termsUrl` and `resellerId` are added. Responses are still snake_case TCR objects.
- **`cdr_get_dashboard_stats` is removed.** `GET /v1/dashboard/stats` is not a customer operation. Use `cdr_get_statistics` for totals.
- **`msg_elect_cnp` requires `body`**, the CNP election object, which is passed through unchanged.
- **`trunk_add_ip_acl` takes `ip_address`, not `ip`.** The API reads `ip_address`, so every earlier add was refused. The entry is an address or CIDR range (IPv4 /24 to /32, or a single IPv6 address) with an optional `netmask` from 0 to 128. The `enabled` input is removed, because the add route has no such field.
- **Trunk `sip_config` is strict.** On `trunk_create` and `trunk_update` it is the published `CustomerTrunkSIPConfig`, and the tool refuses keys outside it, as the API does. Trunk inputs also carry the spec's limits: name 3 to 100 characters, channels 0 to 100000, CPS 0 to 10000. Endpoint `port` must be 1 to 65535, `priority` 1 to 10 and `weight` 1 to 100.
- **`port_upload_document` no longer accepts `LOA`.** The document route takes BILL, CSR or OTHER. Upload a signed LOA with the new `port_upload_loa`, or generate one with `port_generate_loa`.
- **`port_set_group_details` requires `end_user_name`, `business_name`, `btn` and `service_address`**, as the spec does.
- **`port_create_request` requires `desired_due_date`.**
- **`port_add_note` offers only `customer` visibility.** `internal` notes are operator-only, and the API refuses them from a customer.
- **Page sizes are capped at 50**, the most rows a tool result can show without cutting the list: `num_list` and `num_search` (`size`), `msg_list`, `msg_list_brands`, `msg_list_campaigns` and `msg_list_campaign_numbers` (`per_page`, was up to 100 or uncapped), and the new `msg_list_numbers`, `num_op_list` and `num_op_list_items` paging. A `page` input now requires 1 or more.
- **`bill_list_ledger` takes `page` and `per_page` (up to 50) instead of `limit`.** The ledger API has only a limit and returns at most the 500 most recent entries, so the tool fetches up to the end of the requested page and shows that page; `page` × `per_page` may not exceed 500. Older entries are reachable only as totals in `bill_get_ledger_statement`.
- **`bill_update_auto_recharge` requires `enabled`**, as the API does (it refuses a call without it with `VALIDATION_ERROR`). To change only `threshold` or `amount`, send the current `enabled` value.
- **`msg_list_campaign_numbers` items are objects, not strings:** `phone_number` (E.164); `assigned_at`, when the number was added to the campaign; `messaging_status`, `failure_reason` and `retryable`, with the same values and meaning as on the messaging numbers list (pending, active, failed, suspended, quarantined, rejected; only active numbers can send), or `unknown` when no attach of the number to this campaign is recorded; and `ready_at`, when carrier setup was confirmed (null until then). `assigned_at` and `ready_at` are RFC 3339 date-times or null; WARP began recording them on 25 November 2026. `assigned_at` is null for numbers attached before then, and for a number active before then `ready_at` may be null, or the later date WARP first confirmed it. `is_active` is always true (every listed number is on the campaign) and is kept for older clients: `messaging_status`, not `is_active`, says whether a number can send. This needs api-gateway `v0.0.0-b6abc1b`.
- Role inputs carry the spec's limits: `name` 1 to 64 characters, `display_name` 1 to 128, `description` up to 512, and at least one scope.

### New tools

- **Billing:** `bill_get_ledger_statement` (the per-SKU rollup), `bill_get_invoice_pdf`, `bill_get_payments_overview`, `bill_list_payment_methods`, `bill_set_default_payment_method`, `bill_remove_payment_method`, `bill_list_payments`, `bill_get_payment`, `bill_get_payment_receipt`, `bill_pay`, `bill_get_auto_recharge` and `bill_update_auto_recharge`. `bill_pay` charges a real card. It always sends an `Idempotency-Key`: the caller's own, or a generated one that the tool returns.
- **Number operations:** `num_op_capabilities`, `num_op_list`, `num_op_preview`, `num_op_submit`, `num_op_get`, `num_op_list_items`, `num_op_get_results_csv`, `num_op_retry_preview`, `num_op_get_edit_state` and `num_op_edit`. A preview takes the spec's `selection` and `action` objects unchanged. Submit sends `confirm_count`, and both submit and edit send an `Idempotency-Key`. Also `num_get_pricing`.
- **Shared 10DLC records:** `msg_list_brand_access_requests`, `msg_list_campaign_access_requests`, `msg_list_claim_requests`, `msg_grant_claim_request`, `msg_deny_claim_request`, `msg_unlink_brand` and `msg_unlink_campaign`.
- **Porting:** `port_respond_action` answers a port's customer action with its allowed response (a replacement document, fields, a due date, or an acknowledgement). `port_upload_loa` uploads a signed LOA for one carrier group.
- **Team:** `team_list_invitations`, `team_revoke_invitation` and `team_list_hubspot_contacts`. Sending an invitation is not a customer API operation, so it stays in the portal.

### Other changes

- **Every row a tool fetches is reachable.** Tool output shows at most 50 items of a list, so:
  - List tools whose API returns the whole list now page it themselves with `page` and `per_page` (up to 50) and add a `pagination` block with `total` and `total_pages`: `key_list`, `key_get_audit`, `key_get_audit_all` (100 events), `cdr_get_trends` (hourly buckets past two days), `bill_list_invoices`, `bill_get_ledger_statement` (its `lines`), `bill_list_payment_methods`, `msg_list_brand_access_requests`, `msg_list_campaign_access_requests`, `msg_list_claim_requests`, `msg_list_numbers`, `port_list_requests`, `port_get_history` (up to 200 entries), `port_list_notes`, `port_list_documents`, `port_get_error_groups`, `team_list_members`, `team_list_roles`, `team_list_invitations`, `team_list_hubspot_contacts`, `trunk_list`, `trunk_list_credentials`, `trunk_list_credential_registrations` and `trunk_list_ips` (its `ips`). Nothing extra is sent to the API.
  - Tools whose result holds lists that can exceed 50 take `list_page`, which shows the next 50 of each such list; each cut list carries `_meta` with `list_page` and `list_pages`: `bill_get_invoice` (lines, tax lines, applications), `bill_get_payments_overview`, `msg_get_stats` (per-campaign rows), `num_op_list` and `num_op_get` (`list_summary`), `port_get_request` (TNs per carrier group and per customer action), `port_get_error_groups`, `key_list`, `key_get`, `acct_list_scopes`, `team_list_roles`, `team_get_role`, `trunk_list` and `trunk_get`.
  - Every other list tool pages through the API (`num_list`, `num_search`, `cdr_get_details`, `num_op_list_items`, the `msg_list*` tools), asks the API for at most 50 rows (`bill_list_payments`), or returns a list that is short by construction (`trunk_list_endpoints`, capped at 8 per trunk, and the 10DLC reference lists, which are fixed sets of a few dozen entries at most).
- A success with no body (204) now returns the text "Done: the API answered success with no body." instead of an empty text block.
- `bill_pay` and `msg_grant_claim_request` are annotated destructive: a card charge and a granted claim cannot be undone by the caller.
- The `num_op_*` descriptions also name `FORBIDDEN` (403) and `INTERNAL_ERROR` (500).
- Binary downloads (`bill_get_invoice_pdf` and `port_download_document`) return an embedded MCP resource: a base64 blob with its MIME type, capped at 10 MB. Before, `port_download_document` decoded the bytes as text.
- `msg_list_numbers` takes `page` and `per_page` (up to 50). The API returns every number at once, so the tool pages the list locally.
- `msg_delete_brand` takes `confirm_holders`, which is required after a `CLAIM_HOLDERS_PRESENT` refusal. `msg_nudge_cnp` takes an optional `body`.
- `net_get_vendor_ips` takes an optional `trunk_id`.
- `num_list` takes `sort_by` and `sort_order`.
- `trunk_create` and `trunk_update` take `inbound_dnis_format` and `options_ping_enabled`. `trunk_update` also takes `enabled` and `host_only`. `trunk_update_ip_acl` can change `ip_address` and `netmask`.
- `port_cancel_request`, `port_activate` and `port_resubmit_request` take an optional `tns` subset. `port_set_group_details` takes `losing_carrier_name`. `port_list_documents` accepts any `doc_type`. `port_validate_request` is marked deprecated: adding TNs starts validation, and `port_revalidate_tns` revalidates.
- Every description names its route's documented error codes and limits. Examples: `CDR_QUERY_TOO_BROAD`, the CDR export's 93-day span and three-running-exports `RATE_LIMITED`, the trunk IP `details.reason` values and the 409 conflict shape, the 8-endpoint cap (422), `PORT_WINDOW_VIOLATION`, `ASSIGNMENT_BUSY` and `TN_NOT_OWNED`. `cdr_export_csv` no longer quotes a 500,000-row figure, which the spec does not promise; a capped file still ends with a `TRUNCATED` marker. All descriptions stay within 1,024 characters.
- The in-server knowledge base (the `warp-guide` prompt and server instructions) and the README reflect all of the above.

## 1.2.0

**Requires the WARP API release that ships teliax/ringer-warp#454, #455 and #456 (api-gateway `v0.0.0-fc08256`, live 2026-12-08)** (per-number bulk outcome codes, `TN_ALREADY_OWNED`, `IDEMPOTENCY_MISMATCH`, single-number replay by Idempotency-Key on assign and release, phone-number-only forwarding, and the voice destination clear and failover removal). Against an older api-gateway, a same-key `num_order` retry after a timeout answers 409 `TN_ALREADY_ASSIGNED` even when the number is on your account, and the bulk per-number codes below are not emitted.

Number purchases are safe to retry (Ringer/warp-mcp#9; tracks WARP teliax/ringer-warp#454, #455, #456).

- `num_order` now sends an `Idempotency-Key` header on every call. New optional `idempotency_key` input (UUID); when omitted the tool generates one per call. The key comes back as a second text block after the API response (the first block is unchanged), on success and on every error including timeouts and network failures. A client that joins all text blocks before parsing JSON must read the first block only. The all-zero UUID is refused, because WARP treats it as no key. The key identifies the purchase: when the outcome is unknown (an interrupted request, a timeout, `IDEMPOTENCY_IN_PROGRESS` or a 500), calling again with the same tn, arguments and key returns that number's record if it was bought under the key, and never buys it twice. A different key, or none, is a new order.
- `num_order` description names the current outcomes: 409 `TN_ALREADY_OWNED` (already on your account, not bought again), 409 `TN_ALREADY_ASSIGNED` (held elsewhere, not on your account), `TN_UNAVAILABLE`, `PROVIDER_UPSTREAM_ERROR` (was `TNIQ_UPSTREAM_ERROR`), 409 `IDEMPOTENCY_IN_PROGRESS`, 409 `IDEMPOTENCY_MISMATCH` (the key already completed a different request in the last 24 hours; nothing was done), and 500 `INTERNAL_ERROR`, whose same-key resend is safe. It also says `num_order` buys TNIQ numbers only; an Inteliquent `num_search` candidate is bought with `num_bulk_order`.
- `num_bulk_order` description names the per-number `error` values: `already_owned`, `already_reserved`, `unconfirmed` (bought but not confirmed on the account; kept, so check your numbers before ordering again), `mirror_write_failed` (bought, not recorded, given back) and `not_returned` (bought, not recorded, and giving it back failed; not on the account; support reconciles it). The list is not exhaustive. The description also names the whole-request `TRUNK_CLASS_MISMATCH`, `IDEMPOTENCY_IN_PROGRESS` and `IDEMPOTENCY_MISMATCH` errors and the same-key resend after an interrupted request. It already required an idempotency key; unchanged.
- `num_bulk_order` input schema now matches WARP's customer spec for `POST /v1/numbers/bulk-assign`:
  - **New optional inputs:** `provider_by_tn` (TN → `TNIQ` | `INTELIQUENT`, from each number's `num_search` provider), `cnam_enabled`, `cnam_display_name` (1–15 chars), `campaign_id`, `routing_type` (`trunk` | `forward` | `reject`), `forward_to_number` (a phone number of 7 to 15 digits with an optional leading `+`; a SIP URI is refused), `forward_preserve_ani` (defaults to true).
  - **Changed shapes (breaking for callers of the old ones):** `per_tn_overrides` is TN → trunk-group UUID, not an object, and `tn_metadata` is TN → `{ locality, state }`, not batch-wide metadata. The old shapes never matched the API.
  - **Rejected by the tool before calling the API:** an empty `tns`, a non-UUID `default_trunk_id` or `per_tn_overrides` value, an empty `cnam_display_name`, a `forward_to_number` that is not such a phone number, and the all-zero UUID as `idempotency_key`. The API refuses most of these too. It treats an empty `default_trunk_id` as absent and ignores `forward_to_number` unless `routing_type` is forward; the tool refuses both anyway.
  - `routing_type` carries the spec's text: forward and reject do not use the trunk fields, and a trunk id that is not a UUID is still refused.
- `num_release` now sends an `Idempotency-Key` the same way `num_order` does: new optional `idempotency_key` input (UUID, not all zeros), else one generated per call and returned as a second text block. A resend with the same key within 24 hours of a successful release replays that response. Its description follows the spec: `PROVIDER_UPSTREAM_ERROR` replaces `TNIQ_UPSTREAM_ERROR`, plus `ASSIGNMENT_BUSY` (503), `PUBLICATION_UNRESOLVED` (409), `IDEMPOTENCY_IN_PROGRESS` and `IDEMPOTENCY_MISMATCH` (409).
- `num_update_voice` gains `forward_to_number` and `forward_preserve_ani`:
  - `forward_to_number` must be a phone number of 7 to 15 digits with an optional leading `+`; a SIP URI is refused. Omitted or empty, it leaves the stored value unchanged.
  - `forward_preserve_ani` omitted on a switch into forward sets true; a number that already forwards keeps its stored value.
  - Its description now names the spec's errors: `TRUNK_CLASS_MISMATCH`, `TRUNK_UNOWNED`, `CNAM_LISTING_NOT_AVAILABLE`, `TNIQ_ERROR`, `PROVIDER_UPSTREAM_ERROR`, `ASSIGNMENT_BUSY`, `PUBLICATION_UNRESOLVED`.
  - The `cnam_enabled` text is corrected: it is the inbound caller-name dip, not outbound CNAM.
  - `cnam_display_name` is the outbound listing name; an empty string clears it.
  - **Removed (breaking):** `voice_failover_destination`. The WARP API no longer accepts or returns it.
  - `voice_destination` now carries the spec's description: a SIP URI every call is sent to, used as written. Omitted leaves it unchanged; an empty string clears it.
- **Per-number outcomes are always complete.** `num_bulk_order`, `num_bulk_route`, `msg_assign_numbers` and `msg_remove_numbers`:
  - No longer apply the 50-item cut, which used to hide results 51 to 200 of a bulk order. Their JSON block is now single-line instead of indented, so more entries fit, but it is still cut at 40,000 characters; a cut block ends with a `[truncated` note that points at the summary and says what that tool's summary contains.
  - Always add a second text block, a summary built from the full response that is never cut. For the bulk tools: total, succeeded and failed counts, every failed number with its error, every extras outcome (`campaign`, `cnam_dip`, `cnam_listing`, `voice_routing`) that is not `ok` or `queued` with its numbers, and `cnam_listing_operation_id`. For attach: assigned, moved and failed counts, statuses by count, every moved number with the campaign it came from (`moved_from`) or "from another account", and every failed number grouped by reason, `retryable` and message (one line per group, listing its numbers, so a mass failure stays small). For detach: removed and failed counts and every failed number grouped the same way. When the JSON block was cut, the summary ends with "Full results truncated; the summary above is complete."
  - An error result is unchanged: one block, no summary.
  - Elsewhere, a list cut at 50 items now carries `_meta.omitted` and a message saying how many items were left out.
- `num_bulk_route` description names the per-number `trunk_class_mismatch` failure from the spec.
- `msg_assign_numbers` and `msg_remove_numbers` descriptions follow the spec:
  - Attach returns `assigned`, `statuses` (pending until carrier setup completes, then active, or failed), `moved` (`moved_from` / `moved_from_other_account`) and `failed`; each failure carries `reason`, `message` and `retryable`. A failed number is attached again only when its `retryable` flag is true.
  - Detach clears WARP's association even when the registry does not confirm, reporting `upstream_busy` / `upstream_unavailable` (retryable).
  - The full failure-reason lists are named: attach adds `assigned_to_other_campaign`, `ownership_disputed`, `number_sync_error`, `campaign_unavailable_for_number`, `campaign_cnp_mismatch`, `number_not_ready`, `upstream_refused`, `upstream_busy` and `upstream_unavailable`; detach adds `not_on_campaign`, `upstream_busy` and `upstream_unavailable`.
  - `phone_numbers` needs at least one number.
- `msg_list_numbers` description follows the spec: the six `messaging_status` values, the six `setup_*` failure reasons, `retryable`, `ready_at`, `number_type`, `requires_sinch_cnp` and its errors. Its output still shows the first 50 numbers (it has no paging inputs).
- `num_search` follows the spec's toll-free contract:
  - A pattern is matched position by position (`*`, keypad letters, e.g. `855***RING`) and replaces npa, nxx and last_4_prefix.
  - state, city, locality and rate center do not apply.
  - Registry results are a sample of at most 10 (`per_search_limit=10`, `page` has no effect).
  - When the registry cannot be searched, the result is the numbers Ringer holds if there are any, otherwise 503 `PROVIDER_UPSTREAM_ERROR`.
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
