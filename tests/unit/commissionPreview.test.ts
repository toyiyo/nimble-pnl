import { describe, expect, it } from 'vitest';

import type { CommissionLine, CommissionLinesResult } from '@/hooks/useCommissions';

import { summarizeCommissionPreview } from '@/lib/commissions/commissionPreview';

function line(partial: Partial<CommissionLine>): CommissionLine {
  return {
    business_date: '2026-12-01',
    pos_employee_id: '17',
    pos_employee_name: 'ANA',
    employee_id: 'emp-ana',
    status: 'paid',
    item_name: 'Sm Rnd Custom',
    quantity: 1,
    net_sales: 10,
    commission_cents: 200,
    ...partial,
  };
}

function result(lines: CommissionLine[], unmatchedCents = 0): CommissionLinesResult {
  return {
    enabled: true,
    focus_connected: true,
    focus_item_feed: true,
    lines,
    totals: {
      paid_cents: lines.filter((l) => l.status === 'paid').reduce((s, l) => s + l.commission_cents, 0),
      unmatched_cents: unmatchedCents,
      excluded_cents: 0,
      unknown_login_cents: 0,
    },
  };
}

const names = new Map([
  ['emp-ana', 'Ana Ruiz'],
  ['emp-mike', 'Mike Lee'],
]);

describe('summarizeCommissionPreview', () => {
  it('groups paid lines by employee, with the largest payout first', () => {
    const summary = summarizeCommissionPreview(
      result([
        line({ quantity: 3, commission_cents: 600 }),
        line({ item_name: 'Lg Sq', quantity: 2, commission_cents: 500 }),
        line({ employee_id: 'emp-mike', pos_employee_id: '4', quantity: 10, commission_cents: 2000 }),
      ]),
      names,
    );
    expect(summary.totalCents).toBe(3100);
    expect(summary.people).toEqual([
      { employeeId: 'emp-mike', name: 'Mike Lee', items: 10, cents: 2000 },
      { employeeId: 'emp-ana', name: 'Ana Ruiz', items: 5, cents: 1100 },
    ]);
  });

  it('counts the POS names with no match and their commission', () => {
    const summary = summarizeCommissionPreview(
      result(
        [
          line({ status: 'unmatched', employee_id: null, pos_employee_id: '9', commission_cents: 1200 }),
          line({ status: 'unmatched', employee_id: null, pos_employee_id: '9', commission_cents: 800 }),
          line({ status: 'unmatched', employee_id: null, pos_employee_id: '12', commission_cents: 1200 }),
        ],
        3200,
      ),
      names,
    );
    expect(summary.people).toEqual([]);
    expect(summary.totalCents).toBe(0);
    expect(summary.unmatchedNames).toBe(2);
    expect(summary.unmatchedCents).toBe(3200);
  });

  it('shows a fallback name for an employee that is not in the list', () => {
    const summary = summarizeCommissionPreview(result([line({ employee_id: 'emp-gone' })]), names);
    expect(summary.people[0].name).toBe('Unknown employee');
  });

  it('gives an empty summary for no result', () => {
    expect(summarizeCommissionPreview(undefined, names)).toEqual({
      totalCents: 0,
      people: [],
      unmatchedNames: 0,
      unmatchedCents: 0,
    });
  });
});
