import { describe, it, expect } from 'vitest';
import {
  parseSalesTrends,
  filterByPos,
  buildDailySeries,
  buildHourlySeries,
  buildWeekdaySeries,
  buildTopProducts,
  computeKpis,
  deriveInsights,
  hourCoverage,
  formatHour,
  formatShortDate,
  peakHourWindow,
  type SalesTrendsData,
} from '@/lib/salesTrends';

// Fixture mirrors the get_sales_trends RPC's JSON contract
// (docs/superpowers/specs/2026-07-20-pos-sales-trends-design.md §4.1).
const FIXTURE: SalesTrendsData = {
  pos_systems: ['toast', 'square'],
  by_day: [
    { sale_date: '2024-08-01', pos_system: 'toast', revenue: 100, discounts: 0, orders: 3 },
    { sale_date: '2024-08-01', pos_system: 'square', revenue: 50, discounts: 0, orders: 2 },
    { sale_date: '2024-08-02', pos_system: 'toast', revenue: 200, discounts: 0, orders: 4 }, // Friday, busiest
    { sale_date: '2024-08-03', pos_system: 'square', revenue: 30, discounts: 0, orders: 1 },
  ],
  by_hour: [
    { hour: 10, pos_system: 'toast', revenue: 40, discounts: 0, day_count: 2 },
    { hour: 14, pos_system: 'toast', revenue: 210, discounts: 0, day_count: 2 },
    { hour: 14, pos_system: 'square', revenue: 50, discounts: 0, day_count: 1 },
    { hour: 18, pos_system: 'toast', revenue: 50, discounts: 0, day_count: 1 },
  ],
  by_weekday: [
    // 2024-08-01 = Thursday(4), 2024-08-02 = Friday(5), 2024-08-03 = Saturday(6)
    { dow: 4, pos_system: 'toast', revenue: 100 },
    { dow: 4, pos_system: 'square', revenue: 50 },
    { dow: 5, pos_system: 'toast', revenue: 200 },
    { dow: 6, pos_system: 'square', revenue: 30 },
  ],
  by_product: [
    { item_name: 'Burger', pos_system: 'toast', revenue: 180, quantity: 20 },
    { item_name: 'Burger', pos_system: 'square', revenue: 20, quantity: 2 },
    { item_name: 'Fries', pos_system: 'toast', revenue: 100, quantity: 40 },
    { item_name: 'Soda', pos_system: 'square', revenue: 60, quantity: 30 },
    { item_name: 'Salad', pos_system: 'toast', revenue: 20, quantity: 5 },
  ],
};

const EMPTY: SalesTrendsData = {
  pos_systems: [],
  by_day: [],
  by_hour: [],
  by_weekday: [],
  by_product: [],
};

