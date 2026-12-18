import { describe, it, expect } from 'vitest';

import type { CommissionLinesResult } from '@/hooks/useCommissions';
import { mergeCommissionLinesResults } from '@/lib/commissions/mergeCommissionLines';

function result(overrides: Partial<CommissionLinesResult> = {}): CommissionLinesResult {
  return {
    enabled: true,
    focus_connected: true,
    focus_item_feed: true,
    toast_connected: false,
    lines: [],
    totals: { paid_cents: 0, unmatched_cents: 0, excluded_cents: 0, unknown_login_cents: 0 },
    ...overrides,
  };
}

const line = (date: string) => ({
  business_date: date,
  pos_employee_id: '17',
  pos_employee_name: 'ANA',
  employee_id: 'e1',
  status: 'paid' as const,
  item_name: 'Sm Rnd Custom',
  quantity: 1,
  net_sales: 10,
  commission_cents: 100,
});

describe('mergeCommissionLinesResults', () => {
  it('gives an empty, disabled result for no windows', () => {
    expect(mergeCommissionLinesResults([])).toEqual(
      result({ enabled: false, focus_connected: false, focus_item_feed: false }),
    );
  });

  it('joins the lines in window order and adds the totals', () => {
    const merged = mergeCommissionLinesResults([
      result({
        lines: [line('2026-01-01')],
        totals: { paid_cents: 100, unmatched_cents: 5, excluded_cents: 1, unknown_login_cents: 2 },
      }),
      result({
        lines: [line('2026-04-04')],
        totals: { paid_cents: 300, unmatched_cents: 5, excluded_cents: 0, unknown_login_cents: 1 },
      }),
    ]);
    expect(merged.lines.map((l) => l.business_date)).toEqual(['2026-01-01', '2026-04-04']);
    expect(merged.totals).toEqual({ paid_cents: 400, unmatched_cents: 10, excluded_cents: 1, unknown_login_cents: 3 });
  });

  it('carries toast_connected when any window has it', () => {
    const merged = mergeCommissionLinesResults([
      result({ toast_connected: false }),
      result({ toast_connected: true }),
      result({ toast_connected: false }),
    ]);
    expect(merged.toast_connected).toBe(true);
    expect(mergeCommissionLinesResults([result({ toast_connected: false })]).toast_connected).toBe(false);
  });

  it('is enabled when one window is enabled, and takes the Focus flags from the first window', () => {
    const merged = mergeCommissionLinesResults([
      result({ enabled: false, focus_connected: true, focus_item_feed: false }),
      result({ enabled: true, focus_connected: false, focus_item_feed: true }),
    ]);
    expect(merged.enabled).toBe(true);
    expect(merged.focus_connected).toBe(true);
    expect(merged.focus_item_feed).toBe(false);
  });
});
