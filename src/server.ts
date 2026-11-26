import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Billstrato, BillstratoError, verifySignature } from "@billstrato/sdk";
import { z } from "zod";
import { getAtlas, searchDocs } from "./docs.js";
import { FEATURES, STACKS, integrationPlan } from "./plans.js";

export const VERSION = "0.1.0";

export interface Env {
  BILLSTRATO_SECRET_KEY?: string;
  BILLSTRATO_ALLOW_PRODUCTION?: string;
  BILLSTRATO_API_URL?: string;
}

type Mode = "none" | "sandbox" | "production" | "production_blocked";

/** How the key may be used: sandbox keys freely, live keys only when the human allowed it. */
export function keyMode(env: Env): Mode {
  const key = env.BILLSTRATO_SECRET_KEY?.trim() ?? "";
  if (!key) return "none";
  if (key.startsWith("sk_test_")) return "sandbox";
  if (key.startsWith("sk_live_")) return env.BILLSTRATO_ALLOW_PRODUCTION === "1" ? "production" : "production_blocked";
  return "none";
}

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));
const fail = (s: string) => ({ content: [{ type: "text" as const, text: s }], isError: true });

const ATLAS_SECTIONS = ["webhooks", "events", "subscription_states", "transitions", "order_states", "transaction_kinds", "errors", "providers", "capabilities", "sandbox_scenarios", "edge_cases", "timing"] as const;

