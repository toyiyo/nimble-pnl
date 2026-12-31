import { describe, expect, it } from 'vitest';

import type { BankFeedChange } from '@/hooks/useBankFeed';
import { changeText, isCanceledByBank, nextStep } from '@/lib/bankFeedText';

import { bankFeedChange as change } from '../helpers/bankFeedChange';

describe('nextStep', () => {
  it.each([
    [{ reason: null }, 'Nothing stops this change now'],
    [{ reason: 'reconciled', detail: 'completed' }, 'Undo that reconciliation'],
    [{ reason: 'reconciled', detail: 'in_progress' }, 'Clear its mark'],
    [{ reason: 'reconciled', detail: 'old_mark' }, 'The owner can clear the old marks'],
    [{ reason: 'reconciled', detail: 'old_status' }, 'Accept applies the change and keeps the status'],
    [{ reason: 'reconciled', detail: 'unknown' }, 'Undo that reconciliation'],
    [{ reason: 'transfer' }, 'Use Undo Transfer'],
    [{ reason: 'expense_match' }, 'on the Expenses page'],
    [{ reason: 'payroll' }, 'on the Payroll in the books page'],
    [{ reason: 'loan' }, 'on the Assets page'],
    [{ reason: 'asset' }, 'Change its category'],
    [{ reason: 'deposit' }, 'The app cannot undo that match'],
    [{ reason: 'deposit', step: 'void' }, 'If it is not there, exclude it from its menu'],
    [{ reason: 'split' }, 'Accept deletes the split'],
    [{ reason: 'split', step: 'void' }, '"Take it out" removes the full transaction'],
    [{ reason: 'entry_differs' }, 'Choose a different category, and then the correct one'],
    [{ reason: 'no_copy', step: 'void' }, 'We found no other copy of this payment. Check your bank statement.'],
    [{ reason: 'other_line', step: 'void', detail: 'Mar 8, 2026 Posted line' }, 'Your list also has Mar 8, 2026 Posted line, with the same amount.'],
    [{ reason: 'copy_ready', step: 'void' }, 'We found the good copy'],
    [{ reason: 'copy_choice', step: 'void' }, 'We are not sure which transaction is the good copy'],
    [{ reason: 'copy_in_use', step: 'void' }, 'we cannot use it'],
    [{ reason: 'not_posted', detail: 'No bank account' }, 'The books refused this change: No bank account.'],
    [{ reason: 'returned', step: 'returned' }, 'Accept puts it back'],
  ] as const)('%o', (o, text) => {
    expect(nextStep(change(o as Partial<BankFeedChange>), true)).toContain(text);
  });
  it('sends only the owner to the closed month', () => {
    const row = change({ reason: 'closed_period', detail: '2026-02' });
    expect(nextStep(row, true)).toContain('February 2026 is closed. Reopen it');
    expect(nextStep(row, false)).toBe('Ask the owner to reopen February 2026.');
  });
});

describe('changeText', () => {
  it('shows the values of each step', () => {
    expect(changeText(change())).toMatch(/100\.00 → .*120\.00/);
    expect(changeText(change({ step: 'void' }))).toMatch(/100\.00, canceled by the bank/);
    expect(changeText(change({ step: 'returned' }))).toMatch(/120\.00, posted by the bank/);
  });
  it('shows an amount of zero', () => {
    expect(changeText(change({ amount: 0 }))).toMatch(/^\$0\.00 → /);
    expect(changeText(change({ new_amount: 0 }))).toMatch(/ → \$0\.00$/);
  });
});

describe('isCanceledByBank', () => {
  const line = { status: 'posted', stripe_transaction_id: 'fctxn_1', stripe_status: 'posted' };
  it('is true for a canceled line, also when the line keeps the status reconciled', () => {
    expect(isCanceledByBank({ ...line, status: 'void' })).toBe(true);
    expect(isCanceledByBank({ ...line, status: 'reconciled', stripe_status: 'void' })).toBe(true);
  });
  it('is false when the bank posted the line, also after a cancel', () => {
    expect(isCanceledByBank(line)).toBe(false);
    expect(isCanceledByBank({ ...line, status: 'reconciled' })).toBe(false);
  });
  it.each([null, undefined, ''])('is false for a void with the Stripe ID %o', (stripe_transaction_id) => {
    expect(isCanceledByBank({ ...line, stripe_transaction_id, stripe_status: 'void' })).toBe(false);
  });
  it.each([null, undefined])('is false for the Stripe status %o', (stripe_status) => {
    expect(isCanceledByBank({ ...line, stripe_status })).toBe(false);
  });
  it('does not read the status column of an imported file', () => {
    expect(isCanceledByBank({ ...line, stripe_transaction_id: 'csv_1', stripe_status: 'void' })).toBe(false);
  });
});
