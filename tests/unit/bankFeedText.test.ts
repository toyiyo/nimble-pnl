import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

import type { BankFeedChange } from '@/hooks/useBankFeed';
import { changeText, isCanceledByBank, nextStep, VOID_REASON } from '@/lib/bankFeedText';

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
    [{ reason: 'deposit', step: 'void' }, 'Exclude it from its menu'],
    [{ reason: 'split' }, 'Accept deletes the split'],
    [{ reason: 'split', step: 'void' }, 'takes the full transaction out of your books'],
    [{ reason: 'entry_differs' }, 'Choose the category again'],
    [{ reason: 'entry_differs', step: 'void' }, 'Accept reverses that entry'],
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
});

describe('isCanceledByBank', () => {
  it('reads the status, or the reason of the database', () => {
    expect(isCanceledByBank({ status: 'void', excluded_reason: 'Personal' })).toBe(true);
    expect(isCanceledByBank({ status: 'reconciled', excluded_reason: VOID_REASON })).toBe(true);
    expect(isCanceledByBank({ status: 'posted', excluded_reason: 'Personal' })).toBe(false);
    // The bank canceled it, and then posted it. A person can put it back.
    expect(isCanceledByBank({ status: 'posted', excluded_reason: VOID_REASON })).toBe(false);
    const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261228030000_bank_feed_follow.sql'), 'utf-8');
    expect(sql).toContain(`SELECT '${VOID_REASON}'::text`);
  });
});
