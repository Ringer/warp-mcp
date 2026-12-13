// `warp-mcp login` and `warp-mcp logout` (Ringer/warp-mcp#14).

import { hostname as osHostname, homedir } from "node:os";
import { execFile } from "node:child_process";
import { CONFIG_FILE, DEFAULT_API_URL } from "./config.js";
import {
  API_KEYS_PAGE,
  LOGIN_TIMEOUT_MS,
  buildAuthorizeUrl,
  createPkce,
  createState,
  exchangeCode,
  revokeKey,
  sanitizeDeviceName,
  startCallbackListener,
  type CallbackOutcome,
  type IssuedKey,
} from "./login-flow.js";
import {
  isUuid,
  readSavedConfig,
  savedToken,
  writeSavedConfig,
} from "./saved-config.js";

// Cheap authenticated GET: any valid customer key can call it, no params.
const VALIDATION_ENDPOINT = "/v1/network/ingress-ips";

export interface LoginDeps {
  baseUrl: string;
  configFile: string;
  fetch: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  openBrowser: (url: string) => Promise<void>;
  hostname: () => string;
  log: (line: string) => void;
  timeoutMs: number;
}

export function defaultLoginDeps(): LoginDeps {
  return {
    baseUrl: process.env.WARP_API_BASE_URL || DEFAULT_API_URL,
    configFile: CONFIG_FILE,
    fetch: (...a) => fetch(...a),
    openBrowser,
    hostname: osHostname,
    log: (line) => console.log(line),
    timeoutMs: LOGIN_TIMEOUT_MS,
  };
}

/** What a successful login saved. */
export interface LoginResult {
  token: string;
  issued?: IssuedKey;
}

function tildePath(path: string): string {
  const h = homedir();
  return h && path.startsWith(h) ? "~" + path.slice(h.length) : path;
}

/** The start of a key as the portal lists it (key_prefix, e.g. "rk_ab12"). */
function keyPrefix(token: string): string {
  return token.slice(0, 7) + "…";
}

export function maskToken(token: string): string {
  if (token.length <= 8) return "****";
  return token.substring(0, 4) + "..." + token.substring(token.length - 4);
}

/**
 * What WARP says about a key. A 403 is a working key whose scopes don't cover
 * the test call (a messaging-only key, say), unless its allowed_ips shut out
 * this machine. Only a 401 means WARP doesn't know the key.
 */
export type KeyCheck = "ok" | "narrow" | "ip_blocked" | "rejected" | "unreachable";

export async function checkKey(
  token: string,
  deps: Pick<LoginDeps, "baseUrl" | "fetch">
): Promise<KeyCheck> {
  try {
    const response = await deps.fetch(`${deps.baseUrl}${VALIDATION_ENDPOINT}`, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) return "ok";
    if (response.status === 401) return "rejected";
    if (response.status === 403) {
      const body = await response.text().catch(() => "");
      return body.includes("IP_NOT_ALLOWED") ? "ip_blocked" : "narrow";
    }
    return "unreachable";
  } catch {
    return "unreachable";
  }
}

/** Opens a URL without a shell, so the `&` in the query survives on every OS. */
export async function openBrowser(url: string): Promise<void> {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  await new Promise<void>((resolve, reject) => {
    const child = execFile(cmd, args, (err) => (err ? reject(err) : resolve()));
    child.on("error", reject);
  });
}

function deniedMessage(o: Extract<CallbackOutcome, { kind: "denied" }>): string {
  return o.description === "api_keys_write_required"
    ? "Your role can't create API keys. Ask an Owner or Admin to give you API key access, or to create a key for you."
    : "You cancelled in the browser.";
}

/**
 * The key this machine held before is being replaced by `newKey`. When WARP
 * did not replace it itself (it was made in another account, or was pasted),
 * revoke it now, before it is overwritten, so no live key is left with
 * nothing on the machine holding it. A portal key is refused by WARP and left
 * alone.
 */
