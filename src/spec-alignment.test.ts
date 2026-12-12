// Request-shape tests for the tools aligned with WARP's published customer
// OpenAPI spec (warp-customer.openapi.json). Each test calls a tool through
// the MCP client and asserts the HTTP method, path, query and body it sends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./server.js";
import { WarpClient } from "./client.js";
import type { Config } from "./config.js";
import { formatResponse } from "./utils/formatting.js";

const TEST_CONFIG: Config = {
  baseUrl: "https://api.warp.test",
  apiToken: "rk_test_abc123",
  requestTimeoutMs: 5000,
};

const UUID = "0b9a8c7d-6e5f-4a3b-9c1d-2e3f4a5b6c7d";
const UUID2 = "11111111-2222-4333-8444-555555555555";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function connectedClient(): Promise<Client> {
  const server = createServer(new WarpClient(TEST_CONFIG));
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

interface Sent {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  headers: Record<string, string>;
  text: string;
  isError: boolean;
}

describe("tools match the customer spec", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let client: Client;

  beforeEach(async () => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    client = await connectedClient();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Calls one tool against a canned response and returns what it sent.
  async function call(
    name: string,
    args: Record<string, unknown>,
    response: unknown = { success: true, data: {} },
    status = 200
  ): Promise<Sent> {
    fetchMock.mockResolvedValue(
      typeof response === "string"
        ? new Response(response, { status })
        : jsonResponse(response, status)
    );
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    const text = content.map((c) => c.text).join("\n");
    expect(fetchMock, `${name}: ${text}`).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    const u = new URL(String(url));
    let body: unknown;
    if (init.body === undefined) body = undefined;
    else if (typeof init.body === "string") body = JSON.parse(init.body);
    else body = init.body;
    return {
      method: init.method,
      path: u.pathname,
      query: Object.fromEntries(u.searchParams.entries()),
      body,
      headers: init.headers,
      text,
      isError: Boolean(result.isError),
    };
  }

  async function description(name: string): Promise<string> {
    const { tools } = await client.listTools();
    return tools.find((t) => t.name === name)?.description ?? "";
  }

  async function inputKeys(name: string): Promise<string[]> {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === name);
    return Object.keys(
      (tool?.inputSchema as { properties?: object })?.properties ?? {}
    ).sort();
  }

  // -------------------------------------------------------------------
  // Messaging
  // -------------------------------------------------------------------

  it("msg_create_brand sends the camelCase BrandPayload", async () => {
    const sent = await call("msg_create_brand", {
      displayName: "Acme Coffee",
      legalName: "Acme Coffee LLC",
      entityType: "PRIVATE_PROFIT",
      taxId: "12-3456789",
      primaryContactEmail: "ops@acme.example",
      altBusinessIdType: "DUNS",
    });
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe("/v1/messaging/brands");
    expect(sent.body).toEqual({
      displayName: "Acme Coffee",
      legalName: "Acme Coffee LLC",
      entityType: "PRIVATE_PROFIT",
      taxId: "12-3456789",
      primaryContactEmail: "ops@acme.example",
      altBusinessIdType: "DUNS",
    });
    expect(await inputKeys("msg_create_brand")).toEqual(
      [
        "altBusinessId", "altBusinessIdType", "brandRelationship", "city",
        "companyName", "country", "displayName", "entityType", "legalName",
        "postalCode", "primaryContactEmail", "primaryContactName",
        "primaryContactPhone", "state", "stockExchange", "stockSymbol",
        "street", "taxId", "vertical", "website",
      ].sort()
    );
  });

  it("msg_update_brand PUTs the BrandPayload without the id", async () => {
    const sent = await call("msg_update_brand", {
      id: UUID,
      displayName: "Acme",
      legalName: "Acme LLC",
      entityType: "NON_PROFIT",
    });
    expect(sent.method).toBe("PUT");
    expect(sent.path).toBe(`/v1/messaging/brands/${UUID}`);
    expect(sent.body).toEqual({
      displayName: "Acme",
      legalName: "Acme LLC",
      entityType: "NON_PROFIT",
    });
  });

  it("msg_create_campaign sends the camelCase CampaignPayload", async () => {
    const sent = await call("msg_create_campaign", {
      brandId: UUID,
      useCase: "MARKETING",
      description: "Weekly offers to opted-in coffee club members, sent Fridays.",
      messageFlow: "Customers text JOIN to the shop number and confirm by reply.",
      sampleMessages: ["Acme: 20% off Friday. Reply STOP to end."],
      subscriberOptout: true,
      affiliateMarketing: false,
      privacyPolicyUrl: "https://acme.example/privacy",
    });
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe("/v1/messaging/campaigns");
    expect(sent.body).toEqual({
      brandId: UUID,
      useCase: "MARKETING",
      description: "Weekly offers to opted-in coffee club members, sent Fridays.",
      messageFlow: "Customers text JOIN to the shop number and confirm by reply.",
      sampleMessages: ["Acme: 20% off Friday. Reply STOP to end."],
      subscriberOptout: true,
      affiliateMarketing: false,
      privacyPolicyUrl: "https://acme.example/privacy",
    });
    expect(await inputKeys("msg_create_campaign")).toEqual(
      [
        "affiliateMarketing", "ageGated", "autoRenewal", "brandId",
        "description", "directLending", "embeddedLink", "embeddedPhone",
        "helpKeywords", "helpMessage", "messageFlow", "numberPool",
        "optinKeywords", "optinMessage", "optoutKeywords", "optoutMessage",
        "privacyPolicyUrl", "resellerId", "sampleMessages", "subUseCases",
        "subscriberHelp", "subscriberOptin", "subscriberOptout", "termsUrl",
        "useCase",
      ].sort()
    );
  });

  it("msg_update_campaign PUTs the CampaignPayload without the id", async () => {
    const sent = await call("msg_update_campaign", {
      id: UUID,
      sampleMessages: ["a", "b"],
    });
    expect(sent.method).toBe("PUT");
    expect(sent.path).toBe(`/v1/messaging/campaigns/${UUID}`);
    expect(sent.body).toEqual({ sampleMessages: ["a", "b"] });
  });

  it("msg_delete_brand sends confirm_holders as a query parameter", async () => {
    const sent = await call(
      "msg_delete_brand",
      { id: UUID, confirm_holders: true },
      ""
    );
    expect(sent.method).toBe("DELETE");
    expect(sent.path).toBe(`/v1/messaging/brands/${UUID}`);
    expect(sent.query).toEqual({ confirm_holders: "true" });
    expect(sent.body).toBeUndefined();
  });

  it("msg_elect_cnp requires its body and passes it through", async () => {
    const sent = await call("msg_elect_cnp", {
      id: UUID,
      body: { cnpId: "SINCH" },
    });
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe(`/v1/messaging/campaigns/${UUID}/cnp`);
    expect(sent.body).toEqual({ cnpId: "SINCH" });

    fetchMock.mockReset();
    const missing = await client.callTool({
      name: "msg_elect_cnp",
      arguments: { id: UUID },
    });
    expect(missing.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("msg_nudge_cnp sends no body unless one is given", async () => {
    const sent = await call("msg_nudge_cnp", { id: UUID }, "", 202);
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe(`/v1/messaging/campaigns/${UUID}/nudge`);
    expect(sent.body).toBeUndefined();
  });

  it("the sharing tools call the access-request, unlink and claim routes", async () => {
    const cases: Array<[string, Record<string, unknown>, string, string, unknown]> = [
      ["msg_list_brand_access_requests", { id: UUID }, "GET", `/v1/messaging/brands/${UUID}/access-requests`, undefined],
      ["msg_unlink_brand", { id: UUID }, "POST", `/v1/messaging/brands/${UUID}/unlink`, undefined],
      ["msg_list_campaign_access_requests", { id: UUID }, "GET", `/v1/messaging/campaigns/${UUID}/access-requests`, undefined],
      ["msg_unlink_campaign", { id: UUID }, "POST", `/v1/messaging/campaigns/${UUID}/unlink`, undefined],
      ["msg_deny_claim_request", { id: UUID }, "POST", `/v1/messaging/claim-requests/${UUID}/deny`, undefined],
      ["msg_grant_claim_request", { id: UUID, include_brand: true }, "POST", `/v1/messaging/claim-requests/${UUID}/grant`, { include_brand: true }],
    ];
    for (const [name, args, method, path, body] of cases) {
      fetchMock.mockReset();
      const sent = await call(name, args);
      expect(sent.method, name).toBe(method);
      expect(sent.path, name).toBe(path);
      expect(sent.body, name).toEqual(body);
    }
  });

  it("msg_list_claim_requests passes the state filter", async () => {
    const sent = await call("msg_list_claim_requests", {
      state: "pending,granted",
    });
    expect(sent.path).toBe("/v1/messaging/claim-requests");
    expect(sent.query).toEqual({ state: "pending,granted" });
  });

  it("msg_list_numbers pages the full list so every number is reachable", async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({
      tn: String(3035550000 + i),
    }));
    const sent = await call(
      "msg_list_numbers",
      { page: 3, per_page: 50 },
      { success: true, data: { items, pagination: { page: 1, per_page: 120, total: 120, total_pages: 1 } } }
    );
    expect(sent.path).toBe("/v1/messaging/numbers");
    expect(sent.query).toEqual({});
    const out = JSON.parse(sent.text);
    expect(out.data.items).toHaveLength(20);
    expect(out.data.items[0].tn).toBe("3035550100");
    expect(out.data.pagination).toEqual({
      page: 3,
      per_page: 50,
      total: 120,
      total_pages: 3,
    });
  });

  it("msg_send names the spec's send errors", async () => {
    const d = await description("msg_send");
    for (const code of ["FROM_NOT_OWNED", "CAMPAIGN_NOT_APPROVED", "INVALID_TO", "INTERNAL_ERROR"]) {
      expect(d).toContain(code);
    }
    expect(d).toContain("NOT delivered");
  });
  // -------------------------------------------------------------------
  // Account, network, billing
  // -------------------------------------------------------------------

  it("net_get_vendor_ips passes trunk_id", async () => {
    const sent = await call("net_get_vendor_ips", { trunk_id: UUID });
    expect(sent.method).toBe("GET");
    expect(sent.path).toBe("/v1/network/vendor-ips");
    expect(sent.query).toEqual({ trunk_id: UUID });
  });

  it("bill_get_ledger_statement passes from and to", async () => {
    const sent = await call("bill_get_ledger_statement", {
      from: "2026-11-01",
      to: "2026-12-01",
    });
    expect(sent.path).toBe("/v1/billing/ledger/statement");
    expect(sent.query).toEqual({ from: "2026-11-01", to: "2026-12-01" });
  });

  it("bill_pay generates an Idempotency-Key, sends dollar strings and returns the key", async () => {
    const sent = await call(
      "bill_pay",
      { amount: "100.00", invoice_id: "inv-1" },
      { success: true, data: { status: "succeeded" } },
      201
    );
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe("/v1/billing/payments");
    expect(sent.body).toEqual({ amount: "100.00", invoice_id: "inv-1" });
    const key = sent.headers["Idempotency-Key"];
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent.text).toContain(`idempotency_key "${key}"`);
  });

  it("bill_pay sends a caller-supplied key and refuses a numeric amount", async () => {
    const sent = await call("bill_pay", {
      amount: "25",
      payment_method_id: "card-1",
      idempotency_key: "pay-2026-12-08-a",
    });
    expect(sent.headers["Idempotency-Key"]).toBe("pay-2026-12-08-a");
    expect(sent.body).toEqual({ amount: "25", payment_method_id: "card-1" });

    fetchMock.mockReset();
    const bad = await client.callTool({
      name: "bill_pay",
      arguments: { amount: 25 },
    });
    expect(bad.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("bill_update_auto_recharge PUTs dollar strings", async () => {
    const sent = await call("bill_update_auto_recharge", {
      enabled: true,
      threshold: "250.00",
      amount: "500.00",
    });
    expect(sent.method).toBe("PUT");
    expect(sent.path).toBe("/v1/billing/auto-recharge");
    expect(sent.body).toEqual({
      enabled: true,
      threshold: "250.00",
      amount: "500.00",
    });
  });

  it("the card tools call the payment-method and payment routes", async () => {
    const cases: Array<[string, Record<string, unknown>, string, string, Record<string, string>]> = [
      ["bill_list_payment_methods", {}, "GET", "/v1/billing/payment-methods", {}],
      ["bill_set_default_payment_method", { id: "card-1" }, "POST", "/v1/billing/payment-methods/card-1/default", {}],
      ["bill_remove_payment_method", { id: "card-1", new_default: "card-2" }, "DELETE", "/v1/billing/payment-methods/card-1", { new_default: "card-2" }],
      ["bill_list_payments", { limit: 5 }, "GET", "/v1/billing/payments", { limit: "5" }],
      ["bill_get_payments_overview", {}, "GET", "/v1/billing/payments/overview", {}],
      ["bill_get_payment", { id: "pay-1" }, "GET", "/v1/billing/payments/pay-1", {}],
      ["bill_get_payment_receipt", { id: "pay-1" }, "GET", "/v1/billing/payments/pay-1/receipt", {}],
      ["bill_get_auto_recharge", {}, "GET", "/v1/billing/auto-recharge", {}],
    ];
    for (const [name, args, method, path, query] of cases) {
      fetchMock.mockReset();
      const sent = await call(name, args);
      expect(sent.method, name).toBe(method);
      expect(sent.path, name).toBe(path);
      expect(sent.query, name).toEqual(query);
    }
  });

  it("bill_get_invoice_pdf returns the PDF as an embedded resource", async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    fetchMock.mockResolvedValue(
      new Response(pdf, {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      })
    );
    const result = await client.callTool({
      name: "bill_get_invoice_pdf",
      arguments: { invoice_id: "inv-9" },
    });
    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toBe(
      "/v1/invoices/inv-9/pdf"
    );
    const content = result.content as Array<Record<string, any>>;
    const res = content.find((c) => c.type === "resource")?.resource;
    expect(res.mimeType).toBe("application/pdf");
    expect(Buffer.from(res.blob, "base64")).toEqual(Buffer.from(pdf));
    expect(res.uri).toBe("warp://invoices/inv-9.pdf");
  });

  it("bill_get_invoice_pdf reports a JSON error as an error", async () => {
    const result = await (async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(
          { success: false, error: { code: "GATEWAY_UNAVAILABLE", message: "x" } },
          503
        )
      );
      return client.callTool({
        name: "bill_get_invoice_pdf",
        arguments: { invoice_id: "inv-9" },
      });
    })();
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ text: string }>;
    expect(content[0].text).toContain("GATEWAY_UNAVAILABLE");
  });
  // -------------------------------------------------------------------
  // CDR analytics
  // -------------------------------------------------------------------

  it("drops cdr_get_dashboard_stats, whose route is not in the customer spec", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain("cdr_get_dashboard_stats");
  });

  it("cdr_get_details names CDR_QUERY_TOO_BROAD and sends the spec's filters", async () => {
    expect(await description("cdr_get_details")).toContain("CDR_QUERY_TOO_BROAD");
    const sent = await call("cdr_get_details", {
      start_date: "2026-12-01",
      end_date: "2026-12-07",
      ani: "303555",
      direction: "inbound",
      limit: 25,
    });
    expect(sent.path).toBe("/v1/cdr/details");
    expect(sent.query).toEqual({
      start_date: "2026-12-01",
      end_date: "2026-12-07",
      ani: "303555",
      direction: "inbound",
      limit: "25",
    });
  });
  // -------------------------------------------------------------------
  // Team
  // -------------------------------------------------------------------

  it("the invitation and HubSpot tools call the team routes", async () => {
    const cases: Array<[string, Record<string, unknown>, string, string]> = [
      ["team_list_invitations", { customer_id: UUID }, "GET", `/v1/customers/${UUID}/invitations`],
      ["team_revoke_invitation", { customer_id: UUID, invitation_id: UUID2 }, "DELETE", `/v1/customers/${UUID}/invitations/${UUID2}`],
      ["team_list_hubspot_contacts", { customer_id: UUID }, "GET", `/v1/customers/${UUID}/hubspot-contacts`],
    ];
    for (const [name, args, method, path] of cases) {
      fetchMock.mockReset();
      const sent = await call(name, args);
      expect(sent.method, name).toBe(method);
      expect(sent.path, name).toBe(path);
    }
  });

  it("team_create_role enforces the spec's limits before calling the API", async () => {
    for (const args of [
      { name: "x".repeat(65), display_name: "A", scopes: ["team:read"] },
      { name: "a", display_name: "", scopes: ["team:read"] },
      { name: "a", display_name: "A", scopes: [] },
      { name: "a", display_name: "A", scopes: ["team:read"], description: "d".repeat(513) },
    ]) {
      const r = await client.callTool({
        name: "team_create_role",
        arguments: { customer_id: UUID, ...args },
      });
      expect(r.isError).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    const sent = await call("team_create_role", {
      customer_id: UUID,
      name: "billing_viewer",
      display_name: "Billing Viewer",
      scopes: ["billing:read"],
    });
    expect(sent.path).toBe(`/v1/customers/${UUID}/roles`);
    expect(sent.body).toEqual({
      name: "billing_viewer",
      display_name: "Billing Viewer",
      scopes: ["billing:read"],
    });
  });
  // -------------------------------------------------------------------
  // Trunks
  // -------------------------------------------------------------------

  it("trunk_create sends the spec's fields and refuses out-of-range values", async () => {
    const sent = await call("trunk_create", {
      name: "HQ PBX",
      auth_type: "IP_ACL",
      capacity_cps_outbound: 10,
      inbound_dnis_format: "e164",
      options_ping_enabled: false,
      sip_config: { codecs: ["PCMU"], dtmf_mode: "rfc2833" },
    });
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe("/v1/trunks");
    expect(sent.body).toEqual({
      name: "HQ PBX",
      auth_type: "IP_ACL",
      capacity_cps_outbound: 10,
      inbound_dnis_format: "e164",
      options_ping_enabled: false,
      sip_config: { codecs: ["PCMU"], dtmf_mode: "rfc2833" },
    });
    fetchMock.mockReset();
    for (const args of [
      { name: "ab", auth_type: "IP_ACL" },
      { name: "HQ PBX", auth_type: "IP_ACL", capacity_cps_inbound: 10001 },
      { name: "HQ PBX", auth_type: "IP_ACL", capacity_channels_outbound: -1 },
      { name: "HQ PBX", auth_type: "IP_ACL", sip_config: { tech_prefix: "1234" } },
    ]) {
      const r = await client.callTool({ name: "trunk_create", arguments: args });
      expect(r.isError).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("trunk_update sends only the fields given, including host_only and enabled", async () => {
    const sent = await call("trunk_update", {
      trunk_id: UUID,
      host_only: true,
      enabled: false,
    });
    expect(sent.method).toBe("PUT");
    expect(sent.path).toBe(`/v1/trunks/${UUID}`);
    expect(sent.body).toEqual({ host_only: true, enabled: false });
  });

  it("trunk IP ACL tools send ip_address, the field the API reads", async () => {
    const add = await call("trunk_add_ip_acl", {
      trunk_id: UUID,
      ip_address: "203.0.113.0/24",
      description: "HQ",
    });
    expect(add.method).toBe("POST");
    expect(add.path).toBe(`/v1/trunks/${UUID}/ips`);
    expect(add.body).toEqual({ ip_address: "203.0.113.0/24", description: "HQ" });
    fetchMock.mockReset();
    const upd = await call("trunk_update_ip_acl", {
      trunk_id: UUID,
      ip_id: UUID2,
      ip_address: "2001:db8::1",
      netmask: 128,
      enabled: true,
    });
    expect(upd.method).toBe("PATCH");
    expect(upd.body).toEqual({ ip_address: "2001:db8::1", netmask: 128, enabled: true });
  });

  it("trunk_create_endpoint refuses port, priority and weight outside the spec", async () => {
    for (const bad of [{ port: 0 }, { priority: 11 }, { weight: 0 }]) {
      const r = await client.callTool({
        name: "trunk_create_endpoint",
        arguments: { trunk_id: UUID, host: "pbx.example.com", ...bad },
      });
      expect(r.isError).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
  // -------------------------------------------------------------------
  // Campaign numbers (readiness items)
  // -------------------------------------------------------------------

  it("msg_list_campaign_numbers describes the item fields and caps per_page at 50", async () => {
    const d = await description("msg_list_campaign_numbers");
    for (const field of ["phone_number", "assigned_at", "messaging_status", "failure_reason", "retryable", "ready_at", "unknown", "is_active", "25 November 2026"]) {
      expect(d, field).toContain(field);
    }
    expect(d).toContain("is_active is always true");
    expect(d).toContain("read messaging_status for whether it can send");
    const sent = await call("msg_list_campaign_numbers", { id: "CABC123", page: 2, per_page: 50 });
    expect(sent.method).toBe("GET");
    expect(sent.path).toBe("/v1/messaging/campaigns/CABC123/numbers");
    expect(sent.query).toEqual({ page: "2", per_page: "50" });
    fetchMock.mockReset();
    const r = await client.callTool({
      name: "msg_list_campaign_numbers",
      arguments: { id: "CABC123", per_page: 500 },
    });
    expect(r.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------
  // Numbers and number operations
  // -------------------------------------------------------------------

  it("num_list sends the sort parameters and num_get_pricing calls the pricing route", async () => {
    const sent = await call("num_list", { sort_by: "acquired_at", sort_order: "desc", size: 50 });
    expect(sent.path).toBe("/v1/numbers");
    expect(sent.query).toEqual({ sort_by: "acquired_at", sort_order: "desc", size: "50" });
    fetchMock.mockReset();
    const pricing = await call("num_get_pricing", {});
    expect(pricing.method).toBe("GET");
    expect(pricing.path).toBe("/v1/numbers/pricing");
  });

  it("num_op_preview passes the spec's selection and action through unchanged", async () => {
    const body = {
      selection: { mode: "list", tns: ["+13035550100", "3035550101"] },
      action: { kind: "release", reason: "customer request" },
    };
    const sent = await call("num_op_preview", body);
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe("/v1/number-operations/previews");
    expect(sent.body).toEqual(body);
    fetchMock.mockReset();
    const bad = await client.callTool({
      name: "num_op_preview",
      arguments: { selection: { mode: "list", tns: ["3035550100"] }, action: { kind: "set_friendly_name", name: "x" } },
    });
    expect(bad.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("num_op_submit sends confirm_count and an Idempotency-Key, generated when omitted", async () => {
    const sent = await call("num_op_submit", { operation_id: UUID, confirm_count: 3 });
    expect(sent.path).toBe(`/v1/number-operations/${UUID}/submit`);
    expect(sent.body).toEqual({ confirm_count: 3 });
    expect(sent.headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent.text).toContain(sent.headers["Idempotency-Key"]);
    fetchMock.mockReset();
    const bare = await call("num_op_submit", { operation_id: UUID, idempotency_key: "k-1" });
    expect(bare.body).toBeUndefined();
    expect(bare.headers["Idempotency-Key"]).toBe("k-1");
  });

  it("num_op_edit and the read tools call their routes", async () => {
    const token = "a".repeat(64);
    const sent = await call("num_op_edit", {
      assignment_id: UUID,
      action: { kind: "set_trunk", trunk_id: UUID2 },
      expected_token: token,
    });
    expect(sent.path).toBe("/v1/number-operations/inline");
    expect(sent.body).toEqual({ assignment_id: UUID, action: { kind: "set_trunk", trunk_id: UUID2 }, expected_token: token });
    expect(sent.headers["Idempotency-Key"]).toBeTruthy();
    const cases: Array<[string, Record<string, unknown>, string, string, Record<string, string>]> = [
      ["num_op_capabilities", {}, "GET", "/v1/number-operations/capabilities", {}],
      ["num_op_list", { size: 20 }, "GET", "/v1/number-operations", { size: "20" }],
      ["num_op_get", { operation_id: UUID }, "GET", `/v1/number-operations/${UUID}`, {}],
      ["num_op_list_items", { operation_id: UUID, state: "failed" }, "GET", `/v1/number-operations/${UUID}/items`, { state: "failed" }],
      ["num_op_get_results_csv", { operation_id: UUID }, "GET", `/v1/number-operations/${UUID}/results.csv`, {}],
      ["num_op_retry_preview", { operation_id: UUID }, "POST", `/v1/number-operations/${UUID}/retry-preview`, {}],
      ["num_op_get_edit_state", { assignment_id: UUID, field: "cnam" }, "GET", `/v1/number-operations/edit-state/${UUID}`, { field: "cnam" }],
    ];
    for (const [name, args, method, path, query] of cases) {
      fetchMock.mockReset();
      const r = await call(name, args);
      expect(r.method, name).toBe(method);
      expect(r.path, name).toBe(path);
      expect(r.query, name).toEqual(query);
    }
  });
  // -------------------------------------------------------------------
  // Porting
  // -------------------------------------------------------------------

  it("port_respond_action posts the action response, with any subset of the fields", async () => {
    const sent = await call("port_respond_action", {
      id: UUID,
      action_id: UUID2,
      response_type: "UPDATE_FIELDS",
      fields: { accountNumber: "12345" },
    });
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe(`/v1/porting/requests/${UUID}/actions/${UUID2}/respond`);
    expect(sent.body).toEqual({ response_type: "UPDATE_FIELDS", fields: { accountNumber: "12345" } });
    fetchMock.mockReset();
    const bad = await client.callTool({
      name: "port_respond_action",
      arguments: { id: UUID, action_id: UUID2, response_type: "UPDATE_FIELDS", fields: { email: "x" } },
    });
    expect(bad.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("port_cancel_request sends tns only when given", async () => {
    const whole = await call("port_cancel_request", { id: UUID });
    expect(whole.path).toBe(`/v1/porting/requests/${UUID}/cancel`);
    expect(whole.body).toBeUndefined();
    fetchMock.mockReset();
    const subset = await call("port_cancel_request", { id: UUID, tns: ["3035551234"] });
    expect(subset.body).toEqual({ tns: ["3035551234"] });
  });

  it("port_set_group_details requires the spec's fields and sends losing_carrier_name", async () => {
    const r = await client.callTool({
      name: "port_set_group_details",
      arguments: { id: UUID, spid: "1234", btn: "3035551234" },
    });
    expect(r.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    const body = {
      btn: "3035551234",
      business_name: "Acme",
      end_user_name: "Acme",
      service_address: "123 Main St, Denver, CO 80202",
      losing_carrier_name: "Old Telco",
    };
    const sent = await call("port_set_group_details", { id: UUID, spid: "1234", ...body });
    expect(sent.method).toBe("PUT");
    expect(sent.path).toBe(`/v1/porting/requests/${UUID}/groups/1234/details`);
    expect(sent.body).toEqual(body);
  });

  it("port_upload_document no longer takes LOA, which has its own route", async () => {
    const r = await client.callTool({
      name: "port_upload_document",
      arguments: { id: UUID, doc_type: "LOA", file_path: "/tmp/x.pdf" },
    });
    expect(r.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("port_download_document returns the file as an embedded resource", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      })
    );
    const r = await client.callTool({
      name: "port_download_document",
      arguments: { id: UUID, doc_id: "doc-1" },
    });
    const content = r.content as Array<{ type: string; resource?: { mimeType: string; blob: string } }>;
    const res = content.find((c) => c.type === "resource");
    expect(res?.resource?.mimeType).toBe("application/pdf");
    expect(res?.resource?.blob).toBe(Buffer.from("%PDF").toString("base64"));
  });
  it("port_upload_loa posts the file with signer_name and signed_at", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const file = join(mkdtempSync(join(tmpdir(), "warp-mcp-")), "loa.pdf");
    writeFileSync(file, "%PDF");
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { id: "d" } }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      })
    );
    await client.callTool({
      name: "port_upload_loa",
      arguments: { id: UUID, spid: "1234", file_path: file, signer_name: "Pat Doe", signed_at: "2026-12-08T15:04:05Z" },
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).pathname).toBe(`/v1/porting/requests/${UUID}/groups/1234/loa/upload`);
    const form = init.body as FormData;
    expect(form.get("signer_name")).toBe("Pat Doe");
    expect(form.get("signed_at")).toBe("2026-12-08T15:04:05Z");
    expect((form.get("file") as File).name).toBe("loa.pdf");
  });
  // -------------------------------------------------------------------
  // Fix round 1: every fetched row is reachable; review minors
  // -------------------------------------------------------------------

  async function refused(name: string, args: Record<string, unknown>) {
    fetchMock.mockReset();
    const r = await client.callTool({ name, arguments: args });
    expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  }

  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));

  it("key_get_audit pages the whole list itself and sends no paging to the API", async () => {
    const sent = await call(
      "key_get_audit",
      { customer_id: UUID, key_id: UUID2, page: 2 },
      { success: true, data: rows(100) }
    );
    expect(sent.path).toBe(`/v1/customers/${UUID}/api-keys/${UUID2}/audit`);
    expect(sent.query).toEqual({});
    const out = JSON.parse(sent.text);
    expect(out.data.map((r: { id: number }) => r.id)).toEqual(rows(100).slice(50).map((r) => r.id));
    expect(out.pagination).toEqual({ page: 2, per_page: 50, total: 100, total_pages: 2 });
    await refused("key_get_audit", { customer_id: UUID, key_id: UUID2, per_page: 51 });
  });

  it("port_get_history and trunk_list_ips page locally; ips are paged inside data", async () => {
    const hist = await call("port_get_history", { id: UUID, page: 4, per_page: 50 }, { success: true, data: rows(200) });
    const h = JSON.parse(hist.text);
    expect(h.data[0].id).toBe(151);
    expect(h.pagination.total_pages).toBe(4);
    fetchMock.mockReset();
    const ips = await call(
      "trunk_list_ips",
      { trunk_id: UUID, page: 2, per_page: 10 },
      { success: true, data: { trunk_group_id: UUID, ips: rows(25) } }
    );
    const d = JSON.parse(ips.text).data;
    expect(d.ips.map((r: { id: number }) => r.id)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(d.pagination).toEqual({ page: 2, per_page: 10, total: 25, total_pages: 3 });
    expect(d.trunk_group_id).toBe(UUID);
  });

  it("bill_list_ledger fetches only up to the end of the page and refuses past 500", async () => {
    const sent = await call("bill_list_ledger", { page: 2, per_page: 50 }, { success: true, data: rows(100) });
    expect(sent.path).toBe("/v1/billing/ledger");
    expect(sent.query).toEqual({ limit: "100" });
    const out = JSON.parse(sent.text);
    expect(out.data[0].id).toBe(51);
    expect(out.data).toHaveLength(50);
    expect(out.pagination).toEqual({ page: 2, per_page: 50, has_more: true });
    fetchMock.mockReset();
    const short = await call("bill_list_ledger", {}, { success: true, data: rows(7) });
    expect(short.query).toEqual({ limit: "50" });
    expect(JSON.parse(short.text).pagination.has_more).toBe(false);
    expect(await inputKeys("bill_list_ledger")).toEqual(["page", "per_page"]);
    await refused("bill_list_ledger", { page: 11, per_page: 50 });
  });

  it("list_page shows the next 50 of a list inside a record", async () => {
    const lines = rows(120);
    const sent = await call(
      "bill_get_invoice",
      { invoice_id: UUID, list_page: 3 },
      { success: true, data: { id: UUID, lines } }
    );
    expect(sent.query).toEqual({});
    const out = JSON.parse(sent.text).data.lines;
    expect(out.items.map((r: { id: number }) => r.id)).toEqual(lines.slice(100).map((r) => r.id));
    expect(out._meta).toMatchObject({ total: 120, returned: 20, list_page: 3, list_pages: 3, has_more: false });
    fetchMock.mockReset();
    const first = await call("bill_get_invoice", { invoice_id: UUID }, { success: true, data: { lines } });
    expect(JSON.parse(first.text).data.lines._meta).toMatchObject({ returned: 50, list_page: 1, has_more: true });
  });

  it("num_op_list does not send list_page to the API", async () => {
    const sent = await call("num_op_list", { size: 20, list_page: 2 });
    expect(sent.query).toEqual({ size: "20" });
  });

  it("msg_list, msg_list_brands and msg_list_campaigns cap per_page at 50", async () => {
    for (const name of ["msg_list", "msg_list_brands", "msg_list_campaigns"]) {
      await refused(name, { per_page: 51 });
      await refused(name, { per_page: 0 });
    }
    const sent = await call("msg_list_brands", { page: 2, per_page: 50 });
    expect(sent.query).toEqual({ page: "2", per_page: "50" });
  });

  it("bill_update_auto_recharge requires enabled", async () => {
    await refused("bill_update_auto_recharge", { threshold: "250.00", amount: "500.00" });
    const sent = await call("bill_update_auto_recharge", { enabled: false });
    expect(sent.method).toBe("PUT");
    expect(sent.body).toEqual({ enabled: false });
  });

  it("a success with no body says so instead of returning empty text", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const r = await client.callTool({
      name: "team_revoke_invitation",
      arguments: { customer_id: UUID, invitation_id: UUID2 },
    });
    expect(r.isError).toBeFalsy();
    const content = r.content as Array<{ type: string; text: string }>;
    expect(content).toEqual([{ type: "text", text: "Done: the API answered success with no body." }]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("DELETE");
    expect(new URL(url).pathname).toBe(`/v1/customers/${UUID}/invitations/${UUID2}`);
  });

  it("bill_pay and msg_grant_claim_request are marked destructive", async () => {
    const { tools } = await client.listTools();
    for (const name of ["bill_pay", "msg_grant_claim_request"]) {
      expect(tools.find((t) => t.name === name)?.annotations?.destructiveHint, name).toBe(true);
    }
  });

  it("port tools enforce the spec's required fields and note visibility", async () => {
    await refused("port_create_request", { name: "Move" });
    const created = await call("port_create_request", { name: "Move", desired_due_date: "2027-01-15" });
    expect(created.method).toBe("POST");
    expect(created.path).toBe("/v1/porting/requests");
    expect(created.body).toEqual({ name: "Move", desired_due_date: "2027-01-15" });
    await refused("port_add_note", { id: UUID, body: "hi", visibility: "internal" });
    fetchMock.mockReset();
    const note = await call("port_add_note", { id: UUID, body: "hi", visibility: "customer" });
    expect(note.path).toBe(`/v1/porting/requests/${UUID}/notes`);
    expect(note.body).toEqual({ body: "hi", visibility: "customer" });
  });

  it("port_activate and port_resubmit_request send tns only when given", async () => {
    for (const [name, suffix] of [["port_activate", "activate"], ["port_resubmit_request", "resubmit"]]) {
      fetchMock.mockReset();
      const whole = await call(name, { id: UUID });
      expect(whole.method).toBe("POST");
      expect(whole.path).toBe(`/v1/porting/requests/${UUID}/${suffix}`);
      expect(whole.body).toBeUndefined();
      fetchMock.mockReset();
      const subset = await call(name, { id: UUID, tns: ["3035551234"] });
      expect(subset.body).toEqual({ tns: ["3035551234"] });
    }
  });

  it("trunk_update_endpoint, role tools and num_search enforce the spec's limits", async () => {
    for (const bad of [{ port: 70000 }, { priority: 0 }, { weight: 101 }]) {
      await refused("trunk_update_endpoint", { trunk_id: UUID, endpoint_id: UUID2, ...bad });
    }
    await refused("team_update_role", { customer_id: UUID, role_id: UUID2, display_name: "x".repeat(129) });
    await refused("team_update_role", { customer_id: UUID, role_id: UUID2, description: "x".repeat(513) });
    await refused("team_duplicate_role", { customer_id: UUID, role_id: UUID2, name: "x".repeat(65), display_name: "Copy" });
    await refused("team_duplicate_role", { customer_id: UUID, role_id: UUID2, name: "copy", display_name: "" });
    await refused("num_search", { size: 51 });
    await refused("num_search", { page: 0 });
    const sent = await call("num_search", { npa: "303", size: 50, page: 2 });
    expect(sent.path).toBe("/v1/numbers/search");
    expect(sent.query).toMatchObject({ npa: "303", size: "50", page: "2" });
  });
  // -------------------------------------------------------------------
  // Fix round 2: per-number outcomes are never cut; previews take list_page
  // -------------------------------------------------------------------

  const tn = (i: number) => String(3035550000 + i);

  async function callBlocks(name: string, args: Record<string, unknown>, response: unknown) {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(jsonResponse(response));
    const r = await client.callTool({ name, arguments: args });
    expect(fetchMock).toHaveBeenCalledOnce();
    return {
      isError: Boolean(r.isError),
      blocks: (r.content as Array<{ type: string; text: string }>).map((c) => c.text),
      init: fetchMock.mock.calls[0][1] as RequestInit,
      url: String(fetchMock.mock.calls[0][0]),
    };
  }

  it("port_execute_transfer shows every per-number result and summarises every failure", async () => {
    const items = Array.from({ length: 120 }, (_, i) =>
      i % 3 === 2
        ? { tn: tn(i), transferred: false, reason: i > 60 ? "invalid_pin" : "poi_locked" }
        : { tn: tn(i), transferred: true, reason: "" }
    );
    const { blocks, init, url } = await callBlocks(
      "port_execute_transfer",
      { items: [{ tn: tn(0), pin: "1234" }] },
      { success: true, data: items }
    );
    expect(new URL(url).pathname).toBe("/v1/porting/transfer");
    expect(init.method).toBe("POST");
    expect(blocks).toHaveLength(2);
    const json = JSON.parse(blocks[0]);
    expect(json.data).toHaveLength(120);
    expect(blocks[1]).toContain("total 120, transferred 80, failed 40");
    expect(blocks[1]).toContain("invalid_pin (20): ");
    expect(blocks[1]).toContain(tn(119));
    expect(blocks[1]).toContain("poi_locked (20): ");
  });

  it("msg_unlink_brand and msg_unlink_campaign never cut removed or failed numbers", async () => {
    for (const [name, path] of [
      ["msg_unlink_brand", "/v1/messaging/brands/B1/unlink"],
      ["msg_unlink_campaign", "/v1/messaging/campaigns/B1/unlink"],
    ]) {
      const removed = Array.from({ length: 60 }, (_, i) => tn(i));
      const failed = Array.from({ length: 55 }, (_, i) => ({
        tn: tn(100 + i),
        reason: "upstream_busy",
        retryable: true,
        message: "Try again shortly.",
      }));
      const { blocks, url } = await callBlocks(name, { id: "B1" }, {
        success: true,
        data: { left: false, message: "Some numbers could not come off.", removed, failed, truncated: false },
      });
      expect(new URL(url).pathname, name).toBe(path);
      expect(blocks, name).toHaveLength(2);
      const data = JSON.parse(blocks[0]).data;
      expect(data.removed, name).toHaveLength(60);
      expect(data.failed, name).toHaveLength(55);
      expect(blocks[1], name).toContain("removed 60, failed 55");
      expect(blocks[1], name).toContain("left: false");
      expect(blocks[1], name).toContain(tn(154));
    }
  });

  it("port_preview_transfer and port_preview take list_page", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({ tn: tn(i), on_net: true, eligible: true, reason: "", owning_customer_ban: "****" }));
    const pt = await callBlocks("port_preview_transfer", { tns: [tn(0)], list_page: 3 }, { success: true, data: rows });
    expect(JSON.parse(pt.init.body as string)).toEqual({ tns: [tn(0)] });
    const out = JSON.parse(pt.blocks[0]).data;
    expect(out.items.map((r: { tn: string }) => r.tn)).toEqual(rows.slice(100).map((r) => r.tn));
    expect(out._meta).toMatchObject({ total: 120, list_page: 3, list_pages: 3 });
    const tns = Array.from({ length: 120 }, (_, i) => tn(i));
    const pp = await callBlocks("port_preview", { tns: [tn(0)], list_page: 2 }, {
      success: true,
      data: { tn_count: 120, groups: [{ spid: "1234", carrier: "X", on_net: false, portable: true, portable_unknown: false, tns }] },
    });
    expect(JSON.parse(pp.init.body as string)).toEqual({ tns: [tn(0)] });
    const g = JSON.parse(pp.blocks[0]).data.groups[0].tns;
    expect(g.items).toEqual(tns.slice(50, 100));
    expect(g._meta).toMatchObject({ list_page: 2, list_pages: 3 });
  });

  it("list_page past the last page says so", async () => {
    const lines = rows(120);
    const sent = await call("bill_get_invoice", { invoice_id: UUID, list_page: 9 }, { success: true, data: { lines } });
    const meta = JSON.parse(sent.text).data.lines._meta;
    expect(meta.returned).toBe(0);
    expect(meta.message).toBe("list_page 9 is past the last page (3) of this list of 120 items.");
  });

  it("a result cut at 40,000 characters names the list_per_page that fits", async () => {
    const big = Array.from({ length: 50 }, (_, i) => ({ id: i, note: "x".repeat(1000) }));
    const sent = await call("trunk_list", {}, { success: true, data: big });
    expect(sent.text).toContain("[truncated");
    const m = sent.text.match(/The cut falls in data at item (\d+) of 50\. Every item of every list is shown, without a cut, with list_per_page (\d+) and list_page 1 to (\d+)\./);
    expect(m).not.toBeNull();
    const [, , k, n] = m!.map(Number);
    const seen = new Set<number>();
    for (let p = 1; p <= n; p++) {
      fetchMock.mockReset();
      const page = await call("trunk_list", { list_page: p, list_per_page: k }, { success: true, data: big });
      expect(page.text).not.toContain("[truncated");
      expect(page.query).toEqual({});
      for (const row of JSON.parse(page.text).data.items) seen.add(row.id);
    }
    expect(seen.size).toBe(50);
  });
  it("trunk_list_credential_calls pages its rows locally", async () => {
    const sent = await call("trunk_list_credential_calls", { trunk_id: UUID, cred_id: UUID2, page: 3, per_page: 50 }, { success: true, data: rows(120) });
    expect(sent.query).toEqual({});
    const out = JSON.parse(sent.text);
    expect(out.data).toHaveLength(20);
    expect(out.pagination).toEqual({ page: 3, per_page: 50, total: 120, total_pages: 3 });
  });
  // Fix round 3: a port of full-size number records stays reachable.
  // One number record in the server's field order (tniq.PortProjectDetail),
  // printed with indentation at least 817 characters, the size the review
  // measured: large enough to test the real 40,000-character cut.
  const portTn = (g: number, i: number) => ({
    tn: String(3035550000 + g * 1000 + i),
    current_spid: "567G",
    current_ocn: "567G",
    current_lrn: "3035559999",
    foc_date: "2027-01-15T00:00:00Z",
    lifecycle_state: "READY_FOR_SUBMISSION",
    lifecycle_state_display: "Ready for submission",
    validation_status: "INVALID",
    validation_errors: {
      end_user_name: "End user name does not match the CSR",
      service_address: "Street number does not match the CSR",
    },
    can_activate: false,
    locality: "DENVER",
    state: "CO",
    npa: "303",
    nxx: "555",
    account_number: "ACCT-000123456789",
    pin: "1234",
    btn: "3035550000",
    end_user_name: "Example End User With A Long Business Name LLC",
    business_name: "Example End User LLC",
  });
  it("the port test records are full size", () => {
    expect(JSON.stringify({ a: [portTn(0, 0)] }, null, 2).length).toBeGreaterThanOrEqual(817);
  });
  const spidOf = (g: number) => `S${String(g).padStart(3, "0")}`;
  const portAnswer = (sizes: number[]) => ({
    success: true,
    data: {
      request: { id: UUID, name: "Move", derived_status: "draft" },
      project: { id: "P1", total_tns: sizes.reduce((a, b) => a + b, 0) },
      groups: sizes.map((n, g) => ({ spid: spidOf(g), tns: Array.from({ length: n }, (_, i) => portTn(g, i)) })),
      group_state: sizes.map((n, g) => ({ losing_spid: spidOf(g), tn_count: n })),
      customer_actions: [{ id: "ACT-1", code: "LOA_REJECTED", allowed_response: "UPLOAD_REPLACEMENT_DOCUMENT", group_id: "G0", tns: ["3035550000"], message: "Upload a new LOA." }],
      resume: { allowed: true, step: "submit", reason: "" },
    },
  });

  async function portBlocks(args: Record<string, unknown>, answer: unknown) {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(jsonResponse(answer));
    const r = await client.callTool({ name: "port_get_request", arguments: { id: UUID, ...args } });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe(`/v1/porting/requests/${UUID}`);
    expect([...url.searchParams.keys()]).toEqual([]);
    return { blocks: (r.content as Array<{ text: string }>).map((c) => c.text), isError: r.isError };
  }

  // Reads "carrier_group A[ to B] with list_per_page K and list_page 1[ to N]"
  // from a cut note into one entry per group.
  function groupAdvice(note: string): Map<number, { k: number; n: number }> {
    const out = new Map<number, { k: number; n: number }>();
    for (const m of note.matchAll(/carrier_group (\d+)(?: to (\d+))? with list_per_page (\d+) and list_page 1(?: to (\d+))?/g)) {
      const a = Number(m[1]);
      const b = m[2] ? Number(m[2]) : a;
      for (let g = a; g <= b; g++) out.set(g, { k: Number(m[3]), n: m[4] ? Number(m[4]) : 1 });
    }
    return out;
  }

  // "whole": one list_per_page for the whole port shows every number in the
  // fewest calls, fewer than one call per group. "groups": no single
  // list_per_page fits, so the note names values per carrier group.
  const portCases: Array<[string, number[], "whole" | "groups"]> = [
    ["2 groups of 30", [30, 30], "whole"],
    ["1 group of 120", [120], "whole"],
    ["120 groups of 3", Array(120).fill(3), "whole"],
    ["12 groups of 5", Array(12).fill(5), "whole"],
    ["8 groups of 10", Array(8).fill(10), "whole"],
    ["7 groups of 49", Array(7).fill(49), "groups"],
    ["7 groups of 60", Array(7).fill(60), "groups"],
    ["12 groups of 170", Array(12).fill(170), "groups"],
    ["51 groups, one of 60", [...Array(25).fill(1), 60, ...Array(25).fill(1)], "groups"],
  ];
  for (const [label, sizes, form] of portCases) {
    it(`port_get_request: following the cut note shows every number and the customer actions (${label})`, async () => {
      const answer = portAnswer(sizes);
      const { blocks: first } = await portBlocks({}, answer);
      expect(first).toHaveLength(2);
      expect(first[1]).toMatch(/^customer_actions \(all 1, never cut\):\n\[\{"id":"ACT-1"/);
      expect(first[0]).toContain("[truncated");
      expect(first[0]).toMatch(/The cut falls in data\.groups(\[\d+\]\.tns)? at item \d+ of \d+\./);
      expect(first[0]).not.toContain("does not fit");
      const seen = new Set<string>();
      const page = async (args: Record<string, unknown>) => {
        const { blocks } = await portBlocks(args, answer);
        expect(blocks[0], JSON.stringify(args)).not.toContain("[truncated");
        expect(blocks[1]).toMatch(/^customer_actions \(all 1, never cut\):/);
        const data = JSON.parse(blocks[0]).data;
        expect(data.request.id).toBe(UUID);
        expect(data.resume.step).toBe("submit");
        return data;
      };
      const items = (v: { items?: unknown[] } | unknown[]) => (Array.isArray(v) ? v : v.items ?? []);
      if (form === "whole") {
        expect(first[0]).not.toContain("carrier_group");
        const m = first[0].match(/with list_per_page (\d+) and list_page 1 to (\d+)\./);
        expect(m).not.toBeNull();
        const [k, n] = [Number(m![1]), Number(m![2])];
        if (sizes.length > 2) expect(n).toBeLessThan(sizes.length);
        for (let p = 1; p <= n; p++) {
          const data = await page({ list_page: p, list_per_page: k });
          for (const g of items(data.groups) as Array<{ tns: unknown[] }>) {
            for (const t of items(g.tns) as Array<{ tn: string }>) seen.add(t.tn);
          }
        }
      } else {
        const advice = groupAdvice(first[0]);
        expect([...advice.keys()].sort((a, b) => a - b)).toEqual(sizes.map((_, g) => g + 1));
        for (const [g, { k, n }] of advice) {
          for (let p = 1; p <= n; p++) {
            const data = await page({ carrier_group: g, list_page: p, list_per_page: k });
            expect(data.carrier_group).toMatchObject({ position: g, of: sizes.length, spid: spidOf(g - 1) });
            expect(data.groups).toHaveLength(1);
            expect(data.groups[0].spid).toBe(spidOf(g - 1));
            expect(data.group_state).toEqual([{ losing_spid: spidOf(g - 1), tn_count: sizes[g - 1] }]);
            for (const t of items(data.groups[0].tns) as Array<{ tn: string }>) seen.add(t.tn);
          }
        }
      }
      const all = sizes.flatMap((n, g) => Array.from({ length: n }, (_, i) => portTn(g, i).tn));
      expect(seen.size).toBe(all.length);
      for (const tn of all) expect(seen.has(tn)).toBe(true);
    });
  }

  it("port_get_request: an all-digit SPID sent as a number past the last group is pointed to the string form", async () => {
    const answer = portAnswer([3, 4, 5]);
    answer.data.groups[1].spid = "6006";
    answer.data.group_state[1].losing_spid = "6006";
    const past = await portBlocks({ carrier_group: 6006 }, answer);
    expect(past.isError).toBe(true);
    expect(past.blocks[0]).toContain("carrier_group 6006 is past the last carrier group (3).");
    expect(past.blocks[0]).toContain('send carrier_group as the string "6006"');
    expect(past.blocks[0]).toContain("Carrier groups by position: 1 (S000), 2 (6006), 3 (S002).");
    const bySpid = await portBlocks({ carrier_group: "6006" }, answer);
    expect(JSON.parse(bySpid.blocks[0]).data.carrier_group).toMatchObject({ position: 2, spid: "6006" });
    const plain = await portBlocks({ carrier_group: 9 }, answer);
    expect(plain.blocks[0]).toBe("Error: carrier_group 9 is past the last carrier group (3).");
  });

  it("port_get_request carrier_group picks a group by position or losing SPID and is never sent", async () => {
    const answer = portAnswer([3, 4, 5]);
    const byPos = await portBlocks({ carrier_group: 2 }, answer);
    const bySpid = await portBlocks({ carrier_group: spidOf(1) }, answer);
    expect(bySpid.blocks).toEqual(byPos.blocks);
    const data = JSON.parse(byPos.blocks[0]).data;
    expect(data.groups).toHaveLength(1);
    expect(data.groups[0].tns).toHaveLength(4);
    expect(data.project.id).toBe("P1");
    expect(data.customer_actions).toBe("All 1 are in the next block, never cut.");
    const past = await portBlocks({ carrier_group: 4 }, answer);
    expect(past.isError).toBe(true);
    expect(past.blocks[0]).toContain("carrier_group 4 is past the last carrier group (3)");
    const none = await portBlocks({ carrier_group: "XXXX" }, answer);
    expect(none.isError).toBe(true);
    expect(none.blocks[0]).toContain('No carrier group has losing SPID "XXXX"');
    await refused("port_get_request", { id: UUID, carrier_group: 0 });
  });

  it("a cut note names the list_per_page with the fewest calls, even when a smaller one wins", () => {
    // The review's case: the largest list_per_page that fits needs more calls
    // than a small one that cuts the group list and shows each group whole.
    const sizes = [37, 10, 11, 10];
    const data = { data: { groups: sizes.map((n, g) => ({ spid: spidOf(g), tns: Array.from({ length: n }, (_, i) => portTn(g, i)) })) } };
    const all = sizes.flatMap((n, g) => Array.from({ length: n }, (_, i) => portTn(g, i).tn));
    // Brute force: calls needed at each list_per_page, or null when a page is cut.
    const callsAt = (k: number): number | null => {
      const seen = new Set<string>();
      for (let p = 1; seen.size < all.length; p++) {
        const text = (formatResponse(data, { listPage: p, listPerPage: k }).content[0] as { text: string }).text;
        if (text.includes("[truncated")) return null;
        const groups = JSON.parse(text).data.groups;
        for (const g of Array.isArray(groups) ? groups : groups.items) {
          for (const t of Array.isArray(g.tns) ? g.tns : g.tns.items) seen.add(t.tn);
        }
        if (seen.size === all.length) return p;
      }
      return null;
    };
    const counts = Array.from({ length: 50 }, (_, i) => ({ k: i + 1, n: callsAt(i + 1) })).filter((c) => c.n !== null);
    const fewest = Math.min(...counts.map((c) => c.n as number));
    const largest = counts[counts.length - 1];
    expect(largest.n).toBeGreaterThan(fewest);
    const text = (formatResponse(data, { listPage: 1 }).content[0] as { text: string }).text;
    const m = text.match(/with list_per_page (\d+) and list_page 1 to (\d+)\./);
    expect(m).not.toBeNull();
    expect(Number(m![2])).toBe(fewest);
    expect(callsAt(Number(m![1]))).toBe(fewest);
  });

  it("a cut note searches every list_per_page from 1 to 50, not only below the caller's", () => {
    const data = { data: { groups: Array.from({ length: 6 }, (_, g) => ({ spid: spidOf(g), tns: Array.from({ length: 60 }, (_, i) => portTn(g, i)) })) } };
    const first = formatResponse(data, { listPage: 1, listPerPage: 3 }).content[0] as { text: string };
    expect(first.text).toContain("[truncated");
    const m = first.text.match(/with list_per_page (\d+) and list_page 1 to (\d+)\./);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(3);
    const seen = new Set<string>();
    for (let p = 1; p <= Number(m![2]); p++) {
      const text = (formatResponse(data, { listPage: p, listPerPage: Number(m![1]) }).content[0] as { text: string }).text;
      expect(text).not.toContain("[truncated");
      const groups = JSON.parse(text).data.groups;
      for (const g of Array.isArray(groups) ? groups : groups.items) {
        for (const t of Array.isArray(g.tns) ? g.tns : g.tns.items) seen.add(t.tn);
      }
    }
    expect(seen.size).toBe(360);
  });

  it("port_submit_request and port_respond_action show customer_actions whole in their own block", async () => {
    const actions = Array.from({ length: 3 }, (_, i) => ({ id: `ACT-${i}`, code: "C", allowed_response: "ACKNOWLEDGE", tns: Array.from({ length: 120 }, (_, j) => String(3035550000 + j)) }));
    for (const [name, args] of [
      ["port_submit_request", { id: UUID }],
      ["port_respond_action", { id: UUID, action_id: UUID2, response_type: "ACKNOWLEDGE", acknowledged: true }],
    ] as const) {
      fetchMock.mockReset();
      fetchMock.mockResolvedValue(jsonResponse({ success: true, data: { state: "submitted", customer_actions: actions } }));
      const r = await client.callTool({ name, arguments: args });
      const blocks = (r.content as Array<{ text: string }>).map((c) => c.text);
      expect(blocks, name).toHaveLength(2);
      expect(JSON.parse(blocks[0]).data.customer_actions, name).toBe("All 3 are in the next block, never cut.");
      const body = blocks[1].slice(blocks[1].indexOf("\n") + 1);
      expect(body, name).not.toContain("\n");
      expect(JSON.parse(body), name).toEqual(actions);
    }
  });

  it("list_per_page is 1 to 50 and is never sent to the API", async () => {
    await refused("port_get_request", { id: UUID, list_per_page: 0 });
    await refused("port_get_request", { id: UUID, list_per_page: 51 });
    const sent = await call("num_op_list", { list_page: 2, list_per_page: 10 }, { success: true, data: { items: [] } });
    expect(sent.query).toEqual({});
  });
  it("the billing:write tools say OAuth connectors cannot use them", async () => {
    for (const name of ["bill_pay", "bill_update_auto_recharge", "bill_set_default_payment_method", "bill_remove_payment_method"]) {
      expect(await description(name), name).toContain(
        "Hosted connectors approved through OAuth cannot use it (403 FORBIDDEN); it needs an API key given billing:write."
      );
    }
  });

  // -------------------------------------------------------------------
  // Number orders (/v1/number-orders, ringer-warp#467)
  // -------------------------------------------------------------------

  it("num_order_submit sends the order, confirm_count and an Idempotency-Key, generated when omitted", async () => {
    const order = { type: "did", quantity: 25, confirm_count: 25, criteria: { npa: "303", state: "CO" } };
    const sent = await call("num_order_submit", order, { success: true, data: { id: UUID, status: "queued" } }, 202);
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe("/v1/number-orders");
    expect(sent.body).toEqual(order);
    expect(sent.query).toEqual({});
    const key = sent.headers["Idempotency-Key"];
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent.text).toContain(key);
    expect(sent.isError).toBe(false);
    fetchMock.mockReset();
    const own = await call("num_order_submit", { type: "tfn", quantity: 3, confirm_count: 3, idempotency_key: "order-1" });
    expect(own.headers["Idempotency-Key"]).toBe("order-1");
    expect(own.body).toEqual({ type: "tfn", quantity: 3, confirm_count: 3 });
  });

  it("num_order_submit and num_order_quote pass pinned numbers, providers and the configuration through", async () => {
    const order = {
      type: "did",
      quantity: 10,
      numbers: ["3035550100", "+13035550101"],
      provider_by_tn: { "3035550100": "INTELIQUENT" },
      criteria: { rate_center: "Colorado Springs", state: "CO", include_nearby: true },
      configuration: {
        routing: { type: "trunk", trunk_id: UUID2 },
        cnam_lookup: true,
        caller_name: "ACME COFFEE",
        label: "Spring promo",
        campaign_id: "CABC123",
      },
    };
    const quote = await call("num_order_quote", order);
    expect(quote.body).toEqual(order);
    fetchMock.mockReset();
    const sent = await call("num_order_submit", { ...order, confirm_count: 10 });
    expect(sent.body).toEqual({ ...order, confirm_count: 10 });
    fetchMock.mockReset();
    const forward = await call("num_order_quote", {
      type: "did",
      quantity: 2,
      criteria: { lata: "656" },
      configuration: { routing: { type: "forward", forward_to: "3035550199", forward_preserve_ani: false } },
    });
    expect(forward.body).toEqual({
      type: "did",
      quantity: 2,
      criteria: { lata: "656" },
      configuration: { routing: { type: "forward", forward_to: "3035550199", forward_preserve_ani: false } },
    });
  });

  it("number order inputs carry the spec's limits", async () => {
    await refused("num_order_submit", { type: "did", quantity: 5, criteria: { npa: "303" } });
    await refused("num_order_submit", { type: "did", quantity: 0, confirm_count: 0, criteria: { npa: "303" } });
    await refused("num_order_submit", { type: "tfn", quantity: 1, confirm_count: 1, idempotency_key: "" });
    await refused("num_order_submit", { type: "tfn", quantity: 1, confirm_count: 1, idempotency_key: "k".repeat(201) });
    await refused("num_order_quote", { type: "mobile", quantity: 1 });
    await refused("num_order_quote", { type: "tfn", quantity: 1, criteria: { prefix: "900" } });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { npa: "30" } });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { lata: "65" } });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { npa: "303", city: "Denver" } });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { rate_center: "x".repeat(41), state: "CO" } });
    await refused("num_order_quote", { type: "did", quantity: 101, numbers: Array.from({ length: 101 }, (_, i) => `30355${String(i).padStart(5, "0")}`) });
    await refused("num_order_quote", { type: "did", quantity: 1, numbers: ["555-0100"] });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { npa: "303" }, configuration: { routing: { type: "trunk" } } });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { npa: "303" }, configuration: { routing: { type: "reject", trunk_id: UUID } } });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { npa: "303" }, configuration: { routing: { type: "trunk", trunk_id: "t1" } } });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { npa: "303" }, configuration: { label: "x".repeat(256) } });
    await refused("num_order_quote", { type: "did", quantity: 1, criteria: { npa: "303" }, configuration: { e911: true } });
    await refused("num_order_get", { order_id: UUID, state: "reserved" });
    await refused("num_order_get", { order_id: "not-a-uuid" });
    await refused("num_order_set_configuration", { order_id: UUID });
    await refused("num_order_retry_configuration", { order_id: UUID, setting: "e911" });
    await refused("num_order_retry_configuration", { order_id: UUID, reasons: ["campaign_not_active"] });
    await refused("num_order_retry_configuration", { order_id: UUID, setting: "routing", reasons: Array(11).fill("r") });
    const ok = await call("num_order_submit", { type: "tfn", quantity: 1, confirm_count: 1, idempotency_key: "k".repeat(200) });
    expect(ok.headers["Idempotency-Key"]).toHaveLength(200);
  });

  it("num_order_set_configuration replaces the configuration; {} clears it", async () => {
    const configuration = { routing: { type: "reject" }, label: "Batch 7" };
    const sent = await call("num_order_set_configuration", { order_id: UUID, configuration });
    expect(sent.method).toBe("PUT");
    expect(sent.path).toBe(`/v1/number-orders/${UUID}/configuration`);
    expect(sent.body).toEqual(configuration);
    fetchMock.mockReset();
    const cleared = await call("num_order_set_configuration", { order_id: UUID, configuration: {} });
    expect(cleared.body).toEqual({});
  });

  it("num_order_retry_configuration sends only what it is given", async () => {
    const all = await call("num_order_retry_configuration", { order_id: UUID });
    expect(all.method).toBe("POST");
    expect(all.path).toBe(`/v1/number-orders/${UUID}/configuration/retry`);
    expect(all.body).toBeUndefined();
    fetchMock.mockReset();
    const some = await call("num_order_retry_configuration", { order_id: UUID, setting: "campaign", reasons: ["campaign_not_active"] });
    expect(some.body).toEqual({ setting: "campaign", reasons: ["campaign_not_active"] });
  });

  it("num_list filters by number order and num_search by LATA", async () => {
    const list = await call("num_list", { order_id: UUID, configuration: "needs_attention" });
    expect(list.path).toBe("/v1/numbers");
    expect(list.query).toEqual({ order_id: UUID, configuration: "needs_attention" });
    fetchMock.mockReset();
    const search = await call("num_search", { type: "did", lata: "656", state: "CO" });
    expect(search.path).toBe("/v1/numbers/search");
    expect(search.query).toMatchObject({ lata: "656", state: "CO" });
    await refused("num_list", { order_id: "x" });
    await refused("num_list", { configuration: "failed" });
    await refused("num_search", { lata: "6560" });
  });

  it("num_order_quote posts the order without an Idempotency-Key and is read-only", async () => {
    const sent = await call("num_order_quote", { type: "tfn", quantity: 100, criteria: { pattern: "855***RING" } });
    expect(sent.method).toBe("POST");
    expect(sent.path).toBe("/v1/number-orders/quote");
    expect(sent.body).toEqual({ type: "tfn", quantity: 100, criteria: { pattern: "855***RING" } });
    expect(sent.headers["Idempotency-Key"]).toBeUndefined();
    const { tools } = await client.listTools();
    for (const name of ["num_order_capabilities", "num_order_quote", "num_order_list", "num_order_get", "num_order_numbers_csv"]) {
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(true);
    }
    for (const name of ["num_order_submit", "num_order_cancel", "num_order_set_configuration", "num_order_retry_configuration"]) {
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(false);
    }
  });

  it("the number order read and cancel tools call their routes", async () => {
    const cases: Array<[string, Record<string, unknown>, string, string, Record<string, string>]> = [
      ["num_order_capabilities", {}, "GET", "/v1/number-orders/capabilities", {}],
      ["num_order_list", {}, "GET", "/v1/number-orders", {}],
      ["num_order_get", { order_id: UUID }, "GET", `/v1/number-orders/${UUID}`, {}],
      ["num_order_get", { order_id: UUID, state: "failed", cursor: "c2" }, "GET", `/v1/number-orders/${UUID}`, { state: "failed", cursor: "c2" }],
      ["num_order_cancel", { order_id: UUID }, "POST", `/v1/number-orders/${UUID}/cancel`, {}],
      ["num_order_numbers_csv", { order_id: UUID }, "GET", `/v1/number-orders/${UUID}/numbers.csv`, {}],
    ];
    for (const [name, args, method, path, query] of cases) {
      fetchMock.mockReset();
      const r = await call(name, args);
      expect(r.method, name).toBe(method);
      expect(r.path, name).toBe(path);
      expect(r.query, name).toEqual(query);
      if (name === "num_order_cancel") expect(r.body, name).toBeUndefined();
    }
  });

  it("num_order_numbers_csv returns the CSV text", async () => {
    const csv = "number,delivered_at,picked_by\n+18885550100,2026-12-08T17:00:00Z,customer\n";
    const sent = await call("num_order_numbers_csv", { order_id: UUID }, csv);
    expect(sent.text).toContain("+18885550100,2026-12-08T17:00:00Z,customer");
  });

  it("num_order_get pages the API's 200-number page itself, so the cursor never skips numbers", async () => {
    const items = Array.from({ length: 200 }, (_, i) => ({
      number: `+1303555${String(i).padStart(4, "0")}`,
      state: "delivered",
    }));
    const res = { success: true, data: { id: UUID, status: "running", numbers: { items, next_cursor: "c2" } } };
    const sent = await call("num_order_get", { order_id: UUID, list_page: 4 }, res);
    expect(sent.query).toEqual({});
    const shown = JSON.parse(sent.text).data.numbers;
    expect(shown.next_cursor).toBe("c2");
    expect(shown.items._meta.list_pages).toBe(4);
    expect(shown.items.items[0].number).toBe("+13035550150");
    expect(shown.items.items).toHaveLength(50);
  });

  it("number order descriptions read the limit, quote first and state billing plainly", async () => {
    for (const name of ["num_order_capabilities", "num_order_quote", "num_order_submit"]) {
      const d = await description(name);
      // A quantity limit, not an HTTP status such as "(500)".
      expect(d, name).not.toMatch(/(?<!\()\b(?:500|1,?000)\b/);
      expect(d, name).toContain("max_quantity");
    }
    expect(await description("num_order_submit")).toContain("num_order_quote");
    expect(await description("num_order_submit")).toContain("pays only for numbers delivered");
    expect(await description("num_order_get")).toContain("list_page");
    expect(await description("num_order_quote")).toContain("configuration_problems");
    expect(await description("num_order_submit")).toContain("never replaced");
    expect(await description("num_order_set_configuration")).toContain("{}");
    for (const name of ["num_order", "num_bulk_order"]) {
      expect(await description(name), name).toContain("num_order_quote");
    }
  });
});
