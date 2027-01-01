# Changelog

## 0.1.22 (2027-01-01)

- Maintenance release.

## 0.1.21 (2027-01-01)

- Maintenance release.

## 0.1.20 (2027-01-01)

- Maintenance release.

## 0.1.19 (2026-12-29)

- Maintenance release.

## 0.1.18 (2026-12-29)

- Maintenance release.

## 0.1.17 (2026-12-29)

- Maintenance release.

## 0.1.16 (2026-12-29)

- Maintenance release.

## 0.1.15 (2026-12-29)

- Maintenance release.

## 0.1.14 (2026-12-29)

- Maintenance release.

## 0.1.13 (2026-12-29)

- Maintenance release.

## 0.1.12 (2026-12-29)

- Maintenance release.

## 0.1.11 (2026-12-29)

- Maintenance release.

## 0.1.10 (2026-12-29)

- Maintenance release.

## 0.1.9 (2026-12-29)

- Maintenance release.

## 0.1.8 (2026-12-29)

- Maintenance release.

## 0.1.7 (2026-12-29)

- Maintenance release.

## 0.1.6 (2026-12-28)

- Maintenance release.

## 0.1.5 (2026-12-28)

- **Customers have no name here any more.** Names, e-mail and postal addresses, phone numbers, bank details, tax ids, attributes, metadata and notes come back as `[hidden]`, also inside texts and errors. An `app_user_id` that could be a name or an address becomes an alias (`alias_…`), which every tool takes back in its place.
- A workspace admin can show personal data to AI clients in the console (AI clients). This server asks for that setting at every call and hides when it gets no answer.
- `create_checkout_link` refuses a customer with an e-mail address while personal data is hidden, because the payment page shows it.

## 0.1.4 (2026-12-28)

- Maintenance release.

## 0.1.3 (2026-12-25)

- Maintenance release.

## 0.1.2 (2026-12-17)

- `upsert_product`: `credit_policy` `reset_plan` keeps bought top-ups when the plan refills its credits.
- `upsert_product` takes `requires_entitlement`: only customers who hold that entitlement may buy the product, e.g. credit top-ups for Pro. `generate_integration_plan` explains it when subscriptions and credits are sold together.

## 0.1.1 (2026-12-10)

- Maintenance release.

## 0.1.0

- First release: stdio MCP server with search_docs, get_atlas, generate_integration_plan, verify_webhook_signature, get_project, list_catalog, upsert_entitlement, upsert_product, upsert_offering, get_customer, adjust_credits, simulate_scenario and create_checkout_link.
- Sandbox keys by default; live keys only with BILLSTRATO_ALLOW_PRODUCTION=1, and production writes only with confirm: "production".
- Docs, atlas and OpenAPI spec bundled in data/ (API version 2026-11-01).
- New tools: list_customer_grants, grant_entitlement, update_grant, revoke_grant, create_comp, update_comp, revoke_comp, create_credit_grant, update_credit_grant, revoke_credit_grant (writes sandbox-only, like adjust_credits).
- adjust_credits takes `expires_at`: added credits lapse then.
