import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WARP_MCP_CLIENT_ID,
  buildAuthorizeUrl,
  createPkce,
  exchangeCode,
  revokeKey,
  sanitizeDeviceName,
  startCallbackListener,
} from "./login-flow.js";
import { loginWithBrowser, loginWithPastedKey, logout, type LoginDeps } from "./login.js";
import {
  codexWarpArgs,
  codexWarpCommand,
  codexWarpEnv,
  codexWarpKey,
  codexWarpSection,
  getServerCommand,
  findGlobalCopy,
  needsRepair,
  staleGlobalCopy,
  isTransientPath,
  jsonFileClient,
  keyless,
  removeEmbeddedKeys,
  stripCodexToken,
  type CommandEnv,
} from "./clients.js";
import { registerEverywhere } from "./setup.js";

const BASE = "https://api.test";
const KEY_ID = "0b7e7a52-2a6b-4c1e-9f57-3d2f8f0c1a11";
const OLD_KEY_ID = "5f1c2d3e-4b5a-4697-8a1b-2c3d4e5f6a7b";

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function issued(overrides: Record<string, unknown> = {}) {
  return {
    key: "rk_new_secret_0123456789",
    key_id: KEY_ID,
    key_prefix: "rk_new",
    name: "warp-mcp on test-host",
    customer_id: "c1a2b3c4-0000-4000-8000-000000000001",
    customer_name: "Aldworth LLC",
    user_email: "dave@example.com",
    scopes: ["numbers:read"],
    replaced_key_id: null,
    ...overrides,
  };
}

let dir: string;
let configFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "warp-mcp-login-"));
  configFile = join(dir, ".warp-mcp", "config.json");
  vi.stubEnv("WARP_API_TOKEN", "");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

let clientFiles = 0;
/** A client config file in the test's directory. */
function file(content: unknown) {
  const p = join(dir, `client-${++clientFiles}.json`);
  writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content));
  return p;
}
const read = (p: string) => JSON.parse(readFileSync(p, "utf-8"));

function saveConfig(c: unknown) {
  const d = join(dir, ".warp-mcp");
  mkdirSync(d, { recursive: true });
  writeFileSync(configFile, JSON.stringify(c));
}
function readConfig() {
  return JSON.parse(readFileSync(configFile, "utf-8"));
}

describe("device name", () => {
  it("keeps an ordinary hostname", () => {
    expect(sanitizeDeviceName("Davids-MacBook.local")).toBe("Davids-MacBook.local");
  });
  it("strips control, bidi, format and separator characters", () => {
    expect(
      sanitizeDeviceName("a\u0007b‮c⁦d e f‎g​h؜ij")
    ).toBe("abcdefghij");
  });
  it("keeps at most four combining marks on any one character", () => {
    expect(sanitizeDeviceName("e\u0301\u0301\u0301\u0301\u0301\u0301x")).toBe(
      "e\u0301\u0301\u0301\u0301x"
    );
    // Marks on different characters each count from zero (Devanagari).
    const hindi = "\u0915\u094D\u0937\u093F\u0924\u093F\u091C\u0947\u0902";
    expect(sanitizeDeviceName(hindi)).toBe(hindi);
  });
  it("trims and caps at 64 characters (code points, not UTF-16 units)", () => {
    expect(sanitizeDeviceName("  host  ")).toBe("host");
    const long = "😀".repeat(70);
    const out = sanitizeDeviceName(long);
    expect(Array.from(out)).toHaveLength(64);
  });
  it("falls back to computer when nothing is left", () => {
    expect(sanitizeDeviceName("")).toBe("computer");
    expect(sanitizeDeviceName(" ‮\u0000 ")).toBe("computer");
  });
});

