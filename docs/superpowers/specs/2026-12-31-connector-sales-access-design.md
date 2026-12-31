# Connector: sales only for a role that sees sales in the app

Date: 2026-12-31. The owner approved the rule and a separate pull request.

## Problem

`canUseTool` gives `get_sales_summary`, `get_daily_sales_totals` and `get_kpis` to each role
(`supabase/functions/_shared/tools-registry.ts`, `basicTools`). The SELECT policy of `unified_sales` permits each member
(`20261224230000_function_access_checks.sql:2788`). So an inventory or chef collaborator gets the revenue from Claude or
ChatGPT, but has no page in the app that shows it.

## Rule

A role sees sales in the connector when it holds one of these capabilities (`SALES_VIEW_CAPABILITIES`):

- `view:pos_sales`: the POS Sales page.
- `view:financial_statements`: the Profit & Loss page, which shows net sales. The accountant holds this one and not the first.

`user_has_capability` decides, so a custom role follows its own areas, and each restaurant has its own answer.
No list of roles is necessary. An error of the check refuses the access.

## Tools

| Tool | Sales value | Change |
|------|-------------|--------|
| `get_sales_summary`, `get_daily_sales_totals` | revenue, orders | refused with no sales capability |
| `get_hourly_sales` | sales by hour; the staff number comes from the sales | refused with no sales capability; the schedule or payroll gate stays |
| `get_kpis` | revenue, taxes and tips on the sales, each percent, the status of each percent, profit | left out, with `sales_hidden`. Food cost, labor cost, prime cost in dollars and the stock value stay |
| `get_recipe_analytics` | `total_sales`, `total_quantity_sold`, the order by sales | left out, with `sales_hidden`. Price and margin stay, because the Recipes page shows them to the same roles. The price has cents only: the full precision gives back the quantity |
| `get_item_sales`, `get_scheduling_context`, `simulate_schedule_change`, shift previews | sales, labor percent | no change: they already need `view:pos_sales` |
| `get_labor_costs`, `get_schedule_overview`, `find_coverage`, `get_inventory_status` | none | no change |
| `get_inventory_transactions` | none in dollars. A stock use row names the POS item and the order | the item and the order are left out, with `sales_hidden`. The quantity and the cost of the stock use stay |
| `list_journal_entries` | the sales entries of the ledger | no change: `view:transactions` opens the same page in the app. This is an exception to the rule for a custom role with only that area |
| P&L, break-even, trends, bank, reports, `get_ai_insights` | revenue | no change: owner and manager only |

The dollar cost with its percent gives the revenue. So the percent goes away with the revenue.

The check runs in `ai-execute-tool`, before the tool. `tools/list` has only the roles, so it still names the tools. The
result of a refused call names the necessary capability.

This change does not touch RLS. A member can still read `unified_sales` through the data API with a normal session. That is
older than this change, and a page of the app can depend on it.

TLA+: not applicable (no concurrent writers).

## Accepted limits
- Stock use stays, because it is stock data. A role that sees the recipes, the prices and the stock use can estimate the sales of an item. Only the owner can decide to hide the stock use too.
- With one unit sold in the period, the average price of a recipe is the price of that sale.
- A failed capability check gives the same answer as a role with no sales. The log has the error. `pay_hidden` has the same behavior.
