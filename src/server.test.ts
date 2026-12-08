import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./server.js";
import { WarpClient } from "./client.js";
import { WARP_KNOWLEDGE } from "./knowledge.js";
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

  it("keeps every tool description within 1,024 characters", async () => {
    // OpenAI Chat Completions rejects a whole request when any function
    // description exceeds 1,024 characters, so one long tool breaks them all.
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(
        tool.description?.length ?? 0,
        `${tool.name} description is too long`
      ).toBeLessThanOrEqual(1024);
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
    expect(parsed._meta.omitted).toBe(70);
    expect(parsed._meta.message).toContain("70 omitted");
    expect(parsed.items).toHaveLength(50);
  });

  it("num_bulk_order never drops per-number results and lists every failure", async () => {
    const results = Array.from({ length: 120 }, (_, i) => ({
      tn: String(3035550000 + i),
      status: "ok",
      assignment_id: `a-${i}`,
    }));
    results[77] = { tn: "3035550077", status: "failed", error: "unconfirmed" } as never;
    results[110] = { tn: "3035550110", status: "failed", error: "already_reserved" } as never;
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: { total: 120, succeeded: 118, failed: 2, results },
      })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_bulk_order",
      arguments: {
        idempotency_key: "0b9a8c7d-6e5f-4a3b-9c1d-2e3f4a5b6c7d",
        tns: results.map((r) => r.tn),
      },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(parsed.data.results).toHaveLength(120);
    expect(parsed.data.results[77].error).toBe("unconfirmed");
    const failures = content.slice(1).map((c) => c.text).join("\n");
    expect(failures).toContain("3035550077: unconfirmed");
    expect(failures).toContain("3035550110: already_reserved");
    expect(failures).toContain("total 120, succeeded 118, failed 2");
    expect(failures).toContain("Failed numbers (all 2):");
    expect(failures).not.toContain("truncated");
  });

  it("num_bulk_order adds a summary block when nothing failed", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: {
          results: [
            { tn: "3035550000", status: "ok", extras: { voice_routing: "ok" } },
          ],
          total: 1,
          succeeded: 1,
          failed: 0,
        },
      })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_bulk_order",
      arguments: {
        idempotency_key: "0b9a8c7d-6e5f-4a3b-9c1d-2e3f4a5b6c7d",
        tns: ["3035550000"],
      },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    expect(content).toHaveLength(2);
    expect(content[1].text).toContain("total 1, succeeded 1, failed 0");
    expect(content[1].text).toContain("Failed numbers: none.");
    expect(content[1].text).toContain(
      "Extras outcomes that are not ok or queued: none."
    );
  });

  it("num_bulk_order summarises a 200-number result past the text cap", async () => {
    const campaignError =
      "error: number_not_ready: the number is not ready for messaging yet; attach it again in a few minutes";
    const results = Array.from({ length: 200 }, (_, i) => ({
      tn: String(3035550000 + i),
      status: "ok",
      assignment_id: `11111111-2222-4333-8444-${String(i).padStart(12, "0")}`,
      extras: {
        campaign: campaignError,
        cnam_dip: i < 10 ? "skipped_no_trunk" : "ok",
        cnam_listing: "queued",
        voice_routing: "ok",
      },
    }));
    results[190] = {
      tn: "3035550190",
      status: "failed",
      error: "not_returned",
    } as never;
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        // The API puts results first; the counts come last.
        data: {
          results,
          cnam_listing_operation_id: "op-1",
          total: 200,
          succeeded: 199,
          failed: 1,
        },
      })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_bulk_order",
      arguments: {
        idempotency_key: "0b9a8c7d-6e5f-4a3b-9c1d-2e3f4a5b6c7d",
        tns: results.map((r) => r.tn),
        campaign_id: "CABC123",
      },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    expect(content[0].text).toContain("[truncated");
    expect(content[0].text).toContain("summary in the next block is complete");
    expect(content[0].text).toContain("extras");
    const summary = content[1].text;
    expect(summary).toContain("total 200, succeeded 199, failed 1");
    expect(summary).toContain("3035550190: not_returned");
    expect(summary).toContain(`campaign = ${campaignError} (199)`);
    expect(summary).toContain("cnam_dip = skipped_no_trunk (10)");
    expect(summary).not.toContain("cnam_listing = queued");
    expect(summary).toContain("cnam_listing_operation_id: op-1");
    expect(summary).toContain(
      "Full results truncated; the summary above is complete."
    );
  });

  it("msg_assign_numbers summarises 1,100 results and lists every failure", async () => {
    const assigned = Array.from({ length: 1100 }, (_, i) =>
      String(13035550000 + i)
    );
    const statuses = Object.fromEntries(
      assigned.map((tn, i) => [tn, i < 100 ? "active" : "pending"])
    );
    fetchMock.mockResolvedValue(
      jsonResponse({
        assigned,
        statuses,
        moved: [
          { tn: assigned[5], moved_from_other_account: true },
          {
            tn: assigned[6],
            moved_from: { campaign_id: "COLD123", usecase: "MIXED" },
          },
        ],
        failed: [
          {
            tn: "13039999999",
            reason: "campaign_cnp_mismatch",
            message: "this number needs a campaign whose CNP is Sinch",
            retryable: false,
          },
        ],
      })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "msg_assign_numbers",
      arguments: { id: "CABC123", phone_numbers: [...assigned, "13039999999"] },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    expect(content[0].text).toContain("[truncated");
    const summary = content[1].text;
    expect(content[0].text).toContain("every failed number");
    expect(content[0].text).not.toContain("extras");
    expect(summary).toContain("assigned 1100, moved 2, failed 1");
    expect(summary).toContain("statuses: active 100, pending 1000");
    expect(summary).toContain(
      "campaign_cnp_mismatch, not retryable (1): 13039999999. Message: this number needs a campaign whose CNP is Sinch"
    );
    expect(summary).toContain(`${assigned[5]} (from another account)`);
    expect(summary).toContain(`${assigned[6]} (from your campaign COLD123: MIXED)`);
    expect(summary).toContain(
      "Full results truncated; the summary above is complete."
    );
  });

  it("msg_assign_numbers groups failures by reason so a mass failure stays small", async () => {
    const message =
      "this number is not ready for messaging yet; it was ordered moments ago and carrier setup has not started, so attach it again in a few minutes";
    const failed = Array.from({ length: 1000 }, (_, i) => ({
      tn: String(13035550000 + i),
      reason: i < 990 ? "number_not_ready" : "not_owned",
      message: i < 990 ? message : "you do not own this number",
      retryable: i < 990,
    }));
    fetchMock.mockResolvedValue(
      jsonResponse({ assigned: [], statuses: {}, moved: [], failed })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "msg_assign_numbers",
      arguments: { id: "CABC123", phone_numbers: failed.map((f) => f.tn) },
    });

    const summary = (result.content as Array<{ type: string; text: string }>)[1]
      .text;
    expect(summary).toContain("assigned 0, moved 0, failed 1000");
    expect(summary).toContain("number_not_ready, retryable (990): 13035550000, ");
    expect(summary).toContain("not_owned, not retryable (10): 13035550990, ");
    expect(summary.split(message).length - 1).toBe(1);
    for (const f of failed) expect(summary).toContain(f.tn);
    // 1,000 numbers at 13 characters each, plus one line per reason.
    expect(summary.length).toBeLessThan(14_000);
  });

  it("msg_remove_numbers summarises a small result without a truncation note", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        removed: ["13035550000"],
        failed: [
          {
            tn: "13035550001",
            reason: "upstream_busy",
            message: "the registry is busy",
            retryable: true,
          },
        ],
      })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "msg_remove_numbers",
      arguments: { id: "CABC123", phone_numbers: ["13035550000", "13035550001"] },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0].text).removed).toEqual(["13035550000"]);
    expect(content[1].text).toContain("removed 1, failed 1");
    expect(content[1].text).toContain(
      "upstream_busy, retryable (1): 13035550001. Message: the registry is busy"
    );
    expect(content[1].text).not.toContain("truncated");
  });

  it("per-number tools return an API error as one block, with no summary", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          success: false,
          error: { code: "NOT_FOUND", message: "campaign not found" },
        },
        404
      )
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "msg_assign_numbers",
      arguments: { id: "CABC123", phone_numbers: ["13035550000"] },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    expect(result.isError).toBe(true);
    expect(content).toHaveLength(1);
    expect(content[0].text).toContain("NOT_FOUND");
  });

  it("num_bulk_route keeps every per-number result", async () => {
    const results = Array.from({ length: 150 }, (_, i) => ({
      tn: String(3035550000 + i),
      status: i === 140 ? "failed" : "ok",
      ...(i === 140 ? { error: "trunk_class_mismatch" } : {}),
    }));
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, data: { total: 150, results } })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_bulk_route",
      arguments: {
        tns: results.map((r) => r.tn),
        trunk_id: "11111111-2222-4333-8444-555555555555",
      },
    });
    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0].text).data.results).toHaveLength(150);
    expect(content[1].text).toContain("total 150, succeeded 149, failed 1");
    expect(content[1].text).toContain("3035550140: trunk_class_mismatch");
  });

  it("refuses the all-zero UUID as an idempotency key", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const nil = "00000000-0000-0000-0000-000000000000";
    for (const [name, args] of [
      ["num_order", { tn: "3035551234", idempotency_key: nil }],
      ["num_release", { tn: "3035551234", idempotency_key: nil }],
      ["num_bulk_order", { tns: ["3035551234"], idempotency_key: nil }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, name).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("num_release returns its key on 409, 500 and network failure", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          { success: false, error: { code: "IDEMPOTENCY_IN_PROGRESS", message: "running" } },
          409
        )
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { success: false, error: { code: "INTERNAL_ERROR", message: "boom" } },
          500
        )
      )
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    for (const expected of ["IDEMPOTENCY_IN_PROGRESS", "INTERNAL_ERROR", "Network error"]) {
      const call = fetchMock.mock.calls.length;
      const result = await client.callTool({
        name: "num_release",
        arguments: { tn: "3035551234" },
      });
      const key = fetchMock.mock.calls[call][1].headers["Idempotency-Key"];
      expect(key).toMatch(/^[0-9a-f-]{36}$/);
      expect(result.isError).toBe(true);
      const text = (result.content as Array<{ text: string }>)
        .map((c) => c.text)
        .join("\n");
      expect(text).toContain(expected);
      expect(text).toContain(key);
    }
  });

  it("msg_assign_numbers / msg_remove_numbers name the spec's per-number outcomes", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { tools } = await client.listTools();
    const assign =
      tools.find((t) => t.name === "msg_assign_numbers")?.description ?? "";
    for (const word of [
      "statuses",
      "moved_from_other_account",
      "retryable",
      "a failed number is retried by attaching it again only when its `retryable` flag (msg_list_numbers) is true",
      "not_found",
      "not_owned",
      "lookup_error",
      "write_error",
      "assigned_to_other_campaign",
      "ownership_disputed",
      "number_sync_error",
      "campaign_unavailable_for_number",
      "campaign_cnp_mismatch",
      "number_not_ready",
      "upstream_refused",
      "upstream_busy",
      "upstream_unavailable",
      "INVALID_PAYLOAD",
      "TNIQ_ERROR",
    ]) {
      expect(assign).toContain(word);
    }
    const remove =
      tools.find((t) => t.name === "msg_remove_numbers")?.description ?? "";
    for (const word of [
      "removed",
      "retryable",
      "not_on_campaign",
      "upstream_busy",
      "upstream_unavailable",
      "write_error",
      "TNIQ_ERROR",
    ]) {
      expect(remove).toContain(word);
    }

    // phone_numbers has minItems 1 in the spec.
    const result = await client.callTool({
      name: "msg_assign_numbers",
      arguments: { id: "CABC123", phone_numbers: [] },
    });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("msg_list_numbers describes the spec's status, failure and retry fields", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { tools } = await client.listTools();
    const list =
      tools.find((t) => t.name === "msg_list_numbers")?.description ?? "";
    for (const word of [
      "pending, active, failed, suspended, quarantined or rejected",
      "setup_registry_failed",
      "setup_carrier_failed",
      "setup_registry_removed",
      "setup_not_listed",
      "setup_timeout",
      "setup_failed",
      "retryable",
      "ready_at",
      "number_type",
      "requires_sinch_cnp",
      "INTERNAL_ERROR",
    ]) {
      expect(list).toContain(word);
    }
  });

  it("num_search describes the toll-free search contract", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { tools } = await client.listTools();
    const search = tools.find((t) => t.name === "num_search");
    expect(search?.description).toContain("per_search_limit");
    const pattern = (
      search?.inputSchema as { properties: Record<string, { description?: string }> }
    ).properties.pattern.description;
    expect(pattern).toContain("855***RING");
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
      arguments: { tn: "3035551234", friendly_name: "Support line" },
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      friendly_name: "Support line",
    });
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

  it("num_order returns its key when the request times out or the network fails", async () => {
    fetchMock
      .mockRejectedValueOnce(new DOMException("aborted", "AbortError"))
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    for (const expected of ["timed out", "Network error"]) {
      const call = fetchMock.mock.calls.length;
      const result = await client.callTool({
        name: "num_order",
        arguments: { tn: "3035551234" },
      });
      const key = fetchMock.mock.calls[call][1].headers["Idempotency-Key"];
      expect(key).toMatch(UUID_RE);
      expect(result.isError).toBe(true);
      const text = (result.content as Array<{ text: string }>)
        .map((c) => c.text)
        .join("\n");
      expect(text).toContain(expected);
      expect(text).toContain(key);
    }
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

  it("num_bulk_order sends the spec's bulk-assign body shape", async () => {
    const key = "0b9a8c7d-6e5f-4a3b-9c1d-2e3f4a5b6c7d";
    const trunkA = "11111111-2222-4333-8444-555555555555";
    const trunkB = "66666666-7777-4888-9999-aaaaaaaaaaaa";
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: { total: 2, succeeded: 2, failed: 0, results: [] },
      })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_bulk_order",
      arguments: {
        idempotency_key: key,
        tns: ["3035551234", "3035555678"],
        default_trunk_id: trunkA,
        per_tn_overrides: { "3035555678": trunkB },
        tn_metadata: {
          "3035551234": { locality: "DENVER", state: "CO" },
        },
        provider_by_tn: { "3035551234": "TNIQ", "3035555678": "INTELIQUENT" },
        note: "q4 expansion",
        cnam_enabled: true,
        cnam_display_name: "ACME SUPPORT",
        campaign_id: "CABC123",
        routing_type: "trunk",
      },
    });

    expect(result.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe("/v1/numbers/bulk-assign");
    expect(init.headers["Idempotency-Key"]).toBe(key);
    expect(JSON.parse(init.body)).toEqual({
      tns: ["3035551234", "3035555678"],
      default_trunk_id: trunkA,
      per_tn_overrides: { "3035555678": trunkB },
      tn_metadata: { "3035551234": { locality: "DENVER", state: "CO" } },
      provider_by_tn: { "3035551234": "TNIQ", "3035555678": "INTELIQUENT" },
      note: "q4 expansion",
      cnam_enabled: true,
      cnam_display_name: "ACME SUPPORT",
      campaign_id: "CABC123",
      routing_type: "trunk",
    });
  });

  it("num_bulk_order sends forward routing inputs", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: {} }));
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    await client.callTool({
      name: "num_bulk_order",
      arguments: {
        idempotency_key: "0b9a8c7d-6e5f-4a3b-9c1d-2e3f4a5b6c7d",
        tns: ["3035551234"],
        routing_type: "forward",
        forward_to_number: "+13035550000",
        forward_preserve_ani: false,
      },
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      tns: ["3035551234"],
      routing_type: "forward",
      forward_to_number: "+13035550000",
      forward_preserve_ani: false,
    });
  });

  it("num_bulk_order rejects inputs outside the spec without calling the API", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const base = {
      idempotency_key: "0b9a8c7d-6e5f-4a3b-9c1d-2e3f4a5b6c7d",
      tns: ["3035551234"],
    };

    for (const extra of [
      // per_tn_overrides values are trunk-group UUIDs, not objects
      { per_tn_overrides: { "3035551234": { friendly_name: "x" } } },
      // tn_metadata is per TN {locality, state}
      { tn_metadata: { friendly_name: "x" } },
      // voicemail is not available
      { routing_type: "voicemail" },
      { provider_by_tn: { "3035551234": "OTHER" } },
      { cnam_display_name: "THIS NAME IS TOO LONG" },
      { cnam_display_name: "" },
      { default_trunk_id: "trunk-1" },
      { tns: [] },
      { routing_type: "forward", forward_to_number: "sip:desk@pbx.example.com" },
      { routing_type: "forward", forward_to_number: "123456" },
    ]) {
      const result = await client.callTool({
        name: "num_bulk_order",
        arguments: { ...base, ...extra },
      });
      expect(result.isError, JSON.stringify(extra)).toBe(true);
    }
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
      "IDEMPOTENCY_MISMATCH",
      "INTERNAL_ERROR",
      "THIS COSTS MONEY",
    ]) {
      expect(order).toContain(code);
    }

    const release =
      tools.find((t) => t.name === "num_release")?.description ?? "";
    for (const code of [
      "TN_NOT_OWNED",
      "POI_LOCKED",
      "PROVIDER_UPSTREAM_ERROR",
      "IDEMPOTENCY_IN_PROGRESS",
      "IDEMPOTENCY_MISMATCH",
      "IRREVERSIBLE",
    ]) {
      expect(release).toContain(code);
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
      "IDEMPOTENCY_MISMATCH",
      "THIS COSTS MONEY",
    ]) {
      expect(bulk).toContain(code);
    }
  });

  it("num_release sends an Idempotency-Key and returns it", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ success: true, data: { tn: "3035551234" } })
    );
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const result = await client.callTool({
      name: "num_release",
      arguments: { tn: "3035551234", reason: "no longer needed" },
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe(
      "/v1/numbers/3035551234/release"
    );
    expect(JSON.parse(init.body)).toEqual({ reason: "no longer needed" });
    const key = init.headers["Idempotency-Key"];
    expect(key).toMatch(UUID_RE);
    const text = (result.content as Array<{ text: string }>)
      .map((c) => c.text)
      .join("\n");
    expect(text).toContain(key);

    const supplied = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    await client.callTool({
      name: "num_release",
      arguments: { tn: "3035551234", idempotency_key: supplied },
    });
    expect(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]).toBe(
      supplied
    );

    const bad = await client.callTool({
      name: "num_release",
      arguments: { tn: "3035551234", idempotency_key: "retry-1" },
    });
    expect(bad.isError).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("num_update_voice clears voice_destination with an empty string and has no failover field", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: {} }));
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    const { tools } = await client.listTools();
    const voice = tools.find((t) => t.name === "num_update_voice");
    const props = Object.keys(
      (voice?.inputSchema as { properties: Record<string, unknown> })
        .properties
    );
    expect(props).toContain("voice_destination");
    expect(props).not.toContain("voice_failover_destination");

    await client.callTool({
      name: "num_update_voice",
      arguments: {
        tn: "3035551234",
        voice_destination: "",
        voice_failover_destination: "sip:backup@pbx.example.com",
      },
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      voice_destination: "",
    });
  });

  it("num_update_voice sends forward routing and refuses a SIP URI", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: {} }));
    const client = await connectedClient(new WarpClient(TEST_CONFIG));

    await client.callTool({
      name: "num_update_voice",
      arguments: {
        tn: "3035551234",
        voice_routing_type: "forward",
        forward_to_number: "+13035550100",
        forward_preserve_ani: false,
      },
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe("/v1/numbers/3035551234/voice");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({
      voice_routing_type: "forward",
      forward_to_number: "+13035550100",
      forward_preserve_ani: false,
    });

    const sip = await client.callTool({
      name: "num_update_voice",
      arguments: {
        tn: "3035551234",
        voice_routing_type: "forward",
        forward_to_number: "sip:desk@pbx.example.com",
      },
    });
    expect(sip.isError).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("never glosses unconfirmed or not_returned as not bought or returned", async () => {
    const client = await connectedClient(new WarpClient(TEST_CONFIG));
    const { tools } = await client.listTools();
    const bulk =
      tools.find((t) => t.name === "num_bulk_order")?.description ?? "";

    // The parenthetical gloss that follows a code, e.g. "unconfirmed (bought, ...)".
    const gloss = (text: string, code: string): string => {
      const m = new RegExp(`${code}\`? \\(([^)]*)\\)`).exec(text);
      expect(m, `${code} has no gloss`).not.toBeNull();
      return m![1];
    };

    for (const text of [bulk, WARP_KNOWLEDGE]) {
      for (const code of ["unconfirmed", "not_returned"]) {
        const g = gloss(text, code);
        expect(g).toMatch(/^bought\b/);
        expect(g).not.toMatch(/not bought|was returned|(?<!not )given back/);
      }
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
