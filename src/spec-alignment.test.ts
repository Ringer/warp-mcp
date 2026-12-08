// Request-shape tests for the tools aligned with WARP's published customer
// OpenAPI spec (warp-customer.openapi.json). Each test calls a tool through
// the MCP client and asserts the HTTP method, path, query and body it sends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./server.js";
import { WarpClient } from "./client.js";
import type { Config } from "./config.js";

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
});
