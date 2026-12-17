/** Integration plans per stack: the steps of docs/agents.md with code in the stack's SDK. */

export const STACKS = ["nextjs", "node", "react", "go", "python", "flutter", "ios", "android"] as const;
export type Stack = (typeof STACKS)[number];
export const FEATURES = ["subscriptions", "one_time", "credits"] as const;
export type Feature = (typeof FEATURES)[number];

const install: Record<Stack, string> = {
  nextjs: "npm install @billstrato/sdk",
  node: "npm install @billstrato/sdk",
  react: "npm install @billstrato/sdk   # the server part runs in your backend",
  go: "go get github.com/billstrato/billstrato-go",
  python: "pip install billstrato",
  flutter: "flutter pub add billstrato_flutter",
  ios: "# No Swift SDK yet: StoreKit 2 in the app + Billstrato's client API over HTTPS, and a server SDK (Node, Go or Python) for your backend.",
  android: "# No Kotlin SDK yet: Play Billing in the app + Billstrato's client API over HTTPS, and a server SDK (Node, Go or Python) for your backend.",
};

const gate: Record<Stack, string> = {
  nextjs: `// app/lib/billstrato.ts (server only)
import { Billstrato } from "@billstrato/sdk";
export const billstrato = new Billstrato(process.env.BILLSTRATO_SECRET_KEY!);

// in a server component or route handler
if (await billstrato.customers.hasEntitlement(user.id, "pro")) { /* unlock */ }`,
  node: `import { Billstrato } from "@billstrato/sdk";
const billstrato = new Billstrato(process.env.BILLSTRATO_SECRET_KEY!);
if (await billstrato.customers.hasEntitlement(user.id, "pro")) { /* unlock */ }`,
  react: `// server: hand the browser a short-lived customer token
const { token } = await billstrato.customers.createSession(user.id);

// browser
import { BillstratoClient } from "@billstrato/sdk/client";
import { BillstratoProvider, useEntitlement } from "@billstrato/sdk/react";
const client = new BillstratoClient({ publishableKey: import.meta.env.VITE_BILLSTRATO_PK, customerToken: () => fetch("/api/billstrato-token").then((r) => r.text()) });
<BillstratoProvider client={client}><App /></BillstratoProvider>
const { active } = useEntitlement("pro"); // inside a component`,
  go: `client, err := billstrato.New(os.Getenv("BILLSTRATO_SECRET_KEY"))
info, err := client.Customers.Info(ctx, user.ID)
if info.HasEntitlement("pro") { /* unlock */ }`,
  python: `from billstrato import Billstrato
client = Billstrato()  # reads BILLSTRATO_SECRET_KEY
if client.customers.info(user.id).has_entitlement("pro"):
    ...  # unlock`,
  flutter: `final purchases = await BillstratoPurchases.configure(
  publishableKey: const String.fromEnvironment('BILLSTRATO_PK'),
  customerToken: () => myApi.billstratoToken(), // your server: POST /customers/session
);
EntitlementGate(client: purchases.client, entitlement: 'pro', fallback: const PaywallScreen(), child: const ProScreen());`,
  ios: `// Ask your server (which uses a server SDK) or the client API:
var req = URLRequest(url: URL(string: "https://api.billstrato.com/api/v1/client/customer")!)
req.setValue(publishableKey, forHTTPHeaderField: "X-Billstrato-Key")
req.setValue(customerToken, forHTTPHeaderField: "X-Billstrato-Customer")
// result.entitlements: [{ identifier: "pro", … }]`,
  android: `// OkHttp / Ktor
val req = Request.Builder().url("https://api.billstrato.com/api/v1/client/customer")
  .header("X-Billstrato-Key", publishableKey).header("X-Billstrato-Customer", customerToken).build()
// result.entitlements: [{ identifier: "pro", … }]`,
};

