// The sales of each day for the connector tools: revenue, orders and order lines.
// get_kpis, get_sales_summary and get_daily_sales_totals read this one source,
// so they give the same counts for the same period.

import { asPagedRows, fetchAllRows } from './labor/fetchAllRows.ts';

type Numeric = number | string | null;

/** One row of the get_daily_sales_totals SQL function. */
export interface DailySalesRow {
  sale_date: string;
  total_revenue: Numeric;
  /** Sale rows. Do not show this as orders. */
  transaction_count: Numeric;
  order_count: Numeric;
  line_item_count: Numeric;
}

export interface DailySalesDay {
  date: string;
  revenue: number;
  orders: number;
  /** Lines on the orders. A line with a quantity of 3 is one line. */
  line_items: number;
}

export interface DailySales {
  days: DailySalesDay[];
  total_revenue: number;
  total_orders: number;
  total_line_items: number;
}

export function summarizeDailySales(rows: DailySalesRow[] | null): DailySales {
  const days = (rows ?? []).map((row) => {
    if (!('order_count' in row)) {
      throw new Error('get_daily_sales_totals has no order_count. Apply the migration 20261231030000 first.');
    }
    return {
      date: row.sale_date,
      revenue: Number(row.total_revenue ?? 0),
      orders: Number(row.order_count ?? 0),
      line_items: Number(row.line_item_count ?? 0),
    };
  });
  const sum = (key: 'revenue' | 'orders' | 'line_items') => days.reduce((total, day) => total + day[key], 0);
  return { days, total_revenue: sum('revenue'), total_orders: sum('orders'), total_line_items: sum('line_items') };
}

export interface SalesDaysSummary {
  days_count: number;
  average_daily_revenue: number;
  best_day: Pick<DailySalesDay, 'date' | 'revenue'> | null;
  worst_day: Pick<DailySalesDay, 'date' | 'revenue'> | null;
}

// A day with discounts only has no order lines. It changes the total, but it is not a sales day.
export function summarizeSalesDayStats({ days, total_revenue }: DailySales): SalesDaysSummary {
  const salesDays = days.filter((day) => day.line_items > 0);
  let best: DailySalesDay | null = null;
  let worst: DailySalesDay | null = null;
  for (const day of salesDays) {
    if (!best || day.revenue > best.revenue) best = day;
    if (!worst || day.revenue < worst.revenue) worst = day;
  }
  return {
    days_count: salesDays.length,
    average_daily_revenue: salesDays.length > 0 ? total_revenue / salesDays.length : 0,
    best_day: best ? { date: best.date, revenue: best.revenue } : null,
    worst_day: worst ? { date: worst.date, revenue: worst.revenue } : null,
  };
}

export interface OrderChange {
  previous_order_count: number;
  /** One decimal. Null when the previous period has no orders. */
  order_change_percent: number | null;
}

export function orderChange(current: number, previous: number): OrderChange {
  return {
    previous_order_count: previous,
    order_change_percent: previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null,
  };
}

interface RangeQuery {
  range(from: number, to: number): unknown;
}

export async function fetchDailySales(
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => RangeQuery },
  restaurantId: string,
  startDate: string,
  endDate: string,
): Promise<DailySales> {
  let paged;
  try {
    // One row for each day. A range of more than 1000 days needs more than one page.
    paged = await fetchAllRows<DailySalesRow>((from, to) =>
      asPagedRows<DailySalesRow>(
        supabase
          .rpc('get_daily_sales_totals', { p_restaurant_id: restaurantId, p_date_from: startDate, p_date_to: endDate })
          .range(from, to),
      ),
    );
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
    throw new Error(`get_daily_sales_totals failed: ${message}`);
  }
  if (paged.capped) throw new Error('get_daily_sales_totals failed: the period is too long.');
  return summarizeDailySales(paged.rows);
}
