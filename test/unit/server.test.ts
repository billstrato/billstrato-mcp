import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { sign } from "@billstrato/sdk";
import { describe, expect, it } from "vitest";
import { createServer, keyMode, type Env } from "../../src/server.js";
import { getAtlas, getOpenApi, loadSections, searchDocs } from "../../src/docs.js";
import { STACKS, integrationPlan } from "../../src/plans.js";

async function connect(env: Env) {
  const server = createServer(env);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content.map((c) => c.text).join("\n"), isError: Boolean(r.isError) };
  };
  return { client, call };
}

describe("key modes", () => {
  it("sandbox keys are free, live keys need the human", () => {
    expect(keyMode({})).toBe("none");
    expect(keyMode({ BILLSTRATO_SECRET_KEY: "sk_test_abc" })).toBe("sandbox");
    expect(keyMode({ BILLSTRATO_SECRET_KEY: "sk_live_abc" })).toBe("production_blocked");
    expect(keyMode({ BILLSTRATO_SECRET_KEY: "sk_live_abc", BILLSTRATO_ALLOW_PRODUCTION: "1" })).toBe("production");
    expect(keyMode({ BILLSTRATO_SECRET_KEY: "pk_test_abc" })).toBe("none");
  });
});

describe("the bundled docs", () => {
  it("are complete", () => {
    expect(loadSections().length).toBeGreaterThan(100);
    const atlas = getAtlas();
    expect(atlas.events.length).toBeGreaterThan(40);
    expect(atlas.errors.every((e) => e.what_to_do)).toBe(true);
    expect((getOpenApi() as { openapi: string }).openapi).toBe("3.1.0");
  });
  it("find the right section", () => {
    expect(searchDocs("webhook signature verify")[0]?.text.toLowerCase()).toContain("signature");
    expect(searchDocs("insufficient_credits").length).toBeGreaterThan(0);
    expect(searchDocs("x")).toEqual([]);
  });
});

describe("integration plans", () => {
  it.each(STACKS.map((s) => [s]))("%s has every step", (stack) => {
    const plan = integrationPlan(stack, ["subscriptions", "credits"]);
    for (const step of ["Keys", "Install", "Catalog", "entitlement check", "Selling", "Credits", "Webhooks", "Test", "Hand over"]) expect(plan).toContain(step);
    expect(plan).not.toMatch(/sk_live_/);
  });
});

