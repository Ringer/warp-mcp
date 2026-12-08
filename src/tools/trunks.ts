import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WarpClient } from "../client.js";
import { formatResponse } from "../utils/formatting.js";
import {
  READ_ONLY_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  IDEMPOTENT_WRITE_ANNOTATIONS,
  DESTRUCTIVE_ANNOTATIONS,
} from "../annotations.js";
import { isValidUuid } from "../utils/validation.js";
import { localPagingShape, pageList, listPageShape } from "../utils/paging.js";

const trunkId = z
  .string()
  .refine(isValidUuid, "Must be a UUID")
  .describe("Trunk group UUID (find it with trunk_list)");

const credId = z
  .string()
  .refine(isValidUuid, "Must be a UUID")
  .describe("SIP credential UUID (find it with trunk_list_credentials)");

const ipId = z
  .string()
  .refine(isValidUuid, "Must be a UUID")
  .describe("IP ACL entry UUID (find it with trunk_list_ips)");

const endpointId = z
  .number()
  .int()
  .describe("Endpoint ID (integer, find it with trunk_list_endpoints)");

// CustomerTrunkSIPConfig, exactly the published keys. A vendor-only key
// (the dialing keys) is refused by the API with INVALID_PAYLOAD, so the tool
// refuses unknown keys before sending.
const sipConfig = z
  .object({
    codecs: z
      .array(z.string())
      .optional()
      .describe("Codecs, ordered preference list, e.g. [\"PCMU\", \"PCMA\"]"),
    dtmf_mode: z
      .string()
      .optional()
      .describe("rfc2833 or inband; empty inherits the system default"),
    caller_id_mode: z.string().optional().describe("passthrough, block or rewrite"),
    caller_id_number: z.string().optional().describe("Override number (with caller_id_mode rewrite)"),
    from_mode: z.string().optional().describe("passthrough, rewrite_caller or rewrite_trunk"),
    pai_mode: z.string().optional().describe("P-Asserted-Identity handling"),
    rpid_mode: z.string().optional().describe("passthrough, strip or generate"),
    diversion_header: z.boolean().optional().describe("Include the Diversion header"),
    p_charge_info: z.boolean().optional().describe("Include P-Charge-Info"),
    custom_headers: z
      .record(z.string(), z.string())
      .optional()
      .describe("Additional SIP headers, name to value"),
    early_media: z.boolean().optional().describe("Allow 183 early media"),
    fax_mode: z.string().optional().describe("Fax handling"),
    recording: z.boolean().optional().describe("Enable call recording"),
    cps_limit: z.number().int().optional().describe("Calls-per-second limit"),
    max_concurrent_calls: z
      .number()
      .int()
      .optional()
      .describe("Concurrent call limit (overrides the trunk capacity columns when set)"),
    max_call_duration: z.number().int().optional().describe("Maximum call duration"),
    session_expires: z.number().int().optional().describe("Session timer, Session-Expires seconds"),
    min_se: z.number().int().optional().describe("Min-SE header value, seconds"),
  })
  .strict()
  .optional()
  .describe(
    "SIP settings (CustomerTrunkSIPConfig). Only these keys are accepted; vendor-only keys are refused."
  );

// Trunk fields shared by trunk_create (POST) and trunk_update (PUT), with the
// spec's limits.
const trunkName = z.string().min(3).max(100);
const authType = z.enum(["IP_ACL", "DIGEST", "EITHER", "BOTH"]);
const channels = z.number().int().min(0).max(100000);
const cps = z.number().int().min(0).max(10000);
const trunkBodyShape = {
  description: z.string().optional().describe("Free-text description of the trunk"),
  allowed_number_classes: z
    .array(z.string())
    .optional()
    .describe(
      "Number classes the trunk may carry, within the account's (e.g. INTERSTATE, INTRASTATE, LOCAL, TOLLFREE, INTERNATIONAL, ZONE1)"
    ),
  capacity_channels_inbound: channels
    .optional()
    .describe("Max concurrent inbound channels, 0-100000; 0 disables inbound"),
  capacity_channels_outbound: channels
    .optional()
    .describe("Max concurrent outbound channels, 0-100000; 0 disables outbound"),
  capacity_cps_inbound: cps
    .optional()
    .describe(
      "Max inbound calls per second, 0-10000; 0 disables the direction (calls get 503 + Retry-After)"
    ),
  capacity_cps_outbound: cps
    .optional()
    .describe("Max outbound calls per second, 0-10000; 0 disables outbound"),
  inbound_dnis_format: z
    .enum(["national", "cc_national", "e164"])
    .optional()
    .describe(
      "How the called number is presented to you on inbound calls: national (default), cc_national or e164"
    ),
  options_ping_enabled: z
    .boolean()
    .optional()
    .describe("Send SIP OPTIONS pings to the trunk's endpoints (default true on create)"),
  sip_config: sipConfig,
};

