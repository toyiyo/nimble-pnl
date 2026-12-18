import { describe, it, expect, vi } from 'vitest';

import type { PosLogin } from '@/hooks/useCommissions';

import {
  FIRST_LINK_VERSION,
  confirmAllTargets,
  employeeOptionsByLogin,
  employeeOptionsForLogin,
  linkInputForRow,
  loginDisplayName,
  resolveLoginRow,
  knownLogins,
  saveInOneBatchOrEach,
} from '@/lib/commissions/loginMatch';
import { CommissionSaveConflictError } from '@/lib/commissions/versionGuard';

const employees = [
  { id: 'e-ana', name: 'Ana Ruiz', is_active: true },
  { id: 'e-mike1', name: 'Mike Lee', is_active: true },
  { id: 'e-mike2', name: 'Mike Stone', is_active: true },
  { id: 'e-old', name: 'Olga Ortiz', is_active: false },
];

function login(overrides: Partial<PosLogin> = {}): PosLogin {
  return {
    pos_system: 'focus',
    pos_employee_id: '17',
    pos_employee_name: 'ANA',
    line_count: 12,
    last_sale_date: '2026-12-10',
    employee_id: null,
    earns_commission: null,
    effective_from: null,
    ...overrides,
  };
}

describe('loginDisplayName', () => {
  it('uses the POS name', () => {
    expect(loginDisplayName(login())).toBe('ANA');
  });

  it('falls back to the Focus login id when the POS sent no name', () => {
    expect(loginDisplayName(login({ pos_employee_name: null }))).toBe('Focus #17');
    expect(loginDisplayName(login({ pos_employee_name: '  ' }))).toBe('Focus #17');
  });
});

describe('resolveLoginRow: a login with no link', () => {
  it('selects the suggestion and marks the row as not saved', () => {
    const row = resolveLoginRow(login(), employees);
    expect(row.suggestedEmployeeId).toBe('e-ana');
    expect(row.employeeId).toBe('e-ana');
    expect(row.earnsCommission).toBe(true);
    expect(row.isSaved).toBe(false);
    expect(row.showSuggested).toBe(true);
    expect(row.canConfirm).toBe(true);
  });

  it('has no suggestion when two employees match', () => {
    const row = resolveLoginRow(login({ pos_employee_id: '4', pos_employee_name: 'MIKE' }), employees);
    expect(row.suggestedEmployeeId).toBeNull();
    expect(row.employeeId).toBeNull();
    expect(row.showSuggested).toBe(false);
    expect(row.canConfirm).toBe(false);
  });

  it('uses the draft employee in place of the suggestion', () => {
    const row = resolveLoginRow(login(), employees, { employeeId: 'e-mike1' });
    expect(row.employeeId).toBe('e-mike1');
    expect(row.showSuggested).toBe(false);
    expect(row.canConfirm).toBe(true);
  });

  it('lets the manager confirm an excluded login with no employee', () => {
    const row = resolveLoginRow(login({ pos_employee_name: 'MIKE' }), employees, { earnsCommission: false });
    expect(row.employeeId).toBeNull();
    expect(row.earnsCommission).toBe(false);
    expect(row.canConfirm).toBe(true);
  });
});

describe('resolveLoginRow: a login with a saved link', () => {
  const saved = login({ employee_id: 'e-ana', earns_commission: true, effective_from: '-infinity' });

  it('shows the saved employee and no suggestion', () => {
    const row = resolveLoginRow(saved, employees);
    expect(row.employeeId).toBe('e-ana');
    expect(row.suggestedEmployeeId).toBeNull();
    expect(row.isSaved).toBe(true);
    expect(row.showSuggested).toBe(false);
    expect(row.canConfirm).toBe(false);
  });

  it('is not saved after the switch changes', () => {
    const row = resolveLoginRow(saved, employees, { earnsCommission: false });
    expect(row.earnsCommission).toBe(false);
    expect(row.isSaved).toBe(false);
    expect(row.canConfirm).toBe(true);
  });

  it('keeps a saved unmatch (employee_id NULL)', () => {
    const row = resolveLoginRow(
      login({ employee_id: null, earns_commission: true, effective_from: '-infinity' }),
      employees,
    );
    expect(row.employeeId).toBeNull();
    expect(row.isSaved).toBe(true);
  });

  it('treats a NULL earns_commission as true', () => {
    const row = resolveLoginRow(login({ employee_id: 'e-ana', effective_from: '-infinity' }), employees);
    expect(row.earnsCommission).toBe(true);
    expect(row.isSaved).toBe(true);
  });
});