describe("the MCP server", () => {
  it("lists its tools", async () => {
    const { client } = await connect({});
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "adjust_credits",
      "create_checkout_link",
      "create_comp",
      "create_credit_grant",
      "generate_integration_plan",
      "get_atlas",
      "get_customer",
      "get_project",
      "grant_entitlement",
      "list_catalog",
      "list_customer_grants",
      "revoke_comp",
      "revoke_credit_grant",
      "revoke_grant",
      "search_docs",
      "simulate_scenario",
      "update_comp",
      "update_credit_grant",
      "update_grant",
      "upsert_entitlement",
      "upsert_offering",
      "upsert_product",
      "verify_webhook_signature",
    ]);
  });

  it("answers docs questions without a key", async () => {
    const { call } = await connect({});
    expect((await call("search_docs", { query: "App Store offer codes" })).text).toContain("billstrato.com/docs/");
    const errors = JSON.parse((await call("get_atlas", { section: "errors", filter: "insufficient_credits" })).text);
    expect(errors[0].what_to_do).toBeTruthy();
    expect((await call("get_atlas")).text).toContain("sections");
    expect((await call("generate_integration_plan", { stack: "flutter", features: ["subscriptions"] })).text).toContain("BillstratoPurchases");
  });

  it("explains products for some customers only", async () => {
    const { call, client } = await connect({});
    const tool = (await client.listTools()).tools.find((t) => t.name === "upsert_product");
    expect(JSON.stringify(tool?.inputSchema)).toContain("requires_entitlement");
    const plan = async (features: string[]) => (await call("generate_integration_plan", { stack: "node", features })).text;
    expect(await plan(["subscriptions", "credits"])).toContain('requires_entitlement: "pro"');
    expect(await plan(["subscriptions", "credits"])).toContain("reset_plan");
    expect(JSON.stringify(tool?.inputSchema)).toContain("reset_plan");
    expect(await plan(["credits"])).not.toContain("requires_entitlement");
    const errors = JSON.parse((await call("get_atlas", { section: "errors", filter: "entitlement_required_to_buy" })).text);
    expect(errors[0].statuses).toEqual([409]);
    expect((await call("search_docs", { query: "requires_entitlement top-up Pro" })).text).toContain("requires_entitlement");
  });

  it("asks for a key before touching the API", async () => {
    const { call } = await connect({});
    const r = await call("get_customer", { app_user_id: "u1" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("BILLSTRATO_SECRET_KEY");
  });

  it("refuses live keys unless the human allowed them", async () => {
    const { call } = await connect({ BILLSTRATO_SECRET_KEY: "sk_live_x" });
    const r = await call("list_catalog");
    expect(r.isError).toBe(true);
    expect(r.text).toContain("BILLSTRATO_ALLOW_PRODUCTION=1");
  });

  it("needs confirm for production writes, and never simulates or books credits there", async () => {
    const { call } = await connect({ BILLSTRATO_SECRET_KEY: "sk_live_x", BILLSTRATO_ALLOW_PRODUCTION: "1", BILLSTRATO_API_URL: "http://127.0.0.1:9/api/v1" });
    const w = await call("upsert_entitlement", { identifier: "pro", display_name: "Pro" });
    expect(w.isError).toBe(true);
    expect(w.text).toContain('confirm: "production"');
    expect((await call("simulate_scenario", { scenario: "renewal" })).text).toContain("sandbox key");
    expect((await call("adjust_credits", { app_user_id: "u", entitlement: "coins", amount: 5 })).text).toContain("sandbox key");
    expect((await call("grant_entitlement", { app_user_id: "u", entitlement: "pro" })).text).toContain("sandbox key");
    expect((await call("create_comp", { app_user_id: "u", product: "pro" })).text).toContain("sandbox key");
    expect((await call("create_credit_grant", { app_user_id: "u", entitlement: "coins", amount: 5 })).text).toContain("sandbox key");
    expect((await call("revoke_credit_grant", { credit_grant_uuid: "00000000-0000-0000-0000-000000000001" })).text).toContain("sandbox key");
  });

  it("checks grant inputs before calling the API", async () => {
    const { call } = await connect({ BILLSTRATO_SECRET_KEY: "sk_test_x", BILLSTRATO_API_URL: "http://127.0.0.1:9/api/v1" });
    expect((await call("create_comp", { app_user_id: "u" })).text).toContain("product");
    expect((await call("grant_entitlement", { app_user_id: "u", entitlement: "pro", expires_at: "next week" })).isError).toBe(true);
    expect((await call("create_credit_grant", { app_user_id: "u", entitlement: "coins", amount: 5, expires_after: "soon" })).isError).toBe(true);
    expect((await call("adjust_credits", { app_user_id: "u", entitlement: "coins", amount: -5, expires_at: "2027-01-01T00:00:00Z" })).text).toContain("positive");
  });

  it("verifies webhook signatures", async () => {
    const { call } = await connect({});
    const body = JSON.stringify({ id: "evt_1", type: "customer.entitlements_changed" });
    const header = await sign(body, "whsec_test");
    expect((await call("verify_webhook_signature", { body, signature_header: header, secret: "whsec_test" })).text).toContain("Valid signature. Event type: customer.entitlements_changed");
    const bad = await call("verify_webhook_signature", { body: body + " ", signature_header: header, secret: "whsec_test" });
    expect(bad.isError).toBe(true);
  });
});
