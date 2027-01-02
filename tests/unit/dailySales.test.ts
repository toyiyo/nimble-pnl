import { describe, expect, it, vi } from 'vitest';

import { fetchDailySales, orderChange, summarizeDailySales, summarizeSalesDayStats, type DailySalesRow } from '../../supabase/functions/_shared/dailySales';

const row = (over: Partial<DailySalesRow> = {}): DailySalesRow => ({
  sale_date: '2026-12-01', total_revenue: 26, transaction_count: 3, order_count: 1, line_item_count: 3, ...over,
});

describe('summarizeDailySales', () => {
  it('counts one order with three items as one order', () => {
    const result = summarizeDailySales([row()]);
    expect(result.total_orders).toBe(1);
    expect(result.total_line_items).toBe(3);
    expect(result.days).toEqual([{ date: '2026-12-01', revenue: 26, orders: 1, line_items: 3 }]);
  });

  it('adds the days, and reads numbers that come as text', () => {
    const result = summarizeDailySales([
      row({ total_revenue: '100.10', order_count: '7', line_item_count: '20' }),
      row({ sale_date: '2026-12-02', total_revenue: '-40.05', order_count: 2, line_item_count: 5 }),
    ]);
    expect(result.total_revenue).toBeCloseTo(60.05, 2);
    expect(result.total_orders).toBe(9);
    expect(result.total_line_items).toBe(25);
  });

  it.each([[[]], [null]])('gives zero totals for %j', (rows) => {
    expect(summarizeDailySales(rows)).toEqual({ days: [], total_revenue: 0, total_orders: 0, total_line_items: 0 });
  });

  it('throws when the database has the old function, so no tool reports 0 orders', () => {
    const { order_count: _order, line_item_count: _line, ...old } = row();
    expect(() => summarizeDailySales([old as DailySalesRow])).toThrow(/no order_count/);
  });
});

describe('summarizeSalesDayStats', () => {
  const discountOnly = row({ sale_date: '2026-12-03', total_revenue: -10, order_count: 0, line_item_count: 0 });
  const sales = [
    row({ total_revenue: 100 }),
    row({ sale_date: '2026-12-02', total_revenue: 40 }),
  ];

  it('does not count a day with discounts only as a sales day', () => {
    const daily = summarizeDailySales([...sales, discountOnly]);
    expect(daily.total_revenue).toBe(130);
    expect(summarizeSalesDayStats(daily)).toEqual({
      days_count: 2,
      average_daily_revenue: 65,
      best_day: { date: '2026-12-01', revenue: 100 },
      worst_day: { date: '2026-12-02', revenue: 40 },
    });
  });

  it.each([[[]], [[discountOnly]]])('gives 0 and no days when there are no sales days', (rows) => {
    expect(summarizeSalesDayStats(summarizeDailySales(rows))).toEqual({
      days_count: 0, average_daily_revenue: 0, best_day: null, worst_day: null,
    });
  });
});

describe('orderChange', () => {
  it.each([
    [150, 100, 50],
    [50, 100, -50],
    [151, 77, 96.1],
    [5, 0, null],
  ])('from %i orders against %i gives %s percent', (current, previous, percent) => {
    expect(orderChange(current, previous)).toEqual({ previous_order_count: previous, order_change_percent: percent });
  });
});

describe('fetchDailySales', () => {
  function client(pages: (DailySalesRow[] | { message: string })[]) {
    const range = vi.fn(async (from: number) => {
      const page = pages[from / 1000];
      return Array.isArray(page) ? { data: page, error: null } : { data: null, error: page };
    });
    return { rpc: vi.fn(() => ({ range })), range };
  }

  it('calls the function with the restaurant and the dates', async () => {
    const supabase = client([[row()]]);
    const result = await fetchDailySales(supabase, 'rid', '2026-12-01', '2026-12-31');
    expect(supabase.rpc).toHaveBeenCalledWith('get_daily_sales_totals', {
      p_restaurant_id: 'rid', p_date_from: '2026-12-01', p_date_to: '2026-12-31',
    });
    expect(result.total_orders).toBe(1);
  });

  it('reads each page, because the server gives at most 1000 rows', async () => {
    const supabase = client([Array.from({ length: 1000 }, () => row()), [row(), row()]]);
    const result = await fetchDailySales(supabase, 'rid', '2023-01-01', '2026-12-31');
    expect(supabase.range).toHaveBeenCalledTimes(2);
    expect(result.total_orders).toBe(1002);
  });

  it('throws on a database error, and does not give zero', async () => {
    await expect(fetchDailySales(client([{ message: 'no access' }]), 'rid', 'a', 'b')).rejects.toThrow('get_daily_sales_totals failed: no access');
  });
});
