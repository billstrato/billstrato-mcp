import { createServer as createHttp } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { HIDDEN, Privacy, hidePatterns, isOpaque, isPersonal } from "../../src/privacy.js";
import { createServer } from "../../src/server.js";

describe("what counts as personal", () => {
  it("fields", () => {
    for (const field of ["name", "display_name", "displayName", "firstName", "customer_name", "email", "customerEmail", "phoneNumber", "billing_address", "addresses", "IBAN", "account_holder", "tax_id", "vatNumber", "note", "notes", "attributes", "metadata", "shipping", "receipt_url", "ip", "city"])
      expect(isPersonal(field), field).toBe(true);
    for (const field of ["", "id", "uuid", "product_name", "event_name", "status", "currency", "amount_minor", "country", "description", "created_at", "identifier", "tip", "capacity", "shipping_minor"])
      expect(isPersonal(field), field).toBe(false);
  });
  it("texts", () => {
    for (const [text, clean] of [
      ["Mail to erika.beispiel+shop@mail.example.de failed", `Mail to ${HIDDEN} failed`],
      ["ERIKA@EXAMPLE.DE,jürgen@müller.de", `${HIDDEN},${HIDDEN}`],
      ["https://x.example/u?m=erika%40example.de&a=1", `https://x.example/u?m=${HIDDEN}&a=1`],
      ["IBAN DE89370400440532013000 is closed", `IBAN ${HIDDEN} is closed`],
      ["DE89 3704 0044 0532 0130 00, then", `${HIDDEN}, then`],
      ["from gb29 nwbk 6016 1331 9268 19", `from ${HIDDEN}`],
      ["XX12 DE89370400440532013000", `XX12 ${HIDDEN}`],
      ["Call +49 (170) 123-4567 now", `Call ${HIDDEN} now`],
    ])
      expect(hidePatterns(text!)).toBe(clean);
    for (const text of ["", "sim_sub_4456ca85-9d14-4c20-bd75-9e6b90e04d50", "2027-01-28T21:35:41.462646+01:00", "DE89370400440532013001", "@billstrato/sdk@1.2.3", "cs_test_a1B2c3D4e5F6", "DE12"]) expect(hidePatterns(text)).toBe(text);
  });
  it("ids", () => {
    for (const id of ["42", "user_42", "user42", "cus-1009", "4456ca85-9d14-4c20-bd75-9e6b90e04d50", "$anon:4456ca85-9d14-4c20-bd75-9e6b90e04d50", "507f1f77bcf86cd799439011", "auth0|5f7c8ec7c33c6c004bbafe82", "1183458721930674177"]) expect(isOpaque(id), id).toBe(true);
    for (const id of ["erika", "erika@example.de", "erika.beispiel", "erika_85", "user_erika", "4917012345678", "01701234567", "+4917012345678", "kX9aB2cD4eF6gH8iJ0kL2mN4oP6q", "Ädam", "beispiel1985", "facadefacadefacade"]) expect(isOpaque(id), id).toBe(false);
  });
});

describe("aliases", () => {
  it("lead back to the id, and only with the same key", () => {
    const [mine, other] = [new Privacy("sk_test_a"), new Privacy("sk_test_b")];
    const alias = mine.alias("erika@example.de");
    expect(mine.alias("erika@example.de")).toBe(alias);
    expect(mine.open(alias)).toBe("erika@example.de");
    expect(mine.open("user_42")).toBe("user_42");
    for (const wrong of [other.alias("erika@example.de"), "alias_", "alias_AAAA", `${alias.slice(0, 20)}${alias[20] === "A" ? "B" : "A"}${alias.slice(21)}`]) expect(() => mine.open(wrong)).toThrow("not known");
  });
  it("hide the whole address, not the part before the @", () => {
    const clean = new Privacy("k").cleaner();
    clean.answer({ app_user_id: "erika" });
    expect(clean.text("erika@mueller.de")).toBe(HIDDEN);
  });
});

