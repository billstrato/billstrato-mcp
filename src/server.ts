import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Billstrato, BillstratoError, verifySignature } from "@billstrato/sdk";
import { z } from "zod";
import { getAtlas, searchDocs } from "./docs.js";
import { FEATURES, STACKS, integrationPlan } from "./plans.js";
import { HIDDEN, Privacy, type Rules } from "./privacy.js";

export const VERSION = "0.1.20";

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
const customer = z.string().min(1).describe("The app's own user id. An alias from an earlier answer works too.");
/** Fields of the catalog and of the project that name no person. */
const CATALOG: Rules = { notPersonal: ["name", "display_name", "metadata"] };
const PROJECT: Rules = { notPersonal: ["name", "billing_address"] };
/** For a workspace that shows personal data to its AI clients. */
const AS_IT_IS = { answer: (value: unknown) => value, text: (value: string) => value };
/** A point in time, RFC 3339 with offset, e.g. 2027-01-01T00:00:00Z. */
const when = z.string().datetime({ offset: true });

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
  const hasEmail = async (appUserId: string) => {
    try {
      const info = (await api().customers.info(appUserId)) as { customer?: { email?: string } };
      return Boolean(info.customer?.email);
    } catch (e) {
      if (e instanceof BillstratoError && e.status === 404) return false; // the checkout creates them
      throw e;
    }
  };
  const sandboxOnly = (what: string) => {
    if (mode !== "sandbox") throw new Error(`${what} runs only with a sandbox key (sk_test_…).`);
  };
  const privacy = new Privacy(env.BILLSTRATO_SECRET_KEY?.trim() ?? "");
  /** What the workspace decided for its AI clients in the console. Asked at each call, and hidden when there is no answer. */
  const personalDataShown = async (): Promise<boolean> => {
    try {
      return ((await api().project.context()) as { ai_clients_see_personal_data?: boolean }).ai_clients_see_personal_data === true;
    } catch {
      return false;
    }
  };
  /** Every answer of the API leaves through here: without the names and addresses of customers, unless the workspace shows them. */
  const run = async (fn: () => Promise<unknown>, rules?: Rules, cleaner = privacy.cleaner(undefined, rules)) => {
    const asked = personalDataShown();
    const clean = async () => ((await asked) ? AS_IT_IS : cleaner);
    try {
      const answer = await fn();
      return json((await clean()).answer(answer));
    } catch (e) {
      if (e instanceof BillstratoError) {
        const { text: cleaned } = await clean();
        const code = e.code ? `billstrato.${e.code}`.replace("billstrato.billstrato.", "billstrato.") : "";
        const doc = getAtlas().errors.find((x) => x.code === code || x.code === e.code)?.what_to_do;
        return fail(`${cleaned(`${e.status ?? ""} ${e.code ?? ""}: ${e.message}`)}${doc ? `\nWhat to do: ${doc}` : ""}`);
      }
      return fail(cleaner.text(e instanceof Error ? e.message : String(e)));
    }
  };
  /** The same for a tool that names a customer: it takes the alias from an earlier answer in place of the id. */
  const runFor = async (appUserId: string, fn: (appUserId: string) => Promise<unknown>) => {
    try {
      return await run(() => fn(privacy.open(appUserId)), undefined, privacy.cleaner(appUserId));
    } catch (e) {
      return fail((e as Error).message); // an alias nobody knows
    }
  };

  const server = new McpServer({ name: "billstrato", version: VERSION }, {
    instructions:
      "Billstrato is one billing layer for Stripe, PayPal, Mollie, Klarna, the App Store and Google Play. Start with generate_integration_plan for the project's stack, look facts up with search_docs and get_atlas instead of guessing, and work in the sandbox. Gate features on entitlements, never on product ids. Production writes need confirm: \"production\" and the human's explicit go. " +
      `Unless the workspace decided otherwise, you get no personal data of customers. ${HIDDEN} stands for a value there is and that you do not get: do not ask for it or look for another way to it. A value that starts with alias_ stands for the app_user_id of a customer; pass it on unchanged where a tool wants that id. Where you do get personal data, read only what the task needs and keep it out of code, tests and logs.`,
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
    async () => run(async () => ({ key_mode: mode, context: await api().project.context(), setup: await api().project.setupStatus() }), PROJECT),
  );

  server.registerTool(
    "list_catalog",
    { title: "List the catalog", description: "Entitlements, products with prices, and offerings of the project.", inputSchema: {} },
    async () => run(async () => ({ entitlements: await api().catalog.entitlements.list(), products: await api().catalog.products.list({ limit: 100 }), offerings: await api().catalog.offerings.list() }), CATALOG),
  );

  server.registerTool(
    "upsert_entitlement",
    { title: "Create or update an entitlement", description: "An entitlement is what a customer may use (feature on/off, or a credit balance). Declarative: the same call twice changes nothing.", inputSchema: { identifier: z.string().regex(/^[a-z0-9_.-]{1,80}$/), display_name: z.string().min(1), description: z.string().optional(), kind: z.enum(["feature", "credits"]).optional(), confirm: z.string().optional().describe('Only for production keys: "production" after the human agreed') } },
    async ({ confirm, ...p }) => run(async () => (writeGuard(confirm), api().catalog.entitlements.upsert(p)), CATALOG),
  );

  server.registerTool(
    "upsert_product",
    {
      title: "Create or update a product",
      description: "A product with prices that unlocks entitlements. Prices never change in place: a different amount becomes a new price, running subscriptions keep theirs. Mirrored to every connected provider that supports it. requires_entitlement restricts who may buy it, e.g. credit top-ups for Pro only.",
      inputSchema: {
        identifier: z.string().regex(/^[a-z0-9_.-]{1,80}$/),
        name: z.string().min(1),
        kind: z.enum(["subscription", "non_consumable", "consumable", "physical"]),
        description: z.string().optional(),
        entitlements: z.array(z.object({ identifier: z.string(), credits: z.number().int().optional(), credit_policy: z.enum(["accumulate", "reset", "reset_plan"]).optional().describe("What a refill does with the balance: accumulate adds to it (default), reset starts from zero with bought top-ups included, reset_plan takes back only what is left of the plan's own credits"), credit_interval: z.enum(["period", "month"]).optional() })).optional(),
        prices: z.array(z.object({ currency: z.string().length(3), amount_minor: z.number().int().min(0), interval: z.enum(["day", "week", "month", "year"]).optional(), interval_count: z.number().int().optional(), trial_days: z.number().int().optional(), nickname: z.string().optional() })).optional(),
        existing_owners: z.enum(["apply_now", "at_renewal", "keep"]).optional().describe("When the entitlements change and people own the product already"),
        requires_entitlement: z.string().max(80).optional().describe('Only customers who hold this feature entitlement may buy the product, e.g. "pro" for a credit top-up; others get 409 entitlement_required_to_buy at the checkout. Omit to keep the current rule, "" to remove it. Do not set it on the product that grants the entitlement: new customers could not buy it.'),
        confirm: z.string().optional().describe('Only for production keys: "production" after the human agreed'),
      },
    },
    async ({ confirm, ...p }) => run(async () => (writeGuard(confirm), api().catalog.products.upsert(p)), CATALOG),
  );

  server.registerTool(
    "upsert_offering",
    { title: "Create or update an offering", description: "An offering is what a paywall shows: packages that point at prices. is_default makes it the one apps get without asking.", inputSchema: { identifier: z.string().regex(/^[a-z0-9_.-]{1,80}$/), name: z.string().min(1), packages: z.array(z.object({ identifier: z.string(), price_uuid: z.string().uuid() })).min(1), is_default: z.boolean().optional(), confirm: z.string().optional().describe('Only for production keys: "production" after the human agreed') } },
    async ({ confirm, ...p }) => run(async () => (writeGuard(confirm), api().catalog.offerings.upsert(p)), CATALOG),
  );

  // Customers -------------------------------------------------------------------------
  server.registerTool(
    "get_customer",
    { title: "Look up a customer", description: "Entitlements, credit balances, subscriptions, orders and transactions of one customer, by the app's own user id. Name, e-mail address and attributes are hidden unless the workspace shows them to AI clients.", inputSchema: { app_user_id: customer } },
    async ({ app_user_id }) => runFor(app_user_id, (id) => api().customers.info(id)),
  );

  server.registerTool(
    "adjust_credits",
    { title: "Grant or consume sandbox credits", description: "Adds (positive amount) or consumes (negative amount) credits of a sandbox customer. Each idempotency key counts once; consumption never goes below zero (402 insufficient_credits). Added credits can lapse at expires_at. Sandbox keys only.", inputSchema: { app_user_id: customer, entitlement: z.string().min(1), amount: z.number().int().refine((n) => n !== 0, "not zero"), idempotency_key: z.string().min(1).max(255).optional(), note: z.string().optional(), expires_at: when.optional().describe("Only for a positive amount: what is not spent by then lapses") } },
    async ({ app_user_id, entitlement, amount, idempotency_key, note, expires_at }) =>
      runFor(app_user_id, async (id) => {
        sandboxOnly("adjust_credits");
        if (expires_at && amount < 0) throw new Error("expires_at is only for adding credits (a positive amount).");
        const key = idempotency_key ?? `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const c = api().customers;
        return amount > 0 ? c.addCredits(id, entitlement, amount, key, { note, expiresAt: expires_at }) : c.consumeCredits(id, entitlement, -amount, key, note ? { note } : undefined);
      }),
  );

  // Grants, comps and credit grants: free access and credits for a customer. Writes are sandbox-only like credits.
  server.registerTool(
    "list_customer_grants",
    { title: "What a customer was given", description: "Grants (with source subscription/order/manual/referral/comp, status and whether they are editable), comps, credit grants and credits that lapse, of one customer.", inputSchema: { app_user_id: customer } },
    async ({ app_user_id }) => runFor(app_user_id, (id) => api().customers.grants(id)),
  );

  server.registerTool(
    "grant_entitlement",
    { title: "Give a sandbox customer an entitlement", description: "Gives one entitlement for free: until revoked, for days, or until expires_at. A future starts_at schedules it. Sandbox keys only.", inputSchema: { app_user_id: customer, entitlement: z.string().min(1), days: z.number().int().min(1).optional().describe("Not together with expires_at"), starts_at: when.optional().describe("Default now"), expires_at: when.optional(), note: z.string().max(500).optional() } },
    async ({ app_user_id, entitlement, days, starts_at, expires_at, note }) =>
      runFor(app_user_id, async (id) => (sandboxOnly("grant_entitlement"), api().customers.grant(id, entitlement, { days, startsAt: starts_at, expiresAt: expires_at, note }))),
  );

  server.registerTool(
    "update_grant",
    { title: "Change a manual grant", description: "Changes the end or note of one manual or referral grant (ids from list_customer_grants). An expires_at in the past ends it now. Sandbox keys only.", inputSchema: { grant_uuid: z.string().uuid(), expires_at: when.optional(), until_revoked: z.boolean().optional().describe("Removes the end; not together with expires_at"), note: z.string().max(500).optional() } },
    async ({ grant_uuid, expires_at, until_revoked, note }) =>
      run(async () => (sandboxOnly("update_grant"), api().customers.updateGrant(grant_uuid, { expiresAt: expires_at, untilRevoked: until_revoked, note }))),
  );

  server.registerTool(
    "revoke_grant",
    { title: "End a manual grant", description: "Ends one manual or referral grant now. Sandbox keys only.", inputSchema: { grant_uuid: z.string().uuid(), reason: z.string().optional() } },
    async ({ grant_uuid, reason }) => run(async () => (sandboxOnly("revoke_grant"), api().customers.revokeGrant(grant_uuid, { reason }))),
  );

  server.registerTool(
    "create_comp",
    { title: "Give a sandbox customer a product", description: "Comp: gives a catalogue product for free, with all its feature entitlements and its credits booked each period like a subscription. No payment, no fee. Until revoked unless expires_at or days. Sandbox keys only.", inputSchema: { app_user_id: customer, product: z.string().optional().describe("Product identifier; product or price_uuid is required"), price_uuid: z.string().uuid().optional().describe("Picks the refill interval"), starts_at: when.optional(), expires_at: when.optional(), days: z.number().int().min(1).optional(), note: z.string().max(500).optional() } },
    async ({ app_user_id, product, price_uuid, starts_at, expires_at, days, note }) =>
      runFor(app_user_id, async (id) => {
        sandboxOnly("create_comp");
        if (!product && !price_uuid) throw new Error("Give product (identifier) or price_uuid.");
        return api().customers.createComp(id, { product, priceId: price_uuid, startsAt: starts_at, expiresAt: expires_at, days, note });
      }),
  );

  server.registerTool(
    "update_comp",
    { title: "Change a comp", description: "Changes the end or note of a comp and all its grants. An expires_at in the past ends it now. Sandbox keys only.", inputSchema: { comp_uuid: z.string().uuid(), expires_at: when.optional(), until_revoked: z.boolean().optional(), note: z.string().max(500).optional() } },
    async ({ comp_uuid, expires_at, until_revoked, note }) =>
      run(async () => (sandboxOnly("update_comp"), api().customers.updateComp(comp_uuid, { expiresAt: expires_at, untilRevoked: until_revoked, note }))),
  );

  server.registerTool(
    "revoke_comp",
    { title: "End a comp", description: "Ends all grants of a comp now and stops its refills; credits already booked stay. Sandbox keys only.", inputSchema: { comp_uuid: z.string().uuid(), reason: z.string().optional() } },
    async ({ comp_uuid, reason }) => run(async () => (sandboxOnly("revoke_comp"), api().customers.revokeComp(comp_uuid, { reason }))),
  );

  server.registerTool(
    "create_credit_grant",
    { title: "Give a sandbox customer credits regularly", description: "Books credits once or every day/week/month/year. mode add books amount each period, top_up raises the balance to amount. expires_after (period, 30d, 2w, 3m, 1y) or expires_at lets bookings lapse. Sandbox keys only.", inputSchema: { app_user_id: customer, entitlement: z.string().min(1).describe("A credit entitlement"), amount: z.number().int().min(1).max(1e12), interval: z.enum(["once", "day", "week", "month", "year"]).optional(), mode: z.enum(["add", "top_up"]).optional(), starts_at: when.optional(), ends_at: when.optional(), expires_after: z.string().regex(/^(period|\d+[dwmy])$/).optional(), expires_at: when.optional(), note: z.string().max(500).optional() } },
    async ({ app_user_id, entitlement, amount, interval, mode, starts_at, ends_at, expires_after, expires_at, note }) =>
      runFor(app_user_id, async (id) => (sandboxOnly("create_credit_grant"), api().customers.createCreditGrant(id, entitlement, amount, { interval, mode, startsAt: starts_at, endsAt: ends_at, expiresAfter: expires_after, expiresAt: expires_at, note }))),
  );

  server.registerTool(
    "update_credit_grant",
    { title: "Change a credit grant", description: "Changes a credit grant from its next booking on; bookings already made keep their amount and expiry. An ends_at in the past stops further bookings. Sandbox keys only.", inputSchema: { credit_grant_uuid: z.string().uuid(), amount: z.number().int().min(1).max(1e12).optional(), mode: z.enum(["add", "top_up"]).optional(), ends_at: when.optional(), until_revoked: z.boolean().optional(), expires_after: z.string().regex(/^(none|period|\d+[dwmy])$/).optional().describe("none removes it"), expires_at: when.optional(), note: z.string().max(500).optional() } },
    async ({ credit_grant_uuid, amount, mode, ends_at, until_revoked, expires_after, expires_at, note }) =>
      run(async () => (sandboxOnly("update_credit_grant"), api().customers.updateCreditGrant(credit_grant_uuid, { amount, mode, endsAt: ends_at, untilRevoked: until_revoked, expiresAfter: expires_after, expiresAt: expires_at, note }))),
  );

  server.registerTool(
    "revoke_credit_grant",
    { title: "Stop a credit grant", description: "Stops further bookings; credits already booked stay and lapse as booked. Sandbox keys only.", inputSchema: { credit_grant_uuid: z.string().uuid(), reason: z.string().optional() } },
    async ({ credit_grant_uuid, reason }) => run(async () => (sandboxOnly("revoke_credit_grant"), api().customers.revokeCreditGrant(credit_grant_uuid, { reason }))),
  );

  server.registerTool(
    "simulate_scenario",
    { title: "Play a sandbox scenario", description: "Plays a billing story for a sandbox customer without any provider: subscription_started, trial_started, renewal, cancel, uncancel, billing_issue, billing_retry, billing_recovered, pause, resume, expire, refund, chargeback, family_shared, family_revoked, order_paid, order_pending, order_refunded. Events go to the project's webhooks like real ones.", inputSchema: { scenario: z.string().min(1), app_user_id: customer.optional(), product_identifier: z.string().optional(), provider: z.enum(["stripe", "paypal", "mollie", "klarna", "app_store", "play_store"]).optional() } },
    async ({ scenario, app_user_id, product_identifier, provider }) =>
      runFor(app_user_id ?? "", async (id) => {
        sandboxOnly("simulate_scenario");
        return api().events.simulate(scenario, { appUserId: id || undefined, productIdentifier: product_identifier, provider });
      }),
  );

  server.registerTool(
    "create_checkout_link",
    { title: "Create a checkout link", description: "Starts a hosted checkout for a customer and a catalog price and returns the provider's payment page URL. In the sandbox the provider's test mode is used. The page shows the e-mail address Billstrato has of the customer, so there is no link for a customer with one unless the workspace shows personal data to AI clients: test with a new app_user_id.", inputSchema: { app_user_id: customer, price_uuid: z.string().uuid(), quantity: z.number().int().min(1).optional(), provider: z.enum(["auto", "stripe", "paypal", "mollie", "klarna"]).optional(), success_url: z.string().url(), cancel_url: z.string().url(), discount_code: z.string().optional(), confirm: z.string().optional().describe('Only for production keys: "production" after the human agreed') } },
    async ({ app_user_id, price_uuid, quantity, provider, success_url, cancel_url, discount_code, confirm }) =>
      runFor(app_user_id, async (id) => {
        writeGuard(confirm);
        if (!(await personalDataShown()) && (await hasEmail(id))) throw new Error("The payment page would show the e-mail address of this customer, which is not for an AI client. Test with a new app_user_id. For a real customer, create the checkout in the app, or with the hosted server (https://mcp.billstrato.com/mcp): there the human gets the link on billstrato.com.");
        return api().checkout.create({ appUserId: id, provider: provider ?? "auto", items: [{ price_uuid, quantity }], successUrl: success_url, cancelUrl: cancel_url, discountCode: discount_code });
      }),
  );

  return server;
}
