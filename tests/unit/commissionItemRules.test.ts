import { describe, expect, it } from 'vitest';

import type { CommissionLine, CommissionRule } from '@/hooks/useCommissions';

import {
  buildItemRuleRows,
  buildRuleDialogSave,
  formatRuleRate,
  isBackdated,
  laterVersionDate,
  recentSalesPreviewRules,
  recentSalesRange,
  ruleDialogDefaults,
} from '@/lib/commissions/itemRules';

function rule(partial: Partial<CommissionRule> & Pick<CommissionRule, 'item_name' | 'effective_from'>): CommissionRule {
  return {
    id: `${partial.item_name}-${partial.effective_from}`,
    item_key: partial.item_name.trim().toLowerCase().replace(/\s+/g, ' '),
    rate_type: 'flat',
    rate: 2,
    ...partial,
  };
}

function line(item_name: string, quantity: number): CommissionLine {
  return {
    business_date: '2026-12-10',
    pos_employee_id: 'A1',
    pos_employee_name: 'ANA',
    employee_id: 'e1',
    status: 'paid',
    item_name,
    quantity,
    net_sales: 10 * quantity,
    commission_cents: 200 * quantity,
  };
}

const TODAY = '2026-12-14';

describe('buildItemRuleRows', () => {
  it('shows the version in effect today for each item', () => {
    const rows = buildItemRuleRows(
      [
        rule({ item_name: 'Sm Rnd Custom', effective_from: '2026-12-01', rate: 3 }),
        rule({ item_name: 'Sm Rnd Custom', effective_from: '2026-11-01', rate: 2 }),
      ],
      TODAY,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      itemName: 'Sm Rnd Custom',
      rateType: 'flat',
      rate: 3,
      effectiveFrom: '2026-12-01',
    });
  });

  it('skips an item whose version in effect today is off', () => {
    const rows = buildItemRuleRows(
      [
        rule({ item_name: 'Cake', effective_from: '2026-12-10', rate_type: 'off', rate: 0 }),
        rule({ item_name: 'Cake', effective_from: '2026-11-01' }),
      ],
      TODAY,
    );
    expect(rows).toEqual([]);
  });

  it('keeps the current version when a later version is in the future', () => {
    const rows = buildItemRuleRows(
      [
        rule({ item_name: 'Cake', effective_from: '2026-12-20', rate_type: 'off', rate: 0 }),
        rule({ item_name: 'Cake', effective_from: '2026-11-01', rate: 4 }),
      ],
      TODAY,
    );
    expect(rows[0]).toMatchObject({ rate: 4, effectiveFrom: '2026-11-01' });
  });

  it('shows the first future version of an item with no version in effect yet', () => {
    const rows = buildItemRuleRows(
      [rule({ item_name: 'Pie', effective_from: '2026-12-21', rate_type: 'percent', rate: 5 })],
      TODAY,
    );
    expect(rows[0]).toMatchObject({ rateType: 'percent', rate: 5, effectiveFrom: '2026-12-21' });
  });

  it('sorts the rows by item name', () => {
    const rows = buildItemRuleRows(
      [rule({ item_name: 'Pie', effective_from: '2026-12-01' }), rule({ item_name: 'cake', effective_from: '2026-12-01' })],
      TODAY,
    );
    expect(rows.map((r) => r.itemName)).toEqual(['cake', 'Pie']);
  });

  it('counts the items sold this period by the item key', () => {
    const rows = buildItemRuleRows(
      [rule({ item_name: 'Sm Rnd Custom', effective_from: '2026-12-01' })],
      TODAY,
      [line('sm  rnd custom', 2), line('Sm Rnd Custom', 3), line('Other', 9)],
    );
    expect(rows[0].soldThisPeriod).toBe(5);
  });

  it('shows a sold count of null while the period lines load', () => {
    const rows = buildItemRuleRows([rule({ item_name: 'Pie', effective_from: '2026-12-01' })], TODAY);
    expect(rows[0].soldThisPeriod).toBeNull();
  });

  it('flags a rule with no sales in the last 30 days', () => {
    const rows = buildItemRuleRows(
      [rule({ item_name: 'Pie', effective_from: '2026-10-01' }), rule({ item_name: 'Cake', effective_from: '2026-10-01' })],
      TODAY,
      [],
      [line('Cake', 1)],
    );
    expect(rows.find((r) => r.itemName === 'Pie')?.noRecentSales).toBe(true);
    expect(rows.find((r) => r.itemName === 'Cake')?.noRecentSales).toBe(false);
  });

  it('keeps the latest version date of the item, a future one included', () => {
    const rows = buildItemRuleRows(
      [
        rule({ item_name: 'Cake', effective_from: '2026-11-01', rate: 4 }),
        rule({ item_name: 'Cake', effective_from: '2026-12-21', rate: 5 }),
      ],
      TODAY,
    );
    expect(rows[0]).toMatchObject({ effectiveFrom: '2026-11-01', latestEffectiveFrom: '2026-12-21' });
  });

  it('does not flag a rule while the 30-day lines load', () => {
    const rows = buildItemRuleRows([rule({ item_name: 'Pie', effective_from: '2026-10-01' })], TODAY, []);
    expect(rows[0].noRecentSales).toBe(false);
  });
});

describe('recentSalesRange', () => {
  it('is the 30 business days that end today', () => {
    expect(recentSalesRange(TODAY)).toEqual({ start: '2026-11-15', end: TODAY });
  });
});

