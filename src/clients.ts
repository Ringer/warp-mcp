// The MCP clients setup, login and logout write to. Every entry is keyless:
// the server reads the key from ~/.warp-mcp/config.json, so a re-login that
// replaces the key, or a logout, never leaves a dead or stray copy behind in
// a client's config (Ringer/warp-mcp#14).

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync, execSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
  /**
   * The WARP_API_TOKEN the warp entry carries; null when it carries none, ""
   * when it carries one this can't read (a Codex inline env table).
   */
  embeddedKey(): string | null;
  /** The warp entry's command, or null without an entry. */
  command(): string | null;
  /** Rewrites the warp entry without its WARP_API_TOKEN, keeping the rest. */
  removeEmbeddedKey(): boolean;
  /** Removes the warp entry. */
  unregister(): boolean;
}

function home(): string {
  return process.env.HOME || process.env.USERPROFILE || "";
}

/** Where getServerCommand looks; a parameter so tests can stand in for the machine. */
export interface CommandEnv {
  /** This module's own file: under npx it sits in npm's `_npx` cache. */
  selfPath: string;
  /** PATH as the client will see it, more or less. */
  pathEnv: string;
  platform: NodeJS.Platform;
  /** npm_command: "exec" while npx or `npm exec` runs us. */
  npmCommand?: string;
  isFile(path: string): boolean;
}

function currentCommandEnv(): CommandEnv {
  return {
    selfPath: fileURLToPath(import.meta.url),
    pathEnv: process.env.PATH ?? process.env.Path ?? "",
    platform: process.platform,
    npmCommand: process.env.npm_command,
    isFile: (p) => {
      try {
        return statSync(p).isFile();
      } catch {
        return false;
      }
    },
  };
}

/**
 * True for a directory that is gone, or not on PATH, once the command that
 * put it there exits: npx's `_npx` cache, a project's `node_modules/.bin`.
 */
export function isTransientPath(path: string): boolean {
  const parts = path.split(/[\\/]+/);
  return (
    parts.includes("_npx") ||
    parts.some((p, i) => p === "node_modules" && parts[i + 1] === ".bin")
  );
}

/**
 * The command clients should start the server with. The bare `warp-mcp` only
 * when this run is that global install: under npx, npx puts its cache on PATH,
 * so a bare command would resolve now and be gone once npx exits; and a stale
 * global copy found beside an npx run would silently run an old version
 * (Ringer/warp-mcp#16).
 */
export function getServerCommand(
  env: CommandEnv = currentCommandEnv()
): { command: string; args: string[] } {
  const npx = { command: "npx", args: ["-y", "warp-mcp"] };
  if (env.npmCommand === "exec" || isTransientPath(env.selfPath)) return npx;
  const delimiter = env.platform === "win32" ? ";" : ":";
  const names =
    env.platform === "win32" ? ["warp-mcp.cmd", "warp-mcp.exe", "warp-mcp"] : ["warp-mcp"];
  for (const dir of env.pathEnv.split(delimiter)) {
    if (!dir || isTransientPath(dir)) continue;
    const sep = env.platform === "win32" ? "\\" : "/";
    if (names.some((n) => env.isFile(dir.replace(/[\\/]+$/, "") + sep + n))) {
      return { command: "warp-mcp", args: [] };
    }
  }
  return npx;
}

/**
 * True when an entry runs the bare `warp-mcp` but this machine has no global
 * install for it to find: what 1.5.0 wrote when run through npx.
 */
export function hasStrandedCommand(client: McpClient, env?: CommandEnv): boolean {
  return client.command() === "warp-mcp" && getServerCommand(env).command !== "warp-mcp";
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

function entryKey(entry: Json | null): string | null {
  const env = asObject(entry?.env);
  if (!env || !(TOKEN_ENV in env)) return null;
  return typeof env[TOKEN_ENV] === "string" ? (env[TOKEN_ENV] as string) : "";
}

function entryCommand(entry: Json | null): string | null {
  if (!entry) return null;
  return typeof entry.command === "string" ? entry.command : "";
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
    embeddedKey: () => entryKey(entry()),
    command: () => entryCommand(entry()),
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
    embeddedKey: () => entryKey(entry()),
    command: () => entryCommand(entry()),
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

/** `KEY = "value"` string pairs of one TOML table. */
function codexTable(toml: string, table: string): Record<string, string> {
  const out: Record<string, string> = {};
  let inTable = false;
  for (const line of toml.split(/\r?\n/)) {
    const header = line.match(/^\s*\[\s*([^\]]+?)\s*\]/);
    if (header) {
      inTable = header[1].replace(/"/g, "") === table;
      continue;
    }
    const kv = inTable && line.match(/^\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/);
    if (kv) out[kv[1]] = kv[2].replace(/\\(.)/g, "$1");
  }
  return out;
}

/** `KEY = "value"` pairs of [mcp_servers.warp.env], except the key. */
export function codexWarpEnv(toml: string): Record<string, string> {
  const env = codexTable(toml, `mcp_servers.${SERVER_KEY}.env`);
  delete env[TOKEN_ENV];
  return env;
}

/** The key [mcp_servers.warp] carries: null for none, "" for one this can't read. */
export function codexWarpKey(toml: string): string | null {
  if (!codexWarpSection(toml).some((l) => l.includes(TOKEN_ENV))) return null;
  return codexTable(toml, `mcp_servers.${SERVER_KEY}.env`)[TOKEN_ENV] ?? "";
}

/** The command of [mcp_servers.warp], or null without the table. */
export function codexWarpCommand(toml: string): string | null {
  const lines = toml.split(/\r?\n/);
  if (!lines.some((l) => /^\s*\[\s*mcp_servers\.("?)warp\1\s*\]/.test(l))) return null;
  return codexTable(toml, `mcp_servers.${SERVER_KEY}`).command ?? "";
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
    embeddedKey: () => codexWarpKey(toml()),
    command: () => codexWarpCommand(toml()),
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
    embeddedKey: () => null,
    command: () => null,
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
 * Rewrites, without asking, every warp entry whose WARP_API_TOKEN is one of
 * `ownKeys` (this machine's saved key, old or new) into the keyless form.
 * An entry holding a different key was set up that way on purpose, a narrower
 * key say, and is left alone (Ringer/warp-mcp#16).
 */
export function removeEmbeddedKeys(
  clients: McpClient[],
  ownKeys: (string | null | undefined)[]
): { fixed: string[]; failed: string[]; kept: { name: string; key: string }[] } {
  const own = new Set(ownKeys.filter((k): k is string => !!k));
  const fixed: string[] = [];
  const failed: string[] = [];
  const kept: { name: string; key: string }[] = [];
  for (const c of clients) {
    const key = c.manual ? null : c.embeddedKey();
    if (key === null) continue;
    if (!own.has(key)) {
      kept.push({ name: c.name, key });
      continue;
    }
    (c.removeEmbeddedKey() && c.embeddedKey() === null ? fixed : failed).push(c.name);
  }
  return { fixed, failed, kept };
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
