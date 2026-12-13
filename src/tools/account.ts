import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WarpClient } from "../client.js";
import { formatResponse } from "../utils/formatting.js";
import { READ_ONLY_ANNOTATIONS } from "../annotations.js";
import { isValidUuid } from "../utils/validation.js";
import { VERSION } from "../version.js";
import { DEFAULT_API_URL } from "../config.js";
import { localPagingShape, pageList, listPageShape } from "../utils/paging.js";

const customerId = z
  .string()
  .refine(isValidUuid, "Must be a UUID")
  .describe("Your customer UUID (shown in the WARP portal under Settings)");

export function registerAccountTools(
  server: McpServer,
  client: WarpClient
): void {
  server.registerTool(
    "warp_status",
    {
      title: "WARP MCP status",
      description:
        "Check warp-mcp configuration and API connectivity. Use this first when any other tool returns an auth error, or to confirm the server is set up correctly. Reports the server version, API base URL, whether an API key is configured, and whether the API accepts it.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      const status: Record<string, unknown> = {
        version: VERSION,
        base_url: DEFAULT_API_URL,
        api_key_configured: !client.isAnonymous,
      };
      if (client.isAnonymous) {
        status.note =
          "No API key configured. Run `npx -y warp-mcp@latest login` or set WARP_API_TOKEN. Keys are made in the WARP portal at https://app.warp.ringer.tel/settings/api-keys.";
      } else {
        const probe = await client.get("/v1/network/ingress-ips");
        const failed =
          typeof probe === "object" &&
          probe !== null &&
          "_error" in probe;
        status.api_reachable = !failed;
        if (failed) status.probe_result = probe;
      }
      return formatResponse(status);
    }
  );

  server.registerTool(
    "acct_get_capacity",
    {
      title: "Get account capacity",
      description:
        "Get your account's per-class × per-direction CPS (calls-per-second) and channel capacity ceilings (cps_/ch_ × in/out × tollfree, international, interstate, intrastate, local, zone1). Trunk capacity must fit under these. Use when planning traffic or diagnosing capacity-related call rejections. Errors: NO_ACTIVE_CUSTOMER; NOT_FOUND (404); INTERNAL_ERROR (500).",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/account/capacity"))
  );

  server.registerTool(
    "acct_get_balance",
    {
      title: "Get prepaid balance",
      description:
        "Get your prepaid balance and currency. Use for a quick balance check; for the full billing snapshot (credit limit, available, suspension flag) use bill_get_balance. POSTPAID customers always see prepaid_balance=0. Errors: NO_ACTIVE_CUSTOMER; NOT_FOUND (404, no active customer is bound to the key); INTERNAL_ERROR (500).",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/customers/me/balance"))
  );

  server.registerTool(
    "acct_get_utilization",
    {
      title: "Get capacity utilization",
      description:
        "Get your aggregate CPS/channel capacity and current concurrent usage across trunk groups. Use to check how close live traffic is to the capacity ceilings. counters_available is false (and the current_* fields null) when live counters cannot be read. Errors: NO_ACTIVE_CUSTOMER; INTERNAL_ERROR (500).",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () =>
      formatResponse(await client.get("/v1/customers/me/utilization"))
  );

  server.registerTool(
    "acct_list_scopes",
    {
      title: "List permission scope catalog",
      description:
        "List every permission scope in the WARP platform registry, grouped by category. Use when building or editing team roles or API keys to see what scopes exist. Requires the team:read scope. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: INTERNAL_ERROR (500).",
      inputSchema: { ...listPageShape },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ list_page, list_per_page }) => formatResponse(await client.get("/v1/scopes"), { listPage: list_page ?? 1, listPerPage: list_per_page })
  );

  server.registerTool(
    "net_get_ingress_ips",
    {
      title: "Get WARP SIP ingress servers",
      description:
        "Get the customer-facing WARP SIP edge: domain, region, servers (UDP/TCP/TLS hosts, IPs, ports) and trunk_host_pattern (the per-trunk address form). Point a trunk or PBX at these, or use them for firewall rules toward WARP.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/network/ingress-ips"))
  );

  server.registerTool(
    "net_get_vendor_ips",
    {
      title: "Get WARP origination IPs",
      description:
        "Get the WARP addresses you must allow on your firewall for SIP from WARP. Without trunk_id: the platform list. With trunk_id (one of your trunks): the list for that trunk; a trunk with its own dedicated address gets that address in place of the shared one, followed by the two ingress addresses. Use when calls from WARP are blocked or when setting up a new network edge. Errors: INVALID_PARAM (400); NO_ACTIVE_CUSTOMER; NOT_FOUND (404, not your trunk); INTERNAL_ERROR (500).",
      inputSchema: {
        trunk_id: z
          .string()
          .refine(isValidUuid, "Must be a UUID")
          .optional()
          .describe("Trunk UUID (from trunk_list); returns the list for that trunk"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ trunk_id }) =>
      formatResponse(await client.get("/v1/network/vendor-ips", { trunk_id }))
  );

  server.registerTool(
    "key_list",
    {
      title: "List API keys",
      description:
        "List your API keys with their scopes and prefixes (secrets are never returned). include_revoked (default false) adds revoked keys. Requires the api_keys:read scope. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: FORBIDDEN (403); INTERNAL_ERROR (500).",
      inputSchema: {
        ...listPageShape,
        ...localPagingShape,
        customer_id: customerId,
        include_revoked: z
          .boolean()
          .optional()
          .describe("Include revoked keys (default false)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ customer_id, include_revoked, page, per_page, list_page, list_per_page }) =>
      formatResponse(
        pageList(await client.get(`/v1/customers/${customer_id}/api-keys`, {
          include_revoked,
        }), page, per_page),
        { listPage: list_page ?? 1, listPerPage: list_per_page }
      )
  );

  server.registerTool(
    "key_get",
    {
      title: "Get an API key",
      description:
        "Get one API key's metadata and scopes by key UUID (data: key, scopes; never the secret). Use to inspect a key found via key_list. Requires the api_keys:read scope. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: INVALID_ID (400); NOT_FOUND (404); INTERNAL_ERROR (500).",
      inputSchema: {
        ...listPageShape,
        customer_id: customerId,
        key_id: z
          .string()
          .refine(isValidUuid, "Must be a UUID")
          .describe("API key UUID"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ customer_id, key_id, list_page, list_per_page }) =>
      formatResponse(
        await client.get(`/v1/customers/${customer_id}/api-keys/${key_id}`),
        { listPage: list_page ?? 1, listPerPage: list_per_page }
      )
  );

  server.registerTool(
    "key_get_audit",
    {
      title: "Get API key audit trail",
      description:
        "Get the most recent 100 audit events (create/rotate/revoke/auth activity) for one API key. Use when investigating suspicious key usage or verifying rotation history. Requires the api_keys:read scope. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: INVALID_ID (400); NOT_FOUND (404); INTERNAL_ERROR (500).",
      inputSchema: {
        ...localPagingShape,
        customer_id: customerId,
        key_id: z
          .string()
          .refine(isValidUuid, "Must be a UUID")
          .describe("API key UUID"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ customer_id, key_id, page, per_page }) =>
      formatResponse(
        pageList(await client.get(
          `/v1/customers/${customer_id}/api-keys/${key_id}/audit`
        ), page, per_page)
      )
  );

  server.registerTool(
    "key_get_audit_all",
    {
      title: "Get customer-wide API key audit trail",
      description:
        "Get the most recent 100 audit events across ALL of your API keys. Use for an account-wide review of key activity; for one key use key_get_audit. Requires the api_keys:read scope. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: FORBIDDEN (403); INTERNAL_ERROR (500).",
      inputSchema: { ...localPagingShape, customer_id: customerId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ customer_id, page, per_page }) =>
      formatResponse(
        pageList(await client.get(`/v1/customers/${customer_id}/api-keys/audit`), page, per_page)
      )
  );
}
