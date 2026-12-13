import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import {
  detectMcpClients,
  needsRepair,
  staleGlobalCopy,
  printManualConfig,
  removeEmbeddedKeys,
  type McpClient,
} from "./clients.js";
import {
  loginWithBrowser,
  loginWithPastedKey,
  logout,
  maskToken,
} from "./login.js";
import { readSavedConfig, savedToken } from "./saved-config.js";

async function ask(question: string): Promise<string> {
  // A fresh interface per question: an open one would swallow Ctrl-C while
  // the browser sign-in waits.
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/**
 * Under npx, says so when a global copy of another version exists: a bare
 * `npx warp-mcp` runs that copy instead of this one (Ringer/warp-mcp#18).
 */
function warnStaleGlobalCopy(): void {
  const stale = staleGlobalCopy();
  if (!stale) return;
  const which = stale.version ? `warp-mcp ${stale.version}` : "Another warp-mcp";
  console.log(`  ⚠ ${which} is installed globally (${stale.path}).`);
  console.log("    A bare `npx warp-mcp` runs that copy, not this one, and so do clients set up to run `warp-mcp`.");
  console.log("    Update it with `npm install -g warp-mcp@latest`, or remove it with `npm uninstall -g warp-mcp`.\n");
}

/** `warp-mcp setup`: keep the saved key or sign in, then pick clients. */
export async function runSetup(): Promise<void> {
  console.log("\n  WARP MCP — Setup\n");
  warnStaleGlobalCopy();

  const existing = savedToken(readSavedConfig());
  let signedIn = false;
  if (existing) {
    console.log(`  Found existing API key: ${maskToken(existing)}`);
    const keep = await ask("  Keep this key? (Y/n): ");
    if (keep.trim().toLowerCase() !== "n") {
      console.log("\n  ✓ Keeping existing configuration.");
      signedIn = true;
    } else {
      console.log();
    }
  }

  if (!signedIn) {
    console.log("  (To paste a key instead, run `warp-mcp login --key`.)\n");
    if (!(await loginWithBrowser({}))) {
      process.exitCode = 1;
      return;
    }
  }

  const clients = detectMcpClients();
  const ownKeys = [existing, currentKey()];
  reportEmbeddedKeys(clients, ownKeys);
  await chooseClients(clients, ownKeys);
}

/** `warp-mcp login [--no-browser | --key]`: sign in, then connect every client. */
export async function runLogin(argv: string[]): Promise<void> {
  const flags = new Set(argv);
  const unknown = argv.filter((a) => a !== "--no-browser" && a !== "--key");
  if (unknown.length || (flags.has("--key") && flags.has("--no-browser"))) {
    console.error(
      `  Unknown option ${unknown.join(" ") || "combination"}.\n  Usage: warp-mcp login [--no-browser | --key]`
    );
    process.exitCode = 2;
    return;
  }

  console.log("\n  WARP MCP — Sign in\n");
  warnStaleGlobalCopy();
  const previous = currentKey();
  const result = flags.has("--key")
    ? await loginWithPastedKey(await ask("  Enter your API key: "))
    : await loginWithBrowser({ noBrowser: flags.has("--no-browser") });
  if (!result) {
    console.log();
    process.exitCode = 1;
    return;
  }
  registerEverywhere(detectMcpClients(), [previous, result.token]);
}

function currentKey(): string | null {
  return savedToken(readSavedConfig());
}

/** `warp-mcp logout`: revoke the saved key, remove it and the client entries. */
export async function runLogout(): Promise<void> {
  console.log("\n  WARP MCP — Sign out\n");
  const signedOut = currentKey();
  const outcome = await logout();
  if (outcome === "failed") {
    console.log();
    process.exitCode = 1;
    return;
  }
  if (outcome === "logged_out") {
    const removed: string[] = [];
    const failed: string[] = [];
    const kept: { name: string; key: string }[] = [];
    for (const c of detectMcpClients()) {
      if (c.manual || !c.isRegistered()) continue;
      // An entry with its own key doesn't depend on the one just revoked.
      const key = c.embeddedKey();
      if (key !== null && key !== signedOut) {
        kept.push({ name: c.name, key });
        continue;
      }
      (c.unregister() && !c.isRegistered() ? removed : failed).push(c.name);
    }
    if (removed.length) console.log(`  ✓ Removed warp from ${removed.join(", ")}`);
    if (failed.length) console.log(`  ✗ Couldn't remove warp from ${failed.join(", ")}`);
    for (const k of kept) {
      console.log(`  – Left warp in ${k.name}: it runs on its own key${shown(k.key)}.`);
    }
  }
  console.log();
}

/** This machine's saved key, before and after a sign-in. */
type OwnKeys = (string | null | undefined)[];

function shown(key: string): string {
  return key ? ` (${maskToken(key)})` : "";
}

/** Strips this machine's key from client entries; reports what it did. */
function reportEmbeddedKeys(clients: McpClient[], ownKeys: OwnKeys): void {
  const { fixed, failed, kept } = removeEmbeddedKeys(clients, ownKeys);
  if (fixed.length) {
    console.log(`  ✓ Removed the copy of the key from ${fixed.join(", ")} (it now reads the saved key)`);
  }
  if (failed.length) {
    console.log(`  ✗ Couldn't remove the copy of the key from ${failed.join(", ")}`);
  }
  for (const k of kept) {
    console.log(`  – ${k.name} keeps its own WARP key${shown(k.key)}; left as is.`);
    console.log("    Remove WARP_API_TOKEN from its warp entry to use the saved key instead.");
  }
}

export function registerEverywhere(clients: McpClient[], ownKeys: OwnKeys): void {
  if (clients.length === 0) {
    console.log("\n  No supported MCP clients detected.");
    printManualConfig();
    return;
  }
  // Entries holding this machine's key lose it in place (keeping a pinned
  // version or other settings); entries holding another key are left alone.
  reportEmbeddedKeys(clients, ownKeys);
  const done: string[] = [];
  const failed: string[] = [];
  for (const c of clients) {
    if (c.manual) continue;
    if (hasOwnKey(c, ownKeys)) continue;
    // A keyless entry is already right, unless it names a bare `warp-mcp`
    // this machine doesn't have (written by 1.5.0 run through npx).
    if (c.isRegistered() && c.embeddedKey() === null && !needsRepair(c)) {
      done.push(c.name);
      continue;
    }
    (c.register() ? done : failed).push(c.name);
  }
  if (done.length) console.log(`  ✓ Registered with ${done.join(", ")}`);
  if (failed.length) console.log(`  ✗ Couldn't register with ${failed.join(", ")}`);
  for (const c of clients) if (c.manual) c.register();
  console.log("\n  Restart your MCP clients to load the WARP tools.\n");
}

/** True when the entry holds a key other than this machine's: set up on purpose. */
function hasOwnKey(c: McpClient, ownKeys: OwnKeys): boolean {
  const key = c.embeddedKey();
  return key !== null && !ownKeys.includes(key);
}

async function chooseClients(clients: McpClient[], ownKeys: OwnKeys): Promise<void> {
  if (clients.length === 0) {
    console.log("\n  No supported MCP clients detected.");
    printManualConfig();
    return;
  }

  console.log("\n  Detected MCP clients:\n");
  clients.forEach((c, i) => console.log(`  [${i + 1}] ${c.name}`));
  console.log(`  [A] All of the above`);
  console.log(`  [S] Skip — I'll configure manually`);
  console.log();

  const trimmed = (
    await ask("  Register with which clients? (e.g. 1,3 or A) > ")
  )
    .trim()
    .toUpperCase();

  const selected =
    trimmed === "S"
      ? []
      : trimmed === "A"
        ? clients
        : clients.filter((_, i) =>
            trimmed
              .split(",")
              .map((s) => s.trim())
              .includes(String(i + 1))
          );

  if (selected.length === 0) {
    printManualConfig();
    return;
  }

  for (const client of selected) {
    if (hasOwnKey(client, ownKeys)) {
      console.log(`  – ${client.name} keeps its own WARP key${shown(client.embeddedKey() ?? "")}; left as is.`);
      continue;
    }
    console.log(
      client.register()
        ? `  ✓ Registered with ${client.name}`
        : `  ✗ Failed to register with ${client.name}`
    );
  }
  console.log("\n  Done! Restart your MCP client to load the WARP tools.\n");
}