const sell: Record<Stack, string> = {
  nextjs: `// app/api/checkout/route.ts
const co = await billstrato.checkout.create({ appUserId: user.id, items: [{ price_uuid: priceId }], successUrl: origin + "/thanks", cancelUrl: origin + "/pricing" }, { idempotencyKey: \`checkout-\${user.id}-\${priceId}\` });
return Response.redirect(co.url, 303); // the provider's own payment page`,
  node: `const co = await billstrato.checkout.create({ appUserId: user.id, items: [{ price_uuid: priceId }], successUrl, cancelUrl });
res.redirect(303, co.url);`,
  react: `const billstrato = useBillstrato();
const offering = await billstrato.getOffering();
await billstrato.startCheckout({ priceId: offering!.packages[0]!.price_id, successUrl: location.origin + "/thanks", cancelUrl: location.href });`,
  go: `co, err := client.Checkout.Create(ctx, billstrato.CheckoutParams{AppUserID: user.ID, Provider: billstrato.ProviderAuto,
  Items: []billstrato.CheckoutItem{{PriceID: priceID}}, SuccessURL: successURL, CancelURL: cancelURL})
http.Redirect(w, r, co.URL, http.StatusSeeOther)`,
  python: `co = client.checkout.create(user.id, [{"price_uuid": price_id}], success_url=success_url, cancel_url=cancel_url)
return redirect(co.url)`,
  flutter: `final paywall = await purchases.client.getPaywall(platform: purchases.platform);
final result = await purchases.purchase(paywall.current!.packages.first); // StoreKit 2 / Play Billing, verified by Billstrato`,
  ios: `// StoreKit 2: buy with appAccountToken = the Billstrato customer id, then send the signed transaction
let result = try await product.purchase(options: [.appAccountToken(customerUUID)])
if case .success(let verification) = result {
  // POST /client/receipts/app_store { "signed_transaction": verification.jwsRepresentation }
  // with X-Billstrato-Key and X-Billstrato-Customer; finish the transaction only after Billstrato answered 200
}`,
  android: `// Play Billing: setObfuscatedAccountId(customerId) in BillingFlowParams, then
// POST /client/receipts/play_store { "purchase_token": purchase.purchaseToken, "product_id": productId, "purchase_kind": "subscription" | "one_time" }
// Billstrato acknowledges (and consumes one-time products) for you.`,
};

const hook: Record<Stack, string> = {
  nextjs: `// app/api/billstrato/route.ts
import { constructEvent } from "@billstrato/sdk/webhooks";
export async function POST(req: Request) {
  const event = await constructEvent(await req.text(), req.headers.get("billstrato-signature"), process.env.BILLSTRATO_WEBHOOK_SECRET!);
  if (await seen(event.id)) return new Response("ok");
  if (event.type === "customer.entitlements_changed") await db.users.setAccess(event.data.customer.app_user_id, event.data.active);
  return new Response("ok");
}`,
  node: `import { constructEvent } from "@billstrato/sdk/webhooks";
app.post("/billstrato/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  const event = await constructEvent(req.body, req.header("billstrato-signature"), process.env.BILLSTRATO_WEBHOOK_SECRET!);
  if (event.type === "customer.entitlements_changed") await setAccess(event.data.customer.app_user_id, event.data.active);
  res.sendStatus(200);
});`,
  react: `// Webhooks belong to your backend: see the nextjs or node plan.`,
  go: `http.Handle("/billstrato/webhook", billstrato.WebhookHandler(func(ctx context.Context, e *billstrato.Event) error {
  if e.Type == billstrato.EventEntitlementsChanged { d, err := e.Decode(); if err != nil { return err }; return store.SetAccess(ctx, d.Customer.AppUserID, d.Active) }
  return nil
}, os.Getenv("BILLSTRATO_WEBHOOK_SECRET")))`,
  python: `from billstrato import webhooks
event = webhooks.construct_event(request.get_data(), request.headers.get("Billstrato-Signature"), SECRET)
if event.type == "customer.entitlements_changed":
    set_access(event.data.customer.app_user_id, event.data.active)`,
  flutter: `// Webhooks belong to your backend (Node, Go, Python or Dart server with package:billstrato).`,
  ios: `// Webhooks belong to your backend: see the node, go or python plan.`,
  android: `// Webhooks belong to your backend: see the node, go or python plan.`,
};

const catalogScript = (features: Feature[]) => {
  const ents = [`{ identifier: "pro", display_name: "Pro" }`];
  const products: string[] = [];
  if (features.includes("subscriptions")) products.push(`{ identifier: "pro_monthly", name: "Pro", kind: "subscription", entitlements: [{ identifier: "pro" }], prices: [{ currency: "EUR", amount_minor: 999, interval: "month", trial_days: 7 }] }`);
  if (features.includes("one_time")) products.push(`{ identifier: "pro_lifetime", name: "Pro forever", kind: "non_consumable", entitlements: [{ identifier: "pro" }], prices: [{ currency: "EUR", amount_minor: 9900 }] }`);
  if (features.includes("credits")) {
    ents.push(`{ identifier: "coins", display_name: "Coins", kind: "credits" }`);
    products.push(`{ identifier: "coins_500", name: "500 coins", kind: "consumable", entitlements: [{ identifier: "coins", credits: 500 }], prices: [{ currency: "EUR", amount_minor: 499 }] }`);
  }
  return `// scripts/billstrato-catalog.ts — run on every deploy (writes are declarative), or use the MCP tools upsert_entitlement / upsert_product / upsert_offering
for (const e of [${ents.join(", ")}]) await billstrato.catalog.entitlements.upsert(e);
const created = [];
for (const p of [
  ${products.join(",\n  ")},
]) created.push(await billstrato.catalog.products.upsert(p));
await billstrato.catalog.offerings.upsert({ identifier: "default", name: "Default", is_default: true,
  packages: created.map((p) => ({ identifier: p.identifier, price_uuid: p.prices[0].id })) });`;
};

