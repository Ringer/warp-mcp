// The protocol half of `warp-mcp login`: RFC 8252 loopback sign-in with PKCE
// S256 against WARP's first-party warp-mcp OAuth client, the exchange that
// turns the code into an API key, and the revoke call `logout` uses.
// Contract: Ringer/warp-mcp#14.

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** WARP's fixed first-party OAuth client for warp-mcp (no registration). */
export const WARP_MCP_CLIENT_ID = "4e38aae3-2082-40ec-82e4-9ea386643215";
export const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
export const API_KEYS_PAGE = "https://app.warp.ringer.tel/settings/api-keys";

const MAX_DEVICE_NAME = 64;
const MAX_COMBINING_MARKS = 4;
const MAX_429_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 30_000;

type Fetch = typeof fetch;

// ── PKCE, state, device name ────────────────────────────────────────────

function base64url(buf: Buffer): string {
  return buf.toString("base64url");
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function createState(): string {
  return base64url(randomBytes(16));
}

/**
 * The hostname made acceptable to WARP, which refuses the whole request
 * rather than cleaning it: control, format (bidi, zero-width), private-use,
 * surrogate and line/paragraph-separator characters removed, at most four
 * combining marks on any one character, trimmed, at most 64 characters;
 * "computer" if nothing is left.
 */
export function sanitizeDeviceName(raw: string): string {
  // WARP caps combining marks per base character (Thai and Devanagari use a
  // few; "Zalgo" stacks many), so only a run longer than four is cut.
  let run = 0;
  const kept = Array.from(
    raw.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/gu, "")
  ).filter((ch) => {
    if (!/[\p{Mn}\p{Me}]/u.test(ch)) {
      run = 0;
      return true;
    }
    return ++run <= MAX_COMBINING_MARKS;
  });
  const name = kept.join("").trim();
  const capped = Array.from(name).slice(0, MAX_DEVICE_NAME).join("").trim();
  return capped || "computer";
}

export function buildAuthorizeUrl(p: {
  baseUrl: string;
  redirectUri: string;
  challenge: string;
  state: string;
  deviceName: string;
}): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: WARP_MCP_CLIENT_ID,
    redirect_uri: p.redirectUri,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
    state: p.state,
    purpose: "api_key",
    device_name: p.deviceName,
  });
  return `${p.baseUrl}/oauth/authorize?${q.toString()}`;
}

// ── Loopback listener ───────────────────────────────────────────────────

export type CallbackOutcome =
  | { kind: "code"; code: string }
  | { kind: "denied"; description?: string }
  | { kind: "error"; error: string; description?: string }
  | { kind: "timeout" };

export interface CallbackListener {
  /** http://127.0.0.1:<port>/callback, exactly the form WARP accepts. */
  redirectUri: string;
  /** Settles once, on the first callback that carries our state, or on timeout. */
  result: Promise<CallbackOutcome>;
  close(): void;
}

function page(title: string, line: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:"Kumbh Sans",Arial,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#1a1a1a}main{max-width:32rem;padding:2rem;text-align:center}h1{font-size:1.4rem}</style>
</head><body><main><h1>${title}</h1><p>${line}</p></main></body></html>`;
}

/**
 * One-shot listener on 127.0.0.1 only (WARP refuses `localhost`), on a random
 * port, path /callback. A request without our `state` is answered and
 * ignored, so a stray or forged request cannot end the sign-in. The server
 * closes after the callback or the timeout.
 */
export function startCallbackListener(
  state: string,
  timeoutMs: number = LOGIN_TIMEOUT_MS
): Promise<CallbackListener> {
  return new Promise((resolveListener, rejectListener) => {
    let settle!: (o: CallbackOutcome) => void;
    let settled = false;
    const result = new Promise<CallbackOutcome>((r) => (settle = r));

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const send = (status: number, html: string, done?: () => void) => {
        res.writeHead(status, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "close",
        });
        res.end(html, done);
      };
      if (req.method !== "GET" || url.pathname !== "/callback") {
        send(404, page("Not found", "This address only receives the WARP sign-in."));
        return;
      }
      const q = url.searchParams;
      if (settled || q.get("state") !== state) {
        send(
          400,
          page(
            "This sign-in isn't for this terminal",
            "It doesn't match the sign-in warp-mcp started. Return to your terminal."
          )
        );
        return;
      }
      settled = true;
      const code = q.get("code");
      const error = q.get("error");
      const description = q.get("error_description") ?? undefined;
      let outcome: CallbackOutcome;
      let html: string;
      if (code) {
        outcome = { kind: "code", code };
        html = page("You're signed in", "You're signed in. Return to your terminal.");
      } else if (error === "access_denied") {
        outcome = { kind: "denied", description };
        html = page("Sign-in cancelled", "No key was created. Return to your terminal.");
      } else {
        outcome = { kind: "error", error: error ?? "invalid_callback", description };
        html = page("Sign-in failed", "No key was created. Return to your terminal.");
      }
      // 'close' fires when the page has been sent and also when the browser
      // drops the connection first; either way the sign-in has its answer.
      res.once("close", () => finish(outcome));
      send(200, html);
    });

    const timer = setTimeout(() => finish({ kind: "timeout" }), timeoutMs);

    let finished = false;
    function finish(outcome: CallbackOutcome) {
      if (finished) return;
      finished = true;
      settled = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      settle(outcome);
    }

    server.once("error", rejectListener);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolveListener({
        redirectUri: `http://127.0.0.1:${port}/callback`,
        result,
        close: () => {
          if (!settled) finish({ kind: "timeout" });
        },
      });
    });
  });
}

