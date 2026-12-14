import { describe, expect, it } from 'vitest';

import type { PosLogin } from '@/hooks/useCommissions';

import { resolveLoginRow } from '@/lib/commissions/loginMatch';
import {
  buildLinkChange,
  planPeopleChange,
  sortPeopleRows,
  validateStartsOn,
} from '@/lib/commissions/peopleTab';

const TODAY = '2026-12-14';

const employees = [
  { id: 'e1', name: 'Ana Lopez', is_active: true },
  { id: 'e2', name: 'Ben Ortiz', is_active: true },
];

function login(partial: Partial<PosLogin> & Pick<PosLogin, 'pos_employee_id'>): PosLogin {
  return {
    pos_employee_name: null,
    line_count: 3,
    last_sale_date: '2026-12-10',
    employee_id: null,
    earns_commission: null,
    effective_from: null,
    ...partial,
  };
}

const linked = login({
  pos_employee_id: '7',
  pos_employee_name: 'ANA',
  employee_id: 'e1',
  earns_commission: true,
  effective_from: '-infinity',
});

describe('sortPeopleRows', () => {
  it('puts the POS names with no saved match at the top, then sorts by name', () => {
    const rows = [
      resolveLoginRow(login({ pos_employee_id: '1', pos_employee_name: 'ZED', employee_id: 'e2', effective_from: '-infinity', earns_commission: true }), employees),
      resolveLoginRow(login({ pos_employee_id: '2', pos_employee_name: 'MIA' }), employees),
      resolveLoginRow(login({ pos_employee_id: '3', pos_employee_name: 'ANA', employee_id: 'e1', effective_from: '-infinity', earns_commission: true }), employees),
      resolveLoginRow(login({ pos_employee_id: '4', pos_employee_name: 'BOB', employee_id: null, effective_from: '2026-12-01', earns_commission: true }), employees),
    ];
    expect(sortPeopleRows(rows).map((r) => r.name)).toEqual(['BOB', 'MIA', 'ANA', 'ZED']);
  });

  it('does not change the input array', () => {
    const rows = [
      resolveLoginRow(login({ pos_employee_id: '1', pos_employee_name: 'ZED' }), employees),
      resolveLoginRow(login({ pos_employee_id: '2', pos_employee_name: 'ANA' }), employees),
    ];
    sortPeopleRows(rows);
    expect(rows.map((r) => r.name)).toEqual(['ZED', 'ANA']);
  });
});

describe('planPeopleChange', () => {
  it('saves the first match at once with the first link version', () => {
    const fresh = login({ pos_employee_id: '9', pos_employee_name: 'CARL' });
    const plan = planPeopleChange(fresh, employees, { employeeId: 'e2' });
    expect(plan).toEqual({
      kind: 'save',
      link: {
        pos_employee_id: '9',
        pos_employee_name: 'CARL',
        employee_id: 'e2',
        earns_commission: true,
        effective_from: '-infinity',
      },
    });
  });

  it('saves the first switch change at once', () => {
    const fresh = login({ pos_employee_id: '9', pos_employee_name: 'CARL' });
    const plan = planPeopleChange(fresh, employees, { earnsCommission: false });
    expect(plan.kind).toBe('save');
    if (plan.kind === 'save') expect(plan.link.earns_commission).toBe(false);
  });

  it('keeps a first change with nothing to save as a draft', () => {
    const fresh = login({ pos_employee_id: '9', pos_employee_name: 'CARL' });
    expect(planPeopleChange(fresh, employees, { employeeId: null })).toEqual({ kind: 'draft' });
  });

  it('asks for "Starts on" when a saved match changes', () => {
    const plan = planPeopleChange(linked, employees, { employeeId: 'e2' });
    expect(plan.kind).toBe('ask');
    if (plan.kind === 'ask') {
      expect(plan.change.employee_id).toBe('e2');
      expect(plan.change.earns_commission).toBe(true);
      expect(plan.change.pos_employee_id).toBe('7');
    }
  });

  it('asks for "Starts on" when the switch of a saved match changes', () => {
    const plan = planPeopleChange(linked, employees, { earnsCommission: false });
    expect(plan.kind).toBe('ask');
    if (plan.kind === 'ask') expect(plan.change.earns_commission).toBe(false);
  });

  it('does nothing when the change gives the saved values', () => {
    expect(planPeopleChange(linked, employees, { employeeId: 'e1' })).toEqual({ kind: 'none' });
  });
});

describe('validateStartsOn', () => {
  it('accepts today and a date after the current version', () => {
    expect(validateStartsOn(TODAY, '-infinity')).toBeNull();
    expect(validateStartsOn('2026-12-01', '2026-12-01')).toBeNull();
  });

  it('rejects an empty or bad date', () => {
    expect(validateStartsOn('', '-infinity')).toBe('Pick a start date.');
    expect(validateStartsOn('2026-13-40', '-infinity')).toBe('Pick a start date.');
  });

  it('rejects a date before the start of the current match', () => {
    expect(validateStartsOn('2026-11-30', '2026-12-01')).toBe(
      'Pick Dec 1, 2026 or later. The current setting starts on that date.',
    );
  });
});

describe('buildLinkChange', () => {
  it('writes the picked date as the new version', () => {
    const plan = planPeopleChange(linked, employees, { employeeId: 'e2' });
    if (plan.kind !== 'ask') throw new Error('expected ask');
    expect(buildLinkChange(plan.change, TODAY)).toEqual({
      pos_employee_id: '7',
      pos_employee_name: 'ANA',
      employee_id: 'e2',
      earns_commission: true,
      effective_from: TODAY,
    });
  });
});
