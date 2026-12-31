# Connector sales access: plan

1. `salesHidden.test.ts` (red), then `_shared/salesHidden.ts` and `hasSalesViewCapability`.
2. The gate in `ai-execute-tool`, `get_kpis` and `get_recipe_analytics`. Tool texts.
3. `connectorGuide.ts`, the help article, `docs/CLAUDE_INTEGRATION.md`.
4. E2E `mcp-sales-access.spec.ts`: each role against each tool, two custom roles, one person in two restaurants.
