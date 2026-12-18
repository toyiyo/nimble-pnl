import { describe, it, expect } from 'vitest';

import type { CommissionRule, PosLogin } from '@/hooks/useCommissions';

import {
  CommissionSaveConflictError,
  seenLinkVersion,
  seenRuleVersion,
} from '@/lib/commissions/versionGuard';

const rule = (over: Partial<CommissionRule>): CommissionRule => ({
  id: 'r-1',
  item_name: 'Sm Rnd Custom',
  item_key: 'sm rnd custom',
  rate_type: 'flat',
  rate: 3,
  effective_from: '2026-12-07',
  ...over,
});

const login = (over: Partial<PosLogin>): PosLogin => ({
  pos_system: 'focus',
  pos_employee_id: '17',
  pos_employee_name: 'ANA',
  line_count: 4,
  last_sale_date: '2026-12-10',
  employee_id: 'emp-1',
  earns_commission: true,
  effective_from: '-infinity',
  ...over,
});

describe('seenRuleVersion', () => {
  it('returns the known version on the same item key and date', () => {
    const known = [rule({ id: 'r-old', effective_from: '2026-11-01' }), rule({ id: 'r-1', rate: 4 })];
    expect(seenRuleVersion({ item_name: '  SM  rnd custom ', effective_from: '2026-12-07' }, known)).toEqual({
      id: 'r-1',
      rate_type: 'flat',
      rate: 4,
    });
  });

  it('returns null when the page shows no version on that date', () => {
    expect(seenRuleVersion({ item_name: 'Sm Rnd Custom', effective_from: '2026-12-14' }, [rule({})])).toBeNull();
    expect(seenRuleVersion({ item_name: 'Lg Rnd Custom', effective_from: '2026-12-07' }, [rule({})])).toBeNull();
  });

  it('uses the item name when the server sent no item_key', () => {
    expect(
      seenRuleVersion({ item_name: 'sm rnd custom', effective_from: '2026-12-07' }, [rule({ item_key: null })]),
    ).toMatchObject({ id: 'r-1' });
  });
});

describe('seenLinkVersion', () => {
  it('returns the shown version when the save replaces it on the same date', () => {
    const logins = [login({ employee_id: null, earns_commission: false })];
    expect(seenLinkVersion({ pos_system: 'focus', pos_employee_id: '17', effective_from: '-infinity' }, logins)).toEqual({
      employee_id: null,
      earns_commission: false,
    });
  });

  it('returns the scheduled version when the save replaces it on its date', () => {
    const logins = [
      login({ next_change: { employee_id: 'emp-2', earns_commission: false, effective_from: '2026-12-20' } }),
    ];
    expect(seenLinkVersion({ pos_system: 'focus', pos_employee_id: '17', effective_from: '2026-12-20' }, logins)).toEqual({
      employee_id: 'emp-2',
      earns_commission: false,
    });
    expect(seenLinkVersion({ pos_system: 'focus', pos_employee_id: '17', effective_from: '2026-12-16' }, logins)).toBeNull();
  });

  it('returns null for a new date, an unknown login, or a login with no version', () => {
    expect(seenLinkVersion({ pos_system: 'focus', pos_employee_id: '17', effective_from: '2026-12-14' }, [login({})])).toBeNull();
    expect(seenLinkVersion({ pos_system: 'focus', pos_employee_id: '99', effective_from: '-infinity' }, [login({})])).toBeNull();
    expect(
      seenLinkVersion({ pos_system: 'focus', pos_employee_id: '17', effective_from: '-infinity' }, [
        login({ effective_from: null, employee_id: null, earns_commission: null }),
      ]),
    ).toBeNull();
  });
});

describe('CommissionSaveConflictError', () => {
  it('names the changed items and keeps their keys', () => {
    const error = new CommissionSaveConflictError(['17'], ['ANA']);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('CommissionSaveConflictError');
    expect(error.keys).toEqual(['17']);
    expect(error.message).toBe(
      'Another manager changed ANA. The page now shows the latest values. Check them and save again.',
    );
  });

  it('lists up to 3 names and counts the rest', () => {
    const error = new CommissionSaveConflictError(['a', 'b', 'c', 'd'], ['A', 'B', 'C', 'D']);
    expect(error.message).toBe(
      'Another manager changed A, B, C and 1 more. The page now shows the latest values. Check them and save again.',
    );
  });
});

describe('seenLinkVersion with the same id on two POS systems', () => {
  it('returns the link of the matching POS system', () => {
    const focus = { ...login({}), employee_id: 'e-focus', effective_from: '-infinity' };
    const toast = { ...login({}), pos_system: 'toast' as const, employee_id: 'e-toast', effective_from: '-infinity' };
    const known = [focus, toast];
    expect(seenLinkVersion({ pos_system: 'focus', pos_employee_id: '17', effective_from: '-infinity' }, known)?.employee_id).toBe('e-focus');
    expect(seenLinkVersion({ pos_system: 'toast', pos_employee_id: '17', effective_from: '-infinity' }, known)?.employee_id).toBe('e-toast');
  });
});