// ── Code exchange ───────────────────────────────────────────────────────

export interface IssuedKey {
  key: string;
  key_id: string;
  key_prefix?: string;
  name?: string;
  customer_id?: string;
  customer_name?: string;
  user_email?: string;
  scopes?: string[];
  replaced_key_id: string | null;
}

export type ExchangeOutcome =
  | { ok: true; key: IssuedKey }
  | {
      ok: false;
      kind: "invalid_grant" | "refused" | "rate_limited" | "network";
      message: string;
    };

export interface HttpDeps {
  baseUrl: string;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function oauthErrorOf(res: Response): Promise<{ error?: string; description?: string }> {
  try {
    const body = (await res.json()) as Record<string, unknown>;
    return {
      error: typeof body.error === "string" ? body.error : undefined,
      description:
        typeof body.error_description === "string" ? body.error_description : undefined,
    };
  } catch {
    return {};
  }
}

function retryDelayMs(res: Response, attempt: number): number {
  const header = Number(res.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return Math.min(header, 60) * 1000;
  return 2 ** attempt * 1000;
}

/**
 * POST /oauth/api-key. A 429 carries WARP's envelope, not OAuth JSON, and
 * does not consume the code, so it is retried (up to 3 times) after the
 * server's Retry-After or a doubling wait. Nothing else is retried: any other
 * answer means the code was consumed.
 */
export async function exchangeCode(
  p: { code: string; verifier: string; redirectUri: string; replacesKeyId?: string },
  deps: HttpDeps
): Promise<ExchangeOutcome> {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: p.code,
    code_verifier: p.verifier,
    client_id: WARP_MCP_CLIENT_ID,
    redirect_uri: p.redirectUri,
  });
  if (p.replacesKeyId) form.set("replaces_key_id", p.replacesKeyId);

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await doFetch(`${deps.baseUrl}/oauth/api-key`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      return { ok: false, kind: "network", message: (err as Error).message };
    }

    if (res.status === 429) {
      if (attempt < MAX_429_RETRIES) {
        await sleep(retryDelayMs(res, attempt));
        continue;
      }
      return { ok: false, kind: "rate_limited", message: "HTTP 429" };
    }

    if (res.ok) {
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return { ok: false, kind: "refused", message: "WARP's answer was not JSON" };
      }
      const k = body as Partial<IssuedKey> | null;
      if (!k || typeof k.key !== "string" || !k.key || typeof k.key_id !== "string") {
        return { ok: false, kind: "refused", message: "WARP's answer carried no key" };
      }
      return {
        ok: true,
        key: { ...k, replaced_key_id: k.replaced_key_id ?? null } as IssuedKey,
      };
    }

    const { error, description } = await oauthErrorOf(res);
    if (error === "invalid_grant") {
      return { ok: false, kind: "invalid_grant", message: description ?? error };
    }
    return {
      ok: false,
      kind: "refused",
      message: [error ?? `HTTP ${res.status}`, description].filter(Boolean).join(": "),
    };
  }
}

// ── Revoke ──────────────────────────────────────────────────────────────

export type RevokeOutcome =
  | { kind: "revoked" }
  /** 400 invalid_request: a key made in the portal; only the portal revokes it. */
  | { kind: "portal_key"; message: string }
  | { kind: "error"; message: string };

/**
 * POST /oauth/api-key/revoke with the key itself. 200 for a live, unknown or
 * already-revoked key alike, so calling it twice is harmless.
 */
export async function revokeKey(key: string, deps: HttpDeps): Promise<RevokeOutcome> {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await doFetch(`${deps.baseUrl}/oauth/api-key/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ key }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      return { kind: "error", message: `couldn't reach WARP (${(err as Error).message})` };
    }
    // Revoking is idempotent, so a 429 is simply tried again.
    if (res.status !== 429 || attempt >= MAX_429_RETRIES) break;
    await sleep(retryDelayMs(res, attempt));
  }
  if (res.ok) return { kind: "revoked" };
  if (res.status === 429) return { kind: "error", message: "WARP is rate limiting; try again in a minute" };
  const { error, description } = await oauthErrorOf(res);
  if (res.status === 400 && error === "invalid_request") {
    return {
      kind: "portal_key",
      message: description ?? "Revoke this key in Settings → API Keys",
    };
  }
  return {
    kind: "error",
    message: [error ?? `HTTP ${res.status}`, description].filter(Boolean).join(": "),
  };
}
