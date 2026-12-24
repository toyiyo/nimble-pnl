import { describe, it, expect } from 'vitest';
import { resolveLiabilityAccount } from '@/hooks/useRevenueBreakdown';

const roles = [
  { role: 'sales_tax_payable', account: { id: 'tax-1', account_code: 'L21', account_name: 'State Tax Owed' } },
  { role: 'tips_payable', account: { id: 'tip-1', account_code: 'L22', account_name: 'Tips Owed' } },
];

describe('resolveLiabilityAccount', () => {
  it('uses the account that the owner set for the role', () => {
    expect(resolveLiabilityAccount(roles, 'sales_tax_payable')).toEqual({
      id: 'tax-1', code: 'L21', name: 'State Tax Owed',
    });
    expect(resolveLiabilityAccount(roles, 'tips_payable').code).toBe('L22');
  });

  it('gives a name and no code when the owner set no account', () => {
    expect(resolveLiabilityAccount([], 'sales_tax_payable')).toEqual({ id: null, code: '', name: 'Sales tax owed' });
    expect(resolveLiabilityAccount(null, 'tips_payable')).toEqual({ id: null, code: '', name: 'Tips owed' });
  });
});