describe('linkInputForRow', () => {
  it('writes the first version (-infinity) for a login with no link (D2, U9)', () => {
    const row = resolveLoginRow(login(), employees);
    expect(linkInputForRow(row)).toEqual({
      pos_system: 'focus',
      pos_employee_id: '17',
      pos_employee_name: 'ANA',
      employee_id: 'e-ana',
      earns_commission: true,
      effective_from: FIRST_LINK_VERSION,
    });
    expect(FIRST_LINK_VERSION).toBe('-infinity');
  });

  it('replaces the current version of a login that has a link', () => {
    const row = resolveLoginRow(
      login({ employee_id: 'e-ana', earns_commission: true, effective_from: '2026-12-07' }),
      employees,
      { employeeId: 'e-mike1' },
    );
    expect(linkInputForRow(row)).toMatchObject({ employee_id: 'e-mike1', effective_from: '2026-12-07' });
  });
});

describe('confirmAllTargets', () => {
  it('returns each unsaved row that still shows its suggestion', () => {
    const rows = [
      resolveLoginRow(login(), employees),
      resolveLoginRow(login({ pos_employee_id: '4', pos_employee_name: 'MIKE' }), employees),
      resolveLoginRow(login({ pos_employee_id: '9', pos_employee_name: 'Mike Lee' }), employees, { employeeId: 'e-ana' }),
      resolveLoginRow(
        login({ pos_employee_id: '5', pos_employee_name: 'ANA', employee_id: 'e-ana', earns_commission: true, effective_from: '-infinity' }),
        employees,
      ),
    ];
    expect(confirmAllTargets(rows).map((r) => r.login.pos_employee_id)).toEqual(['17']);
  });
});

describe('employeeOptionsForLogin', () => {
  it('lists the active employees', () => {
    expect(employeeOptionsForLogin(employees, null).map((o) => o.id)).toEqual(['e-ana', 'e-mike1', 'e-mike2']);
  });

  it('adds a linked inactive employee with "(inactive)"', () => {
    const options = employeeOptionsForLogin(employees, 'e-old');
    expect(options.map((o) => o.id)).toEqual(['e-ana', 'e-mike1', 'e-mike2', 'e-old']);
    expect(options[3]).toEqual({ id: 'e-old', label: 'Olga Ortiz (inactive)' });
    expect(options[0]).toEqual({ id: 'e-ana', label: 'Ana Ruiz' });
  });
});

describe('employeeOptionsByLogin', () => {
  it('shares one active list between rows with no inactive link', () => {
    const rows = [
      resolveLoginRow(login({ pos_employee_id: '17' }), employees),
      resolveLoginRow(login({ pos_employee_id: '18', pos_employee_name: 'ZED' }), employees),
    ];
    const byLogin = employeeOptionsByLogin(employees, rows);
    expect(byLogin.get('focus:17')).toBe(byLogin.get('focus:18'));
    expect(byLogin.get('focus:17')?.map((o) => o.id)).toEqual(['e-ana', 'e-mike1', 'e-mike2']);
  });

  it('gives a row linked to an inactive employee its own list with that employee', () => {
    const linked = resolveLoginRow(
      login({ pos_employee_id: '20', employee_id: 'e-old', earns_commission: true, effective_from: FIRST_LINK_VERSION }),
      employees,
    );
    const open = resolveLoginRow(login({ pos_employee_id: '17' }), employees);
    const byLogin = employeeOptionsByLogin(employees, [linked, open]);
    expect(byLogin.get('focus:20')).not.toBe(byLogin.get('focus:17'));
    expect(byLogin.get('focus:20')?.at(-1)).toEqual({ id: 'e-old', label: 'Olga Ortiz (inactive)' });
  });
});