async function retirePreviousKey(
  previous: string | null,
  newKey: string,
  replacedKeyId: string | null,
  deps: LoginDeps
): Promise<void> {
  const { log } = deps;
  if (replacedKeyId) {
    log("  ✓ Revoked the key this computer had before");
    return;
  }
  if (!previous || previous === newKey) return;
  const outcome = await revokeKey(previous, deps);
  switch (outcome.kind) {
    case "revoked":
      log("  ✓ Revoked the key this computer had before");
      break;
    case "portal_key":
      log(
        `  ⓘ Your previous key (${maskToken(previous)}) was made in Settings → API Keys and is still live.`
      );
      log(`    Revoke it at ${API_KEYS_PAGE} if nothing else uses it.`);
      break;
    case "error":
      // The new key must still be saved (it would otherwise be held nowhere),
      // so say exactly which key to revoke by hand.
      log(`  ⚠ Couldn't revoke the key this computer had before: ${outcome.message}.`);
      log(
        `    It is still live. Revoke the key starting ${keyPrefix(previous)} at ${API_KEYS_PAGE}.`
      );
      break;
  }
}

function warnIfEnvOverrides(log: (l: string) => void): void {
  if (process.env.WARP_API_TOKEN) {
    log("  ⚠ WARP_API_TOKEN is set in this shell and wins over the saved key.");
    log("    Unset it so warp-mcp uses the key from this sign-in.");
  }
}

/** Browser sign-in. Returns null (after saying why) when no key was saved. */
export async function loginWithBrowser(
  opts: { noBrowser?: boolean },
  deps: LoginDeps = defaultLoginDeps()
): Promise<LoginResult | null> {
  const { log } = deps;
  const { verifier, challenge } = createPkce();
  const state = createState();

  let listener;
  try {
    listener = await startCallbackListener(state, deps.timeoutMs);
  } catch (err) {
    log(`  ✗ Couldn't open a local port for the sign-in: ${(err as Error).message}`);
    log("    Run `warp-mcp login --key` to paste a key instead.");
    return null;
  }

  const url = buildAuthorizeUrl({
    baseUrl: deps.baseUrl,
    redirectUri: listener.redirectUri,
    challenge,
    state,
    deviceName: sanitizeDeviceName(deps.hostname()),
  });

  if (opts.noBrowser) {
    log("  Open this link in a browser on this computer to sign in to WARP:");
    log(`  ${url}`);
  } else {
    log("  Opening your browser to sign in to WARP...");
    log(`  (If it doesn't open, visit: ${url})`);
    deps.openBrowser(url).catch(() => {
      // The link is printed above.
    });
  }
  log("  Waiting for you to approve...");

  const outcome = await listener.result;
  switch (outcome.kind) {
    case "timeout": {
      const minutes = Math.round(deps.timeoutMs / 60000);
      log(`  ✗ No sign-in arrived within ${minutes} minute${minutes === 1 ? "" : "s"}.`);
      log(
        "    Run `warp-mcp login --no-browser` to open the link yourself, or `warp-mcp login --key` to paste a key."
      );
      return null;
    }
    case "denied":
      log(`  ✗ ${deniedMessage(outcome)}`);
      return null;
    case "error":
      log(
        `  ✗ Sign-in failed: ${[outcome.error, outcome.description].filter(Boolean).join(": ")}`
      );
      return null;
  }

  const saved = readSavedConfig(deps.configFile);
  const previous = savedToken(saved);
  const exchanged = await exchangeCode(
    {
      code: outcome.code,
      verifier,
      redirectUri: listener.redirectUri,
      replacesKeyId: previous && isUuid(saved.apiKeyId) ? saved.apiKeyId : undefined,
    },
    deps
  );
  if (!exchanged.ok) {
    switch (exchanged.kind) {
      case "invalid_grant":
        log("  ✗ That sign-in expired. Run `warp-mcp login` again.");
        break;
      case "rate_limited":
        log("  ✗ WARP is busy and asked us to slow down. Wait a minute, then run `warp-mcp login` again.");
        break;
      case "network":
        log(`  ✗ Couldn't reach WARP at ${deps.baseUrl} (${exchanged.message}).`);
        log("    Check your connection, then run `warp-mcp login` again.");
        break;
      default:
        log(`  ✗ WARP refused the sign-in: ${exchanged.message}`);
    }
    return null;
  }

  const issued = exchanged.key;
  const check = await checkKey(issued.key, deps);
  if (check !== "ok" && check !== "narrow") {
    log("  ⚠ The new key didn't answer a test call to WARP. It is saved anyway;");
    log("    run `warp-mcp setup` later to check it.");
  }

  await retirePreviousKey(previous, issued.key, issued.replaced_key_id, deps);

  try {
    writeSavedConfig({ ...saved, apiToken: issued.key, apiKeyId: issued.key_id }, deps.configFile);
  } catch (err) {
    // Unsaved, the new key would be live and held nowhere: take it back.
    const undo = await revokeKey(issued.key, deps);
    log(`  ✗ Couldn't save the key to ${tildePath(deps.configFile)}: ${(err as Error).message}`);
    log(
      undo.kind === "revoked"
        ? "    The new key was revoked. Fix the problem, then run `warp-mcp login` again."
        : `    The new key is still live. Revoke the key starting ${keyPrefix(issued.key)} at ${API_KEYS_PAGE}.`
    );
    return null;
  }

  const who = [issued.user_email, issued.customer_name].every(Boolean)
    ? `${issued.user_email} for ${issued.customer_name}`
    : issued.user_email || issued.customer_name;
  if (who) log(`  ✓ Signed in as ${who}`);
  log(`  ✓ Key "${issued.name ?? maskToken(issued.key)}" saved to ${tildePath(deps.configFile)}`);
  warnIfEnvOverrides(log);
  return { token: issued.key, issued };
}

