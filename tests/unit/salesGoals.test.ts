import { describe, it, expect } from 'vitest';
import {
  goalPosLabel,
  paceStatus,
  formatGoalHeadline,
  formatSecondaryLine,
  validateGoalForm,
  mergeItemOptions,
  filterItemOptions,
  periodLabel,
  resolveGoalTimeZone,
  type SalesGoalProgress,
  type SalesGoalPeriodProgress,
  type GoalFormValues,
  type ItemOption,
} from '@/lib/salesGoals';

function period(overrides: Partial<SalesGoalPeriodProgress> = {}): SalesGoalPeriodProgress {
  return {
    start: '2026-12-01',
    end: '2026-12-31',
    is_current: true,
    units: 412,
    total_units: 5120,
    target_units: 1000,
    share_pct: 8.0,
    met: false,
    days_elapsed: 12,
    days_total: 31,
    expected_units: 387.1,
    ...overrides,
  };
}

function goal(overrides: Partial<SalesGoalProgress> = {}): SalesGoalProgress {
  return {
    id: 'g1',
    updated_at: '2026-12-10T15:04:05.123456+00:00',
    name: 'Waffle bowls',
    item_names: ['Waffle Bowl'],
    pos_system: null,
    target_type: 'units',
    target_value: 1000,
    period: 'month',
    periods: [period()],
    ...overrides,
  };
}

function percentGoal(periodOverrides: Partial<SalesGoalPeriodProgress> = {}): SalesGoalProgress {
  return goal({
    target_type: 'percent',
    target_value: 15,
    periods: [period({ target_units: 768, expected_units: null, ...periodOverrides })],
  });
}

describe('goalPosLabel', () => {
  it('maps each known POS value to its label', () => {
    expect(goalPosLabel('focus')).toBe('Focus');
    expect(goalPosLabel('shift4')).toBe('Shift4');
    expect(goalPosLabel('toast')).toBe('Toast');
    expect(goalPosLabel('square')).toBe('Square');
    expect(goalPosLabel('clover')).toBe('Clover');
    expect(goalPosLabel('revel')).toBe('Revel');
    expect(goalPosLabel('resy')).toBe('Resy');
    expect(goalPosLabel('manual')).toBe('Manual');
    expect(goalPosLabel('manual_upload')).toBe('Upload');
  });

  it('shows an unknown value as is', () => {
    expect(goalPosLabel('lightspeed')).toBe('lightspeed');
  });

  it('shows "All POS" for null', () => {
    expect(goalPosLabel(null)).toBe('All POS');
  });
});

describe('paceStatus', () => {
  it('returns met when the current period is met', () => {
    const status = paceStatus(goal({ periods: [period({ units: 1000, met: true })] }));
    expect(status).toEqual({ kind: 'met', text: 'Goal met' });
  });

  it('returns on pace when units reach the expected units', () => {
    const status = paceStatus(goal({ periods: [period({ units: 400, expected_units: 387.1 })] }));
    expect(status).toEqual({ kind: 'on_pace', text: 'On pace' });
  });

  it('returns on pace when units equal the expected units', () => {
    const status = paceStatus(goal({ periods: [period({ units: 0, expected_units: 0 })] }));
    expect(status).toEqual({ kind: 'on_pace', text: 'On pace' });
  });

  it('returns behind with the missing units rounded up', () => {
    const status = paceStatus(goal({ periods: [period({ units: 380, expected_units: 386.2 })] }));
    expect(status).toEqual({ kind: 'behind', text: 'Behind pace by 7 units', unitsBehind: 7 });
  });

  it('uses the singular unit for 1 unit behind', () => {
    const status = paceStatus(goal({ periods: [period({ units: 386, expected_units: 386.5 })] }));
    expect(status).toEqual({ kind: 'behind', text: 'Behind pace by 1 unit', unitsBehind: 1 });
  });

  it('formats a large behind count with a thousands separator', () => {
    const status = paceStatus(goal({ periods: [period({ units: 0, expected_units: 1234 })] }));
    expect(status?.text).toBe('Behind pace by 1,234 units');
  });

  it('returns on target for a met percent goal', () => {
    expect(paceStatus(percentGoal({ met: true }))).toEqual({ kind: 'on_target', text: 'On target' });
  });

  it('returns below target for a percent goal that is not met', () => {
    expect(paceStatus(percentGoal({ met: false }))).toEqual({
      kind: 'below_target',
      text: 'Below target',
    });
  });

  it('returns null when there is no current period', () => {
    expect(paceStatus(goal({ periods: [] }))).toBeNull();
    expect(paceStatus(goal({ periods: [period({ is_current: false })] }))).toBeNull();
  });
});

