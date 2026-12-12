import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { CONFIG_FILE } from "./config.js";

/** ~/.warp-mcp/config.json as setup and login write it. Unknown keys are kept. */
export interface SavedConfig {
  apiToken?: string;
  /** Id of a key `warp-mcp login` made; absent for a pasted key. */
  apiKeyId?: string;
  [other: string]: unknown;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** The saved config, or {} when the file is missing or unreadable. */
export function readSavedConfig(file: string = CONFIG_FILE): SavedConfig {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf-8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as SavedConfig)
      : {};
  } catch {
    return {};
  }
}

export function savedToken(config: SavedConfig): string | null {
  return typeof config.apiToken === "string" && config.apiToken
    ? config.apiToken
    : null;
}

/**
 * Writes the config readable by this user only, since it holds a live key.
 * The new file is created 0600 beside the old one and renamed over it, so the
 * key is never in a wider-readable file and a failed write leaves the old
 * config whole.
 */
export function writeSavedConfig(
  config: SavedConfig,
  file: string = CONFIG_FILE
): void {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // not fatal (e.g. a filesystem without POSIX modes)
  }
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}