export function integrationPlan(stack: Stack, features: Feature[] = ["subscriptions"]): string {
  const store = stack === "ios" || stack === "android" || stack === "flutter";
  const steps: string[] = [];
  steps.push(`# Billstrato integration plan: ${stack} (${features.join(", ")})`);
  steps.push(`Docs: https://billstrato.com/docs/agents.md · Atlas: https://billstrato.com/atlas.json · API: https://billstrato.com/openapi.json`);
  steps.push(`## 1. Keys\nAsk the human for a sandbox secret key (console → Keys) and put it in the server's environment as BILLSTRATO_SECRET_KEY=sk_test_…. Apps and browsers get the publishable key (pk_test_…) and a customer token from your server (POST /customers/session). Never commit keys.`);
  steps.push(`## 2. Install\n\`\`\`bash\n${install[stack]}\n\`\`\``);
  steps.push(`## 3. Catalog\nModel what is sold as entitlements (what customers may use), products with prices, and one default offering.${store ? " Store products also need their App Store / Google Play product ids: create them in App Store Connect / Play Console, then import or map them in the console (Catalog → Import)." : ""}\n\`\`\`ts\n${catalogScript(features)}\n\`\`\``);
  steps.push(`## 4. Customers and the entitlement check\nUse the app's own user id as app_user_id. Gate features on entitlements, never on product ids.\n\`\`\`\n${gate[stack]}\n\`\`\``);
  steps.push(`## 5. Selling\n${store ? "In iOS apps only StoreKit is allowed for digital goods (App Review 3.1.1); no web checkout links there." : "The checkout is the provider's own hosted page (Stripe, PayPal, Mollie, Klarna)."}\n\`\`\`\n${sell[stack]}\n\`\`\``);
  if (features.includes("credits")) steps.push(`## 6. Credits\nBook consumption on the server with an idempotency key per action, so a retry never charges twice:\n\`\`\`ts\nawait billstrato.customers.consumeCredits(user.id, "coins", 10, \`render-\${jobId}\`); // 402 insufficient_credits when the balance is too low\n\`\`\`${features.includes("subscriptions") ? `\nAsk the human who may buy top-ups. If only Pro customers may, add requires_entitlement: "pro" to coins_500: the checkout then answers 409 entitlement_required_to_buy to everyone else. Show the subscription to customers without it${store ? ", and check it in the app before a store purchase, because the stores sell without asking" : ""}. Ask too whether bought top-ups survive the plan's refill: credit_policy "reset_plan" takes back only the plan's unused credits, "reset" clears the whole balance with the bought ones, "accumulate" keeps everything.` : ""}`);
  steps.push(`## ${features.includes("credits") ? 7 : 6}. Webhooks\nOne endpoint, raw body, verified signature, event id stored to skip repeats. Register the URL in the console (Webhooks) and put the signing secret in BILLSTRATO_WEBHOOK_SECRET.\n\`\`\`\n${hook[stack]}\n\`\`\`\nHandle at least customer.entitlements_changed. Other access-changing events and their payloads: get_atlas section "events".`);
  steps.push(`## Manage and cancel\nLink "Manage subscription" to POST /subscriptions/manage_link (or /client/subscriptions/manage_link): it opens the provider's portal, the store settings, or Billstrato's page with the § 312k BGB cancellation button.`);
  steps.push(`## Test\nPlay sandbox scenarios against a test customer and check the app reacts: simulate_scenario with subscription_started, renewal, billing_issue, billing_recovered, cancel, expire, refund, chargeback${store ? ", family_shared, family_revoked" : ""}. Then read get_customer for the result.`);
  steps.push(`## Hand over to the human\n- Connect the providers in the console (sandbox first, then production).\n- Accept the data processing agreement (console asks once per workspace).\n- Before going live: production keys in the server's secrets, the production webhook URL, a payment method for the Billstrato fee.\n- Nothing in production is changed without their go.`);
  return steps.join("\n\n") + "\n";
}
