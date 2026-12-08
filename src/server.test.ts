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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function connectedClient(warpClient: WarpClient): Promise<Client> {
  const server = createServer(warpClient);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

describe("warp-mcp server", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("registers the full tool catalog with valid metadata", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { tools } = await client.listTools();

    expect(tools.length).toBeGreaterThanOrEqual(130);

    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("warp_status");

    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z0-9_]{1,128}$/);
      expect(tool.description, `${tool.name} missing description`).toBeTruthy();
      expect(
        tool.annotations,
        `${tool.name} missing annotations`
      ).toBeDefined();
      expect(
        typeof tool.annotations?.readOnlyHint,
        `${tool.name} missing readOnlyHint`
      ).toBe("boolean");
    }
  });

  it("exposes destructive hints only on mutating tools", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { tools } = await client.listTools();

    const trunkDelete = tools.find((t) => t.name === "trunk_delete");
    expect(trunkDelete?.annotations?.readOnlyHint).toBe(false);
    expect(trunkDelete?.annotations?.destructiveHint).toBe(true);

    const trunkList = tools.find((t) => t.name === "trunk_list");
    expect(trunkList?.annotations?.readOnlyHint).toBe(true);
    expect(trunkList?.annotations?.destructiveHint).toBe(false);
  });

  it("registers the warp-guide knowledge prompt", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain("warp-guide");
  });

  it("calls the API with Bearer auth and returns JSON", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, data: { balance: 42.5 } })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "acct_get_balance",
      arguments: {},
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.warp.test/v1/customers/me/balance");
    expect(init.headers.Authorization).toBe("Bearer rk_test_abc123");

    const content = result.content as Array<{ type: string; text: string }>;
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(content[0].text)).toEqual({
      success: true,
      data: { balance: 42.5 },
    });
  });

  it("returns isError (not a protocol error) on HTTP failures", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { success: false, error: { code: "FORBIDDEN", message: "nope" } },
        401
      )
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "acct_get_balance",
      arguments: {},
    });

    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    expect(content[0].text).toContain("Error:");
    expect(content[0].text).toContain("FORBIDDEN");
  });

  it("truncates arrays over 50 items with _meta", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({ id: i }));
    fetchMock.mockResolvedValue(jsonResponse(rows));
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "bill_list_invoices",
      arguments: {},
    });

    const content = result.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(parsed._meta.total).toBe(120);
    expect(parsed._meta.returned).toBe(50);
    expect(parsed.items).toHaveLength(50);
  });

  it("pages CDR details by cursor, not page/per_page", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: { items: [], next_cursor: null, has_more: false, limit: 50 },
      })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "cdr_get_details",
      arguments: { start_date: "2026-08-01", cursor: "opaque-abc", limit: 25 },
    });

    expect(result.isError).toBeFalsy();
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/v1/cdr/details");
    expect(url.searchParams.get("cursor")).toBe("opaque-abc");
    expect(url.searchParams.get("limit")).toBe("25");
    expect(url.searchParams.has("page")).toBe(false);
    expect(url.searchParams.has("per_page")).toBe(false);
  });

  it("rejects a CDR limit above the tool's 50-row page cap", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    // The WARP API accepts up to 1000, but formatResponse only renders 50 rows
    // and next_cursor consumes the whole page — so the tool caps itself at 50
    // and never lets a larger page reach the wire.
    const result = await client.callTool({
      name: "cdr_get_details",
      arguments: { limit: 51 },
    });

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("submits a CSV export job and returns the signed URL once it is done", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          { success: true, data: { job_id: "job-1", status: "pending" } },
          202
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            job_id: "job-1",
            status: "done",
            url: "https://storage.example/cdr.csv?sig=x",
            expires_at: "2026-08-29T00:00:00Z",
          },
        })
      );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "cdr_export_csv",
      arguments: { start_date: "2026-08-01", end_date: "2026-08-02" },
    });

    expect(result.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toBe(
      "/v1/cdr/export"
    );
    expect(new URL(String(fetchMock.mock.calls[1][0])).pathname).toBe(
      "/v1/cdr/export/jobs/job-1"
    );

    const content = result.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(parsed.status).toBe("done");
    expect(parsed.url).toBe("https://storage.example/cdr.csv?sig=x");
    expect(parsed.expires_at).toBe("2026-08-29T00:00:00Z");
  });

  it("resumes an existing export job without submitting a second one", async () => {
    const jobId = "3f2a1c4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: {
          job_id: jobId,
          status: "done",
          url: "https://storage.example/cdr.csv?sig=y",
        },
      })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "cdr_export_csv",
      arguments: { job_id: jobId },
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toBe(
      `/v1/cdr/export/jobs/${jobId}`
    );
    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0].text).status).toBe("done");
  });

  it("surfaces the export error_code when a job fails", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          { success: true, data: { job_id: "job-2", status: "pending" } },
          202
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            job_id: "job-2",
            status: "error",
            error_code: "EXPORT_TIMEOUT",
          },
        })
      );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "cdr_export_csv",
      arguments: { start_date: "2026-08-01" },
    });

    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    expect(content[0].text).toContain("EXPORT_TIMEOUT");
  });

  const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  it("num_order generates an Idempotency-Key and returns it for retry", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ success: true, data: { tn: "3035551234" } })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_order",
      arguments: { tn: "3035551234" },
    });

    expect(result.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe("/v1/numbers/3035551234/assign");
    const key = init.headers["Idempotency-Key"];
    expect(key).toMatch(UUID_RE);

    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0].text)).toEqual({
      success: true,
      data: { tn: "3035551234" },
    });
    expect(content.map((c) => c.text).join("\n")).toContain(key);

    // A fresh call without a key is a new order with a new key.
    await client.callTool({
      name: "num_order",
      arguments: { tn: "3035551234" },
    });
    expect(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]).toMatch(
      UUID_RE
    );
    expect(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]).not.toBe(key);
  });

  it("num_order sends a caller-supplied Idempotency-Key, also on a 500", async () => {
    const key = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          success: false,
          error: { code: "INTERNAL_ERROR", message: "could not be confirmed" },
        },
        500
      )
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_order",
      arguments: { tn: "3035551234", idempotency_key: key },
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1].headers["Idempotency-Key"]).toBe(key);
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    const text = content.map((c) => c.text).join("\n");
    expect(text).toContain("INTERNAL_ERROR");
    expect(text).toContain(key);
  });

  it("num_order rejects a non-UUID idempotency_key without calling the API", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_order",
      arguments: { tn: "3035551234", idempotency_key: "retry-1" },
    });

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the purchase outcome codes in the num_order / num_bulk_order descriptions", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { tools } = await client.listTools();

    const order = tools.find((t) => t.name === "num_order")?.description ?? "";
    for (const code of [
      "TN_ALREADY_OWNED",
      "TN_ALREADY_ASSIGNED",
      "IDEMPOTENCY_IN_PROGRESS",
      "INTERNAL_ERROR",
      "THIS COSTS MONEY",
    ]) {
      expect(order).toContain(code);
    }

    const bulk =
      tools.find((t) => t.name === "num_bulk_order")?.description ?? "";
    for (const code of [
      "already_owned",
      "already_reserved",
      "unconfirmed",
      "mirror_write_failed",
      "not_returned",
      "IDEMPOTENCY_IN_PROGRESS",
      "THIS COSTS MONEY",
    ]) {
      expect(bulk).toContain(code);
    }
  });

  it("reports missing API key via warp_status without calling the API", async () => {
    const client = await connectedClient(
      new WarpClient({ ...TEST_CONFIG, apiToken: null })
    );

    const result = await client.callTool({ name: "warp_status", arguments: {} });

    expect(fetchMock).not.toHaveBeenCalled();
    const content = result.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(parsed.api_key_configured).toBe(false);
    expect(parsed.note).toContain("WARP_API_TOKEN");
  });

  it("rejects invalid tool arguments as a tool execution error", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "key_list",
      arguments: { customer_id: "not-a-uuid" },
    });

    // Spec 2025-11-25 (SEP-1303): validation failures are tool errors the
    // model can self-correct, not protocol errors.
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
