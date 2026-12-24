import { describe, it, expect } from 'vitest';
import { parseTrialBalanceCsv, suggestAccountId } from '@/lib/trialBalanceCsv';

const WAVE = `Trial Balance
Sample Diner
"As of Dec 31, 2025"

ACCOUNT NUMBER,ACCOUNTS,DEBIT,CREDIT
,Assets,,
1000,Cash on Hand,"$1,200.00",
,Total Assets,"$1,200.00",
,Liabilities,,
2000,Accounts Payable,,$200.00
,Equity,,
3000,Owner Equity,,"$1,000.00"
,Total for all accounts,"$1,200.00","$1,200.00"
`;
const QUICKBOOKS = `\uFEFFTrial Balance,,
Sample Diner,,
"As of December 31, 2025",,
,,
,Debit,Credit
1000 Cash on Hand,"1,200.00",
2000 · Accounts Payable,,200.00
Owner Equity:Partner A,,1000.00
Undeposited Funds,0.00,
TOTAL,"$1,200.00","$1,200.00"
,,
"Thursday, January 1, 2026 09:00 AM GMT-6 - Accrual Basis",,
`;

describe('parseTrialBalanceCsv', () => {
  it('reads the Wave shape', () => {
    const result = parseTrialBalanceCsv(WAVE);
    expect(result.error).toBeNull();
    expect(result.asOfDate).toBe('2025-12-31');
    expect(result.rows.map(({ accountCode, accountName, debitCents, creditCents }) => [accountCode, accountName, debitCents, creditCents])).toEqual([
      ['1000', 'Cash on Hand', 120000, 0], ['2000', 'Accounts Payable', 0, 20000], ['3000', 'Owner Equity', 0, 100000],
    ]);
  });
  it('reads the QuickBooks shape with the number in the name', () => {
    const result = parseTrialBalanceCsv(QUICKBOOKS);
    expect(result.error).toBeNull();
    expect(result.asOfDate).toBe('2025-12-31');
    expect(result.rows.map(({ accountCode, accountName, debitCents, creditCents }) => [accountCode, accountName, debitCents, creditCents])).toEqual([
      ['1000', 'Cash on Hand', 120000, 0], ['2000', 'Accounts Payable', 0, 20000], ['', 'Owner Equity:Partner A', 0, 100000],
    ]);
  });
  it('lists each skipped row that has an amount', () => {
    expect(parseTrialBalanceCsv(WAVE).skipped.map((s) => s.text)).toEqual(['Total Assets', 'Total for all accounts']);
  });
  it('moves a negative amount to the other side', () => {
    const { rows } = parseTrialBalanceCsv('Account,Debit,Credit\nCash,(50.00),\nBank,,-20.00\nLoan,$-5.00,\n');
    expect(rows.map((r) => [r.debitCents, r.creditCents])).toEqual([[0, 5000], [2000, 0], [0, 500]]);
  });
  it('nets a row that has two sides', () => {
    expect(parseTrialBalanceCsv('Account,Debit,Credit\nCash,50.00,20.00\n').rows[0]).toMatchObject({ debitCents: 3000, creditCents: 0 });
  });
  it('gives an error for a file with no debit and credit columns', () => {
    expect(parseTrialBalanceCsv('Date,Amount\n2025-01-01,5\n').error).toMatch(/debit.*credit/i);
  });
  it('gives an error for an amount that it cannot read', () => {
    expect(parseTrialBalanceCsv('Account,Debit,Credit\nCash,abc,\n').error).toMatch(/row 2/i);
  });
  it('keeps an account whose name starts with Total but has its own number', () => {
    expect(parseTrialBalanceCsv('Account Number,Account,Debit,Credit\n6100,Total Beverage Supply,5.00,\n').rows).toHaveLength(1);
  });
});

describe('suggestAccountId', () => {
  const accounts = [
    { id: 'cash', account_code: '1000', account_name: 'Cash on Hand' },
    { id: 'ap', account_code: '2100', account_name: 'Accounts Payable' },
    { id: 'pa', account_code: '3100', account_name: 'Partner A' },
    { id: 'd1', account_code: '6001', account_name: 'Repairs' },
    { id: 'd2', account_code: '6002', account_name: 'Repairs' },
  ];
  const row = (accountCode: string, accountName: string) => ({ rowNumber: 1, accountCode, accountName, debitCents: 1, creditCents: 0 });
  it.each([
    ['the name', row('', 'accounts payable'), 'ap'],
    ['the code and the name', row('1000', 'Cash on Hand'), 'cash'],
    ['the last part of a sub-account', row('', 'Owner Equity:Partner A'), 'pa'],
    ['nothing for a code with a different name', row('1000', 'Truck Loan'), null],
    ['nothing for two equal names', row('', 'Repairs'), null],
    ['nothing for an unknown name', row('', 'Truck'), null],
  ])('finds %s', (_name, input, id) => expect(suggestAccountId(input, accounts)).toBe(id));
});
