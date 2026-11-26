#!/usr/bin/env node
/**
 * billstrato-mcp: the Billstrato MCP server over stdio.
 *
 *   BILLSTRATO_SECRET_KEY=sk_test_… npx -y @billstrato/mcp
 *
 * Env: BILLSTRATO_SECRET_KEY (sandbox key; the docs tools work without one),
 * BILLSTRATO_ALLOW_PRODUCTION=1 to accept a live key, BILLSTRATO_API_URL for
 * a self-hosted API.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, keyMode } from "./server.js";

const server = createServer();
await server.connect(new StdioServerTransport());
// stdout belongs to the protocol; tell the human on stderr what the key allows.
const mode = keyMode(process.env);
console.error(
  mode === "none" ? "billstrato-mcp: no BILLSTRATO_SECRET_KEY, docs tools only" : mode === "production_blocked" ? "billstrato-mcp: live key refused (set BILLSTRATO_ALLOW_PRODUCTION=1 to allow it)" : `billstrato-mcp: ${mode} key`,
);
