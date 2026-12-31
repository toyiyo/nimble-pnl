# Use Claude or ChatGPT: plan

Design: `docs/superpowers/specs/2026-12-31-use-claude-or-chatgpt-design.md`

1. pgTAP `get_daily_sales_totals_order_count.sql` (red), then the migration `20261231030000_daily_sales_order_count.sql`. Add the types.
2. `dailySales.test.ts` and `aiToolFormatterWiring.test.ts` (red), then `_shared/dailySales.ts`, `ai-execute-tool` and the tool descriptions.
3. `chefAssistantRetired.test.ts` (red), then delete the assistant, its tests, its docs and its plan and permission entries.
4. `ConnectAiPage.test.tsx`, the menu tests and `connectorGuide.test.ts` (red), then the page, the route, the menu and the help article.
5. E2E: `connect-ai-page.spec.ts` and `mcp-order-count.spec.ts`.
6. Review, verify, QA, pull request, CI.
