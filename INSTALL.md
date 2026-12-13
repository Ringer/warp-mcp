# Installing warp-mcp

MCP server for the Ringer WARP platform. Works with any MCP-capable client over stdio.

## Requirements

- Node.js >= 20 (`node --version`)
- A WARP portal sign-in whose role can create API keys, for `warp-mcp login`; or a WARP API key (`rk_...`) made in the portal at [Settings → API Keys](https://app.warp.ringer.tel/settings/api-keys). Test keys start with `rk_test_`.

## Quick start (recommended)

```bash
npx -y warp-mcp@latest login
```

This opens your browser on the WARP portal. After you sign in and approve, warp-mcp:

1. receives a new API key for your account, named "warp-mcp on <this computer>";
2. saves it to `~/.warp-mcp/config.json`, readable only by you;
3. registers the server with the MCP clients it finds: Claude Code and Codex when their command is installed; Claude Desktop, Cursor and GitHub Copilot (VS Code) when their config file already exists (a VS Code `settings.json` with comments is left untouched). For ChatGPT Desktop it prints the steps to add the server by hand. No client config holds a copy of the key: a `warp` entry that held this computer's key is rewritten without it, and one that holds a different key is left alone.

Use `--no-browser` to print the link instead of opening it (open it in a browser on the same computer, since the sign-in returns to a local port), or `--key` to paste a key.

For faster starts, install globally and then sign in; clients are then registered with the global `warp-mcp` command instead of `npx -y warp-mcp@latest`:

```bash
npm install -g warp-mcp
warp-mcp login
```

The install itself doesn't sign in or register anything. `warp-mcp setup` is the interactive version: it keeps the saved key or signs you in the same way, then asks which clients to register.

The per-client commands below take a key you already have. After `warp-mcp login`, leave out `WARP_API_TOKEN` and the server reads the saved key.

## Per-client setup

### Claude Code

```bash
claude mcp add -s user warp -e WARP_API_TOKEN=rk_your_key -- npx -y warp-mcp@latest
```

Or install as a Claude Code plugin (ships `.claude-plugin/plugin.json`; prompts for your key securely on install).

### Claude Desktop

Edit the config file:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- Linux: `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "warp": {
      "command": "npx",
      "args": ["-y", "warp-mcp@latest"],
      "env": { "WARP_API_TOKEN": "rk_your_key" }
    }
  }
}
```

### Cursor

One-click: [install warp MCP](cursor://anysphere.cursor-deeplink/mcp/install?name=warp&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIndhcnAtbWNwIl0sImVudiI6eyJXQVJQX0FQSV9UT0tFTiI6IllPVVJfV0FSUF9BUElfS0VZIn19), then replace `YOUR_WARP_API_KEY` in Cursor's MCP settings.

Or edit `~/.cursor/mcp.json` with the same JSON block as Claude Desktop.

### Codex (CLI and Desktop)

```bash
codex mcp add warp --env WARP_API_TOKEN=rk_your_key -- npx -y warp-mcp@latest
```

Codex Desktop shares `~/.codex/config.toml` with the CLI, so this covers both. The setup wizard also detects the Desktop app bundle directly if the CLI isn't on your PATH.

### GitHub Copilot (VS Code)

Add to VS Code `settings.json`:

```json
{
  "github.copilot.chat.mcp.servers": {
    "warp": {
      "command": "npx",
      "args": ["-y", "warp-mcp@latest"],
      "env": { "WARP_API_TOKEN": "rk_your_key" }
    }
  }
}
```

### ChatGPT Desktop

Settings → Developer Mode → Add MCP server:

- Command: `npx`
- Args: `-y warp-mcp`
- Env: `WARP_API_TOKEN=rk_your_key`

## Hosted endpoint (no local install)

Instead of running the package locally, connect directly to
`https://mcp.warp.ringer.tel/` (Streamable HTTP):

- **Desktop connectors (claude.ai, ChatGPT):** add a custom connector with that URL
  and sign in with your WARP account when prompted (OAuth 2.1) — grants your
  customer-scoped permissions (excluding admin surfaces, Buzz, API-key
  management, and payments: `bill_pay`, `bill_update_auto_recharge`,
  `bill_set_default_payment_method` and `bill_remove_payment_method` need
  `billing:write`, which an OAuth grant never carries; use an API key given
  `billing:write` for those).
- **Developer / CLI clients:** use a bearer `rk_` key:

```bash
claude mcp add --transport http warp https://mcp.warp.ringer.tel/ \
  --header "Authorization: Bearer $WARP_API_KEY"
```

```json
{
  "mcpServers": {
    "warp": {
      "type": "http",
      "url": "https://mcp.warp.ringer.tel/",
      "headers": { "Authorization": "Bearer rk_your_key_here" }
    }
  }
}
```

## API key notes

- Resolution order: `WARP_API_TOKEN` env var → `~/.warp-mcp/config.json` → unauthenticated (tools return setup guidance).
- Keys are made by `warp-mcp login` or in the [portal](https://app.warp.ringer.tel/settings/api-keys) (Settings → API Keys). Revoke a compromised key there immediately.
- A key from `warp-mcp login` can do everything you can do in that account. It is labelled "Created by warp-mcp login" in the portal. Signing in again on the same computer replaces it; `warp-mcp logout` revokes it.
- To change the stored key, run `warp-mcp login` again (or `warp-mcp login --key`).
- `WARP_API_TOKEN` wins over the saved key. Unset it if you sign in with `warp-mcp login`.

## Verifying the install

Ask your agent to run the `warp_status` tool — it reports the server version, whether a key is configured, and whether the API accepts it. From a terminal:

```bash
npx -y @modelcontextprotocol/inspector --cli npx -y warp-mcp@latest --method tools/list
```

## Troubleshooting

- **"Authentication failed" on every tool** — key is missing, revoked, or lacks scopes. Run `warp_status`, then `warp-mcp login`.
- **Tools don't appear in the client** — restart the client after registering; verify with the Inspector command above.
- **`npx` is slow to start** — install globally (`npm i -g warp-mcp`), then set the client's `warp` entry to command `warp-mcp` with no args (or remove the entry and run `warp-mcp login`, which registers the global command).
- **A client fails to start warp with "spawn warp-mcp ENOENT"** — its entry names a bare `warp-mcp` that isn't installed (what `npx -y warp-mcp login` wrote in 1.5.0). Run `npx -y warp-mcp@latest login` again and it switches that entry to `npx -y warp-mcp@latest`.
- **`npx warp-mcp login` prints nothing and hangs, or clients run an old server** — an older global copy is installed (`npm ls -g warp-mcp`), and npx runs a global copy of a bare package name whatever its version; versions before 1.5.0 have no `login`. Use `npx -y warp-mcp@latest login`: from 1.5.2 it warns about the old copy and re-registers any client whose `npx -y warp-mcp` entry the old copy would answer. Update the copy with `npm install -g warp-mcp@latest`, or remove it with `npm uninstall -g warp-mcp` (#18).
- **No browser on this machine** — set `WARP_API_TOKEN` via env and add the manual JSON config, or use `warp-mcp login --key`.
- **`warp-mcp login` waits and times out** — the browser must be on the same computer, because the sign-in returns to `127.0.0.1`. Over SSH, use `warp-mcp login --key`.
- **"Your role can't create API keys"** — ask an Owner or Admin for API key access, or for a key to use with `warp-mcp login --key`.

## Uninstalling

```bash
warp-mcp logout                  # revokes the key and removes the client entries
npm uninstall -g warp-mcp
rm -rf ~/.warp-mcp
```