describe("authorize URL and PKCE", () => {
  it("derives the S256 challenge from the verifier", () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });
  it("carries every parameter WARP requires", () => {
    const url = new URL(
      buildAuthorizeUrl({
        baseUrl: BASE,
        redirectUri: "http://127.0.0.1:5123/callback",
        challenge: "chal",
        state: "st",
        deviceName: "My Mac",
      })
    );
    expect(url.origin + url.pathname).toBe(`${BASE}/oauth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: WARP_MCP_CLIENT_ID,
      redirect_uri: "http://127.0.0.1:5123/callback",
      code_challenge: "chal",
      code_challenge_method: "S256",
      state: "st",
      purpose: "api_key",
      device_name: "My Mac",
    });
  });
});

describe("loopback listener", () => {
  it("binds 127.0.0.1 with the exact redirect form", async () => {
    const l = await startCallbackListener("s1", 5000);
    expect(l.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:[1-9][0-9]*\/callback$/);
    l.close();
    expect(await l.result).toEqual({ kind: "timeout" });
  });

  it("ignores other paths and a wrong state, then takes the real callback and closes", async () => {
    const l = await startCallbackListener("good-state", 5000);
    const base = l.redirectUri.replace("/callback", "");
    expect((await fetch(`${base}/favicon.ico`)).status).toBe(404);
    const forged = await fetch(`${l.redirectUri}?code=evil&state=wrong`);
    expect(forged.status).toBe(400);
    const ok = await fetch(`${l.redirectUri}?code=abc&state=good-state`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.text()).toContain("Return to your terminal");
    expect(await l.result).toEqual({ kind: "code", code: "abc" });
    await expect(fetch(l.redirectUri)).rejects.toThrow();
  });

  it("reports a denial with its reason", async () => {
    const l = await startCallbackListener("s", 5000);
    await fetch(
      `${l.redirectUri}?error=access_denied&error_description=api_keys_write_required&state=s`
    );
    expect(await l.result).toEqual({
      kind: "denied",
      description: "api_keys_write_required",
    });
  });

  it("closes after a denial too", async () => {
    const l = await startCallbackListener("s", 5000);
    await fetch(`${l.redirectUri}?error=access_denied&state=s`);
    expect(await l.result).toEqual({ kind: "denied", description: undefined });
    await expect(fetch(l.redirectUri)).rejects.toThrow();
  });

  it("times out", async () => {
    const l = await startCallbackListener("s", 30);
    expect(await l.result).toEqual({ kind: "timeout" });
  });
});

describe("code exchange", () => {
  const params = { code: "c0de", verifier: "ver", redirectUri: "http://127.0.0.1:1/callback" };

  it("posts the form WARP expects and returns the key", async () => {
    const f = vi.fn(async () => json(201, issued()));
    const out = await exchangeCode({ ...params, replacesKeyId: OLD_KEY_ID }, { baseUrl: BASE, fetch: f });
    expect(out).toEqual({ ok: true, key: issued() });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/oauth/api-key`);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/x-www-form-urlencoded"
    );
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      grant_type: "authorization_code",
      code: "c0de",
      code_verifier: "ver",
      client_id: WARP_MCP_CLIENT_ID,
      redirect_uri: params.redirectUri,
      replaces_key_id: OLD_KEY_ID,
    });
  });

  it("omits replaces_key_id when there is none", async () => {
    const f = vi.fn(async () => json(201, issued()));
    await exchangeCode(params, { baseUrl: BASE, fetch: f });
    const body = new URLSearchParams((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.has("replaces_key_id")).toBe(false);
  });

  it("retries a 429 up to 3 times, honouring Retry-After", async () => {
    const sleep = vi.fn(async () => {});
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(429, { error: { code: "RATE_LIMITED" } }, { "Retry-After": "7" }))
      .mockResolvedValueOnce(json(429, {}))
      .mockResolvedValueOnce(json(201, issued()));
    const out = await exchangeCode(params, { baseUrl: BASE, fetch: f, sleep });
    expect(out.ok).toBe(true);
    expect(f).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[7000], [2000]]);
  });

  it("gives up after 3 retries", async () => {
    const f = vi.fn(async () => json(429, {}));
    const out = await exchangeCode(params, { baseUrl: BASE, fetch: f, sleep: async () => {} });
    expect(out).toMatchObject({ ok: false, kind: "rate_limited" });
    expect(f).toHaveBeenCalledTimes(4);
  });

  it("maps invalid_grant, other OAuth errors and network failure; never retries them", async () => {
    const grant = vi.fn(async () => json(400, { error: "invalid_grant", error_description: "expired" }));
    expect(await exchangeCode(params, { baseUrl: BASE, fetch: grant })).toMatchObject({
      ok: false,
      kind: "invalid_grant",
    });
    expect(grant).toHaveBeenCalledTimes(1);

    const server = vi.fn(async () => json(500, { error: "server_error", error_description: "boom" }));
    expect(await exchangeCode(params, { baseUrl: BASE, fetch: server })).toEqual({
      ok: false,
      kind: "refused",
      message: "server_error: boom",
    });
    expect(server).toHaveBeenCalledTimes(1);

    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await exchangeCode(params, { baseUrl: BASE, fetch: down })).toEqual({
      ok: false,
      kind: "network",
      message: "fetch failed",
    });
    expect(down).toHaveBeenCalledTimes(1);
  });
});