/** A customer with a mark in every place a person can stand. */
const CUSTOMER = {
  customer: { id: "4456ca85-9d14-4c20-bd75-9e6b90e04d50", app_user_id: "erika-mark", email: "mark@example.de", display_name: "Erika Mark", tax_id: "", attributes: { mark: ["mark"] } },
  subscriptions: [{ product: "pro", product_name: "Pro", status: "active", management_url: "https://pay.example/mark", cancel_reason: "refunded" }],
  orders: [{ total_minor: 4900, items: [{ description: "Gift for Erika Mark" }], shipping: { name: "Mark" } }],
  transactions: [{ reason: "mark called us", receipt_url: "https://pay.example/mark" }],
  credit_ledger: [{ note: "for mark", entitlement: "coins" }],
  events: [{ text: "erika-mark paid with DE89370400440532013000", "mark@example.de": null }],
};

describe("the server", () => {
  const closing: (() => void)[] = [];
  afterEach(() => closing.splice(0).forEach((close) => close()));

  /** The MCP server in front of an API that answers every request like this. `context` is what it says about the workspace. */
  async function connect(answer: (path: string, body: string) => { status?: number; body: unknown }, context: { status?: number; body: unknown } = { body: {} }) {
    const asked: string[] = [];
    const http = createHttp(async (request, response) => {
      let body = "";
      for await (const part of request) body += part;
      const aboutWorkspace = request.url!.endsWith("/project/context");
      if (!aboutWorkspace) asked.push(`${request.method} ${request.url} ${body}`);
      const { status = 200, body: out } = aboutWorkspace ? context : answer(request.url!, body);
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(out));
    });
    await new Promise<void>((ready) => http.listen(0, "127.0.0.1", ready));
    closing.push(() => http.close());
    const server = createServer({ BILLSTRATO_SECRET_KEY: "sk_test_x", BILLSTRATO_API_URL: `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/v1` });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { text: result.content.map((c) => c.text).join("\n"), isError: Boolean(result.isError) };
    };
    return { call, asked, client };
  }
  const alias = new Privacy("sk_test_x").alias("erika-mark");
  const GRANT = "4456ca85-9d14-4c20-bd75-9e6b90e04d51";

  it("names nobody in any answer", async () => {
    const project = { name: "Shop", legal_name: "Mark", legal_address: "Mark street 5", support_email: "mark@example.de", description: "Ask mark@example.de" };
    const { call, client } = await connect((path) => ({ body: /catalog|project|console_setup/.test(path) ? project : CUSTOMER }), { body: { project, ai_clients_see_personal_data: false } });
    const who = { app_user_id: alias };
    const calls: Record<string, Record<string, unknown>> = {
      get_project: {}, list_catalog: {}, get_customer: who, list_customer_grants: who,
      upsert_entitlement: { identifier: "pro", display_name: "Pro" }, upsert_product: { identifier: "pro", name: "Pro", kind: "subscription" },
      upsert_offering: { identifier: "main", name: "Main", packages: [{ identifier: "m", price_uuid: GRANT }] },
      adjust_credits: { ...who, entitlement: "coins", amount: 5 }, grant_entitlement: { ...who, entitlement: "pro" }, update_grant: { grant_uuid: GRANT, note: "x" }, revoke_grant: { grant_uuid: GRANT },
      create_comp: { ...who, product: "pro" }, update_comp: { comp_uuid: GRANT, note: "x" }, revoke_comp: { comp_uuid: GRANT },
      create_credit_grant: { ...who, entitlement: "coins", amount: 5 }, update_credit_grant: { credit_grant_uuid: GRANT, amount: 6 }, revoke_credit_grant: { credit_grant_uuid: GRANT },
      simulate_scenario: { ...who, scenario: "renewal" }, create_checkout_link: { ...who, price_uuid: GRANT, success_url: "https://a.example", cancel_url: "https://b.example" },
    };
    const documentation = ["search_docs", "get_atlas", "generate_integration_plan", "verify_webhook_signature"];
    expect((await client.listTools()).tools.map((t) => t.name).filter((name) => !documentation.includes(name)).sort()).toEqual(Object.keys(calls).sort());
    for (const [name, args] of Object.entries(calls)) {
      const { text } = await call(name, args);
      expect(text.replaceAll(alias, ""), name).not.toMatch(/mark/i);
      const shows = name === "create_checkout_link" ? "mcp.billstrato.com" : /catalog|project|upsert/.test(name) ? "Shop" : HIDDEN;
      expect(text, name).toContain(shows);
    }
    const { text } = await call("get_customer", who);
    expect(JSON.parse(text)).toMatchObject({
      customer: { id: CUSTOMER.customer.id, app_user_id: alias, email: HIDDEN, display_name: HIDDEN, tax_id: "", attributes: HIDDEN },
      subscriptions: [{ product: "pro", product_name: "Pro", status: "active", cancel_reason: "refunded" }],
      orders: [{ total_minor: 4900, items: [{ description: `Gift for ${HIDDEN}` }], shipping: HIDDEN }],
    });
  });

  it("sends the real id to the API, and hides it in the error", async () => {
    const { call, asked } = await connect(() => ({ status: 404, body: { error: "erika-mark (mark@example.de) does not exist", error_code: "billstrato.customer_not_found" } }));
    const { text, isError } = await call("get_customer", { app_user_id: alias });
    expect(asked[0]).toContain("erika-mark");
    expect(isError).toBe(true);
    expect(text.replaceAll(alias, "")).not.toMatch(/mark/);
    expect((await call("get_customer", { app_user_id: "alias_AAAA" })).text).toContain("alias is not known");
    expect(asked).toHaveLength(1);
  });

  it("shows what the workspace shows to its AI clients, and hides it when there is no answer", async () => {
    const link = { app_user_id: alias, price_uuid: GRANT, success_url: "https://a.example", cancel_url: "https://b.example" };
    const api = (path: string) => ({ body: path.includes("/customers/") ? CUSTOMER : { id: GRANT, url: "https://pay.example/c/1" } });
    const shown = await connect(api, { body: { ai_clients_see_personal_data: true } });
    expect(JSON.parse((await shown.call("get_customer", { app_user_id: alias })).text).customer).toMatchObject({ app_user_id: CUSTOMER.customer.app_user_id, email: CUSTOMER.customer.email });
    expect((await shown.call("create_checkout_link", link)).text).toContain("https://pay.example/c/1");
    for (const context of [{ body: { ai_clients_see_personal_data: "true" } }, { body: {} }, { status: 403, body: { error: "no" } }]) {
      const hidden = await connect(api, context);
      expect((await hidden.call("get_customer", { app_user_id: alias })).text).not.toContain(CUSTOMER.customer.email);
      expect((await hidden.call("create_checkout_link", link)).isError).toBe(true);
    }
  });

  it("gives no payment page that would show an address", async () => {
    const link = { price_uuid: GRANT, success_url: "https://a.example", cancel_url: "https://b.example" };
    const page = { body: { id: GRANT, url: "https://pay.example/c/1" } };
    const known = await connect((path) => (path.includes("/customers/") ? { body: CUSTOMER } : page));
    const refused = await known.call("create_checkout_link", { ...link, app_user_id: "erika-mark" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("mcp.billstrato.com");
    expect(known.asked).toHaveLength(1);
    const fresh = await connect((path) => (path.includes("/customers/") ? { status: 404, body: { error: "no", error_code: "billstrato.customer_not_found" } } : page));
    expect((await fresh.call("create_checkout_link", { ...link, app_user_id: "user_42" })).text).toContain("https://pay.example/c/1");
  });
});