describe('formatGoalHeadline', () => {
  it('formats a units goal', () => {
    expect(formatGoalHeadline(goal(), period())).toBe('412 / 1,000 units');
  });

  it('formats a percent goal with one decimal for the share', () => {
    const g = percentGoal();
    expect(formatGoalHeadline(g, g.periods[0])).toBe('8.0% / 15% of units');
  });

  it('shows 0.0% when the share is null', () => {
    const g = percentGoal({ share_pct: null, total_units: 0 });
    expect(formatGoalHeadline(g, g.periods[0])).toBe('0.0% / 15% of units');
  });

  it('keeps a fractional percent target', () => {
    const g = goal({ target_type: 'percent', target_value: 12.5 });
    expect(formatGoalHeadline(g, period({ share_pct: 3 }))).toBe('3.0% / 12.5% of units');
  });
});

describe('formatSecondaryLine', () => {
  it('shows the share for a units goal', () => {
    expect(formatSecondaryLine(goal(), period())).toBe('8.0% of all units');
  });

  it('shows 0.0% for a units goal with no total units', () => {
    expect(formatSecondaryLine(goal(), period({ share_pct: null, total_units: 0 }))).toBe(
      '0.0% of all units',
    );
  });

  it('shows the units needed for a percent goal', () => {
    const g = percentGoal();
    expect(formatSecondaryLine(g, g.periods[0])).toBe('412 of 768 units needed');
  });

  it('formats large numbers with separators for a percent goal', () => {
    const g = percentGoal({ units: 1412, target_units: 2768 });
    expect(formatSecondaryLine(g, g.periods[0])).toBe('1,412 of 2,768 units needed');
  });
});

describe('validateGoalForm', () => {
  const valid: GoalFormValues = {
    name: 'Waffle bowls',
    itemNames: ['Waffle Bowl'],
    targetType: 'units',
    targetValue: '1000',
    period: 'month',
  };

  it('returns no errors for a valid form', () => {
    expect(validateGoalForm(valid)).toEqual({});
  });

  it('requires a name', () => {
    expect(validateGoalForm({ ...valid, name: '   ' }).name).toBe('Enter a name.');
  });

  it('limits the name to 80 characters', () => {
    expect(validateGoalForm({ ...valid, name: 'a'.repeat(80) }).name).toBeUndefined();
    expect(validateGoalForm({ ...valid, name: 'a'.repeat(81) }).name).toBe(
      'Use 80 characters or fewer.',
    );
  });

  it('counts the trimmed name for the limit', () => {
    expect(validateGoalForm({ ...valid, name: `  ${'a'.repeat(80)}  ` }).name).toBeUndefined();
  });

  it('requires at least one item', () => {
    expect(validateGoalForm({ ...valid, itemNames: [] }).items).toBe('Select at least one item.');
  });

  it('limits the items to 50', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `Item ${i}`);
    expect(validateGoalForm({ ...valid, itemNames: fifty }).items).toBeUndefined();
    expect(validateGoalForm({ ...valid, itemNames: [...fifty, 'Item 50'] }).items).toBe(
      'Select 50 items or fewer.',
    );
  });

  it('requires a goal type', () => {
    expect(validateGoalForm({ ...valid, targetType: '' }).targetType).toBe('Select a goal type.');
  });

  it('requires a target', () => {
    expect(validateGoalForm({ ...valid, targetValue: '' }).target).toBe('Enter a target.');
    expect(validateGoalForm({ ...valid, targetValue: 'abc' }).target).toBe('Enter a target.');
  });

  it('requires a whole number of 1 or more for a units goal', () => {
    expect(validateGoalForm({ ...valid, targetValue: '1' }).target).toBeUndefined();
    expect(validateGoalForm({ ...valid, targetValue: '0' }).target).toBe(
      'Enter a whole number of 1 or more.',
    );
    expect(validateGoalForm({ ...valid, targetValue: '2.5' }).target).toBe(
      'Enter a whole number of 1 or more.',
    );
    expect(validateGoalForm({ ...valid, targetValue: '-3' }).target).toBe(
      'Enter a whole number of 1 or more.',
    );
  });

  it('requires 0.1 to 100 for a percent goal', () => {
    const pct = { ...valid, targetType: 'percent' as const };
    expect(validateGoalForm({ ...pct, targetValue: '0.1' }).target).toBeUndefined();
    expect(validateGoalForm({ ...pct, targetValue: '100' }).target).toBeUndefined();
    expect(validateGoalForm({ ...pct, targetValue: '12.5' }).target).toBeUndefined();
    expect(validateGoalForm({ ...pct, targetValue: '0.05' }).target).toBe(
      'Enter a percent from 0.1 to 100.',
    );
    expect(validateGoalForm({ ...pct, targetValue: '100.1' }).target).toBe(
      'Enter a percent from 0.1 to 100.',
    );
  });

  it('limits a units goal to the numeric(12,2) range', () => {
    expect(validateGoalForm({ ...valid, targetValue: '9999999999' }).target).toBeUndefined();
    expect(validateGoalForm({ ...valid, targetValue: '10000000000' }).target).toBe(
      'Enter 9,999,999,999 or less.',
    );
  });

  it('limits a percent goal to 2 decimals', () => {
    const pct = { ...valid, targetType: 'percent' as const };
    expect(validateGoalForm({ ...pct, targetValue: '12.34' }).target).toBeUndefined();
    expect(validateGoalForm({ ...pct, targetValue: '0.29' }).target).toBeUndefined();
    expect(validateGoalForm({ ...pct, targetValue: '12.345' }).target).toBe('Use 2 decimals or fewer.');
  });

  it('does not check the target range without a goal type', () => {
    expect(validateGoalForm({ ...valid, targetType: '', targetValue: '2.5' }).target).toBeUndefined();
  });

  it('requires a period', () => {
    expect(validateGoalForm({ ...valid, period: '' }).period).toBe('Select a period.');
  });
});

