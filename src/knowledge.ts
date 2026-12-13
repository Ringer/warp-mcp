import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export function registerKnowledge(server: McpServer): void {
  server.prompt(
    "warp-guide",
    "Comprehensive guide to the WARP platform APIs — trunking, numbers, porting, messaging, billing, analytics. Load this before answering WARP domain questions.",
    () => ({
      messages: [
        { role: "user" as const, content: { type: "text" as const, text: WARP_KNOWLEDGE } },
      ],
    })
  );
}

export const WARP_KNOWLEDGE = `# WARP Platform API Knowledge Base

WARP (Wholesale Accounting, Routing and Provisioning) is Ringer's carrier-grade SIP trunking and messaging platform. Through this MCP server you manage a customer account on WARP: SIP trunks, DIDs/toll-free numbers, number porting, SMS/10DLC messaging, billing, and CDR analytics. Base API: \`https://api.warp.ringer.tel\`.

NEVER guess customer UUIDs, trunk IDs, telephone numbers, balances, port statuses, or campaign IDs — always query the API. If you need an identifier you don't have, list the parent resource first or ask the user.

---

## Authentication

- Every tool sends \`Authorization: Bearer rk_...\` using the configured WARP API key (\`WARP_API_TOKEN\` env var, or the key \`npx -y warp-mcp@latest login\` saves).
- Keys are made in two places: the WARP customer portal under **Settings → API Keys**, or \`warp-mcp login\` run on the user's own computer, a browser sign-in that makes a key labelled "Created by warp-mcp login" and saves it in \`~/.warp-mcp/config.json\` (\`warp-mcp logout\` revokes it). The \`key_\` tools list, inspect and audit keys but CANNOT create, rotate or revoke them: send users to the portal, or to \`warp-mcp login\` / \`warp-mcp logout\`, for that.
- Test keys are prefixed \`rk_test_...\`; live keys \`rk_...\`. Key secrets are never returned by any endpoint — listings show only prefixes.
- Each key carries a scope set (e.g. \`team:read\`, \`api_keys:read\`). A 401/403 usually means a missing scope or a revoked key. \`acct_list_scopes\` returns the full scope catalog.
- Hosted connectors approved through OAuth (claude.ai, ChatGPT and the like, at \`https://mcp.warp.ringer.tel/\`) never carry \`billing:write\`, whatever the user's role: \`bill_pay\`, \`bill_update_auto_recharge\`, \`bill_set_default_payment_method\` and \`bill_remove_payment_method\` answer 403 \`FORBIDDEN\` there. They need an API key given \`billing:write\` (minted in the portal). Reading billing works through OAuth.
- The key is bound to one customer account. Endpoints like \`/v1/customers/me/...\` operate on that bound customer implicitly; \`NO_ACTIVE_CUSTOMER\` means no active customer is bound to the session/key.

## Response Envelope

Most endpoints wrap responses in a standard envelope:

\`\`\`json
{ "success": true, "data": { ... }, "meta": { "page": 1, "per_page": 50, "total": 213, "total_pages": 5 } }
\`\`\`

Failures:

\`\`\`json
{ "success": false, "error": { "code": "TN_NOT_OWNED", "message": "...", "details": { ... } } }
\`\`\`

- \`error.code\` is a stable machine string (e.g. \`NO_ACTIVE_CUSTOMER\`, \`VALIDATION_ERROR\`, \`TNIQ_ERROR\`, \`CONFLICT\`); \`error.details\` may carry structured context (missing fields, blocked SPID groups, etc.).
- A few endpoints return BARE responses without the envelope: port-out PIN status/set, campaign number attach/detach (per-TN assigned/removed/failed lists), and streamed downloads (invoice HTML, a number operation's results CSV). Binary files (an invoice PDF from \`bill_get_invoice_pdf\`, a port document from \`port_download_document\`) come back as an embedded MCP resource with their own MIME type, up to 10 MB; a larger file is downloaded in the portal.
- \`meta.page\`/\`per_page\`/\`total\` applies to offset-paginated lists. CDR details is NOT one of them — it is keyset/cursor paginated and returns \`data: { items, next_cursor, has_more, limit }\` with no total.
- When HTTP transport itself fails, tools return \`{ _error: true, status, message, body }\` — treat that as an error, not data.
- Tool output shows at most 50 items of any list: a longer list is replaced by \`{ _meta: { total, returned, omitted, has_more, message }, items }\`, which says how many items were left out. The per-number outcome tools (\`num_bulk_order\`, \`num_bulk_route\`, \`msg_assign_numbers\`, \`msg_remove_numbers\`, \`port_execute_transfer\`, \`msg_unlink_brand\`, \`msg_unlink_campaign\`) are exempt from the 50-item limit, but their JSON is still cut at 40,000 characters (it then ends with a \`[truncated\` note). Each of them adds a summary block after the JSON, built from the full response and never cut: the counts, every failed number with its error (attach and detach group failures by reason, \`retryable\` and message, listing the numbers of each group; attach also lists each moved number with the campaign it came from), for the bulk tools every extras outcome that is not ok or queued, for a transfer every number not transferred by reason, and for an unlink \`left\`. When the JSON was cut, the summary ends with "Full results truncated; the summary above is complete." Read the summary for outcomes; read the JSON only for detail. Every row a tool fetches is reachable: list tools that page by number or cursor cap their own page size at 50 (the API often allows more); list tools whose API returns the whole list page it themselves (\`page\`, \`per_page\` up to 50, with a \`pagination\` block giving total and total_pages); and tools whose result holds long lists (an invoice's lines, a port's number records per carrier group, a port preview's rows, a number operation's list_summary) take \`list_page\` and \`list_per_page\` (1-50, default 50): every list longer than list_per_page is cut to one page and list_page picks it (each cut list carries \`_meta\` with list_page, list_pages and list_per_page; an item of a cut list is shown whole). If such a result is still cut at 40,000 characters, the cut note names the list and item, and the list_per_page and list_page range that shows every item with no cut in the fewest calls (or says that even list_per_page 1 does not fit): call again with exactly those. \`port_get_request\` also takes \`carrier_group\` (a number: the group's 1-based position in groups; a string: its losing SPID) to show one carrier group alone, its numbers paged by list_page and list_per_page; when it is cut without carrier_group, the note names whichever of two plans shows every number in fewer calls: one list_per_page and list_page range for the whole port, or, when no single list_per_page fits or one group at a time takes fewer calls, the carrier_group, list_per_page and list_page values per group. A port's customer_actions are always shown whole, as single-line JSON, in their own block after the JSON (port_get_request, port_submit_request, port_respond_action). Write answers that are not repeatable point to the read tool for the rest: a number operation's list_summary through \`num_op_get\`, cards through \`bill_list_payment_methods\`. A page of large records can still pass 40,000 characters: ask for a smaller \`per_page\`.
- \`TNIQ_ERROR\` / \`PROVIDER_UPSTREAM_ERROR\` / \`GATEWAY_UNAVAILABLE\` mean an upstream provider (TNIQ or another number provider, TCR, PDF renderer) failed — usually transient; retry or report, do not "fix" the request. Retry a number order only with its original Idempotency-Key.
- Some destructive/sensitive operations (trunk delete/update, credential create/rotate, port submit/cancel/activate, port-out PIN set, LOA generation) require step-up MFA on the session. If such a call is rejected for auth reasons, the user may need to complete the action in the portal.

---

## Tool Group Map

| Prefix | Source | What it covers |
|--------|--------|----------------|
| \`warp_status\` | account.ts | Connectivity/auth sanity check — run first when anything fails |
| \`acct_\` | account.ts | Account capacity (CPS/channel ceilings), prepaid balance, live utilization, scope catalog |
| \`net_\` | account.ts | WARP network facts: ingress SIP servers to point trunks at, vendor/origination IPs to allowlist |
| \`key_\` | account.ts | API key metadata + audit trails (read-only; minting is portal-only) |
| \`cdr_\` | analytics.ts | Call detail records: cursor-paginated details, statistics, time-bucketed trends, async CSV export |
| \`bill_\` | billing.ts | Balance snapshot, ledger journal and per-SKU statement, invoices (list/get/HTML/PDF), saved cards, card payments and receipts, prepaid auto-recharge |
| \`trunk_\` | trunks.ts | SIP trunk group CRUD, digest credentials, IP ACLs, dispatcher endpoints, live throttle state |
| \`num_\` | numbers.ts, number-operations.ts | Number inventory: search, pricing, assign/order, voice + SMS config, metadata, release, port-out PIN; previewed bulk changes and guarded single-field edits (\`num_op_\`) |
| \`port_\` | porting.ts | Port-in lifecycle: preview, draft, TNs, carrier details, LOA (generate or upload), documents, submit, customer actions, progress, activate; on-net transfers; TIN/EIN checks |
| \`msg_\` | messaging.ts | Messages (send/list/get/stats) and 10DLC compliance: brands, campaigns, shared records (access requests, claims, unlink), number attachment and readiness, MNO status, reference data |
| \`team_\` | team.ts | Team members, roles, custom role management, pending invitations, HubSpot contacts for invites |

When to reach for each:
- **Account questions** ("what's my capacity / balance / who am I") → \`acct_\`.
- **"What IPs do I configure?"** → \`net_get_ingress_ips\` (where the customer sends SIP) and \`net_get_vendor_ips\` (what the customer must allowlist for traffic FROM WARP).
- **Call quality / volume / "why did my call fail"** → \`cdr_\`.
- **Money** → \`bill_\` (billing balance includes credit limit and suspension flag; \`acct_get_balance\` is the simpler prepaid-only view). Card payments charge a real card: confirm amount and card with the user first.
- **Voice connectivity setup** → \`trunk_\` + \`net_\`.
- **Getting numbers** → \`num_\` (new inventory) or \`port_\` (bringing numbers from another carrier).
- **Texting** → \`msg_\` — but 10DLC registration comes before any send.
- **Access control** → \`team_\` (roles/members) and \`key_\` (API keys). Team and key tools take a customer UUID path param — get it from the user's context or key audit, never invent one.

---

## Tool Groups in Detail

### warp_status + acct_ / net_ / key_ — Account, Network, API Keys

- \`warp_status\` — verifies the API is reachable and the key authenticates. Run it FIRST when any other tool errors; it distinguishes "no key configured" from "key rejected" from "API down".
- \`acct_get_capacity\` — the account's capacity ceilings, per number-class × per direction (CPS and channels). Trunk-level capacity must fit under these.
- \`acct_get_utilization\` — aggregate configured capacity vs live concurrent usage across all trunk groups.
- \`acct_get_balance\` — prepaid balance + currency only. POSTPAID accounts always show prepaid_balance=0 here.
- \`acct_list_scopes\` — the full platform scope registry grouped by category (requires \`team:read\`). Use it when building custom roles or diagnosing a FORBIDDEN error.
- \`net_get_ingress_ips\` — the customer-facing SIP edge (UDP/TCP/TLS hosts, IPs, ports) a trunk should be pointed at.
- \`net_get_vendor_ips\` — WARP's egress/origination IPs the customer must allowlist for symmetric SIP signaling. Both net_ tools are static platform facts — safe to call any time.
- \`key_list\` / \`key_get\` — key metadata and scopes (never the secret, only prefixes). \`include_revoked=true\` shows revoked keys too.
- \`key_get_audit\` (one key) / \`key_get_audit_all\` (all keys) — the most recent 100 audit events (create/rotate/revoke/auth activity), paged by the tool (page, per_page up to 50). Useful for "when was this key last used" and for recovering the customer UUID tied to the current key. All key_ tools require the \`api_keys:read\` scope.

### cdr_ — Analytics

- \`cdr_get_details\` — CDRs newest-first with direction/disposition/ani/dni filters. The primary investigation tool. **Cursor-paginated**: \`limit\` (1–50, default 50) and an opaque \`cursor\`; the response carries \`items\`, \`next_cursor\`, \`has_more\`, \`limit\`. The 50-row cap is this tool's own — the WARP API accepts up to 1000 for direct HTTP callers, but a tool page larger than what the response can display would let \`next_cursor\` skip the difference. Page forward by passing \`next_cursor\` back as \`cursor\`, and stop when \`has_more\` is false. There is no page number and no total count. An unrecognised cursor is a hard INVALID_CURSOR error, never a silent restart at page 1.
- \`cdr_get_statistics\` — aggregated metrics for a range (volumes, ASR/ACD-style aggregates). This is where totals come from now that details has no total.
- \`cdr_get_trends\` — time-bucketed aggregates for charts; granularity hour | day | week (default day). INVALID_GRANULARITY on anything else.
- \`cdr_export_csv\` — **asynchronous**: it enqueues an export job (at most 93 days per export, at most 3 exports per account pending or running at once; a capped file ends with a TRUNCATED marker line, so narrow the range), polls it for up to 45s, and returns a signed download URL valid 24h. It never returns CSV text — hand the URL to the user. If the job is still running when the poll budget runs out the tool returns \`{ status, job_id }\`; call it again with that \`job_id\` to resume waiting on the SAME job rather than queueing a second export. A \`done\` job can be re-polled by job_id at any time to mint a fresh 24h link.
- Every date-ranged cdr_ tool takes start_date/end_date (YYYY-MM-DD, end inclusive) and \`tz_offset_minutes\`. Errors: INVALID_DATE, INVALID_CURSOR, CDR_QUERY_TOO_BROAD (422 on details: narrow the date range), CDR_QUERY_FAILED, RATE_LIMITED (3 exports running), CDR_EXPORT_FAILED, EXPORT_TIMEOUT, CDR_EXPORT_UNAVAILABLE.

### bill_ — Billing

- \`bill_get_balance\` — the full balance snapshot: current balance, credit limit, available, suspension flag, currency. Prefer this over acct_get_balance for "can this account make calls" questions.
- \`bill_list_ledger\` — journal, newest first, paged with page and per_page (up to 50). The API returns at most the 500 most recent entries and has no date filter, so page × per_page may not exceed 500; older periods are reachable only as totals in \`bill_get_ledger_statement\`.
- \`bill_list_invoices\` — newest period first. \`bill_get_invoice\` — one invoice in full: header, lines, tax lines, payment applications (404 when not owned by this customer).
- \`bill_get_invoice_html\` — branded HTML invoice document; \`bill_get_invoice_pdf\` — the same invoice as a PDF (an embedded resource).
- \`bill_get_ledger_statement\` — the ledger rolled up per SKU for a date range (from/to): read this before the journal, which at real volume is thousands of sub-cent rows.
- Cards and payments: \`bill_get_payments_overview\` (whether card payments are available, the fee, saved cards, auto-recharge), \`bill_list_payment_methods\`, \`bill_set_default_payment_method\`, \`bill_remove_payment_method\` (pass new_default when removing the default), \`bill_list_payments\` / \`bill_get_payment\` / \`bill_get_payment_receipt\`. Adding a card is portal-only: the card form sends the number straight to the card vault and never through WARP.
- \`bill_pay\` CHARGES A REAL CARD: amount is a dollar string ("100.00") excluding the 2.5% card fee, which is added; with invoice_id it pays that invoice first. It always sends an Idempotency-Key (yours or a generated one, returned): retry an unknown outcome with the same key, never a new one. status processing means do not pay again. Needs an API key with billing:write; OAuth connectors cannot pay.
- \`bill_get_auto_recharge\` / \`bill_update_auto_recharge\` — prepaid auto-recharge: when the balance falls below threshold, the default card is charged amount (dollar strings). An update always sends enabled (to change only threshold or amount, send the current enabled value); threshold and amount are required when enabled is true.

### trunk_ — SIP Trunks

- CRUD: \`trunk_list\` (includes IP ACL entries), \`trunk_get\`, \`trunk_create\`, \`trunk_update\`, \`trunk_delete\` (+ \`trunk_get_cascade_preview\` before delete).
- \`sip_config\` on create/update is the published CustomerTrunkSIPConfig (codecs, dtmf_mode, caller-ID and header modes, session timers, limits); other keys are refused. Create/update also take \`inbound_dnis_format\` (national | cc_national | e164: how the called number is presented on inbound calls) and \`options_ping_enabled\`; update takes \`enabled\` and \`host_only\` (reachable only at the trunk's own address, \`ingress_hosts\`). Name 3-100 characters, channels 0-100000, CPS 0-10000.
- Credentials (digest auth): \`trunk_list_credentials\` (enriched with live registration_count and active_call_count; never returns password/HA1), \`trunk_create_credential\`, \`trunk_rotate_credential\`, \`trunk_update_credential\` (enable/disable), \`trunk_delete_credential\` (idempotent, cascades Redis + Kamailio usrloc removal).
- Registrations: \`trunk_list_credential_registrations\` shows live Kamailio usrloc bindings; \`trunk_revoke_registration\` evicts one contact. \`trunk_list_credential_calls\` exists but the dialog-tracking store is not yet live — it currently always returns an empty array; do not conclude "no active calls" from it (use throttle-state counters instead).
- Endpoints: \`trunk_list_endpoints\` / \`trunk_get_endpoint\` / \`trunk_create_endpoint\` / \`trunk_update_endpoint\` / \`trunk_delete_endpoint\`. priority (1-10) + weight (1-100) drive failover and load balancing; at most 8 endpoints per trunk (422); 207 = saved but the sync to the SIP edge was deferred.
- IP ACL: \`trunk_list_ips\` / \`trunk_add_ip_acl\` / \`trunk_update_ip_acl\` / \`trunk_delete_ip_acl\`. An entry is \`ip_address\`: an address or CIDR range, IPv4 /24-/32 or a single IPv6 address. A bad entry is VALIDATION_ERROR with \`details.reason\` (invalid_address, ipv4_in_ipv6_form, range_too_wide, ipv6_range_not_supported, netmask_conflict, not_network_address with \`suggested\`). One address may serve several of your trunks only when their number classes do not overlap and they use the same authentication; otherwise 409 CONFLICT with \`details.reason\` other_account | auth_type_mismatch | ambiguous and \`conflicts[]\` carrying \`resolutions\`.
- \`trunk_get_throttle_state\` — configured caps + live CPS/channel counters (Redis). Null counters + counters_available=false is a read failure, still HTTP 200.

### num_ — Numbers

- \`num_search\` searches UPSTREAM purchasable inventory; the num_ list tool lists numbers the customer already OWNS (filters: status active|held|released|all, type did|tfn, search, voice_configured, sms_configured). Don't confuse the two.
- Held numbers (assigned but not routed) become active by routing them to a trunk (voice config or bulk-route).
- \`num_list\` pages by page/size (size up to 50) with total_elements, and sorts by sort_by (tn, friendly_name, number_type, voice, sms, cnam_enabled, e911_enabled, cnam_display_name, acquired_at) and sort_order. \`num_get_pricing\` gives your monthly price for a local DID and a toll-free number before you buy.
- Number operations (\`num_op_\`): a bulk change runs in two steps. \`num_op_preview\` takes a \`selection\` ({mode:explicit,assignment_ids}, {mode:all_matching,filters,excluded_assignment_ids} or {mode:list,tns}) and an \`action\` (set_cnam, clear_cnam, set_lookup, set_trunk, release) and changes nothing; it returns total, eligible and per-state counts and expires_at. \`num_op_submit\` then runs it (a release needs \`confirm_count\` equal to eligible, and is irreversible: confirm with the user). Follow with \`num_op_get\`, \`num_op_list_items\` (per-number state, reason_code, retryable) or \`num_op_get_results_csv\`; \`num_op_retry_preview\` previews the retryable failures again. \`num_op_capabilities\` says whether changes and release are available and the largest selection (max_matching). A single-field edit reads the field with \`num_op_get_edit_state\` and passes its token to \`num_op_edit\`; a FIELD_CHANGED refusal means read again. Submit and edit send an Idempotency-Key (yours or a generated one, returned).
- Bulk number orders (\`num_order_\`): many local (did) or toll-free (tfn) numbers, bought in the background. Read the per-order limit from \`num_order_capabilities\` (max_quantity; it changes, never assume it). \`num_order_quote\` has no side effects and holds nothing: show the user deliverable (with up_to true a ceiling, not a promise), the setup and monthly totals, monthly_from, blockers and configuration_problems. WARP picks numbers by criteria: a did order needs npa, rate_center with state (include_nearby adds rate centers within 50 miles), or lata; a tfn order takes prefix or pattern, not both. \`numbers\` pins up to 100 numbers you chose (from \`num_search\`, with \`provider_by_tn\`), counted in quantity and bought first; one that cannot be bought is never replaced. \`configuration\` (routing, cnam_lookup, caller_name, label, campaign_id) is applied to each number as it arrives; a campaign needs messaging:campaigns:write. \`num_order_submit\` needs confirm_count equal to quantity (confirm the count with the user) and sends an Idempotency-Key (yours or a generated one, returned); on an unknown outcome resend the same arguments and key, which returns the original order. One order per type that picks numbers can be in progress (ORDER_IN_PROGRESS). The customer pays only for numbers delivered: setup as each is delivered, monthly from monthly_from; never describe an unknown outcome as not charged. Follow with \`num_order_get\` (delayed = slower than usual, nothing to do; stalled = no progress for six hours, WARP has been alerted; walk list_page before passing numbers.next_cursor). configuration_status needs_attention means a setting failed on some numbers: fix the cause, then \`num_order_retry_configuration\`, or replace the configuration with \`num_order_set_configuration\` ({} clears it; up to 30 days after the order finished). \`num_list\` with order_id lists an order's numbers, and with configuration needs_attention the numbers whose setting failed. \`num_order_cancel\`: numbers already being added finish and are billed; the rest are given back. \`num_order_numbers_csv\` lists delivered numbers with picked_by.
- Voice config is where E911 and CNAM live — a number without e911 configured cannot legally carry outbound emergency-capable service; flag it when provisioning voice.
- Per-TN errors: TN_NOT_OWNED (you don't own it), POI_LOCKED (release blocked), TRUNK_UNOWNED (whole-request 403 when routing to someone else's trunk).
- Ordering one number (\`num_order\`) buys TNIQ numbers only: a \`num_search\` candidate whose \`provider\` is INTELIQUENT is bought with \`num_bulk_order\` and \`provider_by_tn\`. Outcomes: TN_ALREADY_OWNED (409: the number is already on your account, bought under another request; nothing was bought again), TN_ALREADY_ASSIGNED (409: the number is held elsewhere, not on your account), TN_UNAVAILABLE, PROVIDER_UPSTREAM_ERROR, IDEMPOTENCY_IN_PROGRESS (409: the same Idempotency-Key is still running; retry shortly with the same key), IDEMPOTENCY_MISMATCH (409: this Idempotency-Key already completed a different request in the last 24 hours, for another number or with a different body; nothing was done), INTERNAL_ERROR (500: the number was not assigned, or was bought but could not be confirmed on the account and may still be held upstream; a resend with the same Idempotency-Key is safe and never buys it twice; you are only billed for numbers on your account).
- Ordering in bulk (\`num_bulk_order\`), per-number \`error\`: \`already_owned\` (already on your account; not bought again), \`already_reserved\` (held elsewhere, not on your account), \`unconfirmed\` (bought, but WARP could not confirm it on your account; it was kept, not given back, so check your numbers before ordering it again), \`mirror_write_failed\` (bought but could not be recorded, and was given back), \`not_returned\` (bought, could not be recorded, and giving it back failed too: not on your account but may still be held for you upstream; support reconciles it, and you are only billed for numbers on your account). Other per-number errors exist (for example \`trunk_unowned\`). The bulk tools (\`num_bulk_order\`, \`num_bulk_route\`) add a summary block after the JSON that is never cut: the counts, every failed number with its error, and every extras outcome (campaign, cnam_dip, cnam_listing, voice_routing) that is not ok or queued, with its numbers. Never tell a user an \`unconfirmed\` or \`not_returned\` number was not bought or was returned.
- Bulk whole-request errors: INVALID_REQUEST, MISSING_IDEMPOTENCY_KEY, INVALID_IDEMPOTENCY_KEY, TRUNK_UNOWNED (403 on default_trunk_id), TRUNK_CLASS_MISMATCH (409: a number would be routed to a trunk whose number classes exclude it — toll-free without TOLLFREE, geographic without INTERSTATE, INTRASTATE or LOCAL; nothing is procured; details tn, trunk_name, missing_class), IDEMPOTENCY_IN_PROGRESS (409: the same key is still running; retry shortly with the same key and the finished result replays), IDEMPOTENCY_MISMATCH (409: this Idempotency-Key already completed a request with a different body in the last 24 hours; nothing was bought).
- Bulk inputs: the keys of \`per_tn_overrides\` (TN → one of your trunk UUIDs), \`tn_metadata\` (TN → { locality, state }) and \`provider_by_tn\` (TN → TNIQ | INTELIQUENT, copied from each number's \`num_search\` \`provider\`) must be written exactly as in \`tns\`; a provider key written differently silently defaults that number to TNIQ. A same-key resend after an interrupted request reports already-bought numbers ok and applies \`campaign_id\` to them again. With \`routing_type\` forward, \`forward_to_number\` is required and must be a phone number of 7 to 15 digits with an optional leading "+" (a SIP URI is refused with 400 INVALID_REQUEST before any number is bought), and \`forward_preserve_ani\` defaults to true.
- Releasing (\`num_release\`) also sends an Idempotency-Key (pass \`idempotency_key\`, or the tool generates one and returns it): a resend with the same key within 24 hours of a successful release replays that response. Errors: TN_NOT_OWNED, POI_LOCKED, PROVIDER_UPSTREAM_ERROR, ASSIGNMENT_BUSY (503 with Retry-After), PUBLICATION_UNRESOLVED (nonretryable 409), IDEMPOTENCY_IN_PROGRESS (409: the same key is still running; retry shortly), IDEMPOTENCY_MISMATCH (409: the key already completed a different request in the last 24 hours, for another number or with a different body; nothing was done).
- Forwarding a number (\`num_update_voice\` with \`voice_routing_type\` forward): \`forward_to_number\` must be a phone number of 7 to 15 digits with an optional leading "+" (the country code is not checked); a SIP URI is 400 INVALID_REQUEST. Switching to forward needs one in the request or already stored. Omitted or empty, it leaves the stored value unchanged (switch routing away from forward to stop forwarding). \`forward_preserve_ani\` keeps the original caller's number (true) or presents your called number (false); omitted when switching into forward it is set true, omitted on a number that already forwards it keeps its stored value.

### port_ — Porting

- The port request object is dual-sourced: a WARP mirror row + the live TNIQ project. Reads reconcile them; statistics reads opportunistically refresh the WARP snapshot.
- Documents: list (filter by doc_type or tn), upload a BILL, CSR or OTHER file (\`port_upload_document\`), download (an embedded resource), delete. An LOA is per SPID group: \`port_generate_loa\` renders one, \`port_upload_loa\` uploads a signed one (signer_name, signed_at); either supersedes the group's previous LOA.
- After submission the port may publish \`customer_actions\` (in \`port_get_request\`): answer each with \`port_respond_action\`, using exactly its \`allowed_response\` (UPLOAD_REPLACEMENT_DOCUMENT + document_id, UPDATE_FIELDS + fields, CHANGE_DUE_DATE + desired_due_date, ACKNOWLEDGE + acknowledged true).
- \`port_validate_request\` is deprecated: adding TNs already starts validation; use \`port_revalidate_tns\` to revalidate.
- Notes have visibility: customers may only post and see "customer" notes; "internal" is operator-only.
- History = tenant-scoped audit timeline, newest first. Progress/statistics/error-groups are live TNIQ reads.
- Error remediation loop: error-groups → auto-fix (optionally scoped) → revalidate → resubmit. Cancel, activate, resubmit and revalidate take an optional \`tns\` subset.

### msg_ — Messaging and 10DLC

- Message sending/reading: \`msg_send\`, plus list/get/stats. Brand and campaign objects come back as snake_case TCR objects, but the create/update tools take the camelCase payload the API binds (displayName, legalName, entityType, brandId, useCase, messageFlow, sampleMessages, ...); snake_case input would be silently dropped.
- Brand tools: list/create/get/update (full PUT replace)/delete, link-by-TCR-ID, lookup-by-TCR-ID (works without the brand being in this account).
- Campaign tools: list (filter by brand_id)/create/get/update/resubmit, CNP election, nudge (202), MNO status, sharing status, number attach/detach/list. \`msg_list_campaign_numbers\` items are objects: phone_number (E.164); assigned_at, when the number was added to the campaign; messaging_status, failure_reason and retryable, with the same values and meaning as on the messaging numbers list (only active numbers can send), or messaging_status unknown when no attach of the number to this campaign is recorded; ready_at, when carrier setup was confirmed (null until then). assigned_at and ready_at are RFC 3339 date-times or null; WARP began recording them on 25 November 2026, so assigned_at is null for numbers attached before then, and for a number active before then ready_at may be null or the later date WARP first confirmed it. \`is_active\` is always true (every listed number is on the campaign) and is kept for older clients: read messaging_status, never is_active, for whether a number can send.
- Shared records: a brand or campaign another WARP account already holds can be linked by request (202 + a pending access request). The holder sees requests with \`msg_list_brand_access_requests\` / \`msg_list_campaign_access_requests\` / \`msg_list_claim_requests\` and answers with \`msg_grant_claim_request\` / \`msg_deny_claim_request\`; a claimant leaves with \`msg_unlink_brand\` / \`msg_unlink_campaign\`. Records carry \`sharing\` (role primary or claimant).
- Reference data (no side effects, safe to call freely): carriers (MNOs), DCAs/CNPs, entity types, use cases, use-case requirements, verticals, throughput estimate. Some are served from a static WARP-maintained fallback when the backend is unavailable.
- Errors: TNIQ_VALIDATION (400 — fix the payload) vs TNIQ_ERROR (502 — upstream failed, retry/report).

### team_ — Team and Roles

- Members: list (alphabetical by email), remove (invalidates their sessions; you cannot remove yourself), set role.
- Roles: list (system + customer-owned), get, create, update, delete, duplicate. System roles are immutable and cannot be deleted; a role still assigned to users cannot be deleted (CONFLICT).
- No privilege escalation: every scope you grant (create/update/duplicate/assign) must be held by the caller — SCOPE_NOT_GRANTABLE otherwise. Superadmin scopes are never grantable.
- Scope-change updates fan out session invalidation to affected users.
- Invitations: \`team_list_invitations\` (pending, unexpired) and \`team_revoke_invitation\`; \`team_list_hubspot_contacts\` lists the linked HubSpot company's contacts. Sending an invitation is portal-only.
- Read ops need \`team:read\`; writes need \`team:write\`.

---

## Workflow 1: Provision a New SIP Trunk

1. \`acct_get_capacity\` — check the account's per-direction CPS/channel ceilings. Trunk creation is rejected if the sum of trunk capacities would exceed account ceilings.
2. \`trunk_create\` — name, \`auth_type\` (\`IP_ACL\` | \`DIGEST\` | \`EITHER\` | \`BOTH\`), per-direction \`capacity_cps_*\` / \`capacity_channels_*\`. A CPS of 0 means "direction disabled" (calls in that direction get 503 + Retry-After).
3. Authentication material, depending on auth_type:
   - IP-based: \`trunk_add_ip_acl\` with the customer's source address or range in \`ip_address\` (IPv4 /24-/32, or one IPv6 address).
   - Digest: \`trunk_create_credential\` with a username. **The plaintext password is returned exactly once** — relay it to the user immediately; it cannot be retrieved later (only rotated via \`trunk_rotate_credential\`, which also returns the new password exactly once).
4. For outbound-from-WARP delivery (DID termination to customer gear): \`trunk_create_endpoint\` with host/port/transport (or raw_uri), priority and weight for failover/load-balancing. A 207 response means the Kamailio sync was deferred — the endpoint is saved but may take a moment to go live.
5. \`net_get_ingress_ips\` — give the user the WARP SIP edge (UDP/TCP/TLS hosts + ports) to point their PBX/SBC at.
6. \`net_get_vendor_ips\` — the user must allowlist these WARP origination IPs in their firewall for symmetric SIP signaling.
7. Verify: \`trunk_get_throttle_state\` (live CPS/channel counters) and, for digest trunks, \`trunk_list_credential_registrations\` to confirm the customer device registered.

Trunk lifecycle cautions:
- Before \`trunk_delete\`, run \`trunk_get_cascade_preview\` — it reports src_ips, routed TNs, live active_calls, and CDR count. Delete is rejected with CONFLICT while calls are live (drain first) or when CDRs reference the trunk (disable instead of delete).
- Disabling a credential (\`trunk_update_credential\` enabled=false) tears down its registrations but does NOT terminate in-progress dialogs.
- \`trunk_update\` silently ignores POI assignment (admin-only field).

## Workflow 2: Acquire and Configure a Number

1. \`num_search\` — search purchasable inventory by NPA/NXX, state, city, rate center, digit pattern, or last-4 prefix. \`type\` defaults to \`did\`; use \`tfn\` for toll-free. Each candidate names its \`provider\`. Toll-free: state, city, locality and rate center do not apply; a pattern is matched position by position from the first digit (\`*\` any digit, letters as keypad digits, e.g. \`855***RING\`) and replaces npa, nxx and last_4_prefix. Numbers Ringer already holds come first; the toll-free registry adds at most 10 per search, and a response carrying \`per_search_limit=10\` is a sample, not the available stock (\`page\` has no effect, and repeating the search usually returns other numbers).
2. \`num_order\` (assign) — procure one TN. THIS COSTS MONEY. Every order carries an \`Idempotency-Key\` (UUID) that identifies the purchase: pass \`idempotency_key\`, or the tool generates one and returns it in its result. To retry the same order (interrupted request, timeout, IDEMPOTENCY_IN_PROGRESS, or a 500), call again with the same tn, arguments and key: if the number was bought under that key you get that number's record, and it is never bought twice; a new key is a new order. For up to 200 TNs at once use \`num_bulk_order\`: it REQUIRES a UUID Idempotency-Key (resend the same body with the same key after an interrupted request), and per-TN failures do not abort the batch — always inspect the per-TN results. Bulk orders can also set batch voice routing (\`routing_type\` trunk | forward | reject, \`per_tn_overrides\` = TN → trunk UUID), pass each number's search \`provider\` in \`provider_by_tn\`, and apply best-effort extras (\`cnam_enabled\`, \`cnam_display_name\`, \`campaign_id\`) whose outcomes land in each result's \`extras\` map.
3. Voice config — update the number's voice configuration: \`trunk_id\` (which trunk receives inbound calls), \`voice_destination\` (a SIP URI every call is sent to, used as written and ahead of the trunk's endpoints and registered devices when routing is trunk or unset; not checked when saved, so a value that cannot be read as a SIP URI fails every call (503 when it has no scheme); an empty string clears it, and a number with no trunk then has no delivery and calls are refused), \`voice_routing_type\` (forward with \`forward_to_number\`, a phone number only, and \`forward_preserve_ani\`), E911 (\`e911_enabled\` + \`e911_address_id\`), and CNAM (\`cnam_enabled\` + \`cnam_display_name\`). To point many held numbers at one trunk, use the bulk-route tool (up to 200 TNs → one trunk).
4. SMS config — update the number's SMS configuration: inbound webhook URL + secret, fallback URL, MMS toggle. Note: SMS config alone does NOT make the number sendable — it must also be attached to an approved 10DLC campaign (Workflow 4).
5. Housekeeping: update friendly_name/description metadata; release returns a number to inventory (rejected with \`POI_LOCKED\` if the TN is a POI fallback ANI).

Port-out protection: each number can carry a customer-chosen 4–10 digit port-out PIN (set/get/clear via the \`num_\` PIN tools; set/clear require step-up MFA). The PIN status response is bare (\`{ set, locked_until? }\`), not enveloped. This PIN is what authorizes on-net transfers and protects against unauthorized port-outs.

## Workflow 3: Port-In Lifecycle

1. **Preview** (optional but recommended): \`port_\` preview takes a free-form TN list, runs a Telique-backed portability check, and groups TNs by current losing-carrier SPID. No project is created.
2. **Create draft**: \`port_create_request\` (optional name, required desired_due_date; too soon for the losing carrier is PORT_WINDOW_VIOLATION with \`error.details.earliest_date\`). This creates a TNIQ project plus a WARP mirror row.
3. **Add TNs**: the add-TNs tool normalises a free-form list and uploads it to the project, which starts validation. Revalidate (\`port_revalidate_tns\`) after fixing details.
4. **Carrier group details**: for each losing-carrier SPID group, apply account details (end-user name, business name, BTN and service address are required; account number, PIN, losing carrier name). Group membership is recomputed from live TNIQ data — you supply details per SPID, not per TN.
5. **Documents**: \`port_upload_document\` accepts BILL | CSR | OTHER (max 25MB). The LOA is per SPID group: upload a signed one with \`port_upload_loa\`, or generate a WARP-branded one with \`port_generate_loa\` (requires attestation=true, authorizing party, losing carrier, and signer fields; step-up MFA; after submission only when the port asks for a replacement document).
6. **Submit**: the submit tool sends the port to NPAC. Gated on every off-net SPID group having a current LOA — a 409 with \`error.details.reason = "loa_required"\` lists the uncovered groups (\`missing\` or \`stale\`). Step-up MFA required.
7. **Customer actions**: after submission the port may ask you for something (\`customer_actions\` in \`port_get_request\`, each with an \`allowed_response\`). Answer each with \`port_respond_action\`.
8. **Track**: progress (live TNIQ snapshot), statistics, error-groups, history (audit timeline), notes. On validation errors, try auto-fix (optionally scoped to an error group or TN subset) then resubmit — resubmit is only valid from an error/rejection/exception state.
9. **FOC and activation**: once the losing carrier confirms, TNs get a FOC date. Activate manually post-FOC (step-up MFA), or set the auto-activation policy: \`DISABLED\` | \`ASAP\` | \`SCHEDULED\` (scheduled_at required for SCHEDULED). Getting the port request reconciles ACTIVATED TNs into number inventory automatically.
10. **Changes**: supplement (SUP_DDD) changes the desired due date pre-activation; cancel (step-up MFA) is gated on the project being cancellable; a draft with zero submitted TNs can be deleted outright.

**On-net transfers** (both parties on WARP) skip NPAC entirely: the transfer-preview tool reports which TNs are on-net and eligible; the transfer tool executes per-TN, authorized by each number's port-out PIN. Items succeed/fail independently at HTTP 200 — check per-TN reasons (\`invalid_pin\`, \`pin_locked\`, \`poi_locked\`, \`not_in_warp_inventory\`, \`already_yours\`, ...).

**Entity verification** during port-in: the \`port_\` TIN/EIN tools (TinComply) validate EIN format, look up companies by EIN or by name+address, and verify TIN↔company-name matches with the IRS.

## Workflow 4: 10DLC Messaging Setup

US A2P SMS from local numbers legally requires TCR (The Campaign Registry) registration BEFORE sending. Order matters:

1. **Brand**: \`msg_create_brand\` — registers the business identity with TCR (legal name, EIN, entity type, vertical). Use the reference tools for valid entity types and verticals. If the business already has a TCR brand (registered elsewhere), link it by TCR brand ID instead of re-registering, or look it up directly by TCR ID first.
2. **Vetting / throughput**: the brand's trust score drives carrier throughput. The throughput-estimate tool converts a trust score + vetted flag into messages/sec, daily cap, and a recommendation.
3. **Campaign**: \`msg_create_campaign\` under the brand — declares the use case (MARKETING, 2FA, ...), sample messages, and opt-in/opt-out handling. Check the use-case-requirements tool first: sample counts, opt-in rules, and approval difficulty vary by use case.
4. **CNP election and review**: elect a Connectivity Partner (DCA) for the campaign, then track per-carrier approval with the MNO-status tool and CNP sharing status. Use nudge to prompt a stalled CNP re-review; resubmit after fixing a rejected campaign.
5. **Attach numbers**: attach owned TNs to the approved campaign (\`msg_assign_numbers\`). The messaging registry is asked first; WARP records the local association for a number only when the registry accepts it. The response is NOT the standard envelope: \`assigned\` lists every accepted number; \`statuses\` maps each one to the messaging status written (a newly attached number is pending until carrier setup completes, then active, or fails; a number that is already active stays active); \`moved\` lists accepted numbers the registry moved from another campaign (\`moved_from\` is shown only when that campaign is yours; otherwise \`moved_from_other_account\` is true); \`failed\` lists every number not attached, each with \`reason\`, a human-readable \`message\` and \`retryable\`. A failed number is retried by attaching it again only when its \`retryable\` flag is true. For a number that failed to attach, the flag is on its \`failed\` entry, and the tool's summary block lists every failed number under its reason and flag. For a number that attached but failed carrier setup later, the flag is in \`msg_list_numbers\` (paged with page and per_page, up to 50) and in \`msg_list_campaign_numbers\`. A number on another account's campaign that you hold is taken off that campaign and attached, when that account no longer holds the number; that campaign is never named. Attach failure reasons: not_found, not_owned, lookup_error, write_error, assigned_to_other_campaign, ownership_disputed, number_sync_error, campaign_unavailable_for_number, campaign_cnp_mismatch, number_not_ready, upstream_refused, upstream_busy, upstream_unavailable.
   Detaching (\`msg_remove_numbers\`) clears WARP's local association for each owned number that names the campaign, so the number stops sending, even when the registry is busy or does not confirm the removal; those numbers come back in \`failed\` as upstream_busy or upstream_unavailable (retryable), and trying again finishes the removal at the registry. The response is \`removed\` and \`failed\` lists (NOT the standard envelope). Detach failure reasons: not_found, not_owned, lookup_error, write_error, not_on_campaign, upstream_busy, upstream_unavailable. The messaging-numbers listing (\`msg_list_numbers\`) shows every active number with its campaign/brand association, messaging status, MMS flag and webhook state. \`messaging_status\` is one of pending, active, failed, suspended, quarantined or rejected (empty when no campaign is attached); only active numbers can send. A failed number carries \`failure_reason\` (setup_registry_failed, setup_carrier_failed, setup_registry_removed, setup_not_listed, setup_timeout, setup_failed) and \`retryable\` (true only when attaching it again can succeed; when false, contact support). \`ready_at\` is when carrier setup was confirmed, or null. \`number_type\` is did or tfn; \`requires_sinch_cnp\` marks a number that can be added only to a campaign whose CNP is Sinch.
6. **Send**: \`msg_send\` — \`from\` MUST be an account-owned number enrolled in an APPROVED campaign, or the request is rejected. \`to\` in NANP/E.164 (e.g. "13125551212"). Encoding (GSM-7 vs UCS-2) and segment count are computed automatically. Supply an Idempotency-Key to make retries safe (repeat returns the original message with 200 instead of a duplicate 201). \`status_callback\` receives delivery webhooks (queued → sent → delivered/failed).
7. **Monitor**: list/get messages (filter by direction and status) and message stats (totals + per-campaign breakdown).

Inbound SMS is delivered to the per-number inbound webhook configured via the \`num_\` SMS config tools.

## Workflow 5: Investigate Call Issues (CDR)

1. Start wide: \`cdr_get_statistics\` for the date range — totals, ASR/ACD-style aggregates. Then \`cdr_get_trends\` (granularity hour | day | week) to see WHEN a problem started.
2. Drill down: \`cdr_get_details\` with filters — \`direction\` (inbound | outbound), \`disposition\`, \`ani\`, \`dni\`. Cursor-paginated: take \`next_cursor\` from the response and pass it as \`cursor\` for the next page; \`has_more\` false means you are done. \`limit\` is capped at 50 per page — walk the cursor to go deeper rather than asking for a bigger page.
3. **Always pass \`tz_offset_minutes\`** on every cdr_ query — it is the operator's timezone offset in the JavaScript \`getTimezoneOffset()\` convention (minutes to ADD to local time to reach UTC: US Mountain DST = 360, US Eastern DST = 240, UTC = 0). Omitting it silently shifts day boundaries and produces wrong daily totals.
4. Dates are \`YYYY-MM-DD\` and \`end_date\` is INCLUSIVE.
5. Correlate with trunk state: \`trunk_get_throttle_state\` shows configured caps vs live CPS/channel counters — rejected calls with 503s often mean a capacity cap (including cps=0 "direction disabled"). \`acct_get_utilization\` gives the account-wide view. \`counters_available: false\` means live counters could not be read (Redis) — the null counters are unknown, not zero.
6. \`cdr_export_csv\` is for handing raw data to a human: it queues a server-side export (at most 93 days) and returns a signed 24h download URL, not CSV text. For analysis you do yourself, use \`cdr_get_details\`/\`cdr_get_statistics\` — the export gives you a link you cannot read, and a structured endpoint answers the question directly.

## Workflow 6: Billing Reconciliation

1. \`bill_get_balance\` — current balance, credit limit, available credit, suspension flag, currency. (\`acct_get_balance\` is the prepaid-only variant; POSTPAID customers show prepaid_balance=0 there — that is not "zero money", it means the account is postpaid.)
2. \`bill_list_ledger\` — the journal, most recent first, paged with page and per_page (up to 50); only the 500 most recent entries are reachable, so use \`bill_get_ledger_statement\` for older periods.
3. \`bill_list_invoices\` → \`bill_get_invoice\` — full invoice detail: header, line items, tax lines, and payment applications. Cross-check invoice lines against ledger entries for the same period.
4. \`bill_get_invoice_html\` renders a branded HTML invoice document (good for presenting to the user); \`bill_get_invoice_pdf\` returns the PDF as an embedded resource (503 when the render service is unavailable).
5. Card payments: \`bill_list_payments\` / \`bill_get_payment\` show what was paid and how it was applied; \`bill_get_ledger_statement\` rolls the journal up per SKU for a period.
6. Usage-side check: \`cdr_get_statistics\` for the invoice period should be consistent with usage charges on the invoice.

---

## REST Paths for Direct API Access

The MCP tools wrap these HTTP endpoints. Use this table when calling the WARP API directly with \`curl\` or another HTTP client. Base URL: \`https://api.warp.ringer.tel\`. Authentication: \`-H "Authorization: Bearer rk_..."\`.

| Area | Method(s) | Path | Notes |
|------|-----------|------|-------|
| Account | GET | \`/v1/account/capacity\` | Per-class × per-direction ceilings |
| Account | GET | \`/v1/customers/me/balance\` | Prepaid balance |
| Account | GET | \`/v1/customers/me/utilization\` | Live aggregate CPS/channel usage |
| Account | GET | \`/v1/scopes\` | Scope catalog |
| Network | GET | \`/v1/network/ingress-ips\` | WARP SIP edge to point trunks at |
| Network | GET | \`/v1/network/vendor-ips\` | WARP origination IPs to allowlist |
| API keys | GET | \`/v1/customers/{id}/api-keys[/{keyId}]\` | Metadata only, never secrets |
| API keys | GET | \`/v1/customers/{id}/api-keys[/{keyId}]/audit\` | Last 100 audit events |
| CDR | GET | \`/v1/cdr/details\` | Cursor-paginated (cursor + limit ≤ 1000); tz_offset_minutes! |
| CDR | GET | \`/v1/cdr/statistics\` \`/v1/cdr/trends\` | Aggregates; trends takes granularity |
| CDR | GET | \`/v1/cdr/export\` | 202 + job_id; async; ≤ 93 days, ≤ 3 running |
| CDR | GET | \`/v1/cdr/export/jobs/{job_id}\` | Poll; on done returns a 24h signed url |
| Billing | GET | \`/v1/billing/balance\` \`/v1/billing/ledger\` | Snapshot; journal (limit ≤ 500) |
| Billing | GET | \`/v1/invoices[/{id}]\` | List / full invoice detail |
| Billing | GET | \`/v1/invoices/{id}/html\` | Branded HTML render |
| Billing | GET | \`/v1/invoices/{id}/pdf\` | PDF bytes |
| Billing | GET | \`/v1/billing/ledger/statement\` | Per-SKU rollup (from, to) |
| Billing | GET | \`/v1/billing/payments/overview\` \`/v1/billing/payment-methods\` | Card payments state; saved cards |
| Billing | POST,DELETE | \`/v1/billing/payment-methods/{id}[/default]\` | Make default; remove (new_default) |
| Billing | GET,POST | \`/v1/billing/payments\` | List; charge a card (Idempotency-Key) |
| Billing | GET | \`/v1/billing/payments/{id}[/receipt]\` | One payment; receipt |
| Billing | GET,PUT | \`/v1/billing/auto-recharge\` | Prepaid auto-recharge |
| Trunks | GET,POST | \`/v1/trunks\` | List / create |
| Trunks | GET,PUT,DELETE | \`/v1/trunks/{trunk_id}\` | Update/delete need step-up MFA |
| Trunks | GET | \`/v1/trunks/{trunk_id}/cascade-preview\` | Pre-delete impact counts |
| Trunks | GET,POST | \`/v1/trunks/{trunk_id}/credentials\` | Create returns password ONCE |
| Trunks | PATCH,DELETE | \`/v1/trunks/{trunk_id}/credentials/{cred_id}\` | Enable/disable; delete |
| Trunks | POST | \`/v1/trunks/{trunk_id}/credentials/{cred_id}/rotate\` | New password returned once |
| Trunks | GET | \`.../credentials/{cred_id}/registrations\` | Live usrloc bindings |
| Trunks | DELETE | \`.../registrations/{contact_id}\` | Evict one binding |
| Trunks | GET,POST | \`/v1/trunks/{trunk_id}/endpoints\` | Dispatcher endpoints |
| Trunks | GET,PATCH,DELETE | \`/v1/trunks/{trunk_id}/endpoints/{endpoint_id}\` | 207 = Kamailio sync deferred |
| Trunks | GET,POST | \`/v1/trunks/{trunk_id}/ips\` | IP ACL list / add |
| Trunks | PATCH,DELETE | \`/v1/trunks/{trunk_id}/ips/{ip_id}\` | Update / remove ACL entry |
| Trunks | GET | \`/v1/trunks/{trunk_id}/throttle-state\` | Caps + live counters |
| Numbers | GET | \`/v1/numbers\` \`/v1/numbers/search\` \`/v1/numbers/pricing\` | Owned inventory (order_id, configuration filters); upstream search (place, LATA); monthly price |
| Numbers | GET,PATCH | \`/v1/numbers/{tn}\` | Detail; metadata update |
| Numbers | POST | \`/v1/numbers/{tn}/assign\` \`/{tn}/release\` | Procure; return to inventory (both take an Idempotency-Key) |
| Numbers | POST | \`/v1/numbers/bulk-assign\` \`/v1/numbers/bulk-route\` | ≤200 TNs; bulk-assign needs UUID Idempotency-Key |
| Numbers | PATCH,DELETE | \`/v1/numbers/{tn}/voice\` \`/{tn}/sms\` | Set / clear usage config |
| Numbers | GET,PUT,DELETE | \`/v1/numbers/{tn}/port-out-pin\` | Bare response (no envelope) |
| Numbers | GET | \`/v1/number-operations[/capabilities]\` | Recent operations (cursor); capabilities |
| Numbers | POST | \`/v1/number-operations/previews\` \`/{id}/submit\` \`/{id}/retry-preview\` | Preview, run (Idempotency-Key; release needs confirm_count), retry |
| Numbers | GET | \`/v1/number-operations/{id}[/items]\` \`/{id}/results.csv\` | Operation; per-number results |
| Numbers | GET | \`/v1/number-orders[/capabilities]\` | Recent bulk orders (50); max_quantity and per-type availability |
| Numbers | POST | \`/v1/number-orders/quote\` \`/v1/number-orders\` | Quote (no side effects); place (Idempotency-Key, confirm_count = quantity) |
| Numbers | GET,POST | \`/v1/number-orders/{id}\` \`/{id}/numbers.csv\` \`/{id}/cancel\` | Progress (200 numbers a page, cursor); delivered CSV; cancel |
| Numbers | PUT,POST | \`/v1/number-orders/{id}/configuration\` \`/{id}/configuration/retry\` | Replace an order's configuration ({} clears); retry failed settings |
| Numbers | GET,POST | \`/v1/number-operations/edit-state/{assignmentID}\` \`/inline\` | Read field + token; guarded edit |
| Porting | POST | \`/v1/porting/preview\` | Portability check, no project |
| Porting | GET,POST | \`/v1/porting/requests\` | List / create draft |
| Porting | GET,DELETE | \`/v1/porting/requests/{id}\` | Get reconciles ACTIVATED TNs |
| Porting | POST | \`.../{id}/tns\` \`.../{id}/revalidate\` | Add TNs (starts validation); revalidate (\`/validate\` is deprecated) |
| Porting | PUT | \`.../{id}/groups/{spid}/details\` | Losing-carrier details per group |
| Porting | POST | \`.../{id}/groups/{spid}/loa\` \`.../loa/upload\` | Generate branded LOA PDF; upload a signed LOA (multipart) |
| Porting | POST | \`.../{id}/actions/{actionId}/respond\` | Answer a customer action |
| Porting | GET,POST | \`.../{id}/documents\` | List / multipart upload (≤25MB) |
| Porting | GET,DELETE | \`.../{id}/documents/{docId}\` | Download (bytes); delete |
| Porting | POST | \`.../{id}/submit\` \`/cancel\` \`/resubmit\` \`/activate\` | Lifecycle; MFA-gated |
| Porting | POST | \`.../{id}/auto-fix\` \`.../{id}/supplement\` | Fix errors; change DDD |
| Porting | PUT | \`.../{id}/auto-activation\` | DISABLED / ASAP / SCHEDULED |
| Porting | GET | \`.../{id}/progress\` \`/statistics\` \`/error-groups\` \`/history\` \`/notes\` | Tracking reads |
| Porting | POST | \`/v1/porting/transfer[/preview]\` | On-net transfer, PIN-authorized |
| Porting | GET,POST | \`/v1/tincomply/...\` | EIN/TIN lookups + verification |
| Messaging | GET,POST | \`/v1/messages\` | List; send (Idempotency-Key) |
| Messaging | GET | \`/v1/messages/{id}\` \`/v1/messages/stats\` | One message; aggregates |
| Messaging | GET,POST | \`/v1/messaging/brands\` | List / create 10DLC brand |
| Messaging | GET,PUT,DELETE | \`/v1/messaging/brands/{id}\` | TCR brand object (snake_case) |
| Messaging | POST,GET | \`/v1/messaging/brands/link\` \`/lookup/{tcrBrandId}\` | Link / direct TCR lookup |
| Messaging | GET,POST | \`/v1/messaging/campaigns\` | List (brand_id filter) / create |
| Messaging | GET,PUT | \`/v1/messaging/campaigns/{id}\` | Detail / update |
| Messaging | POST | \`.../campaigns/{id}/cnp\` \`/nudge\` | Elect CNP; prompt re-review |
| Messaging | GET | \`.../campaigns/{id}/mno-status\` \`/sharing\` | Per-carrier approval state |
| Messaging | GET,POST,DELETE | \`.../campaigns/{id}/numbers\` | List (readiness items); attach/detach (bare per-TN lists) |
| Messaging | GET,POST | \`.../{brands,campaigns}/{id}/access-requests\` \`/unlink\` | Shared records: pending requests; leave |
| Messaging | GET,POST | \`/v1/messaging/claim-requests\` \`/{id}/grant\` \`/{id}/deny\` | Answer access requests |
| Messaging | PUT | \`.../campaigns/{id}/resubmit\` | After fixing a rejection |
| Messaging | GET | \`/v1/messaging/{carriers,dcas,entity-types,use-cases,use-case-requirements,verticals,throughput-estimate,numbers}\` | Reference data |
| Team | GET | \`/v1/customers/{id}/members\` \`/roles[/{roleId}]\` | Members; roles |
| Team | PUT,DELETE | \`/v1/customers/{id}/members/{userId}[/role]\` | Assign role; remove member |
| Team | POST,PATCH,DELETE | \`/v1/customers/{id}/roles[/{roleId}][/duplicate]\` | Custom role management |
| Team | GET,DELETE | \`/v1/customers/{id}/invitations[/{invitationId}]\` | Pending invitations; revoke |
| Team | GET | \`/v1/customers/{id}/hubspot-contacts\` | Invite autocomplete |

---

## Key Concepts

| Term | Definition |
|------|-----------|
| **CPS** | Calls Per Second — rate cap on call setup attempts. Enforced per trunk per direction; 0 = direction disabled (503 + Retry-After) |
| **Channels** | Concurrent call cap (a.k.a. sessions/ports), also per trunk per direction |
| **Trunk group** | A WARP SIP trunk: auth method + capacity + IP ACL + credentials + endpoints. The unit calls are routed and throttled by |
| **IP ACL** | Source-IP allowlist authentication for a trunk (vs SIP Digest username/password) |
| **Dispatcher endpoint** | A SIP destination (host/port/transport, priority/weight) WARP delivers inbound calls to for a trunk |
| **DID** | Direct Inward Dial — a standard local telephone number. \`tfn\` = toll-free number |
| **ANI / DNI** | Calling number / called number on a CDR |
| **ASR / ACD** | Answer-Seizure Ratio (answered/attempted) and Average Call Duration — core quality metrics in CDR statistics |
| **NPA / NXX / rate center** | Area code / exchange / local-calling geography — the axes of number search |
| **SPID** | Service Provider ID — identifies a carrier in NPAC; port-in TNs are grouped by losing-carrier SPID |
| **LOA** | Letter of Authorization — signed customer authorization required per off-net SPID group before port submission |
| **CSR / BTN** | Customer Service Record / Billing Telephone Number — losing-carrier account artifacts used in porting |
| **FOC date** | Firm Order Commitment — the date the losing carrier confirms for the port; activation happens on/after FOC |
| **SUP (SUP_DDD)** | Supplement order — changing the desired due date on a pending port |
| **Port-out PIN** | Customer-set 4–10 digit PIN on a TN protecting port-outs and authorizing on-net transfers |
| **POI locked** | Number is a Point-of-Interconnect fallback ANI and cannot be released/transferred |
| **10DLC** | 10-Digit Long Code — the US A2P SMS compliance regime run by TCR |
| **Brand / Campaign** | TCR registrations: brand = the business identity; campaign = a messaging use case under a brand. Numbers attach to campaigns |
| **CNP / DCA** | Connectivity Partner / Direct Connect Aggregator — the upstream a campaign is elected to for carrier delivery |
| **MNO** | Mobile Network Operator — each carrier approves a campaign independently (per-MNO status) |
| **Trust score** | TCR brand score (0–100) that, with vetting, determines messaging throughput caps |
| **CNAM** | Caller ID Name — display name outbound calls present; configured per number |
| **E911** | Emergency-services address registration for a number |
| **Prepaid vs postpaid** | Prepaid draws down a balance; postpaid bills against a credit limit (prepaid_balance shows 0) |
| **Ledger** | The account's transaction journal — every charge, payment, and adjustment |
| **TNIQ** | Ringer's number-inventory/porting/10DLC backend that WARP proxies for num/port/msg operations |
| **Step-up MFA** | Extra verification required on destructive/sensitive operations (deletes, credential ops, port submit, PIN set) |

---

## Common Mistakes to Avoid

1. **Never guess a customer UUID** — \`team_\` and \`key_\` tools need one. Get it from the user or from context (e.g. key audit output); do not fabricate or reuse IDs across accounts.
2. **Never omit \`tz_offset_minutes\` on cdr_ queries** — day boundaries silently shift to the wrong timezone and daily totals will be wrong.
3. **Never send SMS before the 10DLC chain is complete** — number owned → brand registered → campaign APPROVED (check MNO status) → number attached to the campaign. \`msg_send\` rejects unenrolled \`from\` numbers.
4. **Never delete a trunk blind** — run \`trunk_get_cascade_preview\` first; live calls or CDR references cause a CONFLICT. Drain calls, or disable instead of delete.
5. **Never use \`cdr_export_csv\` for analysis** — it returns a signed download link for a human, not readable rows. Use \`cdr_get_details\` / \`cdr_get_statistics\` / \`cdr_get_trends\` for anything you need to reason over. And when an export is still running, resume it with its \`job_id\` instead of re-submitting the filters, which queues a duplicate export.
6. **The API cannot mint API keys** — key create/rotate/revoke is portal-only (Settings → API Keys). \`key_\` tools are read/audit only.
7. **Never charge a card without the user's go-ahead** — \`bill_pay\` charges immediately; confirm amount and card first, and retry an unknown outcome only with the same Idempotency-Key.
8. **Don't lose one-time secrets** — SIP credential passwords (create and rotate) are returned exactly once. Relay them immediately; afterwards only rotation produces a new one.
9. **Don't treat bare responses as envelope failures** — port-out PIN status, campaign number attach/detach, and streamed bodies have no \`success\`/\`data\` wrapper by design.
10. **Don't treat prepaid_balance=0 as "out of money"** on a POSTPAID account — check \`bill_get_balance\` for credit limit and the suspension flag instead.
11. **Retry a number order with its original Idempotency-Key, never a new one** — bulk assignment requires a UUID key (it doubles as the procurement request ID) and \`num_order\` returns the key it used; a same-key retry with the same arguments never buys a number twice. Always check per-TN results, since batch-level 200 does not mean every TN succeeded.
12. **Don't submit a port with missing/stale LOAs** — the 409's \`error.details.groups\` tells you exactly which SPID groups are uncovered; generate or upload the LOA per group, then submit.
13. **Don't retry validation errors unchanged, and don't rewrite requests on upstream errors** — \`VALIDATION_ERROR\`/\`INVALID_PAYLOAD\` mean fix the payload; \`TNIQ_ERROR\`/\`GATEWAY_UNAVAILABLE\` mean the upstream hiccuped — retry as-is or report.
14. **Don't assume counters: \`counters_available: false\`** in utilization/throttle-state means live counters are unreadable — the nulls are "unknown", not zero.
15. **Remember \`end_date\` is inclusive** on all CDR date ranges.
16. **Never expect a total or a page number from \`cdr_get_details\`** — it is cursor-paginated (\`next_cursor\` / \`has_more\`), by design: an exact total over the CDR store is not affordable at platform volume. For counts use \`cdr_get_statistics\`.
`;
