import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import {
  detectMcpClients,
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

/** `warp-mcp setup`: keep the saved key or sign in, then pick clients. */
export async function runSetup(): Promise<void> {
  console.log("\n  WARP MCP — Setup\n");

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
  reportEmbeddedKeys(clients);
  await chooseClients(clients);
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
  const result = flags.has("--key")
    ? await loginWithPastedKey(await ask("  Enter your API key: "))
    : await loginWithBrowser({ noBrowser: flags.has("--no-browser") });
  if (!result) {
    console.log();
    process.exitCode = 1;
    return;
  }
  registerEverywhere(detectMcpClients());
}

/** `warp-mcp logout`: revoke the saved key, remove it and the client entries. */
export async function runLogout(): Promise<void> {
  console.log("\n  WARP MCP — Sign out\n");
  const outcome = await logout();
  if (outcome === "failed") {
    console.log();
    process.exitCode = 1;
    return;
  }
  if (outcome === "logged_out") {
    const removed: string[] = [];
    const failed: string[] = [];
    for (const c of detectMcpClients()) {
      if (c.manual || !c.isRegistered()) continue;
      (c.unregister() && !c.isRegistered() ? removed : failed).push(c.name);
    }
    if (removed.length) console.log(`  ✓ Removed warp from ${removed.join(", ")}`);
    if (failed.length) console.log(`  ✗ Couldn't remove warp from ${failed.join(", ")}`);
  }
  console.log();
}

function reportEmbeddedKeys(clients: McpClient[]): void {
  const { fixed, failed } = removeEmbeddedKeys(clients);
  if (fixed.length) {
    console.log(`  ✓ Removed the copy of the key from ${fixed.join(", ")} (it now reads the saved key)`);
  }
  if (failed.length) {
    console.log(`  ✗ Couldn't remove the copy of the key from ${failed.join(", ")}`);
  }
}

function registerEverywhere(clients: McpClient[]): void {
  if (clients.length === 0) {
    console.log("\n  No supported MCP clients detected.");
    printManualConfig();
    return;
  }
  // Entries that hold a key lose it in place (keeping a pinned version or
  // other settings); only clients without an entry get a new one.
  removeEmbeddedKeys(clients);
  const done: string[] = [];
  const failed: string[] = [];
  for (const c of clients) {
    if (c.manual) continue;
    // A keyless entry is already right; leave its command and args as they are.
    if (c.isRegistered() && !c.hasEmbeddedKey()) {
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

async function chooseClients(clients: McpClient[]): Promise<void> {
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
    console.log(
      client.register()
        ? `  ✓ Registered with ${client.name}`
        : `  ✗ Failed to register with ${client.name}`
    );
  }
  console.log("\n  Done! Restart your MCP client to load the WARP tools.\n");
}
