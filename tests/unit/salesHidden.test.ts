import { describe, expect, it, vi } from 'vitest';

import { COLLABORATOR_ROUTES } from '@/App';
import { ROLE_CAPABILITIES } from '@/lib/permissions/definitions';
import type { Role } from '@/lib/permissions/types';
import { calculateRecipeProfitability } from '../../supabase/functions/_shared/recipeAnalytics';
import { redactKpiSales, redactRecipeSales, redactStockUseSale, SALES_HIDDEN_TOOL_HINT } from '../../supabase/functions/_shared/salesHidden';
import {
  getTools,
  hasSalesViewCapability,
  needsSalesView,
  SALES_ONLY_TOOLS,
  SALES_VIEW_CAPABILITIES,
} from '../../supabase/functions/_shared/tools-registry';

const client = (role: Role) => ({
  rpc: vi.fn(async (_fn: string, args: { p_restaurant_id: string; p_capability: string }) => ({
    data: (ROLE_CAPABILITIES[role] as readonly string[]).includes(args.p_capability), error: null,
  })),
});

describe('hasSalesViewCapability', () => {
  it.each([
    ['owner', true], ['manager', true], ['operations_manager', true], ['chef', true],
    ['collaborator_accountant', true], ['collaborator_operations_manager', true],
    ['collaborator_inventory', false], ['collaborator_chef', false], ['staff', false], ['kiosk', false],
  ] as const)('gives %s: %s', async (role, expected) => {
    expect(await hasSalesViewCapability('r-1', client(role))).toBe(expected);
  });

  it('refuses when the check fails, and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await hasSalesViewCapability('r-1', { rpc: async () => ({ data: true, error: { message: 'down' } }) })).toBe(false);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('asks for the capabilities of the two pages that show sales, for the restaurant of the call', async () => {
    const supabase = client('collaborator_chef');
    await hasSalesViewCapability('r-2', supabase);
    expect(supabase.rpc.mock.calls.map(([, args]) => args)).toEqual(
      SALES_VIEW_CAPABILITIES.map((p_capability) => ({ p_restaurant_id: 'r-2', p_capability })),
    );
  });

  it('agrees with the app: a built-in collaborator with sales can open a sales page', () => {
    for (const role of ['collaborator_accountant', 'collaborator_operations_manager', 'collaborator_inventory', 'collaborator_chef'] as const) {
      const holds = SALES_VIEW_CAPABILITIES.some((c) => (ROLE_CAPABILITIES[role] as readonly string[]).includes(c));
      const opens = ['/pos-sales', '/financial-statements'].some((path) => COLLABORATOR_ROUTES[role].allowed.includes(path));
      expect(opens, role).toBe(holds);
    }
  });
});

describe('the tools that give only sales', () => {
  it('are these three', () => {
    expect([...SALES_ONLY_TOOLS].sort()).toEqual(['get_daily_sales_totals', 'get_hourly_sales', 'get_sales_summary']);
    expect(needsSalesView('get_sales_summary')).toBe(true);
    expect(needsSalesView('get_inventory_status')).toBe(false);
  });

  it.each(['get_kpis', 'get_recipe_analytics', 'get_inventory_transactions'])('%s tells the model about sales_hidden', (name) => {
    expect(getTools('', 'owner').find((t) => t.name === name)?.description).toContain(SALES_HIDDEN_TOOL_HINT);
  });
});

describe('redactKpiSales', () => {
  it('keeps the costs in dollars and leaves out each value that gives the revenue', () => {
    const result = redactKpiSales({
      food_cost: 300, food_cost_percentage: 30, labor_cost: 250, labor_cost_percentage: 25, prime_cost: 550, prime_cost_percentage: 55,
    });
    expect(result).toEqual({ food_cost: 300, labor_cost: 250, prime_cost: 550 });
  });

  it('keeps labor out when the labor is hidden too', () => {
    expect(redactKpiSales({ food_cost: 300, food_cost_percentage: 30 })).toEqual({ food_cost: 300 });
  });
});

describe('redactRecipeSales', () => {
  it('leaves out the total and the quantity, and keeps the price and the margin', () => {
    const recipe = { id: 'x', name: 'Burger', selling_price: 10, margin: 70, total_sales: 500, total_quantity_sold: 50 };
    expect(redactRecipeSales(recipe)).toEqual({ id: 'x', name: 'Burger', selling_price: 10, margin: 70 });
  });

  it('rounds the price, because the full precision gives back the quantity and the total', () => {
    const recipe = { selling_price: 1201.63 / 97, total_sales: 1201.63, total_quantity_sold: 97 };
    expect(redactRecipeSales(recipe)).toEqual({ selling_price: 12.39 });
  });
});

describe('the recipe values that come from the average price', () => {
  // 1201.63 / 97 has many decimals. With the recipe cost, a margin with all its decimals gives back this price.
  const answer = (rows: unknown[]) => {
    const query = { select: () => query, eq: () => query, in: () => query, gte: () => query,
      then: (done: (result: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(done) };
    return query;
  };
  const supabase = {
    from: (table: string) => answer(table === 'recipes'
      ? [{ id: 'x', name: 'Burger', pos_item_name: 'Burger', estimated_cost: 3.7 }]
      : [{ item_name: 'Burger', quantity: 97, total_price: 1201.63 }]),
  };

  it('have no more than two decimals, in the recipe and in the averages', async () => {
    const { recipes, averageMargin, averageFoodCost } = await calculateRecipeProfitability(supabase, { restaurantId: 'r-1' });
    const recipe = redactRecipeSales(recipes[0]);
    expect(recipe).toMatchObject({ selling_price: 12.39, margin: 70.1, food_cost_percentage: 29.9, profit_per_serving: 8.69 });
    const numbers = [...Object.values(recipe), averageMargin, averageFoodCost].filter((value) => typeof value === 'number');
    expect(numbers).toHaveLength(7);
    for (const value of numbers) expect(value).toBe(Number(value.toFixed(2)));
  });
});

describe('redactStockUseSale', () => {
  it.each(['POS sale: Burger (Recipe: Burger) [Beef: 6 oz → 0.375 lb]', 'waste: Burger (Recipe: Burger) [Beef: 6 oz → 0.375 lb]'])(
    'leaves out the item and the order of "%s"', (reason) => {
      expect(redactStockUseSale({ quantity: -0.375, reason, reference_id: 'o-1_Burger_2025-03-10' }))
        .toEqual({ quantity: -0.375, reason: 'Stock use from a recipe', reference_id: null });
    });

  it.each(['Receipt import', 'Production: Sauce (Recipe: Sauce) [Tomato: 2 lb → 2 lb]', null])('keeps a row that is not from a sale: %s', (reason) => {
    const row = { reason, reference_id: 'receipt-1' };
    expect(redactStockUseSale(row)).toBe(row);
  });
});
