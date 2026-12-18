import { describe, expect, it } from 'vitest';

import type { CommissionLine, CommissionLinesResult } from '@/hooks/useCommissions';

import { buildCommissionPayouts, countUnmatchedNames } from '@/lib/commissions/commissionPayouts';

function line(partial: Partial<CommissionLine>): CommissionLine {
  return {
    business_date: '2026-12-01',
    pos_system: 'focus',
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

function result(lines: CommissionLine[]): CommissionLinesResult {
  const sum = (status: CommissionLine['status']) =>
    lines.filter((l) => l.status === status).reduce((s, l) => s + l.commission_cents, 0);
  return {
    enabled: true,
    focus_connected: true,
    focus_item_feed: true,
    lines,
    totals: {
      paid_cents: sum('paid'),
      unmatched_cents: sum('unmatched'),
      excluded_cents: sum('excluded'),
      unknown_login_cents: sum('unknown_login'),
    },
  };
}

const names = new Map([
  ['emp-ana', 'Ana Ruiz'],
  ['emp-mike', 'Mike Lee'],
]);

describe('buildCommissionPayouts', () => {
  it('returns no rows, no groups and zero totals without a result', () => {
    const payouts = buildCommissionPayouts(undefined, names);
    expect(payouts.rows).toEqual([]);
    expect(payouts.groups).toEqual([]);
    expect(payouts.totals).toEqual({ quantity: 0, netSalesCents: 0, cents: 0 });
    expect(payouts.unmatchedNames).toBe(0);
    expect(payouts.unmatchedCents).toBe(0);
  });

  it('makes one row for each paid employee and sums the days and items', () => {
    const payouts = buildCommissionPayouts(
      result([
        line({ business_date: '2026-12-01', quantity: 2, net_sales: 20.1, commission_cents: 400 }),
        line({ business_date: '2026-12-02', quantity: 1, net_sales: 10.2, commission_cents: 200 }),
        line({ item_name: 'Lg Rnd Custom', quantity: 3, net_sales: 45, commission_cents: 1200 }),
        line({
          employee_id: 'emp-mike',
          pos_employee_id: '4',
          pos_employee_name: 'MIKE',
          quantity: 1,
          net_sales: 10,
          commission_cents: 200,
        }),
      ]),
      names,
    );

    expect(payouts.rows.map((r) => r.name)).toEqual(['Ana Ruiz', 'Mike Lee']);
    const ana = payouts.rows[0];
    expect(ana.key).toBe('emp-ana');
    expect(ana.quantity).toBe(6);
    expect(ana.netSalesCents).toBe(7530);
    expect(ana.cents).toBe(1800);
    // The items show the largest payout first.
    expect(ana.items).toEqual([
      { itemName: 'Lg Rnd Custom', quantity: 3, netSalesCents: 4500, cents: 1200 },
      { itemName: 'Sm Rnd Custom', quantity: 3, netSalesCents: 3030, cents: 600 },
    ]);
    expect(payouts.totals).toEqual({ quantity: 7, netSalesCents: 8530, cents: 2000 });
  });

  it('merges two POS logins of one employee into one row', () => {
    const payouts = buildCommissionPayouts(
      result([
        line({ pos_employee_id: '17', commission_cents: 200 }),
        line({ pos_employee_id: '18', pos_employee_name: 'ANA2', commission_cents: 300 }),
      ]),
      names,
    );
    expect(payouts.rows).toHaveLength(1);
    expect(payouts.rows[0].cents).toBe(500);
    expect(payouts.rows[0].items).toHaveLength(1);
  });

  it('uses a fallback name for a paid employee that is not in the list', () => {
    const payouts = buildCommissionPayouts(result([line({ employee_id: 'emp-gone' })]), names);
    expect(payouts.rows[0].name).toBe('Unknown employee');
  });

  it('folds the lines that are not paid into groups in the D9 order', () => {
    const payouts = buildCommissionPayouts(
      result([
        line({ status: 'unknown_login', pos_employee_id: null, pos_employee_name: null, employee_id: null, commission_cents: 100 }),
        line({ status: 'unmatched', pos_employee_id: '9', pos_employee_name: 'JO', employee_id: null, commission_cents: 300 }),
        line({ status: 'unmatched', pos_employee_id: '8', pos_employee_name: 'LEE', employee_id: null, commission_cents: 500 }),
        line({ status: 'unmatched', pos_employee_id: '9', pos_employee_name: 'JO', employee_id: null, item_name: 'Lg Rnd Custom', commission_cents: 400 }),
        line({ status: 'excluded', employee_id: 'emp-mike', pos_employee_id: '4', pos_employee_name: 'MIKE', commission_cents: 200 }),
      ]),
      names,
    );

    expect(payouts.rows).toEqual([]);
    expect(payouts.groups.map((g) => g.status)).toEqual(['excluded', 'unmatched', 'unknown_login']);

    const [excluded, unmatched, unknown] = payouts.groups;
    expect(excluded.label).toBe('Not paid: turned off for this person');
    expect(excluded.rows.map((r) => r.name)).toEqual(['Mike Lee']);
    expect(excluded.cents).toBe(200);

    expect(unmatched.label).toBe('No match');
    // POS names show with the POS id. The largest amount shows first.
    expect(unmatched.rows.map((r) => r.name)).toEqual(['JO · Focus #9', 'LEE · Focus #8']);
    expect(unmatched.rows[0].cents).toBe(700);
    expect(unmatched.cents).toBe(1200);

    expect(unknown.label).toBe('Seller not known');
    expect(unknown.description).toBe('Your POS sent no seller for these sales.');
    expect(unknown.rows).toHaveLength(1);
    expect(unknown.cents).toBe(100);

    expect(payouts.unmatchedNames).toBe(2);
    expect(payouts.unmatchedCents).toBe(1200);
    // The totals row counts only the paid rows.
    expect(payouts.totals.cents).toBe(0);
  });

  it('leaves out a group with no lines', () => {
    const payouts = buildCommissionPayouts(
      result([line({}), line({ status: 'excluded', employee_id: 'emp-mike', pos_employee_id: '4' })]),
      names,
    );
    expect(payouts.groups.map((g) => g.status)).toEqual(['excluded']);
  });

  it('takes the paid and unmatched totals from the RPC totals', () => {
    const data = result([line({ commission_cents: 200 })]);
    data.totals.paid_cents = 250;
    data.totals.unmatched_cents = 900;
    const payouts = buildCommissionPayouts(data, names);
    expect(payouts.totals.cents).toBe(250);
    expect(payouts.unmatchedCents).toBe(900);
  });
});

describe('two POS systems with the same id', () => {
  it('counts two unmatched names and keeps two row keys', () => {
    const lines = [
      line({ status: 'unmatched', employee_id: null }),
      line({ status: 'unmatched', employee_id: null, pos_system: 'toast' }),
    ];
    expect(countUnmatchedNames(lines)).toBe(2);
    const payouts = buildCommissionPayouts(result(lines), new Map());
    const keys = payouts.groups.flatMap((g) => g.rows.map((r) => r.key));
    expect(new Set(keys).size).toBe(2);
  });
});
