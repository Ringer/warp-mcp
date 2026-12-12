// The MCP clients setup, login and logout write to. Every entry is keyless:
// the server reads the key from ~/.warp-mcp/config.json, so a re-login that
// replaces the key, or a logout, never leaves a dead or stray copy behind in
// a client's config (Ringer/warp-mcp#14).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, execSync } from "node:child_process";
import { join } from "node:path";
import { CONFIG_FILE } from "./config.js";
import { ICON_DARK_DATA_URI } from "./icons.js";

const SERVER_KEY = "warp";
const TOKEN_ENV = "WARP_API_TOKEN";

export interface McpClient {
  name: string;
  /** Set up by hand (ChatGPT Desktop): register() prints instructions. */
  manual?: boolean;
  /** Writes the keyless warp entry. */
  register(): boolean;
  /** True when a warp entry exists. */
  isRegistered(): boolean;
  /** True when the warp entry carries a WARP_API_TOKEN copy of the key. */
  hasEmbeddedKey(): boolean;
  /** Rewrites the warp entry without its WARP_API_TOKEN, keeping the rest. */
  removeEmbeddedKey(): boolean;
  /** Removes the warp entry. */
  unregister(): boolean;
}

function home(): string {
  return process.env.HOME || process.env.USERPROFILE || "";
}

// Prefer the globally installed binary; fall back to npx for one-off runs.
export function getServerCommand(): { command: string; args: string[] } {
  if (commandExists("warp-mcp")) {
    return { command: "warp-mcp", args: [] };
  }
  return { command: "npx", args: ["-y", "warp-mcp"] };
}

function commandExists(cmd: string): boolean {
  try {
    const check = process.platform === "win32" ? `where ${cmd}` : `which ${cmd}`;
    execSync(check, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// ── JSON config files (Claude Desktop, Cursor, VS Code) ─────────────────

type Json = Record<string, unknown>;

/**
 * The parsed file; {} when it does not exist or is empty; null when it exists
 * but is not plain JSON (VS Code settings may carry comments). A null is never
 * overwritten: rewriting it would lose the user's other settings.
 */
export function readJsonFile(path: string): Json | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return existsSync(path) ? null : {};
  }
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Json)
      : null;
  } catch {
    return null;
  }
}