export function createServer(env: Env = process.env as Env): McpServer {
  const mode = keyMode(env);
  let client: Billstrato | undefined;
  const api = (): Billstrato => {
    if (mode === "none") throw new Error("No secret key: set BILLSTRATO_SECRET_KEY to a sandbox key (sk_test_…) from the console (Keys). The docs tools work without one.");
    if (mode === "production_blocked") throw new Error("BILLSTRATO_SECRET_KEY is a live key. This server refuses production unless the human sets BILLSTRATO_ALLOW_PRODUCTION=1. Use a sandbox key (sk_test_…).");
    return (client ??= new Billstrato(env.BILLSTRATO_SECRET_KEY!.trim(), { baseUrl: env.BILLSTRATO_API_URL, appInfo: `billstrato-mcp/${VERSION}` }));
  };
  /** Production writes need the human's word in the call itself, not only in the environment. */
  const writeGuard = (confirm?: string) => {
    if (mode === "production" && confirm !== "production") throw new Error('This is a production key. Ask the human first, then call again with confirm: "production".');
  };
  const sandboxOnly = (what: string) => {
    if (mode !== "sandbox") throw new Error(`${what} runs only with a sandbox key (sk_test_…).`);
  };
  const run = async (fn: () => Promise<unknown>) => {
    try {
      const out = await fn();
      return typeof out === "string" ? text(out) : json(out);
    } catch (e) {
      if (e instanceof BillstratoError) {
        const code = e.code ? `billstrato.${e.code}`.replace("billstrato.billstrato.", "billstrato.") : "";
        const doc = getAtlas().errors.find((x) => x.code === code || x.code === e.code)?.what_to_do;
        return fail(`${e.status ?? ""} ${e.code ?? ""}: ${e.message}${doc ? `\nWhat to do: ${doc}` : ""}`);
      }
      return fail(e instanceof Error ? e.message : String(e));
    }
  };

  const server = new McpServer({ name: "billstrato", version: VERSION }, {
    instructions:
      "Billstrato is one billing layer for Stripe, PayPal, Mollie, Klarna, the App Store and Google Play. Start with generate_integration_plan for the project's stack, look facts up with search_docs and get_atlas instead of guessing, and work in the sandbox. Gate features on entitlements, never on product ids. Production writes need confirm: \"production\" and the human's explicit go.",
  });

  // Knowledge --------------------------------------------------------------------
  server.registerTool(
    "search_docs",
    { title: "Search the Billstrato docs", description: "Full-text search over the Billstrato documentation (all pages, the API reference and the atlas). Returns the best matching sections with their URL.", inputSchema: { query: z.string().min(2).describe("Words to look for, e.g. 'webhook signature', 'App Store offer codes', 'insufficient_credits'"), max_results: z.number().int().min(1).max(10).optional() } },
    async ({ query, max_results }) => {
      const hits = searchDocs(query, max_results ?? 5);
      return hits.length ? text(hits.map((h) => `## ${h.heading || "(page)"}\n${h.url}\n\n${h.text}`).join("\n\n---\n\n")) : text(`Nothing found for "${query}". Try fewer or other words, or read https://billstrato.com/llms.txt.`);
    },
  );

  server.registerTool(
    "get_atlas",
    { title: "Everything that can happen", description: "The atlas: events with payloads, subscription states, state transitions with their events, every error code with what to do, provider capabilities and limits, webhook delivery rules, sandbox scenarios and handled edge cases. Generated from the server code.", inputSchema: { section: z.enum(ATLAS_SECTIONS).optional().describe("One section; leave out for an overview"), filter: z.string().optional().describe("Only entries that contain this text, e.g. 'refund', 'past_due', 'klarna'") } },
    async ({ section, filter }) => {
      const atlas = getAtlas() as Record<string, unknown>;
      if (!section) return json({ about: atlas.about, api_version: atlas.api_version, sections: Object.fromEntries(ATLAS_SECTIONS.map((s) => [s, Array.isArray(atlas[s]) ? `${(atlas[s] as unknown[]).length} entries` : "object"])), hint: "Call again with a section and optionally a filter." });
      let v = atlas[section];
      if (filter && Array.isArray(v)) v = v.filter((x) => JSON.stringify(x).toLowerCase().includes(filter.toLowerCase()));
      return json(v);
    },
  );

  server.registerTool(
    "generate_integration_plan",
    { title: "Integration plan", description: "A step-by-step plan with code for integrating Billstrato into a stack: keys, install, catalog, entitlement checks, checkout or store purchases, webhooks, tests and what the human must do.", inputSchema: { stack: z.enum(STACKS), features: z.array(z.enum(FEATURES)).optional().describe("What the product sells; default subscriptions") } },
    async ({ stack, features }) => text(integrationPlan(stack, features?.length ? features : ["subscriptions"])),
  );

  server.registerTool(
    "verify_webhook_signature",
    { title: "Verify a webhook", description: "Checks a Billstrato-Signature header against the raw body and the endpoint's signing secret, like the SDKs do. Use it to debug a webhook handler.", inputSchema: { body: z.string().describe("The raw request body, exactly as received"), signature_header: z.string().describe("The Billstrato-Signature header"), secret: z.string().describe("The endpoint's signing secret"), tolerance_seconds: z.number().int().optional().describe("Allowed clock difference, default 300; use a large value for old captured deliveries") } },
    async ({ body, signature_header, secret, tolerance_seconds }) => {
      try {
        await verifySignature(body, signature_header, secret, tolerance_seconds !== undefined ? { toleranceSeconds: tolerance_seconds } : {});
        let type = "";
        try {
          type = (JSON.parse(body) as { type?: string }).type ?? "";
        } catch {
          /* not JSON */
        }
        return text(`Valid signature.${type ? ` Event type: ${type}.` : ""}`);
      } catch (e) {
        return fail(`Invalid: ${e instanceof Error ? e.message : String(e)}. Use the raw body (before any JSON parser), the secret of this endpoint and environment, and check the server clock.`);
      }
    },
  );

  // Project and catalog -------------------------------------------------------------
  server.registerTool(
    "get_project",
    { title: "Which project", description: "Project, environment (sandbox or production) and rights of the configured key, plus setup progress.", inputSchema: {} },
    async () => run(async () => ({ key_mode: mode, context: await api().project.context(), setup: await api().project.setupStatus() })),
  );

  server.registerTool(
    "list_catalog",
    { title: "List the catalog", description: "Entitlements, products with prices, and offerings of the project.", inputSchema: {} },
    async () => run(async () => ({ entitlements: await api().catalog.entitlements.list(), products: await api().catalog.products.list({ limit: 100 }), offerings: await api().catalog.offerings.list() })),
  );

  server.registerTool(
    "upsert_entitlement",
    { title: "Create or update an entitlement", description: "An entitlement is what a customer may use (feature on/off, or a credit balance). Declarative: the same call twice changes nothing.", inputSchema: { identifier: z.string().regex(/^[a-z0-9_.-]{1,80}$/), display_name: z.string().min(1), description: z.string().optional(), kind: z.enum(["feature", "credits"]).optional(), confirm: z.string().optional().describe('Only for production keys: "production" after the human agreed') } },
    async ({ confirm, ...p }) => run(async () => (writeGuard(confirm), api().catalog.entitlements.upsert(p))),
  );

  server.registerTool(
    "upsert_product",
    {
      title: "Create or update a product",
      description: "A product with prices that unlocks entitlements. Prices never change in place: a different amount becomes a new price, running subscriptions keep theirs. Mirrored to every connected provider that supports it.",
      inputSchema: {
        identifier: z.string().regex(/^[a-z0-9_.-]{1,80}$/),
        name: z.string().min(1),
        kind: z.enum(["subscription", "non_consumable", "consumable", "physical"]),
        description: z.string().optional(),
        entitlements: z.array(z.object({ identifier: z.string(), credits: z.number().int().optional(), credit_policy: z.enum(["accumulate", "reset"]).optional(), credit_interval: z.enum(["period", "month"]).optional() })).optional(),
        prices: z.array(z.object({ currency: z.string().length(3), amount_minor: z.number().int().min(0), interval: z.enum(["day", "week", "month", "year"]).optional(), interval_count: z.number().int().optional(), trial_days: z.number().int().optional(), nickname: z.string().optional() })).optional(),
        existing_owners: z.enum(["apply_now", "at_renewal", "keep"]).optional().describe("When the entitlements change and people own the product already"),
        confirm: z.string().optional().describe('Only for production keys: "production" after the human agreed'),
      },
    },
    async ({ confirm, ...p }) => run(async () => (writeGuard(confirm), api().catalog.products.upsert(p))),
  );

  server.registerTool(
    "upsert_offering",
    { title: "Create or update an offering", description: "An offering is what a paywall shows: packages that point at prices. is_default makes it the one apps get without asking.", inputSchema: { identifier: z.string().regex(/^[a-z0-9_.-]{1,80}$/), name: z.string().min(1), packages: z.array(z.object({ identifier: z.string(), price_uuid: z.string().uuid() })).min(1), is_default: z.boolean().optional(), confirm: z.string().optional().describe('Only for production keys: "production" after the human agreed') } },
    async ({ confirm, ...p }) => run(async () => (writeGuard(confirm), api().catalog.offerings.upsert(p))),
  );

  // Customers -------------------------------------------------------------------------
  server.registerTool(
    "get_customer",
    { title: "Look up a customer", description: "Entitlements, credit balances, subscriptions, orders and transactions of one customer, by the app's own user id.", inputSchema: { app_user_id: z.string().min(1) } },
    async ({ app_user_id }) => run(() => api().customers.info(app_user_id)),
  );

  server.registerTool(
    "adjust_credits",
    { title: "Grant or consume sandbox credits", description: "Adds (positive amount) or consumes (negative amount) credits of a sandbox customer. Each idempotency key counts once; consumption never goes below zero (402 insufficient_credits). Sandbox keys only.", inputSchema: { app_user_id: z.string().min(1), entitlement: z.string().min(1), amount: z.number().int().refine((n) => n !== 0, "not zero"), idempotency_key: z.string().min(1).max(255).optional(), note: z.string().optional() } },
    async ({ app_user_id, entitlement, amount, idempotency_key, note }) =>
      run(async () => {
        sandboxOnly("adjust_credits");
        const key = idempotency_key ?? `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const c = api().customers;
        return amount > 0 ? c.addCredits(app_user_id, entitlement, amount, key, note ? { note } : undefined) : c.consumeCredits(app_user_id, entitlement, -amount, key, note ? { note } : undefined);
      }),
  );

  server.registerTool(
    "simulate_scenario",
    { title: "Play a sandbox scenario", description: "Plays a billing story for a sandbox customer without any provider: subscription_started, trial_started, renewal, cancel, uncancel, billing_issue, billing_retry, billing_recovered, pause, resume, expire, refund, chargeback, family_shared, family_revoked, order_paid, order_pending, order_refunded. Events go to the project's webhooks like real ones.", inputSchema: { scenario: z.string().min(1), app_user_id: z.string().optional(), product_identifier: z.string().optional(), provider: z.enum(["stripe", "paypal", "mollie", "klarna", "app_store", "play_store"]).optional() } },
    async ({ scenario, app_user_id, product_identifier, provider }) =>
      run(async () => {
        sandboxOnly("simulate_scenario");
        return api().events.simulate(scenario, { appUserId: app_user_id, productIdentifier: product_identifier, provider });
      }),
  );

  server.registerTool(
    "create_checkout_link",
    { title: "Create a checkout link", description: "Starts a hosted checkout for a customer and a catalog price and returns the provider's payment page URL. In the sandbox the provider's test mode is used.", inputSchema: { app_user_id: z.string().min(1), price_uuid: z.string().uuid(), quantity: z.number().int().min(1).optional(), provider: z.enum(["auto", "stripe", "paypal", "mollie", "klarna"]).optional(), success_url: z.string().url(), cancel_url: z.string().url(), discount_code: z.string().optional(), confirm: z.string().optional().describe('Only for production keys: "production" after the human agreed') } },
    async ({ app_user_id, price_uuid, quantity, provider, success_url, cancel_url, discount_code, confirm }) =>
      run(async () => {
        writeGuard(confirm);
        return api().checkout.create({ appUserId: app_user_id, provider: provider ?? "auto", items: [{ price_uuid, quantity }], successUrl: success_url, cancelUrl: cancel_url, discountCode: discount_code });
      }),
  );

  return server;
}
