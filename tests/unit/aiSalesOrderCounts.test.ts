import { describe, expect, it } from 'vitest';

import {
  orderChange,
  summarizeDailySales,
} from '../../supabase/functions/_shared/aiToolFormatters';

describe('summarizeDailySales', () => {
  it('returns orders and items sold per day and in total', () => {
    const result = summarizeDailySales([
      { sale_date: '2026-12-18', total_revenue: '1252.10', transaction_count: 203, order_count: 77 },
      { sale_date: '2026-12-19', total_revenue: 2449.74, transaction_count: '397', order_count: '151' },
    ]);

    expect(result.days).toEqual([
      { date: '2026-12-18', revenue: 1252.1, orders: 77, items_sold: 203 },
      { date: '2026-12-19', revenue: 2449.74, orders: 151, items_sold: 397 },
    ]);
    expect(result.total_revenue).toBeCloseTo(3701.84, 2);
    expect(result.total_orders).toBe(228);
    expect(result.total_items_sold).toBe(600);
  });

  it('never calls line items orders', () => {
    const result = summarizeDailySales([
      { sale_date: '2026-12-19', total_revenue: 2449.74, transaction_count: 397, order_count: 151 },
    ]);

    expect(result.total_orders).toBe(151);
    expect(result.days[0]).not.toHaveProperty('transactions');
  });

  it('returns zero totals for no rows', () => {
    expect(summarizeDailySales([])).toEqual({
      days: [],
      total_revenue: 0,
      total_orders: 0,
      total_items_sold: 0,
    });
    expect(summarizeDailySales(null)).toEqual({
      days: [],
      total_revenue: 0,
      total_orders: 0,
      total_items_sold: 0,
    });
  });

  it('keeps a null order_count as 0 orders', () => {
    const result = summarizeDailySales([
      { sale_date: '2026-12-19', total_revenue: 0, transaction_count: 0, order_count: null },
    ]);
    expect(result.days[0].orders).toBe(0);
  });

  it('keeps undefined numeric values as 0', () => {
    const result = summarizeDailySales([
      { sale_date: '2026-12-19', total_revenue: undefined, transaction_count: undefined, order_count: undefined },
    ]);
    expect(result.days).toEqual([{ date: '2026-12-19', revenue: 0, orders: 0, items_sold: 0 }]);
    expect(result.total_revenue).toBe(0);
    expect(result.total_orders).toBe(0);
    expect(result.total_items_sold).toBe(0);
  });

  it('keeps negative daily revenue in the total', () => {
    const result = summarizeDailySales([
      { sale_date: '2026-12-18', total_revenue: '-40.25', transaction_count: 1, order_count: 1 },
      { sale_date: '2026-12-19', total_revenue: 100, transaction_count: 3, order_count: 2 },
    ]);
    expect(result.days[0].revenue).toBe(-40.25);
    expect(result.total_revenue).toBeCloseTo(59.75, 2);
    expect(result.total_orders).toBe(3);
  });

  it('throws when a row has no order_count key (migration not applied)', () => {
    expect(() =>
      summarizeDailySales([
        { sale_date: '2026-12-19', total_revenue: 2449.74, transaction_count: 397 },
      ]),
    ).toThrow(/get_daily_sales_totals has no order_count/);
  });
});

describe('orderChange', () => {
  it('returns the previous count and the percent change', () => {
    expect(orderChange(151, 77)).toEqual({
      previous_order_count: 77,
      order_change_percent: 96.1,
    });
  });

  it('returns a negative percent for fewer orders', () => {
    expect(orderChange(50, 100)).toEqual({
      previous_order_count: 100,
      order_change_percent: -50,
    });
  });

  it('returns a null percent when the previous count is 0', () => {
    expect(orderChange(151, 0)).toEqual({
      previous_order_count: 0,
      order_change_percent: null,
    });
  });
});
