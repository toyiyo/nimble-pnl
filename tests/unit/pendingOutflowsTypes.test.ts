import { describe, it, expect } from 'vitest';
import { EXPENSE_CATEGORY_ACCOUNT_TYPES, isPaymentMethod } from '@/types/pending-outflows';

describe('isPaymentMethod', () => {
  it('returns true for each known payment method', () => {
    expect(isPaymentMethod('check')).toBe(true);
    expect(isPaymentMethod('ach')).toBe(true);
    expect(isPaymentMethod('other')).toBe(true);
  });

  it('returns false for an unknown string', () => {
    expect(isPaymentMethod('cash')).toBe(false);
    expect(isPaymentMethod('')).toBe(false);
    expect(isPaymentMethod('CHECK')).toBe(false);
  });
});

describe('EXPENSE_CATEGORY_ACCOUNT_TYPES', () => {
  it('lists the expense, asset, and cogs account types', () => {
    expect([...EXPENSE_CATEGORY_ACCOUNT_TYPES].sort()).toEqual(['asset', 'cogs', 'expense']);
  });
});