function writeJsonFile(path: string, data: Json): void {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

function asObject(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}

/** A copy of a server entry without WARP_API_TOKEN (and without an emptied env). */
export function keyless(entry: Json): Json {
  const out: Json = { ...entry };
  const env = { ...(asObject(entry.env) ?? {}) };
  delete env[TOKEN_ENV];
  if (Object.keys(env).length) out.env = env;
  else delete out.env;
  return out;
}

/** A client whose servers live in a JSON object at `serversKey`. */
export function jsonFileClient(
  name: string,
  path: string,
  serversKey: string
): McpClient {
  const entry = (): Json | null => {
    const data = readJsonFile(path);
    return data ? asObject(asObject(data[serversKey])?.[SERVER_KEY]) : null;
  };
  return {
    name,
    register() {
      const data = readJsonFile(path);
      if (!data) return false;
      const servers = asObject(data[serversKey]) ?? {};
      const { command, args } = getServerCommand();
      servers[SERVER_KEY] = {
        ...keyless(asObject(servers[SERVER_KEY]) ?? {}),
        command,
        args,
        icon: ICON_DARK_DATA_URI,
      };
      data[serversKey] = servers;
      try {
        writeJsonFile(path, data);
        return true;
      } catch {
        return false;
      }
    },
    isRegistered: () => entry() !== null,
    hasEmbeddedKey: () => {
      const env = asObject(entry()?.env);
      return !!env && TOKEN_ENV in env;
    },
    removeEmbeddedKey() {
      const data = readJsonFile(path);
      const e = data ? asObject(asObject(data[serversKey])?.[SERVER_KEY]) : null;
      const env = asObject(e?.env);
      if (!data || !e || !env || !(TOKEN_ENV in env)) return false;
      delete env[TOKEN_ENV];
      if (Object.keys(env).length === 0) delete e.env;
      try {
        writeJsonFile(path, data);
        return true;
      } catch {
        return false;
      }
    },
    unregister() {
      const data = readJsonFile(path);
      const servers = data ? asObject(data[serversKey]) : null;
      if (!data || !servers || !(SERVER_KEY in servers)) return false;
      delete servers[SERVER_KEY];
      try {
        writeJsonFile(path, data);
        return true;
      } catch {
        return false;
      }
    },
  };
}

// ── Claude Code (user scope, ~/.claude.json) ────────────────────────────

export function claudeCodeConfigPath(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return dir ? join(dir, ".claude.json") : join(home(), ".claude.json");
}

function claudeCodeClient(): McpClient {
  const entry = () => {
    const data = readJsonFile(claudeCodeConfigPath());
    return data ? asObject(asObject(data.mcpServers)?.[SERVER_KEY]) : null;
  };
  const remove = () => {
    try {
      execFileSync("claude", ["mcp", "remove", "-s", "user", SERVER_KEY], {
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  };
  // The entry goes over stdin, so no key ever sits in a process's argv.
  const addJson = (e: Json) => {
    try {
      execFileSync("claude", ["mcp", "add-json", "-s", "user", SERVER_KEY, "-"], {
        input: JSON.stringify(e),
        stdio: ["pipe", "ignore", "ignore"],
      });
      return true;
    } catch {
      return false;
    }
  };
  /** Swaps in `next`; if the add fails, puts the previous entry back. */
  const replace = (next: Json) => {
    const previous = entry();
    if (previous) remove();
    if (addJson(next)) return true;
    if (previous) addJson(previous);
    return false;
  };
  return {
    name: "Claude Code",
    register: () => {
      const { command, args } = getServerCommand();
      return replace({ type: "stdio", ...keyless(entry() ?? {}), command, args });
    },
    isRegistered: () => entry() !== null,
    hasEmbeddedKey: () => {
      const env = asObject(entry()?.env);
      return !!env && TOKEN_ENV in env;
    },
    removeEmbeddedKey: () => {
      const e = entry();
      return e ? replace(keyless(e)) : false;
    },
    unregister: remove,
  };
}

// ── Codex (CLI and Desktop share ~/.codex/config.toml) ──────────────────

export function codexConfigPath(): string {
  return join(process.env.CODEX_HOME || join(home(), ".codex"), "config.toml");
}

/** Lines of the [mcp_servers.warp] table and its sub-tables. */
export function codexWarpSection(toml: string): string[] {
  const lines: string[] = [];
  let inWarp = false;
  for (const line of toml.split(/\r?\n/)) {
    const header = line.match(/^\s*\[\s*([^\]]+?)\s*\]/);
    if (header) {
      const table = header[1].replace(/"/g, "");
      inWarp =
        table === `mcp_servers.${SERVER_KEY}` ||
        table.startsWith(`mcp_servers.${SERVER_KEY}.`);
      continue;
    }
    if (inWarp) lines.push(line);
  }
  return lines;
}

/**
 * The config with every `WARP_API_TOKEN = ...` line in the warp tables
 * removed, or null when there is none or it is in a form this can't edit
 * safely (an inline `env = { ... }` table).
 */
export function stripCodexToken(toml: string): string | null {
  const lines = toml.split(/(?<=\n)/);
  let inWarp = false;
  let removed = false;
  const out: string[] = [];
  for (const line of lines) {
    const header = line.match(/^\s*\[\s*([^\]]+?)\s*\]/);
    if (header) {
      const table = header[1].replace(/"/g, "");
      inWarp =
        table === `mcp_servers.${SERVER_KEY}` ||
        table.startsWith(`mcp_servers.${SERVER_KEY}.`);
    } else if (inWarp && line.includes(TOKEN_ENV)) {
      if (!/^\s*"?WARP_API_TOKEN"?\s*=/.test(line)) return null;
      removed = true;
      continue;
    }
    out.push(line);
  }
  return removed ? out.join("") : null;
}

/** `KEY = "value"` pairs of [mcp_servers.warp.env], except the key. */
export function codexWarpEnv(toml: string): Record<string, string> {
  const env: Record<string, string> = {};
  let inEnv = false;
  for (const line of toml.split(/\r?\n/)) {
    const header = line.match(/^\s*\[\s*([^\]]+?)\s*\]/);
    if (header) {
      inEnv = header[1].replace(/"/g, "") === `mcp_servers.${SERVER_KEY}.env`;
      continue;
    }
    const kv = inEnv && line.match(/^\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/);
    if (kv && kv[1] !== TOKEN_ENV) env[kv[1]] = kv[2].replace(/\\(.)/g, "$1");
  }
  return env;
}

function findCodexBinary(): { bin: string; label: string } | null {
  // Codex Desktop ships its own codex binary inside the .app bundle.
  const desktopBin =
    process.platform === "darwin"
      ? "/Applications/Codex.app/Contents/Resources/codex"
      : null;
  const desktopAvailable = desktopBin !== null && existsSync(desktopBin);
  if (commandExists("codex")) {
    return {
      bin: "codex",
      label: desktopAvailable ? "Codex (CLI + Desktop)" : "Codex CLI",
    };
  }
  if (desktopAvailable && desktopBin) {
    return { bin: desktopBin, label: "Codex Desktop" };
  }
  return null;
}

function codexClient(bin: string, label: string): McpClient {
  const toml = () => {
    try {
      return readFileSync(codexConfigPath(), "utf-8");
    } catch {
      return "";
    }
  };
  const isRegistered = () =>
    toml()
      .split(/\r?\n/)
      .some((l) => /^\s*\[\s*mcp_servers\.("?)warp\1\s*\]/.test(l));
  const remove = () => {
    try {
      execFileSync(bin, ["mcp", "remove", SERVER_KEY], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  // Other env vars on the entry (WARP_API_BASE_URL, say) are carried over.
  const add = () => {
    const before = toml();
    const env = codexWarpEnv(before);
    remove();
    const { command, args: cmdArgs } = getServerCommand();
    const args = ["mcp", "add", SERVER_KEY];
    for (const [k, v] of Object.entries(env)) args.push("--env", `${k}=${v}`);
    args.push("--", command, ...cmdArgs);
    try {
      execFileSync(bin, args, { stdio: "ignore" });
      return true;
    } catch {
      // Put the previous config back rather than leave no entry.
      if (before) {
        try {
          writeFileSync(codexConfigPath(), before);
        } catch {
          // reported as a failed registration
        }
      }
      return false;
    }
  };
  return {
    name: label,
    register: add,
    isRegistered,
    hasEmbeddedKey: () => codexWarpSection(toml()).some((l) => l.includes(TOKEN_ENV)),
    // Edited in place: the rest of the warp table stays exactly as it was.
    removeEmbeddedKey: () => {
      const next = stripCodexToken(toml());
      if (next === null) return false;
      try {
        writeFileSync(codexConfigPath(), next);
        return true;
      } catch {
        return false;
      }
    },
    unregister: remove,
  };
}

// ── Paths and detection ─────────────────────────────────────────────────

export function claudeDesktopConfigPath(): string | null {
  switch (process.platform) {
    case "darwin":
      return `${home()}/Library/Application Support/Claude/claude_desktop_config.json`;
    case "win32":
      return `${process.env.APPDATA}/Claude/claude_desktop_config.json`;
    case "linux":
      return `${home()}/.config/Claude/claude_desktop_config.json`;
    default:
      return null;
  }
}

export function cursorConfigPath(): string {
  return `${home()}/.cursor/mcp.json`;
}

export function vsCodeSettingsPath(): string | null {
  switch (process.platform) {
    case "darwin":
      return `${home()}/Library/Application Support/Code/User/settings.json`;
    case "win32":
      return `${process.env.APPDATA}/Code/User/settings.json`;
    case "linux":
      return `${home()}/.config/Code/User/settings.json`;
    default:
      return null;
  }
}

function isChatGptDesktopInstalled(): boolean {
  switch (process.platform) {
    case "darwin":
      return existsSync(`${home()}/Library/Application Support/com.openai.chat`);
    case "win32":
      return existsSync(`${process.env.LOCALAPPDATA}/Programs/ChatGPT`);
    default:
      return false;
  }
}

function chatGptClient(): McpClient {
  return {
    name: "ChatGPT Desktop (manual)",
    manual: true,
    register() {
      const { command, args } = getServerCommand();
      console.log("\n  ChatGPT Desktop requires manual setup:");
      console.log("  1. Open ChatGPT Desktop → Settings → Developer Mode");
      console.log("  2. Add a new MCP server with:");
      console.log(`     Command: ${command}`);
      if (args.length) console.log(`     Args: ${args.join(" ")}`);
      console.log(`     No environment variables: the key is read from ${CONFIG_FILE}`);
      return true;
    },
    isRegistered: () => false,
    hasEmbeddedKey: () => false,
    removeEmbeddedKey: () => false,
    unregister: () => false,
  };
}

export function detectMcpClients(): McpClient[] {
  const clients: McpClient[] = [];
  if (commandExists("claude")) clients.push(claudeCodeClient());

  const desktop = claudeDesktopConfigPath();
  if (desktop && existsSync(desktop)) {
    clients.push(jsonFileClient("Claude Desktop", desktop, "mcpServers"));
  }
  const cursor = cursorConfigPath();
  if (existsSync(cursor)) clients.push(jsonFileClient("Cursor", cursor, "mcpServers"));

  const codex = findCodexBinary();
  if (codex) clients.push(codexClient(codex.bin, codex.label));

  const vscode = vsCodeSettingsPath();
  if (vscode && existsSync(vscode)) {
    clients.push(
      jsonFileClient("GitHub Copilot (VS Code)", vscode, "github.copilot.chat.mcp.servers")
    );
  }
  if (isChatGptDesktopInstalled()) clients.push(chatGptClient());
  return clients;
}

/**
 * Rewrites every detected warp entry that embeds WARP_API_TOKEN into the
 * keyless form, without asking. Returns the names it rewrote and failed on.
 */
export function removeEmbeddedKeys(clients: McpClient[]): {
  fixed: string[];
  failed: string[];
} {
  const fixed: string[] = [];
  const failed: string[] = [];
  for (const c of clients) {
    if (c.manual || !c.hasEmbeddedKey()) continue;
    (c.removeEmbeddedKey() && !c.hasEmbeddedKey() ? fixed : failed).push(c.name);
  }
  return { fixed, failed };
}

export function printManualConfig(): void {
  const { command, args } = getServerCommand();
  const config = {
    mcpServers: { warp: { command, args, icon: ICON_DARK_DATA_URI } },
  };
  console.log("\n  Add this to your MCP client configuration:\n");
  console.log(
    JSON.stringify(config, null, 2)
      .split("\n")
      .map((line) => "  " + line)
      .join("\n")
  );
  console.log(`\n  No key goes in it: the server reads ${CONFIG_FILE}.\n`);
}