describe("revoke", () => {
  it("posts the key as JSON", async () => {
    const f = vi.fn(async () => json(200, { revoked: true }));
    expect(await revokeKey("rk_x", { baseUrl: BASE, fetch: f })).toEqual({ kind: "revoked" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/oauth/api-key/revoke`);
    expect(JSON.parse(init.body as string)).toEqual({ key: "rk_x" });
  });
  it("retries a 429", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(429, {}))
      .mockResolvedValueOnce(json(200, { revoked: true }));
    expect(await revokeKey("rk_x", { baseUrl: BASE, fetch: f, sleep: async () => {} })).toEqual({
      kind: "revoked",
    });
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("names a portal key", async () => {
    const f = vi.fn(async () =>
      json(400, { error: "invalid_request", error_description: "Revoke this key in Settings → API Keys" })
    );
    expect(await revokeKey("rk_x", { baseUrl: BASE, fetch: f })).toEqual({
      kind: "portal_key",
      message: "Revoke this key in Settings → API Keys",
    });
  });
});

// ── Commands, end to end through a real loopback listener ───────────────

interface Fake {
  deps: LoginDeps;
  lines: string[];
  calls: { url: string; body?: string; configAtCall: string | null }[];
}

function fake(
  opts: {
    callback?: (authorizeUrl: URL) => string; // query string the browser sends back
    exchange?: () => Response;
    revoke?: () => Response;
    valid?: boolean;
    validation?: () => Response | Promise<Response>;
    timeoutMs?: number;
  } = {}
): Fake {
  const lines: string[] = [];
  const calls: Fake["calls"] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    let configAtCall: string | null = null;
    try {
      configAtCall = readFileSync(configFile, "utf-8");
    } catch {
      // none
    }
    calls.push({ url, body: init?.body as string | undefined, configAtCall });
    if (url.endsWith("/oauth/api-key")) return (opts.exchange ?? (() => json(201, issued())))();
    if (url.endsWith("/oauth/api-key/revoke"))
      return (opts.revoke ?? (() => json(200, { revoked: true })))();
    if (url.endsWith("/v1/network/ingress-ips"))
      return opts.validation ? opts.validation() : json(opts.valid === false ? 401 : 200, {});
    throw new Error("unexpected " + url);
  }) as typeof fetch;
  const deps: LoginDeps = {
    baseUrl: BASE,
    configFile,
    fetch: f,
    sleep: async () => {},
    hostname: () => "test-host",
    log: (l) => lines.push(l),
    timeoutMs: opts.timeoutMs ?? 5000,
    openBrowser: async (u) => {
      const url = new URL(u);
      if (!opts.callback && opts.timeoutMs) return; // nobody approves
      const qs = (opts.callback ?? ((a) => `code=the-code&state=${a.searchParams.get("state")}`))(url);
      await fetch(`${url.searchParams.get("redirect_uri")}?${qs}`);
    },
  };
  return { deps, lines, calls };
}

describe("warp-mcp login", () => {
  it("saves the key and its id, readable by this user only", async () => {
    const t = fake();
    const result = await loginWithBrowser({}, t.deps);
    expect(result?.token).toBe("rk_new_secret_0123456789");
    expect(readConfig()).toEqual({ apiToken: "rk_new_secret_0123456789", apiKeyId: KEY_ID });
    if (process.platform !== "win32") expect(statSync(configFile).mode & 0o777).toBe(0o600);
    expect(t.lines).toContain("  ✓ Signed in as dave@example.com for Aldworth LLC");
    expect(t.lines.join("\n")).toContain('Key "warp-mcp on test-host" saved to');
    const exchange = t.calls.find((c) => c.url.endsWith("/oauth/api-key"))!;
    const form = new URLSearchParams(exchange.body);
    expect(form.get("code")).toBe("the-code");
    expect(form.has("replaces_key_id")).toBe(false);
    expect(t.calls.some((c) => c.url.endsWith("/revoke"))).toBe(false);
  });

  it("sends the device name it was given, cleaned", async () => {
    let seen: string | null = null;
    const t = fake({
      callback: (a) => {
        seen = a.searchParams.get("device_name");
        return `code=c&state=${a.searchParams.get("state")}`;
      },
    });
    t.deps.hostname = () => "evil‮host";
    await loginWithBrowser({}, t.deps);
    expect(seen).toBe("evilhost");
  });

  it("asks WARP to replace this machine's earlier key, and revokes nothing itself when it does", async () => {
    saveConfig({ apiToken: "rk_old", apiKeyId: OLD_KEY_ID, other: 1 });
    const t = fake({ exchange: () => json(201, issued({ replaced_key_id: OLD_KEY_ID })) });
    await loginWithBrowser({}, t.deps);
    const form = new URLSearchParams(t.calls.find((c) => c.url.endsWith("/oauth/api-key"))!.body);
    expect(form.get("replaces_key_id")).toBe(OLD_KEY_ID);
    expect(t.calls.some((c) => c.url.endsWith("/revoke"))).toBe(false);
    expect(readConfig()).toEqual({ apiToken: "rk_new_secret_0123456789", apiKeyId: KEY_ID, other: 1 });
  });

  it("never sends a malformed saved key id", async () => {
    saveConfig({ apiToken: "rk_old", apiKeyId: "not-a-uuid" });
    const t = fake();
    await loginWithBrowser({}, t.deps);
    const form = new URLSearchParams(t.calls.find((c) => c.url.endsWith("/oauth/api-key"))!.body);
    expect(form.has("replaces_key_id")).toBe(false);
  });

  it("revokes the old key before overwriting it when WARP did not replace it (another account)", async () => {
    saveConfig({ apiToken: "rk_old", apiKeyId: OLD_KEY_ID });
    const t = fake();
    await loginWithBrowser({}, t.deps);
    const revoke = t.calls.find((c) => c.url.endsWith("/revoke"))!;
    expect(JSON.parse(revoke.body!)).toEqual({ key: "rk_old" });
    // The old key was still the saved one when it was revoked.
    expect(JSON.parse(revoke.configAtCall!).apiToken).toBe("rk_old");
    expect(readConfig().apiToken).toBe("rk_new_secret_0123456789");
  });

  it("leaves a previous portal key alone and says so", async () => {
    saveConfig({ apiToken: "rk_portal_key_1234" });
    const t = fake({
      revoke: () => json(400, { error: "invalid_request", error_description: "Revoke this key in Settings → API Keys" }),
    });
    expect(await loginWithBrowser({}, t.deps)).not.toBeNull();
    expect(t.lines.join("\n")).toContain("was made in Settings → API Keys and is still live");
    expect(readConfig().apiToken).toBe("rk_new_secret_0123456789");
  });

  it("still saves the new key when the old one can't be revoked, and names the old one", async () => {
    saveConfig({ apiToken: "rk_old_abcdef_9999" });
    const t = fake({ revoke: () => json(500, { error: "server_error" }) });
    expect(await loginWithBrowser({}, t.deps)).not.toBeNull();
    expect(readConfig().apiToken).toBe("rk_new_secret_0123456789");
    const out = t.lines.join("\n");
    expect(out).toContain("It is still live. Revoke the key starting rk_old_…");
    expect(out).not.toContain("rk_old_abcdef_9999");
  });

  it("revokes the new key when it can't be saved", async () => {
    const blocker = join(dir, "not-a-dir");
    writeFileSync(blocker, "");
    const t = fake();
    t.deps.configFile = join(blocker, "config.json");
    expect(await loginWithBrowser({}, t.deps)).toBeNull();
    const revoke = t.calls.find((c) => c.url.endsWith("/revoke"))!;
    expect(JSON.parse(revoke.body!)).toEqual({ key: "rk_new_secret_0123456789" });
    expect(t.lines.join("\n")).toContain("The new key was revoked.");
  });

  it("explains a role without API-key access, and saves nothing", async () => {
    const t = fake({
      callback: (a) =>
        `error=access_denied&error_description=api_keys_write_required&state=${a.searchParams.get("state")}`,
    });
    expect(await loginWithBrowser({}, t.deps)).toBeNull();
    expect(t.lines).toContain(
      "  ✗ Your role can't create API keys. Ask an Owner or Admin to give you API key access, or to create a key for you."
    );
    expect(() => readConfig()).toThrow();
  });

  it("says when the user cancelled", async () => {
    const t = fake({ callback: (a) => `error=access_denied&state=${a.searchParams.get("state")}` });
    expect(await loginWithBrowser({}, t.deps)).toBeNull();
    expect(t.lines).toContain("  ✗ You cancelled in the browser.");
  });

  it("says an expired sign-in expired", async () => {
    const t = fake({ exchange: () => json(400, { error: "invalid_grant" }) });
    expect(await loginWithBrowser({}, t.deps)).toBeNull();
    expect(t.lines).toContain("  ✗ That sign-in expired. Run `warp-mcp login` again.");
  });

  it("times out with the way forward", async () => {
    const t = fake({ timeoutMs: 40 });
    expect(await loginWithBrowser({}, t.deps)).toBeNull();
    const out = t.lines.join("\n");
    expect(out).toContain("No sign-in arrived");
    expect(out).toContain("--no-browser");
    expect(out).toContain("login --key");
  });

  it("--no-browser prints the link and opens nothing", async () => {
    const t = fake({ timeoutMs: 40 });
    const open = vi.fn(async () => {});
    t.deps.openBrowser = open;
    await loginWithBrowser({ noBrowser: true }, t.deps);
    expect(open).not.toHaveBeenCalled();
    expect(t.lines.some((l) => l.includes(`${BASE}/oauth/authorize?`))).toBe(true);
  });
});

describe("warp-mcp login --key", () => {
  it("validates, saves, and drops a browser key id", async () => {
    saveConfig({ apiToken: "rk_old", apiKeyId: OLD_KEY_ID });
    const t = fake();
    expect(await loginWithPastedKey("  rk_pasted_123456  ", t.deps)).toEqual({ token: "rk_pasted_123456" });
    expect(readConfig()).toEqual({ apiToken: "rk_pasted_123456" });
    expect(JSON.parse(t.calls.find((c) => c.url.endsWith("/revoke"))!.body!)).toEqual({ key: "rk_old" });
  });
  it("refuses a key WARP rejects and keeps the saved one", async () => {
    saveConfig({ apiToken: "rk_old" });
    const t = fake({ valid: false });
    expect(await loginWithPastedKey("rk_bad", t.deps)).toBeNull();
    expect(readConfig()).toEqual({ apiToken: "rk_old" });
    expect(t.lines.join("\n")).toContain("WARP rejected that key");
  });
  it("accepts a key whose scopes don't cover the test call (#16)", async () => {
    const t = fake({
      validation: () => json(403, { success: false, error: { code: "FORBIDDEN", message: "Missing required scope: trunks:read" } }),
    });
    expect(await loginWithPastedKey("rk_sms_only", t.deps)).toEqual({ token: "rk_sms_only" });
    expect(readConfig()).toEqual({ apiToken: "rk_sms_only" });
    expect(t.lines.join("\n")).toContain("scopes are narrow");
  });
  it("refuses a key whose allowed IPs shut out this computer", async () => {
    const t = fake({
      validation: () => json(403, { success: false, error: { code: "IP_NOT_ALLOWED", message: "Request IP not in allowed_ips" } }),
    });
    expect(await loginWithPastedKey("rk_pinned", t.deps)).toBeNull();
    expect(existsSync(configFile)).toBe(false);
    expect(t.lines.join("\n")).toContain("IP addresses it allows");
  });
  it("refuses, saying so, when WARP can't be reached", async () => {
    const t = fake({ validation: () => json(503, {}) });
    expect(await loginWithPastedKey("rk_maybe", t.deps)).toBeNull();
    expect(t.lines.join("\n")).toContain("Couldn't reach WARP");
  });
});

describe("warp-mcp logout", () => {
  it("revokes, then removes the key and its id, keeping other settings", async () => {
    saveConfig({ apiToken: "rk_old", apiKeyId: OLD_KEY_ID, other: 1 });
    const t = fake();
    expect(await logout(t.deps)).toBe("logged_out");
    expect(readConfig()).toEqual({ other: 1 });
  });
  it("removes nothing when the key was made in the portal", async () => {
    saveConfig({ apiToken: "rk_portal_key_1234" });
    const t = fake({
      revoke: () => json(400, { error: "invalid_request", error_description: "Revoke this key in Settings → API Keys" }),
    });
    expect(await logout(t.deps)).toBe("failed");
    expect(readConfig()).toEqual({ apiToken: "rk_portal_key_1234" });
    expect(t.lines.join("\n")).toContain("Revoke this key in Settings → API Keys");
  });
  it("removes nothing when WARP can't be reached", async () => {
    saveConfig({ apiToken: "rk_old" });
    const t = fake();
    t.deps.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await logout(t.deps)).toBe("failed");
    expect(readConfig()).toEqual({ apiToken: "rk_old" });
  });
  it("says so when not signed in", async () => {
    const t = fake();
    expect(await logout(t.deps)).toBe("not_logged_in");
    expect(t.calls).toHaveLength(0);
  });
});

// ── Client configs: one copy of the key per machine ─────────────────────

describe("client entries are keyless", () => {
  it("registers without the key and keeps other servers and env vars", () => {
    const p = file({
      mcpServers: {
        other: { command: "x" },
        warp: { command: "old", env: { WARP_API_TOKEN: "rk_secret", WARP_API_BASE_URL: "https://staging" } },
      },
    });
    expect(jsonFileClient("Cursor", p, "mcpServers").register()).toBe(true);
    const servers = read(p).mcpServers;
    expect(servers.other).toEqual({ command: "x" });
    expect(servers.warp.env).toEqual({ WARP_API_BASE_URL: "https://staging" });
    expect(JSON.stringify(servers)).not.toContain("rk_secret");
  });

  it("keeps an existing entry's other fields when it registers", () => {
    const p = file({ mcpServers: { warp: { command: "old", timeout: 99, env: { WARP_API_TOKEN: "rk_secret" } } } });
    jsonFileClient("Cursor", p, "mcpServers").register();
    const w = read(p).mcpServers.warp;
    expect(w.timeout).toBe(99);
    expect(w.env).toBeUndefined();
  });

  it("strips the key from an entry, dropping an emptied env", () => {
    expect(keyless({ command: "c", env: { WARP_API_TOKEN: "k" } })).toEqual({ command: "c" });
    expect(keyless({ command: "c", env: { WARP_API_TOKEN: "k", A: "1" } })).toEqual({ command: "c", env: { A: "1" } });
  });

  it("removes Codex's key line in place and leaves the rest of the file byte for byte", () => {
    const toml = [
      "model = \"x\"",
      "[mcp_servers.warp]",
      "command = \"npx\"",
      "args = [\"-y\", \"warp-mcp@1.4.0\"]",
      "startup_timeout_sec = 30",
      "",
      "[mcp_servers.warp.env]",
      "WARP_API_TOKEN = \"rk_secret\"",
      "WARP_API_BASE_URL = \"https://staging\"",
      "",
      "[mcp_servers.other.env]",
      "WARP_API_TOKEN = \"theirs\"",
      "",
    ].join("\n");
    const out = stripCodexToken(toml)!;
    expect(out).toBe(toml.replace("WARP_API_TOKEN = \"rk_secret\"\n", ""));
    expect(codexWarpEnv(toml)).toEqual({ WARP_API_BASE_URL: "https://staging" });
    expect(stripCodexToken(out)).toBeNull();
    expect(stripCodexToken('[mcp_servers.warp]\nenv = { WARP_API_TOKEN = "k" }\n')).toBeNull();
  });

  it("removes an embedded key in place, without a prompt", () => {
    const p = file({ mcpServers: { warp: { command: "custom", args: ["--x"], env: { WARP_API_TOKEN: "rk_secret" } } } });
    const c = jsonFileClient("Claude Desktop", p, "mcpServers");
    expect(c.embeddedKey()).toBe("rk_secret");
    expect(removeEmbeddedKeys([c], [null, "rk_secret"])).toEqual({ fixed: ["Claude Desktop"], failed: [], kept: [] });
    expect(read(p).mcpServers.warp).toEqual({ command: "custom", args: ["--x"] });
    expect(c.embeddedKey()).toBeNull();
  });

  it("leaves an entry holding a different key alone (#16)", () => {
    const entry = { command: "npx", args: ["-y", "warp-mcp"], env: { WARP_API_TOKEN: "rk_narrow" } };
    const p = file({ mcpServers: { warp: entry } });
    const c = jsonFileClient("Cursor", p, "mcpServers");
    expect(removeEmbeddedKeys([c], ["rk_old", "rk_new"])).toEqual({
      fixed: [],
      failed: [],
      kept: [{ name: "Cursor", key: "rk_narrow" }],
    });
    expect(read(p).mcpServers.warp).toEqual(entry);
    // With no saved key to match, nothing is taken.
    expect(removeEmbeddedKeys([c], [null, undefined]).kept).toHaveLength(1);
    expect(read(p).mcpServers.warp).toEqual(entry);
  });

  it("unregisters only the warp entry", () => {
    const p = file({ mcpServers: { warp: { command: "w" }, other: { command: "x" } } });
    const c = jsonFileClient("Cursor", p, "mcpServers");
    expect(c.unregister()).toBe(true);
    expect(read(p)).toEqual({ mcpServers: { other: { command: "x" } } });
    expect(c.isRegistered()).toBe(false);
  });

  it("never rewrites a settings file it can't parse (VS Code comments)", () => {
    const text = '{\n  // my settings\n  "editor.fontSize": 14\n}\n';
    const p = file(text);
    const c = jsonFileClient("GitHub Copilot (VS Code)", p, "github.copilot.chat.mcp.servers");
    expect(c.register()).toBe(false);
    expect(readFileSync(p, "utf-8")).toBe(text);
  });

  it("finds a key in Codex's warp tables only", () => {
    const toml = [
      "[mcp_servers.other.env]",
      'WARP_API_TOKEN = "not ours"',
      "[mcp_servers.warp]",
      'command = "warp-mcp"',
      "[mcp_servers.warp.env]",
      'WARP_API_TOKEN = "rk_secret"',
      "[profiles.x]",
      "y = 1",
    ].join("\n");
    expect(codexWarpSection(toml)).toEqual(['command = "warp-mcp"', 'WARP_API_TOKEN = "rk_secret"']);
    expect(codexWarpSection("[mcp_servers.other.env]\nWARP_API_TOKEN = 1\n")).toEqual([]);
  });
});

describe("the command clients start the server with (#16)", () => {
  const env = (over: Partial<CommandEnv> & { files?: string[] }): CommandEnv => ({
    selfPath: "/usr/local/lib/node_modules/warp-mcp/dist/clients.js",
    pathEnv: "/usr/local/bin:/usr/bin",
    platform: "darwin",
    npmCommand: undefined,
    ownVersion: "1.5.2",
    isFile: (p) => (over.files ?? ["/usr/local/bin/warp-mcp"]).includes(p),
    versionAt: () => "1.5.2",
    ...over,
  });
  const NPX = { command: "npx", args: ["-y", "warp-mcp@latest"] };

  it("is the bare command for a global install", () => {
    expect(getServerCommand(env({}))).toEqual({ command: "warp-mcp", args: [] });
  });
  it("is npx under npx, even though npx put warp-mcp on PATH", () => {
    const cache = "/Users/u/.npm/_npx/0123abcd/node_modules";
    const under = env({
      selfPath: `${cache}/warp-mcp/dist/clients.js`,
      pathEnv: `${cache}/.bin:/usr/bin`,
      files: [`${cache}/.bin/warp-mcp`],
    });
    expect(getServerCommand(under)).toEqual(NPX);
    // A stale global copy beside the npx run isn't used either.
    expect(getServerCommand({ ...under, isFile: () => true })).toEqual(NPX);
    expect(getServerCommand(env({ npmCommand: "exec" }))).toEqual(NPX);
  });
  it("skips npx caches and project bins on PATH", () => {
    expect(isTransientPath("C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\ab\\node_modules\\.bin")).toBe(true);
    expect(isTransientPath("/repo/node_modules/.bin")).toBe(true);
    expect(isTransientPath("/usr/local/bin")).toBe(false);
    const local = env({
      selfPath: "/repo/node_modules/warp-mcp/dist/clients.js",
      pathEnv: "/repo/node_modules/.bin:/usr/bin",
      files: ["/repo/node_modules/.bin/warp-mcp"],
    });
    expect(getServerCommand(local)).toEqual(NPX);
  });
  it("is npx when no global install exists", () => {
    expect(getServerCommand(env({ files: [] }))).toEqual(NPX);
  });
  it("finds a global install on Windows", () => {
    const win = env({
      selfPath: "C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\warp-mcp\\dist\\clients.js",
      pathEnv: "C:\\Windows;C:\\Users\\u\\AppData\\Roaming\\npm\\",
      platform: "win32",
      files: ["C:\\Users\\u\\AppData\\Roaming\\npm\\warp-mcp.cmd"],
    });
    expect(getServerCommand(win)).toEqual({ command: "warp-mcp", args: [] });
  });
  it("finds a global copy and its version (#18)", () => {
    expect(findGlobalCopy(env({ versionAt: () => "1.0.2" }))).toEqual({ path: "/usr/local/bin/warp-mcp", version: "1.0.2" });
    expect(findGlobalCopy(env({ files: [] }))).toBeNull();
  });
  it("names an older global copy that a bare npx would run instead (#18)", () => {
    const cache = "/Users/u/.npm/_npx/0123abcd/node_modules";
    const under = { selfPath: `${cache}/warp-mcp/dist/clients.js`, pathEnv: `${cache}/.bin:/usr/local/bin` };
    expect(staleGlobalCopy(env({ ...under, versionAt: () => "1.0.2" }))).toEqual({ path: "/usr/local/bin/warp-mcp", version: "1.0.2" });
    expect(staleGlobalCopy(env({ ...under }))).toBeNull(); // same version
    expect(staleGlobalCopy(env({ ...under, files: [] }))).toBeNull(); // none
    expect(staleGlobalCopy(env({ versionAt: () => "1.0.2" }))).toBeNull(); // this run is the global copy
  });
  it("flags a bare npx entry only when a different global copy would answer it (#18)", () => {
    const p = file({ mcpServers: { warp: { command: "npx", args: ["-y", "warp-mcp"] } } });
    const c = jsonFileClient("Cursor", p, "mcpServers");
    expect(needsRepair(c, env({ versionAt: () => "1.0.2" }))).toBe(true);
    expect(needsRepair(c, env({}))).toBe(false);
    expect(needsRepair(c, env({ files: [] }))).toBe(false);
    const pinned = jsonFileClient("Cursor", file({ mcpServers: { warp: { command: "npx", args: ["-y", "warp-mcp@1.4.0"] } } }), "mcpServers");
    expect(needsRepair(pinned, env({ versionAt: () => "1.0.2" }))).toBe(false);
  });

  it("flags an entry naming a bare warp-mcp this computer doesn't have", () => {
    const p = file({ mcpServers: { warp: { command: "warp-mcp", args: [] } } });
    const c = jsonFileClient("Cursor", p, "mcpServers");
    expect(needsRepair(c, env({ files: [] }))).toBe(true);
    expect(needsRepair(c, env({}))).toBe(false);
  });
});

describe("registering after a sign-in (#16)", () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
    // No global warp-mcp anywhere, and not run by npm: clients get npx.
    vi.stubEnv("PATH", mkdtempSync(join(tmpdir(), "nopath-")));
    vi.stubEnv("npm_command", "");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("repairs a bare warp-mcp entry left by 1.5.0 under npx, keeping its other settings", () => {
    const p = file({ mcpServers: { warp: { command: "warp-mcp", args: [], env: { WARP_API_BASE_URL: "https://staging" } } } });
    registerEverywhere([jsonFileClient("Cursor", p, "mcpServers")], [null, "rk_new"]);
    const entry = read(p).mcpServers.warp;
    expect(entry.command).toBe("npx");
    expect(entry.args).toEqual(["-y", "warp-mcp@latest"]);
    expect(entry.env).toEqual({ WARP_API_BASE_URL: "https://staging" });
  });
  it("repairs a bare npx entry that an older global copy would answer (#18)", () => {
    // A global prefix holding warp-mcp 1.0.2, laid out as npm does.
    const prefix = mkdtempSync(join(tmpdir(), "gprefix-"));
    const pkg = join(prefix, "lib", "node_modules", "warp-mcp");
    mkdirSync(join(pkg, "dist"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "warp-mcp", version: "1.0.2" }));
    writeFileSync(join(pkg, "dist", "index.js"), "");
    mkdirSync(join(prefix, "bin"));
    symlinkSync(join(pkg, "dist", "index.js"), join(prefix, "bin", "warp-mcp"));
    vi.stubEnv("PATH", join(prefix, "bin"));
    vi.stubEnv("npm_command", "exec"); // run through npx

    const p = file({ mcpServers: { warp: { command: "npx", args: ["-y", "warp-mcp"] } } });
    registerEverywhere([jsonFileClient("Cursor", p, "mcpServers")], [null, "rk_new"]);
    expect(read(p).mcpServers.warp.args).toEqual(["-y", "warp-mcp@latest"]);
    rmSync(prefix, { recursive: true, force: true });
  });
  it("leaves a working keyless entry, such as a pinned version, alone", () => {
    const pinned = { command: "npx", args: ["-y", "warp-mcp@1.4.0"] };
    const p = file({ mcpServers: { warp: pinned } });
    registerEverywhere([jsonFileClient("Cursor", p, "mcpServers")], [null, "rk_new"]);
    expect(read(p).mcpServers.warp).toEqual(pinned);
  });
  it("strips this machine's old key but keeps another key, saying so", () => {
    const mine = file({ mcpServers: { warp: { command: "npx", args: ["-y", "warp-mcp"], env: { WARP_API_TOKEN: "rk_old" } } } });
    const theirs = { command: "npx", args: ["-y", "warp-mcp"], env: { WARP_API_TOKEN: "rk_narrow_key_99" } };
    const other = file({ mcpServers: { warp: theirs } });
    registerEverywhere(
      [jsonFileClient("Claude Desktop", mine, "mcpServers"), jsonFileClient("Cursor", other, "mcpServers")],
      ["rk_old", "rk_new"]
    );
    expect(read(mine).mcpServers.warp).toEqual({ command: "npx", args: ["-y", "warp-mcp"] });
    expect(read(other).mcpServers.warp).toEqual(theirs);
    expect(logs.join("\n")).toContain("Cursor keeps its own WARP key");
  });
});

describe("Codex entries (#16)", () => {
  it("reads the key and command of [mcp_servers.warp]", () => {
    const toml = '[mcp_servers.warp]\ncommand = "warp-mcp"\nargs = []\n\n[mcp_servers.warp.env]\nWARP_API_TOKEN = "rk_x"\n';
    expect(codexWarpKey(toml)).toBe("rk_x");
    expect(codexWarpCommand(toml)).toBe("warp-mcp");
    expect(codexWarpKey('[mcp_servers.warp]\ncommand = "npx"\n')).toBeNull();
    expect(codexWarpKey('[mcp_servers.warp]\nenv = { WARP_API_TOKEN = "k" }\n')).toBe("");
    expect(codexWarpCommand('[mcp_servers.other]\ncommand = "x"\n')).toBeNull();
    expect(codexWarpArgs('[mcp_servers.warp]\ncommand = "npx"\nargs = ["-y", "warp-mcp"]\n')).toEqual(["-y", "warp-mcp"]);
    expect(codexWarpArgs('[mcp_servers.warp]\ncommand = "warp-mcp"\n')).toEqual([]);
    expect(codexWarpArgs('[mcp_servers.other]\nargs = ["x"]\n')).toBeNull();
  });
});