/**
 * `login --key`: a pasted key. Validated first; refused if WARP rejects it.
 * A key this machine got from a browser sign-in is revoked before it is
 * overwritten, as a browser re-login into another account does.
 */
export async function loginWithPastedKey(
  key: string,
  deps: LoginDeps = defaultLoginDeps()
): Promise<LoginResult | null> {
  const { log } = deps;
  const token = key.trim();
  if (!token) {
    log("  ✗ No key entered.");
    return null;
  }
  log("  Validating...");
  const check = await checkKey(token, deps);
  if (check === "rejected") {
    log("  ✗ WARP rejected that key. Check it and try again.");
    log(`    Keys are made at ${API_KEYS_PAGE}.`);
    return null;
  }
  if (check === "ip_blocked") {
    log("  ✗ That key only works from the IP addresses it allows, and this computer isn't one.");
    log(`    Add this computer's address to the key at ${API_KEYS_PAGE}, or use another key.`);
    return null;
  }
  if (check === "unreachable") {
    log("  ✗ Couldn't reach WARP to check that key. Try again in a moment.");
    return null;
  }
  const saved = readSavedConfig(deps.configFile);
  await retirePreviousKey(savedToken(saved), token, null, deps);
  const next = { ...saved, apiToken: token };
  delete next.apiKeyId;
  writeSavedConfig(next, deps.configFile);
  log("  ✓ Key validated");
  if (check === "narrow") {
    log("    Its scopes are narrow: tools outside them will answer 403.");
  }
  log(`  ✓ Saved to ${tildePath(deps.configFile)}`);
  warnIfEnvOverrides(log);
  return { token };
}

export type LogoutOutcome = "logged_out" | "not_logged_in" | "failed";

/**
 * Revokes the saved key, then removes it from config.json. When WARP refuses
 * (a portal key) or can't be reached, nothing is removed.
 */
export async function logout(
  deps: LoginDeps = defaultLoginDeps()
): Promise<LogoutOutcome> {
  const { log } = deps;
  const saved = readSavedConfig(deps.configFile);
  const token = savedToken(saved);
  if (!token) {
    log(`  Not signed in: no key is saved in ${tildePath(deps.configFile)}.`);
    return "not_logged_in";
  }
  const outcome = await revokeKey(token, deps);
  if (outcome.kind === "portal_key") {
    log(`  ✗ ${outcome.message}: this key (${maskToken(token)}) was made there, not by \`warp-mcp login\`.`);
    log(`    ${API_KEYS_PAGE}`);
    log("    Nothing was removed.");
    return "failed";
  }
  if (outcome.kind === "error") {
    log(`  ✗ Couldn't revoke the key: ${outcome.message}.`);
    log("    Nothing was removed. Run `warp-mcp logout` again.");
    return "failed";
  }
  const next = { ...saved };
  delete next.apiToken;
  delete next.apiKeyId;
  writeSavedConfig(next, deps.configFile);
  log(`  ✓ Revoked key ${maskToken(token)} and removed it from ${tildePath(deps.configFile)}`);
  if (process.env.WARP_API_TOKEN) {
    log("  ⚠ WARP_API_TOKEN is still set in this shell; unset it to sign out fully.");
  }
  return "logged_out";
}