describe('parseSalesTrends', () => {
  it('parses a well-formed RPC payload', () => {
    const parsed = parseSalesTrends(FIXTURE as unknown);
    expect(parsed).toEqual(FIXTURE);
  });

  it('defaults discounts to 0 when by_day and by_hour rows do not have the key', () => {
    const parsed = parseSalesTrends({
      ...EMPTY,
      by_day: [{ sale_date: '2024-08-01', pos_system: 'toast', revenue: 100, orders: 3 }],
      by_hour: [{ hour: 10, pos_system: 'toast', revenue: 40, day_count: 2 }],
    } as unknown);
    expect(parsed.by_day[0].discounts).toBe(0);
    expect(parsed.by_hour[0].discounts).toBe(0);
  });

  it('reads discounts from by_day and by_hour rows', () => {
    const parsed = parseSalesTrends({
      ...EMPTY,
      by_day: [{ sale_date: '2024-08-01', pos_system: 'toast', revenue: 80, discounts: 20, orders: 3 }],
      by_hour: [{ hour: 10, pos_system: 'toast', revenue: 30, discounts: 10, day_count: 2 }],
    } as unknown);
    expect(parsed.by_day[0].discounts).toBe(20);
    expect(parsed.by_hour[0].discounts).toBe(10);
  });

  it('rejects a non-numeric discounts value', () => {
    const bad = {
      ...EMPTY,
      by_day: [{ sale_date: '2024-08-01', pos_system: 'toast', revenue: 80, discounts: '20', orders: 3 }],
    };
    expect(() => parseSalesTrends(bad as unknown)).toThrow(/discounts/);
  });

  it('accepts a payload with all-empty buckets', () => {
    expect(parseSalesTrends(EMPTY as unknown)).toEqual(EMPTY);
  });

  it.each([null, undefined, 'nope', 42, []])('rejects non-object input %p', (bad) => {
    expect(() => parseSalesTrends(bad as unknown)).toThrow();
  });

  it('rejects a payload missing pos_systems', () => {
    const { pos_systems: _drop, ...rest } = FIXTURE;
    expect(() => parseSalesTrends(rest as unknown)).toThrow();
  });

  it('rejects a payload where by_day is not an array', () => {
    expect(() => parseSalesTrends({ ...FIXTURE, by_day: 'nope' } as unknown)).toThrow();
  });

  it('rejects a by_day row with a non-numeric revenue', () => {
    const bad = { ...FIXTURE, by_day: [{ sale_date: '2024-08-01', pos_system: 'toast', revenue: '100', orders: 3 }] };
    expect(() => parseSalesTrends(bad as unknown)).toThrow();
  });

  it('rejects a by_hour row missing the hour field', () => {
    const bad = { ...FIXTURE, by_hour: [{ pos_system: 'toast', revenue: 40, day_count: 2 }] };
    expect(() => parseSalesTrends(bad as unknown)).toThrow();
  });

  it('rejects a by_product row missing item_name', () => {
    const bad = { ...FIXTURE, by_product: [{ pos_system: 'toast', revenue: 40, quantity: 2 }] };
    expect(() => parseSalesTrends(bad as unknown)).toThrow();
  });

  it('rejects a by_weekday row with an out-of-range dow', () => {
    const bad = { ...FIXTURE, by_weekday: [{ dow: 7, pos_system: 'toast', revenue: 1 }] };
    expect(() => parseSalesTrends(bad as unknown)).toThrow();
  });
});

describe('filterByPos', () => {
  it('returns the data unchanged for "all"', () => {
    expect(filterByPos(FIXTURE, 'all')).toEqual(FIXTURE);
  });

  it('narrows every bucket + pos_systems to the selected pos', () => {
    const filtered = filterByPos(FIXTURE, 'toast');
    expect(filtered.pos_systems).toEqual(['toast']);
    expect(filtered.by_day.every((r) => r.pos_system === 'toast')).toBe(true);
    expect(filtered.by_hour.every((r) => r.pos_system === 'toast')).toBe(true);
    expect(filtered.by_weekday.every((r) => r.pos_system === 'toast')).toBe(true);
    expect(filtered.by_product.every((r) => r.pos_system === 'toast')).toBe(true);
    expect(filtered.by_day).toHaveLength(2);
  });

  it('returns empty buckets for a pos with no matching rows', () => {
    const filtered = filterByPos(FIXTURE, 'clover');
    expect(filtered).toEqual(EMPTY);
  });
});

