/**
 * Pure helpers for the connector tools when the caller cannot see sales in the
 * app (hasSalesViewCapability). A tool that gives only sales is refused. A tool
 * with other useful data leaves out the sales and adds `sales_hidden`.
 *
 * Design: docs/superpowers/specs/2026-12-31-connector-sales-access-design.md
 */

export const SALES_HIDDEN_REASON =
  'Sales are hidden for your role, so revenue, profit and the percentages of sales are not available.';

/** get_recipe_analytics keeps the margins, so its reason names only what is left out. */
export const RECIPE_SALES_HIDDEN_REASON =
  'Sales are hidden for your role, so the total sales and the quantity sold of each recipe are not available. The tool cannot order by sales: it uses the margin in place of the sales.';

export const STOCK_USE_SALES_HIDDEN_REASON =
  'Sales are hidden for your role, so the stock use of a POS sale does not name the sale or the order.';

/** The sentence that the text of each such tool ends with. */
export const SALES_HIDDEN_TOOL_HINT =
  'A result with sales_hidden has its sales values left out for the caller\'s role. Those values are missing, not $0.';

export const salesHidden = (reason = SALES_HIDDEN_REASON): { reason: string } => ({ reason });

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

/**
 * The average price in cents. The full precision of total / quantity gives back
 * the quantity, and so the total.
 */
export const roundPrice = (price: number): number => Math.round(price * 100) / 100;

/** get_recipe_analytics: the price and the margin stay, because the Recipes page shows them. */
export function redactRecipeSales<R extends { selling_price: number; total_sales: number; total_quantity_sold: number }>(
  recipe: R,
): Omit<R, 'total_sales' | 'total_quantity_sold'> {
  const { total_sales: _sales, total_quantity_sold: _quantity, ...rest } = recipe;
  return { ...rest, selling_price: roundPrice(recipe.selling_price) };
}

/**
 * get_inventory_transactions: the stock use of a sale names the item, the
 * amount for the sale and the order. process_unified_inventory_deduction writes
 * "(Recipe: ...)" in the reason of each such row, for each transaction type.
 * A prep run has the prefix "Production" and is not a sale, so its row stays.
 */
export function redactStockUseSale<T extends { reason: string | null; reference_id: string | null }>(row: T): T {
  const reason = row.reason ?? '';
  if (reason.startsWith('Production: ') || !/\(Recipe: |POS sale/i.test(reason)) return row;
  return { ...row, reason: 'Stock use from a recipe', reference_id: null };
}