const ipAddress = z
  .string()
  .describe(
    "IP address or CIDR range: IPv4 /24 to /32, or a single IPv6 address (/128), e.g. 203.0.113.10 or 203.0.113.0/24"
  );
const netmask = z
  .number()
  .int()
  .min(0)
  .max(128)
  .optional()
  .describe("Prefix length, when ip_address has none (IPv4 24-32, IPv6 128)");

// Shared endpoint body fields (POST and PATCH use the same shape).
const endpointBodyShape = {
  host: z
    .string()
    .optional()
    .describe(
      "SIP destination hostname or IP (structured form; mutually alternative to raw_uri)"
    ),
  port: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .optional()
    .describe("SIP destination port, 1-65535 (e.g. 5060)"),
  transport: z
    .enum(["UDP", "TCP", "TLS"])
    .optional()
    .describe("SIP transport protocol"),
  raw_uri: z
    .string()
    .optional()
    .describe(
      "Raw SIP URI (alternative to structured host/port/transport, e.g. sip:pbx.example.com:5061;transport=tls)"
    ),
  priority: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe("Failover priority, 1-10 (lower is tried first)"),
  weight: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Load-balancing weight among endpoints of the same priority, 1-100"),
  enabled: z
    .boolean()
    .optional()
    .describe("Whether the endpoint is active in the dispatcher"),
  description: z
    .string()
    .optional()
    .describe("Free-text label for the endpoint"),
};

