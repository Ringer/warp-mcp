#!/usr/bin/env node
// npm runs install scripts with piped stdio, so an interactive wizard here
// never starts (Ringer/warp-mcp#16), and npm hides this line unless the
// install passes --foreground-scripts. The README gives the same next step.
if (process.env.npm_config_global === "true") {
  console.log("\n  warp-mcp installed. Next: run `warp-mcp login` to sign in and connect your MCP clients.\n");
}
