# warp-mcp

MCP server for the [Ringer WARP platform](https://warp.ringer.tel) — SIP trunking, phone numbers, porting, messaging/10DLC, billing, and CDR analytics.

Gives AI agents (Claude, Cursor, Copilot, Codex, ChatGPT) full access to the WARP Customer API: 178 tools covering trunk provisioning, number search, ordering and bulk changes, port-in lifecycle, 10DLC brand/campaign registration and number readiness, SMS sending, invoices and card payments, and call-detail analytics.

## Quick Start

```bash
npx -y warp-mcp@latest login
```

Your browser opens on the WARP portal. Sign in and approve the key, and warp-mcp:

- saves the new API key in `~/.warp-mcp/config.json`, readable only by you;
- registers the server with the MCP clients it finds, so no client config holds a copy of the key (the server reads it from that file):
  - Claude Code and Codex, when their command is installed;
  - Claude Desktop, Cursor and GitHub Copilot (VS Code), when their config file already exists. A VS Code `settings.json` with comments is left untouched;
  - ChatGPT Desktop can't be configured from outside: warp-mcp prints the steps to add it by hand.

A `warp` entry that carries its own `WARP_API_TOKEN`, a narrower key say, is left as it is.

Under `npx`, clients are registered to start the server with `npx -y warp-mcp@latest`. The `@latest` matters: for a bare `npx warp-mcp`, npx runs any global copy, however old. After `npm install -g warp-mcp`, they start the global `warp-mcp` instead; the install itself doesn't sign in, so run `warp-mcp login` next.

The key can do everything you can do in that account. It appears in the portal under **Settings → API Keys** as "Created by warp-mcp login", where you can revoke it. Approving needs the same API key access as making a key in the portal.

| Command | What it does |
|---|---|
| `warp-mcp login` | Browser sign-in, as above. Signing in again replaces this computer's key. |
| `warp-mcp login --no-browser` | Prints the sign-in link instead of opening it. Open it in a browser on the same computer. |
| `warp-mcp login --key` | Paste a key made at [Settings → API Keys](https://app.warp.ringer.tel/settings/api-keys) instead. |
| `warp-mcp logout` | Revokes the saved key and removes it, and the `warp` client entries that use it, from this computer. A key made in the portal is revoked there instead. |
| `warp-mcp setup` | The interactive wizard: keeps the saved key or signs in, then asks which clients to register. |

## With a key you already have

**Claude Code**

```bash
claude mcp add -s user warp -e WARP_API_TOKEN=rk_your_key -- npx -y warp-mcp@latest
```

**Cursor** — [click to install](cursor://anysphere.cursor-deeplink/mcp/install?name=warp&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIndhcnAtbWNwQGxhdGVzdCJdLCJlbnYiOnsiV0FSUF9BUElfVE9LRU4iOiJZT1VSX1dBUlBfQVBJX0tFWSJ9fQ==) (then replace `YOUR_WARP_API_KEY`)

**Manual (any MCP client)**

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

See [INSTALL.md](INSTALL.md) for per-client walkthroughs, troubleshooting, and uninstall steps.

## Hosted endpoint

No local install needed — connect straight to `https://mcp.warp.ringer.tel/` (Streamable HTTP).

**Desktop connectors (claude.ai, ChatGPT):** add a custom connector with that URL and
sign in with your WARP account when prompted — the hosted endpoint authenticates via
OAuth 2.1 and grants your customer-scoped permissions (excluding admin surfaces, Buzz,
API-key management and billing changes). Paying, auto-recharge changes and saved-card
changes (`bill_pay`, `bill_update_auto_recharge`, `bill_set_default_payment_method`,
`bill_remove_payment_method`) need `billing:write`, which OAuth grants never carry: use an
API key given `billing:write` for those.

**Developer / CLI clients:** authenticate with a bearer `rk_` key instead:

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

Keys are made in the [WARP portal](https://app.warp.ringer.tel/settings/api-keys) under **Settings → API Keys**, or by `warp-mcp login`.

## Tools

| Prefix | Group | Tools | What it does |
|---|---|---:|---|
| `trunk_` | SIP Trunks | 24 | Trunk CRUD, SIP credentials, endpoints, IP ACLs, registrations |
| `port_` | Porting | 35 | Port-in requests end to end: preview, draft, validate, submit, customer actions, activate; documents and LOAs; on-net transfers; TIN compliance |
| `msg_` | Messaging | 40 | Send SMS, message history, 10DLC brands/campaigns, shared records (access requests, claims, unlink), number attachment and readiness, reference data |
| `num_` | Numbers | 16 | Search, price, order and release numbers; bulk order and route; per-TN voice/SMS config; port-out PINs |
| `num_op_` | Number operations | 10 | Bulk changes to owned numbers (caller name, lookup, routing, release): preview, submit, progress, per-number results, inline edits |
| `num_order_` | Bulk number orders | 9 | Order many local or toll-free numbers in the background: capabilities, quote, place, progress, cancel, per-order configuration and retries, delivered-numbers CSV |
| `team_` | Team | 12 | Members, invitations, RBAC roles, HubSpot contacts |
| `bill_` | Billing | 17 | Balance, ledger and statement, invoices (JSON, HTML, PDF), card payments and receipts, saved cards, auto-recharge |
| `cdr_` | Analytics | 4 | Call detail records, statistics, trends, CSV export |
| `acct_` / `net_` / `key_` | Account | 10 | Capacity, utilization, scopes, WARP network IPs, API-key audit |
| `warp_status` | Diagnostics | 1 | Config + connectivity check |

The server also ships a `warp-guide` prompt (and server instructions) with deep WARP domain knowledge — workflows, concepts, and common mistakes.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `WARP_API_TOKEN` | — | API key (`rk_...`). Overrides `~/.warp-mcp/config.json`, including a key from `warp-mcp login` |
| `WARP_API_BASE_URL` | `https://api.warp.ringer.tel` | API base URL override |
| `WARP_REQUEST_TIMEOUT_MS` | `30000` | Per-request timeout |

Token resolution order: env var → `~/.warp-mcp/config.json` → unauthenticated (tools return guidance to run `warp-mcp login`).

## Development

```bash
npm ci --ignore-scripts
npm run build   # tsc → dist/
npm test        # vitest (in-memory MCP transport)
npm run dev     # tsx src/index.ts
```

Releases are published from CI: `npm version patch|minor|major`, push with `--follow-tags`, create a GitHub release — the workflow publishes to npm (OIDC trusted publishing with provenance) and to the [MCP Registry](https://registry.modelcontextprotocol.io) (`io.github.ringer/warp`). Do not run `npm publish` locally after the initial release.

## License

MIT © [Ringer](https://ringer.tel)
