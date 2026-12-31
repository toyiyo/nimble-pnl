import { describe, expect, it } from 'vitest';

import { bankLineHint, hintText } from '@/lib/accounting/bankLineHint';
import { PAYROLL_PROVIDERS } from '@/lib/payrollImport/providers';

const line = (amount: number, text: string, accountSubtype?: string) => ({ amount, texts: [text, null], accountSubtype });

describe('bankLineHint', () => {
  it.each([
    [line(-1500, 'TEST LENDER SBA LOAN PMT'), 'loan'],
    [line(-1500, 'PAYMENT 0042', 'loan'), 'loan'],
    [line(-900, 'GUSTO NET 112'), 'payroll'],
    [line(-900, 'ADP TAX 112'), 'payroll'],
    [line(-900, 'TOAST PAYROLL TOAST PAYR'), 'payroll'],
    [line(-900, 'PATRIOT SOFTWARE PAYROLLTAX'), 'payroll'],
    [line(-900, 'PAYMENT 0042', 'payroll'), 'payroll'],
    [line(-6000, 'TEST OVEN SHOP', 'fixed_assets'), 'equipment'],
    [line(1164, 'TOAST DEP 0412'), 'card_deposit'],
    [line(1164, 'DEPOSIT', 'food_sales'), 'card_deposit'],
  ])('%j is %s', (facts, kind) => {
    expect(bankLineHint(facts)).toBe(kind);
  });

  it.each([
    [line(-212, 'CITY WATER')],
    [line(500, 'TEST LENDER LOAN PROCEEDS')],
    [line(-40, 'TOASTED SANDWICH SHOP')],
    [line(-40, 'SLOAN STREET PARKING')],
    [{ ...line(-1500, 'LOAN PMT'), isSplit: true }],
    [{ ...line(-1500, 'LOAN PMT'), isTransfer: true }],
    [line(0, 'LOAN PMT')],
    [line(0, 'TOAST DEP 0412', 'food_sales')],
    [{ amount: -1500, texts: [] }],
    [{ amount: -1500, texts: [null, undefined, ''] }],
  ])('%j has no hint', (facts) => {
    expect(bankLineHint(facts)).toBeNull();
  });

  it('knows each provider of the list by its name', () => {
    // "Homebase" also sells a schedule app, so only "Homebase Payroll" is payroll.
    for (const { label } of PAYROLL_PROVIDERS) expect([label, bankLineHint(line(-900, `${label} 0042`))]).toEqual([label, 'payroll']);
  });

  it('trusts the selected category more than the words', () => {
    expect(bankLineHint(line(-6000, 'EQUIPMENT FINANCING CO', 'fixed_assets'))).toBe('equipment');
  });
});

describe('hintText', () => {
  const none = { hasLoan: false, hasSalesPosting: false };

  it('offers to add the loan, and then to split the payment', () => {
    expect(hintText('loan', 'line-1', none)).toMatchObject({ button: 'Add the loan', path: '/loans?line=line-1' });
    expect(hintText('loan', 'line-1', { ...none, hasLoan: true })?.button).toBe('Split this payment');
  });

  it('says nothing about a card deposit after the start of sales posting', () => {
    expect(hintText('card_deposit', 'line-1', none)?.path).toBe('/banking/sales-posting');
    expect(hintText('card_deposit', 'line-1', { ...none, hasSalesPosting: true })).toBeNull();
  });

  it('opens the page of payroll and of equipment', () => {
    expect(hintText('payroll', 'line-1', none)?.path).toBe('/payroll/books');
    expect(hintText('equipment', 'line-1', none)?.path).toBe('/assets?add=1');
  });
});