export function registerTrunkTools(
  server: McpServer,
  client: WarpClient
): void {
  server.registerTool(
    "trunk_list",
    {
      title: "List my trunks",
      description:
        "List all of your trunk groups, each with its IP ACL entries. Use this first to find a trunk_id for the other trunk_* tools. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: UNAUTHORIZED, INTERNAL_ERROR.",
      inputSchema: { ...listPageShape, ...localPagingShape },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page, list_page, list_per_page }) => formatResponse(pageList(await client.get("/v1/trunks"), page, per_page), { listPage: list_page ?? 1, listPerPage: list_per_page })
  );

  server.registerTool(
    "trunk_get",
    {
      title: "Get a trunk",
      description:
        "Get one trunk group you own, including its IP ACL entries. Use trunk_list first to find the trunk id. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: UNAUTHORIZED, INVALID_ID, NOT_FOUND.",
      inputSchema: { ...listPageShape, trunk_id: trunkId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id, list_page, list_per_page }) =>
      formatResponse(await client.get(`/v1/trunks/${trunk_id}`), { listPage: list_page ?? 1, listPerPage: list_per_page })
  );

  server.registerTool(
    "trunk_create",
    {
      title: "Create a trunk",
      description:
        "Create a new trunk group on your account. Enforces your account's allowed number classes and per-direction capacity ceilings (check acct_get_capacity first). A capacity of 0 disables that direction (calls get 503 + Retry-After); an omitted capacity is 0. inbound_dnis_format defaults to national and options_ping_enabled to true. Then add IP ACL entries (trunk_add_ip_acl) or SIP credentials (trunk_create_credential), and endpoints for inbound delivery (trunk_create_endpoint). Errors: NO_ACTIVE_CUSTOMER, INVALID_PAYLOAD (400), VALIDATION_ERROR (400, classes or capacities beyond the account's), INTERNAL_ERROR (500).",
      inputSchema: {
        name: trunkName.describe("Trunk name, 3-100 characters"),
        auth_type: authType.describe(
          "Authentication: IP_ACL (source-IP allowlist), DIGEST (SIP username/password), EITHER (IP or digest) or BOTH (IP and digest)"
        ),
        ...trunkBodyShape,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async (body) => formatResponse(await client.post("/v1/trunks", body))
  );

  server.registerTool(
    "trunk_update",
    {
      title: "Update a trunk",
      description:
        "Update an owned trunk; omitted fields are unchanged. The trunk being updated is excluded from the account capacity-sum check. host_only makes the trunk reachable only at its trunk address (ingress_hosts, read-only). enabled false disables the trunk. 207 with a warning means the update is saved but an OPTIONS-ping change could not be verified. A portal session needs step-up MFA. Errors: NO_ACTIVE_CUSTOMER; INVALID_ID, INVALID_PAYLOAD (400, malformed body, a vendor-only sip_config key or an unknown inbound_dnis_format); VALIDATION_ERROR (400, classes or capacities beyond the account's); NOT_FOUND (404); CONFLICT (409, the change would make a shared source IP ambiguous: details.entry and conflicts[] with entry, reason, overlapping_classes and resolutions; also when turning host_only off would); INTERNAL_ERROR (500).",
      inputSchema: {
        trunk_id: trunkId,
        name: trunkName.optional().describe("Trunk name, 3-100 characters"),
        auth_type: authType.optional().describe("Authentication: IP_ACL, DIGEST, EITHER or BOTH"),
        enabled: z.boolean().optional().describe("Enable or disable the trunk"),
        host_only: z
          .boolean()
          .optional()
          .describe("Reachable only at its trunk address, never by source address alone"),
        ...trunkBodyShape,
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ trunk_id, ...body }) =>
      formatResponse(await client.put(`/v1/trunks/${trunk_id}`, body))
  );

  server.registerTool(
    "trunk_delete",
    {
      title: "Delete a trunk",
      description:
        "Delete an owned trunk. Rejected with CONFLICT when the trunk has live calls (drain first — check trunk_get_throttle_state) or is referenced by CDRs (disable it via trunk_update instead). Run trunk_get_cascade_preview first to see what will be removed. Step-up MFA required. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, CONFLICT, INTERNAL_ERROR.",
      inputSchema: { trunk_id: trunkId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ trunk_id }) =>
      formatResponse(await client.delete(`/v1/trunks/${trunk_id}`))
  );

  server.registerTool(
    "trunk_get_cascade_preview",
    {
      title: "Preview trunk deletion cascade",
      description:
        "Get per-trunk cascade-preview counts (src_ips, tns_routed_here, active_calls, cdr_count) for an owned trunk. Use before trunk_delete to see what would be affected; active_calls is read live from Redis. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { trunk_id: trunkId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id }) =>
      formatResponse(
        await client.get(`/v1/trunks/${trunk_id}/cascade-preview`)
      )
  );

  server.registerTool(
    "trunk_get_throttle_state",
    {
      title: "Get trunk live throttle state",
      description:
        "Get an owned trunk's configured capacity plus live CPS/channel counters. Use to check current load before draining, deleting, or resizing a trunk. On a Redis read failure the counters are null and counters_available=false (still HTTP 200). Errors: INVALID_ID, NO_ACTIVE_CUSTOMER, NOT_FOUND.",
      inputSchema: { trunk_id: trunkId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id }) =>
      formatResponse(await client.get(`/v1/trunks/${trunk_id}/throttle-state`))
  );

  // ---------------------------------------------------------------------
  // SIP Digest credentials
  // ---------------------------------------------------------------------

  server.registerTool(
    "trunk_list_credentials",
    {
      title: "List SIP credentials",
      description:
        "List SIP Digest credentials for an owned trunk (no HA1, no password), each enriched with live registration_count and active_call_count. Use trunk_list first to find the trunk id. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: INVALID_ID, NO_ACTIVE_CUSTOMER, TRUNK_UNOWNED, INTERNAL_ERROR.",
      inputSchema: { ...localPagingShape, trunk_id: trunkId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id, page, per_page }) =>
      formatResponse(pageList(await client.get(`/v1/trunks/${trunk_id}/credentials`), page, per_page))
  );

  server.registerTool(
    "trunk_create_credential",
    {
      title: "Create a SIP credential",
      description:
        "Create a SIP Digest credential on an owned trunk. The trunk's auth_type must be DIGEST, EITHER, or BOTH (check with trunk_get). The plaintext password is returned exactly once — save it immediately. Step-up MFA required. Errors: INVALID_ID, NO_ACTIVE_CUSTOMER, TRUNK_UNOWNED, VALIDATION_ERROR, INVALID_PAYLOAD, CONFLICT, INTERNAL_ERROR.",
      inputSchema: {
        trunk_id: trunkId,
        username: z
          .string()
          .describe("SIP auth username for the new credential (required)"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ trunk_id, username }) =>
      formatResponse(
        await client.post(`/v1/trunks/${trunk_id}/credentials`, { username })
      )
  );

  server.registerTool(
    "trunk_update_credential",
    {
      title: "Enable or disable a SIP credential",
      description:
        "Toggle a SIP credential's enabled flag. Disabling drops the Redis HA1 + AOR and tears down active registrations (in-progress dialogs are NOT terminated); enabling restores them. Use trunk_list_credentials first to find the credential id. Step-up MFA required. Errors: INVALID_ID, NO_ACTIVE_CUSTOMER, TRUNK_UNOWNED, INVALID_PAYLOAD, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: {
        trunk_id: trunkId,
        cred_id: credId,
        enabled: z
          .boolean()
          .optional()
          .describe("true to enable the credential, false to disable it"),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ trunk_id, cred_id, enabled }) =>
      formatResponse(
        await client.patch(`/v1/trunks/${trunk_id}/credentials/${cred_id}`, {
          enabled,
        })
      )
  );

  server.registerTool(
    "trunk_delete_credential",
    {
      title: "Delete a SIP credential",
      description:
        "Delete a SIP credential and cascade removal from Redis + Kamailio usrloc. Idempotent (returns 204 when already gone). Use trunk_list_credentials first to find the credential id. Step-up MFA required. Errors: INVALID_ID, NO_ACTIVE_CUSTOMER, TRUNK_UNOWNED, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { trunk_id: trunkId, cred_id: credId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ trunk_id, cred_id }) =>
      formatResponse(
        await client.delete(`/v1/trunks/${trunk_id}/credentials/${cred_id}`)
      )
  );

  server.registerTool(
    "trunk_rotate_credential",
    {
      title: "Rotate a SIP credential's password",
      description:
        "Generate a new password + HA1 for a SIP credential (username and realm unchanged). The old password stops working immediately and the new plaintext password is returned exactly once — save it immediately. Step-up MFA required. Errors: INVALID_ID, NO_ACTIVE_CUSTOMER, TRUNK_UNOWNED, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { trunk_id: trunkId, cred_id: credId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ trunk_id, cred_id }) =>
      formatResponse(
        await client.post(
          `/v1/trunks/${trunk_id}/credentials/${cred_id}/rotate`
        )
      )
  );

  server.registerTool(
    "trunk_list_credential_calls",
    {
      title: "List a credential's active calls",
      description:
        "List active SIP dialogs for a credential's AOR. Note: the dialog-tracking store is not yet live, so this currently returns an empty array. Use trunk_list_credentials first to find the credential id. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: INVALID_ID, NO_ACTIVE_CUSTOMER, TRUNK_UNOWNED, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { ...localPagingShape, trunk_id: trunkId, cred_id: credId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id, cred_id, page, per_page }) =>
      formatResponse(
        pageList(
          await client.get(`/v1/trunks/${trunk_id}/credentials/${cred_id}/calls`),
          page,
          per_page
        )
      )
  );

  server.registerTool(
    "trunk_list_credential_registrations",
    {
      title: "List a credential's live registrations",
      description:
        "List the current Kamailio usrloc bindings (live SIP registrations) for a credential's AOR. Use to see which devices are registered, or to find a contact_id for trunk_revoke_registration. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: INVALID_ID, NO_ACTIVE_CUSTOMER, TRUNK_UNOWNED, NOT_FOUND, GATEWAY_UNAVAILABLE.",
      inputSchema: { ...localPagingShape, trunk_id: trunkId, cred_id: credId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id, cred_id, page, per_page }) =>
      formatResponse(
        pageList(await client.get(
          `/v1/trunks/${trunk_id}/credentials/${cred_id}/registrations`
        ), page, per_page)
      )
  );

  server.registerTool(
    "trunk_revoke_registration",
    {
      title: "Revoke a single SIP registration",
      description:
        "Evict one SIP contact binding from Kamailio usrloc for a credential's AOR. Use trunk_list_credential_registrations first to find the contact_id. Step-up MFA required. Errors: INVALID_ID, MISSING_ID, NO_ACTIVE_CUSTOMER, TRUNK_UNOWNED, NOT_FOUND, GATEWAY_UNAVAILABLE.",
      inputSchema: {
        trunk_id: trunkId,
        cred_id: credId,
        contact_id: z
          .string()
          .describe(
            "usrloc contact ID of the registration binding to revoke (from trunk_list_credential_registrations)"
          ),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ trunk_id, cred_id, contact_id }) =>
      formatResponse(
        await client.delete(
          `/v1/trunks/${trunk_id}/credentials/${cred_id}/registrations/${encodeURIComponent(contact_id)}`
        )
      )
  );

  // ---------------------------------------------------------------------
  // Dispatcher endpoints
  // ---------------------------------------------------------------------

  server.registerTool(
    "trunk_list_endpoints",
    {
      title: "List trunk endpoints",
      description:
        "List the dispatcher endpoints (SIP destinations WARP delivers calls to) for an owned trunk. Use trunk_list first to find the trunk id. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { trunk_id: trunkId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id }) =>
      formatResponse(await client.get(`/v1/trunks/${trunk_id}/endpoints`))
  );

  server.registerTool(
    "trunk_get_endpoint",
    {
      title: "Get a trunk endpoint",
      description:
        "Get one dispatcher endpoint on an owned trunk. Use trunk_list_endpoints first to find the endpoint id. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { trunk_id: trunkId, endpoint_id: endpointId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id, endpoint_id }) =>
      formatResponse(
        await client.get(`/v1/trunks/${trunk_id}/endpoints/${endpoint_id}`)
      )
  );

  server.registerTool(
    "trunk_create_endpoint",
    {
      title: "Create a trunk endpoint",
      description:
        "Add a dispatcher endpoint (SIP destination) to an owned trunk, either as structured host/port/transport or as a raw_uri. Port defaults to 5060, transport to UDP, enabled to true. A trunk holds at most 8 endpoints. Returns HTTP 207 with a warning when the sync to the SIP edge is deferred (the endpoint is saved). A portal session needs step-up MFA. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, INVALID_PAYLOAD, VALIDATION_ERROR (400; 422 with details.limit when the trunk already has 8 endpoints), NOT_FOUND (404), INTERNAL_ERROR.",
      inputSchema: {
        trunk_id: trunkId,
        ...endpointBodyShape,
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({
      trunk_id,
      host,
      port,
      transport,
      raw_uri,
      priority,
      weight,
      enabled,
      description,
    }) =>
      formatResponse(
        await client.post(`/v1/trunks/${trunk_id}/endpoints`, {
          host,
          port,
          transport,
          raw_uri,
          priority,
          weight,
          enabled,
          description,
        })
      )
  );

  server.registerTool(
    "trunk_update_endpoint",
    {
      title: "Update a trunk endpoint",
      description:
        "Update a dispatcher endpoint on an owned trunk (structured host/port/transport fields or a raw_uri). Returns HTTP 207 with a warning when the Kamailio sync is deferred. Use trunk_list_endpoints first to find the endpoint id. Step-up MFA required. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, INVALID_PAYLOAD, VALIDATION_ERROR, INTERNAL_ERROR.",
      inputSchema: {
        trunk_id: trunkId,
        endpoint_id: endpointId,
        ...endpointBodyShape,
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({
      trunk_id,
      endpoint_id,
      host,
      port,
      transport,
      raw_uri,
      priority,
      weight,
      enabled,
      description,
    }) =>
      formatResponse(
        await client.patch(
          `/v1/trunks/${trunk_id}/endpoints/${endpoint_id}`,
          {
            host,
            port,
            transport,
            raw_uri,
            priority,
            weight,
            enabled,
            description,
          }
        )
      )
  );

  server.registerTool(
    "trunk_delete_endpoint",
    {
      title: "Delete a trunk endpoint",
      description:
        "Remove a dispatcher endpoint from an owned trunk and drop it from Kamailio. Use trunk_list_endpoints first to find the endpoint id. Step-up MFA required. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { trunk_id: trunkId, endpoint_id: endpointId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ trunk_id, endpoint_id }) =>
      formatResponse(
        await client.delete(`/v1/trunks/${trunk_id}/endpoints/${endpoint_id}`)
      )
  );

  // ---------------------------------------------------------------------
  // IP ACL entries
  // ---------------------------------------------------------------------

  server.registerTool(
    "trunk_list_ips",
    {
      title: "List trunk IP ACL entries",
      description:
        "List all IP ACL entries for an owned trunk; each entry carries shared_with (your other trunks enabled on the same address). Use to audit which source IPs may send calls, or to find an ip_id for trunk_update_ip_acl / trunk_delete_ip_acl. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, INTERNAL_ERROR.",
      inputSchema: { ...localPagingShape, trunk_id: trunkId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id, page, per_page }) =>
      formatResponse(pageList(await client.get(`/v1/trunks/${trunk_id}/ips`), page, per_page, "ips"))
  );

  server.registerTool(
    "trunk_add_ip_acl",
    {
      title: "Add a trunk IP ACL entry",
      description:
        "Add an IP address or CIDR range to an owned trunk's ACL, allowing that source to send calls (the trunk's auth_type should be IP_ACL, EITHER or BOTH). A source IP may be shared by several of your trunks only when their number classes do not overlap and they use the same authentication. A portal session needs step-up MFA. Errors: NO_ACTIVE_CUSTOMER; INVALID_ID, INVALID_PAYLOAD (400); VALIDATION_ERROR (400, details.reason invalid_address, ipv4_in_ipv6_form, range_too_wide, ipv6_range_not_supported, netmask_conflict or not_network_address with suggested); NOT_FOUND (404); CONFLICT (409, details.reason other_account, auth_type_mismatch or ambiguous; details.entry and conflicts[] with resolutions); INTERNAL_ERROR (500).",
      inputSchema: {
        trunk_id: trunkId,
        ip_address: ipAddress,
        netmask,
        description: z
          .string()
          .optional()
          .describe("Free-text label for this ACL entry (e.g. 'HQ PBX')"),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ trunk_id, ...body }) =>
      formatResponse(await client.post(`/v1/trunks/${trunk_id}/ips`, body))
  );

  server.registerTool(
    "trunk_update_ip_acl",
    {
      title: "Update a trunk IP ACL entry",
      description:
        "Update an owned trunk's IP ACL entry: ip_address/netmask, description or enabled; omitted fields are unchanged. Enabling an entry is refused with CONFLICT when another trunk already uses the address in a way that cannot be told apart. Use trunk_list_ips to find the ip_id. A portal session needs step-up MFA. Errors: NO_ACTIVE_CUSTOMER; INVALID_ID, INVALID_PAYLOAD (400); VALIDATION_ERROR (400, details.reason as for trunk_add_ip_acl); NOT_FOUND (404); CONFLICT (409, details.reason other_account, auth_type_mismatch or ambiguous, or the entry changed concurrently: retry); INTERNAL_ERROR (500).",
      inputSchema: {
        trunk_id: trunkId,
        ip_id: ipId,
        ip_address: ipAddress.optional(),
        netmask,
        description: z
          .string()
          .optional()
          .describe("New free-text label for the ACL entry"),
        enabled: z
          .boolean()
          .optional()
          .describe("true to enable the entry, false to disable it"),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ trunk_id, ip_id, ...body }) =>
      formatResponse(
        await client.patch(`/v1/trunks/${trunk_id}/ips/${ip_id}`, body)
      )
  );

  server.registerTool(
    "trunk_delete_ip_acl",
    {
      title: "Delete a trunk IP ACL entry",
      description:
        "Remove an IP ACL entry from an owned trunk; that source can no longer send calls via IP auth. Use trunk_list_ips first to find the ip_id. A portal session needs step-up MFA. Returns 204 with no body. Errors: NO_ACTIVE_CUSTOMER, INVALID_ID, NOT_FOUND, CONFLICT (409, the entry changed concurrently: retry), INTERNAL_ERROR.",
      inputSchema: { trunk_id: trunkId, ip_id: ipId },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ trunk_id, ip_id }) =>
      formatResponse(
        await client.delete(`/v1/trunks/${trunk_id}/ips/${ip_id}`)
      )
  );
}