describe('formatRuleRate', () => {
  it('formats a flat rate as money per item', () => {
    expect(formatRuleRate('flat', 2)).toBe('$2.00 per item');
  });

  it('formats a percent rate', () => {
    expect(formatRuleRate('percent', 5.5)).toBe('5.5% of sale');
  });
});

describe('isBackdated', () => {
  it('is true only for a date before today', () => {
    expect(isBackdated('2026-12-13', TODAY)).toBe(true);
    expect(isBackdated(TODAY, TODAY)).toBe(false);
    expect(isBackdated('2026-12-15', TODAY)).toBe(false);
    expect(isBackdated('', TODAY)).toBe(false);
  });
});

describe('ruleDialogDefaults', () => {
  const row = {
    itemKey: 'pie',
    itemName: 'Pie',
    rateType: 'percent' as const,
    rate: 5,
    effectiveFrom: '2026-12-01',
    latestEffectiveFrom: '2026-12-01',
    soldThisPeriod: 0,
    noRecentSales: false,
  };

  it('starts an add with no item, a flat type and today', () => {
    expect(ruleDialogDefaults({ mode: 'add' }, TODAY)).toEqual({
      itemName: '',
      rateType: 'flat',
      rate: '',
      date: TODAY,
    });
  });

  it('starts a change with the current type and rate', () => {
    expect(ruleDialogDefaults({ mode: 'change', row }, TODAY)).toEqual({
      itemName: 'Pie',
      rateType: 'percent',
      rate: '5',
      date: TODAY,
    });
  });

  it('starts a stop with the type off', () => {
    expect(ruleDialogDefaults({ mode: 'stop', row }, TODAY)).toEqual({
      itemName: 'Pie',
      rateType: 'off',
      rate: '',
      date: TODAY,
    });
  });

  it('starts a change on today when a later version exists (D9)', () => {
    const later = { ...row, latestEffectiveFrom: '2026-12-21' };
    expect(ruleDialogDefaults({ mode: 'change', row: later }, TODAY)).toEqual({
      itemName: 'Pie',
      rateType: 'percent',
      rate: '5',
      date: TODAY,
    });
    expect(ruleDialogDefaults({ mode: 'stop', row: later }, TODAY).date).toBe(TODAY);
  });
});

describe('buildRuleDialogSave', () => {
  it('saves a valid new rule', () => {
    expect(
      buildRuleDialogSave({ itemName: 'Pie', rateType: 'flat', rate: '2.50', date: '2026-12-14' }),
    ).toEqual({
      ok: true,
      rule: { item_name: 'Pie', rate_type: 'flat', rate: 2.5, effective_from: '2026-12-14' },
    });
  });

  it('saves a stop as the type off with a rate of 0', () => {
    expect(buildRuleDialogSave({ itemName: 'Pie', rateType: 'off', rate: '', date: '2026-12-20' })).toEqual({
      ok: true,
      rule: { item_name: 'Pie', rate_type: 'off', rate: 0, effective_from: '2026-12-20' },
    });
  });

  it('needs an item', () => {
    const result = buildRuleDialogSave({ itemName: ' ', rateType: 'flat', rate: '2', date: TODAY });
    expect(result).toEqual({ ok: false, errors: { item: 'Pick an item.' } });
  });

  it('rejects an add of an item that has a current rule', () => {
    const result = buildRuleDialogSave({ itemName: 'PIE', rateType: 'flat', rate: '2', date: TODAY }, { blockedKeys: new Set(['pie']) });
    expect(result).toEqual({ ok: false, errors: { item: 'This item has a rule. Use "Change rate".' } });
  });

  it('shows the rate error', () => {
    const result = buildRuleDialogSave({ itemName: 'Pie', rateType: 'percent', rate: '101', date: TODAY });
    expect(result).toEqual({ ok: false, errors: { rate: 'Enter 100% or less.' } });
  });

  it('saves a stop before a scheduled later version', () => {
    const result = buildRuleDialogSave({ itemName: 'Pie', rateType: 'off', rate: '', date: '2026-12-14' });
    expect(result).toEqual({
      ok: true,
      rule: { item_name: 'Pie', rate_type: 'off', rate: 0, effective_from: '2026-12-14' },
    });
  });

  it('does not block an item when no blocked keys are sent', () => {
    const result = buildRuleDialogSave({ itemName: 'PIE', rateType: 'flat', rate: '2', date: TODAY });
    expect(result).toMatchObject({ ok: true });
  });

  it('needs a valid date', () => {
    const result = buildRuleDialogSave({ itemName: 'Pie', rateType: 'flat', rate: '2', date: '2026-13-01' });
    expect(result).toEqual({ ok: false, errors: { date: 'Enter a date.' } });
  });
});

describe('laterVersionDate', () => {
  it('gives the later version date when the chosen date is before it', () => {
    expect(laterVersionDate('2026-12-14', '2026-12-21')).toBe('2026-12-21');
  });

  it('gives null for the same date or a later date', () => {
    expect(laterVersionDate('2026-12-21', '2026-12-21')).toBeNull();
    expect(laterVersionDate('2026-12-22', '2026-12-21')).toBeNull();
  });

  it('gives null for a date that is not complete', () => {
    expect(laterVersionDate('', '2026-12-21')).toBeNull();
  });
});

describe('recentSalesPreviewRules', () => {
  it('sends each row rule with no date', () => {
    const rows = buildItemRuleRows(
      [rule({ item_name: 'Pie', effective_from: '2026-12-21', rate_type: 'percent', rate: 5 })],
      TODAY,
    );
    expect(recentSalesPreviewRules(rows)).toEqual([{ item_name: 'Pie', rate_type: 'percent', rate: 5 }]);
  });
});
