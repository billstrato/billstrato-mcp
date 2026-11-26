/**
 * Drives the MCP tools against a real Billstrato API (sandbox):
 *
 *   python ../scripts/setup_test_project.py > ../.test-env.json
 *   BILLSTRATO_TEST_ENV=../.test-env.json npm run test:integration
 *
 * Skipped without BILLSTRATO_TEST_ENV.
 */
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../../src/server.js";

const env: { api?: string; secret_key?: string } = process.env.BILLSTRATO_TEST_ENV ? JSON.parse(readFileSync(process.env.BILLSTRATO_TEST_ENV, "utf8")) : {};
const ready = Boolean(env.api && env.secret_key);
const run = Math.random().toString(36).slice(2, 8);

async function tools() {
  const server = createServer({ BILLSTRATO_SECRET_KEY: env.secret_key, BILLSTRATO_API_URL: env.api });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "integration", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const text = r.content.map((c) => c.text).join("\n");
    if (r.isError) return { error: text } as Record<string, unknown>;
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { text } as Record<string, unknown>;
    }
  };
}

const eventually = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 30; i++) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};

describe.skipIf(!ready)("an agent sets up and tests billing through MCP", () => {
  it("builds the catalog, plays a purchase and books credits", async () => {
    const call = await tools();
    const project = await call("get_project");
    expect(project.key_mode).toBe("sandbox");

    expect((await call("upsert_entitlement", { identifier: `pro_${run}`, display_name: "Pro" })).error).toBeUndefined();
    expect((await call("upsert_entitlement", { identifier: `coins_${run}`, display_name: "Coins", kind: "credits" })).error).toBeUndefined();
    const product = (await call("upsert_product", {
      identifier: `pro_monthly_${run}`,
      name: "Pro",
      kind: "subscription",
      entitlements: [{ identifier: `pro_${run}` }, { identifier: `coins_${run}`, credits: 100 }],
      prices: [{ currency: "EUR", amount_minor: 999, interval: "month" }],
    })) as { prices?: { id: string }[]; error?: string };
    expect(product.error).toBeUndefined();
    const price = product.prices![0]!.id;
    expect((await call("upsert_offering", { identifier: `default_${run}`, name: "Default", packages: [{ identifier: "monthly", price_uuid: price }] })).error).toBeUndefined();
    const catalog = (await call("list_catalog")) as { products: unknown };
    expect(JSON.stringify(catalog)).toContain(`pro_monthly_${run}`);

    const user = `mcp_${run}`;
    const sim = await call("simulate_scenario", { scenario: "subscription_started", app_user_id: user, product_identifier: `pro_monthly_${run}` });
    expect(sim.error).toBeUndefined();
    expect(await eventually(async () => JSON.stringify(await call("get_customer", { app_user_id: user })).includes(`pro_${run}`))).toBe(true);

    const spent = await call("adjust_credits", { app_user_id: user, entitlement: `coins_${run}`, amount: -30, idempotency_key: `use-${run}` });
    expect(spent.error).toBeUndefined();
    const twice = await call("adjust_credits", { app_user_id: user, entitlement: `coins_${run}`, amount: -30, idempotency_key: `use-${run}` });
    expect(twice.error).toBeUndefined(); // the same key counts once
    const info = JSON.stringify(await call("get_customer", { app_user_id: user }));
    expect(info).toMatch(/"balance":\s*70|"coins_[a-z0-9]+":\s*70/);

    const tooMuch = await call("adjust_credits", { app_user_id: user, entitlement: `coins_${run}`, amount: -1000 });
    expect(String(tooMuch.error)).toContain("insufficient_credits");
    expect(String(tooMuch.error)).toContain("What to do:");
  }, 60_000);

  it("explains errors with the atlas", async () => {
    const call = await tools();
    const r = await call("create_checkout_link", { app_user_id: `nobody_${run}`, price_uuid: "00000000-0000-4000-8000-000000000000", success_url: "https://example.com/ok", cancel_url: "https://example.com/no" });
    expect(String(r.error)).toMatch(/not_found|no_provider/);
    expect(String(r.error)).toContain("What to do:");
  }, 30_000);
});
