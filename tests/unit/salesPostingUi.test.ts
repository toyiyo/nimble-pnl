import { describe, it, expect } from 'vitest';
import {
  daysThatNeedAPerson,
  registerDifference,
  sourceLabel,
  differenceLabel,
  SALES_DAY_STATUS_LABELS,
  type PosSalesDay,
} from '@/lib/salesPostingUi';

const day = (over: Partial<PosSalesDay>): PosSalesDay => ({
  sale_date: '2026-03-02', pos_source: 'toast', status: 'posted', difference: 0,
  message: null, journal_entry_id: 'je-1', register_total: null, our_total: null, ...over,
});

describe('salesPostingUi', () => {
  it('has a label for each status', () => {
    expect(Object.keys(SALES_DAY_STATUS_LABELS).sort()).toEqual([
      'empty', 'error', 'not_selected', 'posted', 'waiting_acceptance', 'waiting_closed_month', 'waiting_difference',
      'waiting_reconciled', 'waiting_setup', 'waiting_source',
    ]);
  });

  it('lists only the days that need a person, oldest first', () => {
    const list = daysThatNeedAPerson([
      day({ sale_date: '2026-03-04', status: 'waiting_closed_month' }),
      day({ sale_date: '2026-03-03', status: 'posted' }),
      day({ sale_date: '2026-03-01', status: 'waiting_difference', difference: -40 }),
      day({ sale_date: '2026-03-05', status: 'empty' }),
      day({ sale_date: '2026-03-06', status: 'waiting_source' }),
      day({ sale_date: '2026-03-07', status: 'not_selected' }),
    ]);
    expect(list.map((d) => d.sale_date)).toEqual(['2026-03-01', '2026-03-04', '2026-03-06']);
  });

  it('compares the register total to the cent', () => {
    expect(registerDifference({ register_total: 62.1, our_total: 62 })).toBe(0.1);
    expect(registerDifference({ register_total: 62, our_total: 62 })).toBe(0);
    expect(registerDifference({ register_total: null, our_total: 62 })).toBeNull();
  });

  it('gives a register source a readable name', () => {
    expect(sourceLabel('manual_upload')).toBe('Manual upload');
  });

  it('says if the payments are more or less than the sales', () => {
    expect(differenceLabel(0)).toBe('Payments and sales agree');
    expect(differenceLabel(-40)).toBe('Payments are $40.00 less than sales');
    expect(differenceLabel(2.5)).toBe('Payments are $2.50 more than sales');
  });
});