describe('mergeItemOptions', () => {
  const rows = [
    { item_name: 'Waffle Bowl', pos_system: 'toast', units: 300 },
    { item_name: 'Cone', pos_system: 'toast', units: 200 },
    { item_name: 'Waffle Bowl', pos_system: 'focus', units: 150 },
    { item_name: 'Sundae', pos_system: 'focus', units: 100 },
  ];

  it('groups the same name across POS systems and sums units', () => {
    const merged = mergeItemOptions(rows, []);
    expect(merged[0]).toEqual<ItemOption>({
      name: 'Waffle Bowl',
      units: 450,
      posSystems: ['toast', 'focus'],
      hasSales: true,
    });
  });

  it('keeps the order of first appearance', () => {
    expect(mergeItemOptions(rows, []).map((o) => o.name)).toEqual(['Waffle Bowl', 'Cone', 'Sundae']);
  });

  it('adds saved items with no sales at the end', () => {
    const merged = mergeItemOptions(rows, ['Cone', 'Old Item']);
    expect(merged.map((o) => o.name)).toEqual(['Waffle Bowl', 'Cone', 'Sundae', 'Old Item']);
    expect(merged[3]).toEqual<ItemOption>({
      name: 'Old Item',
      units: 0,
      posSystems: [],
      hasSales: false,
    });
  });

  it('does not repeat a POS system or keep a null POS', () => {
    const merged = mergeItemOptions(
      [
        { item_name: 'Cone', pos_system: 'toast', units: 1 },
        { item_name: 'Cone', pos_system: 'toast', units: 2 },
        { item_name: 'Cone', pos_system: null, units: 3 },
      ],
      [],
    );
    expect(merged).toEqual([{ name: 'Cone', units: 6, posSystems: ['toast'], hasSales: true }]);
  });

  it('returns an empty list for no rows and no saved items', () => {
    expect(mergeItemOptions([], [])).toEqual([]);
  });
});

describe('filterItemOptions', () => {
  const options: ItemOption[] = Array.from({ length: 150 }, (_, i) => ({
    name: i % 2 === 0 ? `Waffle ${i}` : `Cone ${i}`,
    units: 150 - i,
    posSystems: ['toast'],
    hasSales: true,
  }));

  it('matches a case-insensitive substring', () => {
    const result = filterItemOptions(options, 'cONE 1');
    expect(result.items.every((o) => o.name.toLowerCase().includes('cone 1'))).toBe(true);
    expect(result.items[0].name).toBe('Cone 1');
    expect(result.hasMore).toBe(false);
  });

  it('ignores spaces around the query', () => {
    expect(filterItemOptions(options, '  Waffle 0  ').items[0].name).toBe('Waffle 0');
  });

  it('shows at most 100 matches and reports more', () => {
    const result = filterItemOptions(options, '');
    expect(result.items).toHaveLength(100);
    expect(result.items[0].name).toBe('Waffle 0');
    expect(result.hasMore).toBe(true);
  });

  it('does not report more at exactly 100 matches', () => {
    const result = filterItemOptions(options.slice(0, 100), '');
    expect(result.items).toHaveLength(100);
    expect(result.hasMore).toBe(false);
  });

  it('returns no items when nothing matches', () => {
    expect(filterItemOptions(options, 'pizza')).toEqual({ items: [], hasMore: false });
  });
});

describe('periodLabel', () => {
  it('shows a week as a date range', () => {
    expect(periodLabel('week', '2026-12-07', '2026-12-13')).toBe('Dec 7 – Dec 13');
  });

  it('shows a week across a year end', () => {
    expect(periodLabel('week', '2026-12-28', '2027-01-03')).toBe('Dec 28 – Jan 3');
  });

  it('shows a month as the month name and year', () => {
    expect(periodLabel('month', '2026-11-01', '2026-11-30')).toBe('November 2026');
  });
});

describe('resolveGoalTimeZone', () => {
  it('keeps a valid zone', () => {
    expect(resolveGoalTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(resolveGoalTimeZone('Asia/Tokyo')).toBe('Asia/Tokyo');
  });

  it('falls back to America/Chicago for an empty or missing zone', () => {
    expect(resolveGoalTimeZone('')).toBe('America/Chicago');
    expect(resolveGoalTimeZone(null)).toBe('America/Chicago');
    expect(resolveGoalTimeZone(undefined)).toBe('America/Chicago');
  });

  it('falls back to America/Chicago for an invalid zone', () => {
    expect(resolveGoalTimeZone('Not/AZone')).toBe('America/Chicago');
  });
});