describe('buildDailySeries', () => {
  it('builds flat per-pos keyed rows with a total, sorted by date', () => {
    const series = buildDailySeries(FIXTURE.by_day, FIXTURE.pos_systems);
    expect(series.map((r) => r.date)).toEqual(['2024-08-01', '2024-08-02', '2024-08-03']);

    const aug1 = series[0];
    expect(aug1.toast).toBe(100);
    expect(aug1.square).toBe(50);
    expect(aug1.total).toBe(150);

    // 2024-08-02 has no square revenue -> defaults to 0, not missing.
    const aug2 = series[1];
    expect(aug2.toast).toBe(200);
    expect(aug2.square).toBe(0);
    expect(aug2.total).toBe(200);
  });

  it('returns an empty array for empty input', () => {
    expect(buildDailySeries([], [])).toEqual([]);
  });

  it('zero-fills a day with no sales when dateRange is supplied (no gap in the axis)', () => {
    // 2024-08-02 has no rows for any POS in this fixture slice.
    const rows = FIXTURE.by_day.filter((r) => r.sale_date !== '2024-08-02');
    const series = buildDailySeries(rows, FIXTURE.pos_systems, {
      start: '2024-08-01',
      end: '2024-08-03',
    });
    expect(series.map((r) => r.date)).toEqual(['2024-08-01', '2024-08-02', '2024-08-03']);

    const aug2 = series[1];
    expect(aug2.toast).toBe(0);
    expect(aug2.square).toBe(0);
    expect(aug2.total).toBe(0);
  });

  it('without dateRange, still drops a day that has no rows (legacy/no-range behavior)', () => {
    const rows = FIXTURE.by_day.filter((r) => r.sale_date !== '2024-08-02');
    const series = buildDailySeries(rows, FIXTURE.pos_systems);
    expect(series.map((r) => r.date)).toEqual(['2024-08-01', '2024-08-03']);
  });
});

describe('buildHourlySeries', () => {
  it('builds a 0-23 hour axis with flat pos keys, total, and cumulativePct', () => {
    const series = buildHourlySeries(FIXTURE.by_hour, FIXTURE.pos_systems);
    expect(series).toHaveLength(24);
    expect(series.map((r) => r.hour)).toEqual(Array.from({ length: 24 }, (_, i) => i));

    const hour10 = series.find((r) => r.hour === 10)!;
    expect(hour10.toast).toBe(40);
    expect(hour10.square).toBe(0);
    expect(hour10.total).toBe(40);

    const hour0 = series.find((r) => r.hour === 0)!;
    expect(hour0.total).toBe(0);
  });

  it('cumulativePct is non-decreasing and reaches ~100 by the last hour', () => {
    const series = buildHourlySeries(FIXTURE.by_hour, FIXTURE.pos_systems);
    for (let i = 1; i < series.length; i++) {
      expect(series[i].cumulativePct).toBeGreaterThanOrEqual(series[i - 1].cumulativePct);
    }
    expect(series[23].cumulativePct).toBeCloseTo(100, 5);
  });

  it('returns an empty array for empty input (no scaffold)', () => {
    expect(buildHourlySeries([], [])).toEqual([]);
  });
});

