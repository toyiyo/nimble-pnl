/**
 * Pure helpers for the connector tools when the caller cannot see sales in the
 * app (hasSalesViewCapability). A tool that gives only sales is refused. A tool
 * with other useful data leaves out the sales and adds `sales_hidden`.
 *
 * Design: docs/superpowers/specs/2026-12-31-connector-sales-access-design.md
 */

export const SALES_HIDDEN_REASON =
  'Sales are hidden for your role, so revenue, profit and the percentages of sales are not available.';

/** The sentence that the text of each such tool ends with. */
export const SALES_HIDDEN_TOOL_HINT =
  'A result with sales_hidden has its sales values left out for the caller\'s role. Those values are missing, not $0.';

export const salesHidden = (): { reason: string } => ({ reason: SALES_HIDDEN_REASON });

interface Costs {
  food_cost: number;
  labor_cost?: number;
  prime_cost?: number;
}

/** get_kpis: the costs in dollars. A cost and its percent together give the revenue, so no percent stays. */
export function redactKpiSales({ food_cost, labor_cost, prime_cost }: Costs & Record<string, unknown>): Costs {
  return {
    food_cost,
    ...(labor_cost === undefined ? {} : { labor_cost }),
    ...(prime_cost === undefined ? {} : { prime_cost }),
  };
}

/** get_recipe_analytics: the price and the margin stay, because the Recipes page shows them. */
export function redactRecipeSales<R extends { total_sales: number; total_quantity_sold: number }>(
  recipe: R,
): Omit<R, 'total_sales' | 'total_quantity_sold'> {
  const { total_sales: _sales, total_quantity_sold: _quantity, ...rest } = recipe;
  return rest;
}