describe('saveInOneBatchOrEach', () => {
  const keyOf = (item: string) => item;

  it('saves all items in one call when the call works', async () => {
    const save = vi.fn(async () => undefined);
    await expect(saveInOneBatchOrEach(['a', 'b', 'c'], save, keyOf)).resolves.toEqual({
      saved: ['a', 'b', 'c'],
      conflict: null,
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(['a', 'b', 'c']);
  });

  it('saves each item by itself when the batch fails, so one bad item does not stop the others', async () => {
    const save = vi.fn(async (batch: string[]) => {
      if (batch.includes('bad')) throw new Error('reject');
    });
    await expect(saveInOneBatchOrEach(['a', 'bad', 'c'], save, keyOf)).resolves.toEqual({
      saved: ['a', 'c'],
      conflict: null,
    });
    expect(save.mock.calls.map(([batch]) => batch)).toEqual([['a', 'bad', 'c'], ['a'], ['bad'], ['c']]);
  });

  it('gives a batch conflict with the other items as saved, and does not save each item again', async () => {
    const conflict = new CommissionSaveConflictError(['b'], ['B']);
    const save = vi.fn(async () => {
      throw conflict;
    });
    await expect(saveInOneBatchOrEach(['a', 'b', 'c'], save, keyOf)).resolves.toEqual({
      saved: ['a', 'c'],
      conflict,
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps the conflicts of the one-by-one saves after a batch failure', async () => {
    const save = vi.fn(async (batch: string[]) => {
      if (batch.length > 1) throw new Error('network');
      if (batch[0] === 'b') throw new CommissionSaveConflictError(['b'], ['B']);
      if (batch[0] === 'd') throw new CommissionSaveConflictError(['d'], ['D']);
    });
    const result = await saveInOneBatchOrEach(['a', 'b', 'c', 'd'], save, keyOf);
    expect(result.saved).toEqual(['a', 'c']);
    expect(result.conflict).toBeInstanceOf(CommissionSaveConflictError);
    expect(result.conflict?.keys).toEqual(['b', 'd']);
    expect(result.conflict?.message).toContain('changed B, D.');
  });

  it('does not save a single item a second time when it fails', async () => {
    const save = vi.fn(async () => {
      throw new Error('reject');
    });
    await expect(saveInOneBatchOrEach(['a'], save, keyOf)).resolves.toEqual({ saved: [], conflict: null });
    expect(save).toHaveBeenCalledTimes(1);
  });
});


describe('knownLogins', () => {
  it('uses the draft snapshot, so a refetch during the edit does not change what the save guard saw', () => {
    const seen = login({ pos_employee_id: '17' });
    // After a refetch, another manager's link shows on the row.
    const refetched = login({ pos_employee_id: '17', employee_id: 'e-mike1', earns_commission: true, effective_from: '-infinity' });
    const other = login({ pos_employee_id: '20', pos_employee_name: 'OLGA' });
    const rows = [resolveLoginRow(refetched, employees), resolveLoginRow(other, employees)];
    expect(knownLogins(rows, { 'focus:17': { employeeId: 'e-ana', seen } })).toEqual([seen, other]);
  });
});

describe('two POS systems with the same id', () => {
  const toast = () => login({ pos_system: 'toast', pos_employee_name: 'ANA T' });
  it('keeps two entries in knownLogins and employeeOptionsByLogin', () => {
    const rows = [resolveLoginRow(login(), employees), resolveLoginRow(toast(), employees)];
    expect(knownLogins(rows, {})).toHaveLength(2);
    expect(employeeOptionsByLogin(employees, rows).size).toBe(2);
  });
  it('shows the Toast tag when the POS sends no name', () => {
    const row = resolveLoginRow(login({ pos_system: 'toast', pos_employee_id: '1a2b3c4d-5e6f', pos_employee_name: null }), employees);
    expect(row.name).toBe('Toast server 1a2b3c4d');
  });
});