describe('buildWeekdaySeries', () => {
  it('orders Monday-first and sums revenue across pos systems per day', () => {
    const series = buildWeekdaySeries(FIXTURE.by_weekday);
    expect(series.map((r) => r.dow)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(series.map((r) => r.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

    const thu = series.find((r) => r.dow === 4)!;
    expect(thu.total).toBe(150); // 100 toast + 50 square
  });

  it('flags exactly the max-total day as isPeak', () => {
    const series = buildWeekdaySeries(FIXTURE.by_weekday);
    const peaks = series.filter((r) => r.isPeak);
    expect(peaks).toHaveLength(1);
    expect(peaks[0].dow).toBe(5); // Friday, 200
  });

  it('marks no day as peak when all totals are zero', () => {
    const series = buildWeekdaySeries([]);
    expect(series).toHaveLength(7);
    expect(series.every((r) => r.total === 0)).toBe(true);
    expect(series.some((r) => r.isPeak)).toBe(false);
  });
});

describe('buildTopProducts', () => {
  it('merges the same item across POS systems and ranks by revenue desc', () => {
    const top = buildTopProducts(FIXTURE.by_product, FIXTURE.by_day, 7);
    expect(top.map((r) => r.item_name)).toEqual(['Burger', 'Fries', 'Soda', 'Salad']);
    expect(top[0].revenue).toBe(200); // 180 + 20
    expect(top[0].quantity).toBe(22);
  });

  it('respects the n cap', () => {
    const top = buildTopProducts(FIXTURE.by_product, FIXTURE.by_day, 2);
    expect(top).toHaveLength(2);
    expect(top.map((r) => r.item_name)).toEqual(['Burger', 'Fries']);
  });

  it('computes sharePct relative to total revenue across all products', () => {
    const top = buildTopProducts(FIXTURE.by_product, FIXTURE.by_day, 7);
    // grand total = 180+20+100+60+20 = 380; Burger = 200/380 = 52.63%
    expect(top[0].sharePct).toBeCloseTo((200 / 380) * 100, 2);
  });

  it('bases sharePct on the day totals (by_day), not the capped by_product sum', () => {
    // Simulates the server-side 300-row by_product cap: day total (500) exceeds
    // the truncated product sum (300). Share must be against 500, not 300.
    const dayRows = [
      { sale_date: '2024-08-01', pos_system: 'toast', revenue: 400, discounts: 0, orders: 10 },
      { sale_date: '2024-08-02', pos_system: 'toast', revenue: 100, discounts: 0, orders: 5 },
    ];
    const products = [
      { item_name: 'Burger', pos_system: 'toast', revenue: 200, quantity: 20 },
      { item_name: 'Fries', pos_system: 'toast', revenue: 100, quantity: 40 },
    ];
    const top = buildTopProducts(products, dayRows, 7);
    expect(top[0].sharePct).toBeCloseTo((200 / 500) * 100, 2); // 40%, not the inflated 66.7%
  });

  it('falls back to the product-sum total for sharePct when day rows are empty', () => {
    const products = [
      { item_name: 'Burger', pos_system: 'toast', revenue: 200, quantity: 20 },
      { item_name: 'Fries', pos_system: 'toast', revenue: 100, quantity: 40 },
    ];
    const top = buildTopProducts(products, [], 7);
    expect(top[0].sharePct).toBeCloseTo((200 / 300) * 100, 2); // 66.7% fallback
  });

  it('returns a sparkline point per distinct day present in dayRows', () => {
    const top = buildTopProducts(FIXTURE.by_product, FIXTURE.by_day, 7);
    expect(top[0].sparkline).toHaveLength(3); // 08-01, 08-02, 08-03
    expect(top[0].sparkline.map((p) => p.date)).toEqual(['2024-08-01', '2024-08-02', '2024-08-03']);
    expect(top[0].sparkline.every((p) => p.value >= 0)).toBe(true);
  });

  it('returns an empty array for empty input', () => {
    expect(buildTopProducts([], [], 7)).toEqual([]);
  });
});

describe('buildTopProducts with discounts', () => {
  it('uses sales before discounts for the share and the sparkline', () => {
    const products = [{ item_name: 'Burger', pos_system: 'toast', revenue: 100, quantity: 10 }];
    const days = [{ sale_date: '2024-08-01', pos_system: 'toast', revenue: 80, discounts: 20, orders: 4 }];

    const [top] = buildTopProducts(products, days, 7);

    expect(top.sharePct).toBe(100);
    expect(top.sparkline).toEqual([{ date: '2024-08-01', value: 100 }]);
  });
});

describe('computeKpis', () => {
  it('computes net sales, orders, and avg order from the full dataset', () => {
    const kpis = computeKpis(FIXTURE);
    expect(kpis.netSales).toBe(380); // 100+50+200+30
    expect(kpis.orders).toBe(10); // 3+2+4+1
    expect(kpis.avgOrder).toBeCloseTo(38, 5);
  });

  it('identifies the busiest day (summed across pos systems)', () => {
    const kpis = computeKpis(FIXTURE);
    expect(kpis.busiestDay).toEqual({ date: '2024-08-02', revenue: 200 });
  });

  it('identifies the peak hour (summed across pos systems)', () => {
    const kpis = computeKpis(FIXTURE);
    expect(kpis.peakHour).toEqual({ hour: 14, revenue: 260 }); // 210 + 50
  });

  it('computes a per-pos split summing back to net sales', () => {
    const kpis = computeKpis(FIXTURE);
    const total = kpis.posSplit.reduce((sum, p) => sum + p.revenue, 0);
    expect(total).toBeCloseTo(kpis.netSales, 5);
    const pctTotal = kpis.posSplit.reduce((sum, p) => sum + p.sharePct, 0);
    expect(pctTotal).toBeCloseTo(100, 5);
  });

  it('returns zeroed-out KPIs for empty data', () => {
    const kpis = computeKpis(EMPTY);
    expect(kpis.netSales).toBe(0);
    expect(kpis.orders).toBe(0);
    expect(kpis.avgOrder).toBe(0);
    expect(kpis.busiestDay).toBeNull();
    expect(kpis.peakHour).toBeNull();
    expect(kpis.posSplit).toEqual([]);
  });
});

describe('discount-only days and hours', () => {
  const salesDay = { sale_date: '2024-08-01', pos_system: 'toast', revenue: 100, discounts: 0, orders: 4 };
  const discountDay = { sale_date: '2024-08-02', pos_system: 'toast', revenue: -10, discounts: 10, orders: 0 };
  const discountHour = { hour: 23, pos_system: 'toast', revenue: -7, discounts: 7, day_count: 0 };

  it('does not pick a busiest day or a peak hour without a sale', () => {
    const kpis = computeKpis({ ...EMPTY, pos_systems: ['toast'], by_day: [discountDay], by_hour: [discountHour] });
    expect(kpis.netSales).toBe(-10);
    expect(kpis.busiestDay).toBeNull();
    expect(kpis.peakHour).toBeNull();
  });

  it('keeps a day with sales on one POS and only discounts on a different POS', () => {
    const squareDiscount = { ...salesDay, pos_system: 'square', revenue: -5, discounts: 5, orders: 0 };
    const kpis = computeKpis({ ...EMPTY, pos_systems: ['toast', 'square'], by_day: [squareDiscount, salesDay] });
    expect(kpis.busiestDay).toEqual({ date: '2024-08-01', revenue: 95 });
  });

  it('counts only sales days in the daily average', () => {
    const insights = deriveInsights({ ...EMPTY, pos_systems: ['toast'], by_day: [salesDay, discountDay] });
    // The average is 90 / 1 sales day. The busiest day is 100.
    expect(insights.daily).toContain('1.1× the daily average');
  });
});

describe('deriveInsights', () => {
  it('returns a non-empty, distinct callout for each of the four charts', () => {
    const insights = deriveInsights(FIXTURE);
    expect(insights.daily.length).toBeGreaterThan(0);
    expect(insights.hourly.length).toBeGreaterThan(0);
    expect(insights.weekday.length).toBeGreaterThan(0);
    expect(insights.product.length).toBeGreaterThan(0);
  });

  it('mentions the busiest day (formatted) and top product by name', () => {
    const insights = deriveInsights(FIXTURE);
    expect(insights.daily).toContain('Aug 2'); // formatShortDate('2024-08-02')
    expect(insights.daily).toContain('busiest day');
    expect(insights.product).toContain('Burger');
    expect(insights.product).toContain('leads with');
  });

  it('narrates the hourly halfway point and the peak window share', () => {
    const insights = deriveInsights(FIXTURE);
    expect(insights.hourly).toMatch(/Half the day's revenue is in by \d+(AM|PM)\./);
    expect(insights.hourly).toMatch(/window alone drives \d+% of sales/);
  });

  it('names the strongest weekday relative to the slowest', () => {
    const insights = deriveInsights(FIXTURE);
    expect(insights.weekday).toContain('strongest day');
    expect(insights.weekday).toMatch(/[\d.]+× a slow /);
  });

  it('returns sensible fallback text for empty data instead of throwing', () => {
    expect(() => deriveInsights(EMPTY)).not.toThrow();
    const insights = deriveInsights(EMPTY);
    expect(insights.daily.length).toBeGreaterThan(0);
    expect(insights.hourly.length).toBeGreaterThan(0);
    expect(insights.weekday.length).toBeGreaterThan(0);
    expect(insights.product.length).toBeGreaterThan(0);
  });
});

describe('hourCoverage', () => {
  it('returns the fraction of day revenue that carried a usable hour', () => {
    // by_hour revenue total = 40+210+50+50 = 350; by_day revenue total = 380
    expect(hourCoverage(FIXTURE)).toBeCloseTo(350 / 380, 5);
  });

  it('stays below 1 when sales have no hour and a discount has no time', () => {
    const data: SalesTrendsData = {
      ...EMPTY,
      pos_systems: ['toast'],
      by_day: [{ sale_date: '2024-08-01', pos_system: 'toast', revenue: 50, discounts: 50, orders: 2 }],
      by_hour: [{ hour: 10, pos_system: 'toast', revenue: 60, discounts: 0, day_count: 1 }],
    };
    expect(hourCoverage(data)).toBeCloseTo(0.6, 5);
  });

  it('adds hour discounts back to the hour total', () => {
    const data: SalesTrendsData = {
      ...EMPTY,
      pos_systems: ['toast'],
      by_day: [{ sale_date: '2024-08-01', pos_system: 'toast', revenue: 80, discounts: 20, orders: 1 }],
      by_hour: [{ hour: 10, pos_system: 'toast', revenue: 80, discounts: 20, day_count: 1 }],
    };
    expect(hourCoverage(data)).toBe(1);
  });

  it('returns 1 for empty data (nothing missing)', () => {
    expect(hourCoverage(EMPTY)).toBe(1);
  });

  it('returns 1 when hour revenue fully accounts for day revenue', () => {
    const full: SalesTrendsData = {
      ...EMPTY,
      pos_systems: ['toast'],
      by_day: [{ sale_date: '2024-08-01', pos_system: 'toast', revenue: 100, discounts: 0, orders: 1 }],
      by_hour: [{ hour: 10, pos_system: 'toast', revenue: 100, discounts: 0, day_count: 1 }],
    };
    expect(hourCoverage(full)).toBe(1);
  });
});

describe('formatHour', () => {
  it('formats valid hours in 12h form', () => {
    expect(formatHour(0)).toBe('12AM');
    expect(formatHour(8)).toBe('8AM');
    expect(formatHour(12)).toBe('12PM');
    expect(formatHour(20)).toBe('8PM');
    expect(formatHour(23)).toBe('11PM');
  });

  it('returns empty string for non-finite input (no "NaNPM")', () => {
    expect(formatHour(Number.NaN)).toBe('');
    expect(formatHour(Number.POSITIVE_INFINITY)).toBe('');
  });
});

describe('formatShortDate', () => {
  it('formats an ISO date as "Mon D" in UTC (no timezone shift)', () => {
    expect(formatShortDate('2026-07-01')).toBe('Jul 1');
    expect(formatShortDate('2024-08-02')).toBe('Aug 2');
  });
  it('returns the input unchanged when it is not a valid ISO date', () => {
    expect(formatShortDate('not-a-date')).toBe('not-a-date');
  });
});

describe('peakHourWindow', () => {
  it('finds the best contiguous window and its share of the day', () => {
    const hourly = buildHourlySeries(FIXTURE.by_hour, FIXTURE.pos_systems);
    // Totals: 10->40, 14->260, 18->50; grand = 350. Best 4h window includes hour 14 => 260/350 = 74%.
    const win = peakHourWindow(hourly, 4)!;
    expect(win).not.toBeNull();
    expect(win.startHour).toBeLessThanOrEqual(14);
    expect(win.endHour).toBeGreaterThanOrEqual(14);
    expect(win.endHour - win.startHour).toBe(3);
    expect(win.pct).toBe(74);
  });

  it('returns null when there is no revenue', () => {
    const hourly = buildHourlySeries([], []);
    expect(peakHourWindow(hourly, 4)).toBeNull();
  });
});
