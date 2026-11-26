# Changelog

## 0.1.0

- First release: stdio MCP server with search_docs, get_atlas, generate_integration_plan, verify_webhook_signature, get_project, list_catalog, upsert_entitlement, upsert_product, upsert_offering, get_customer, adjust_credits, simulate_scenario and create_checkout_link.
- Sandbox keys by default; live keys only with BILLSTRATO_ALLOW_PRODUCTION=1, and production writes only with confirm: "production".
- Docs, atlas and OpenAPI spec bundled in data/ (API version 2026-11-01).
