import { test, expect } from '@playwright/test';
import { endOfMonth, format, startOfMonth, subMonths } from 'date-fns';

import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient } from '../helpers/e2e-service-role';

// Reconcile one account to the ledger, close the month, then reopen and undo.
// SQL rules: supabase/tests/86_*.test.sql. This test covers the screens and the
// grants between the browser and the database.
test('an owner reconciles an account, closes the month and reopens it', async ({ page }) => {
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('close'));
  const db = getServiceRoleClient();
  const lastMonth = subMonths(new Date(), 1);
  const monthName = format(lastMonth, 'MMMM yyyy');
  const day = (d: Date) => format(d, 'yyyy-MM-dd');

  // Invented books: a deposit of 500 and a payment of 120 in the last month.
  const { data: accounts, error: accountError } = await db.from('chart_of_accounts').upsert([
    { restaurant_id: restaurantId, account_code: '1921', account_name: 'Test Checking', account_type: 'asset', account_subtype: 'cash', normal_balance: 'debit' },
    { restaurant_id: restaurantId, account_code: '4921', account_name: 'Test Sales', account_type: 'revenue', account_subtype: 'sales', normal_balance: 'credit' },
    { restaurant_id: restaurantId, account_code: '6921', account_name: 'Test Bank Fees', account_type: 'expense', account_subtype: 'operating_expenses', normal_balance: 'debit' },
  ], { onConflict: 'restaurant_id,account_code' }).select('id, account_code');
  expect(accountError).toBeNull();
  const id = (code: string) => accounts!.find((a) => a.account_code === code)!.id;
  const { error: bankError } = await db.from('connected_banks').insert({
    restaurant_id: restaurantId, stripe_financial_account_id: `fa_e2e_${restaurantId}`,
    institution_name: 'Test Bank', account_mask: '0001', ledger_account_id: id('1921'),
  });
  expect(bankError).toBeNull();
  const post = (date: string, description: string, amount: number) => db.rpc('post_journal_entry', {
    p_restaurant_id: restaurantId, p_entry_date: date, p_description: description, p_reference_type: 'test',
    p_reference_key: description, p_lines: [
      { account_id: id('1921'), debit: Math.max(amount, 0), credit: Math.max(-amount, 0) },
      { account_id: id('4921'), debit: Math.max(-amount, 0), credit: Math.max(amount, 0) },
    ],
  });
  expect((await post(day(startOfMonth(lastMonth)), 'Test deposit', 500)).error).toBeNull();
  expect((await post(day(startOfMonth(lastMonth)), 'Test payment', -120)).error).toBeNull();

  // Reconcile with a fee of 10. The statement ends at 370.
  await page.goto('/banking');
  await page.getByRole('button', { name: 'Reconcile', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /reconcile an account/i });
  await dialog.getByRole('combobox', { name: /^account$/i }).click();
  await page.getByRole('option', { name: /test bank/i }).click();
  await dialog.getByRole('button', { name: /select statement ending date/i }).click();
  await page.getByRole('button', { name: /previous month/i }).click();
  await page.getByRole('grid').getByRole('gridcell', { name: String(endOfMonth(lastMonth).getDate()), exact: true }).last().click();
  await dialog.getByLabel(/statement ending balance/i).fill('370');
  await dialog.getByLabel(/bank fees/i).fill('10');
  await dialog.getByRole('combobox', { name: /account for bank fees/i }).click();
  await page.getByRole('option', { name: /test bank fees/i }).click();
  await dialog.getByRole('button', { name: 'Start', exact: true }).click();

  const difference = dialog.getByTestId('reconciliation-difference');
  await expect(difference).toHaveText('$380.00');
  await dialog.getByRole('checkbox', { name: /test deposit/i }).click();
  await expect(difference).toHaveText('-$120.00');
  await expect(dialog.getByRole('button', { name: 'Finish' })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /test payment/i }).click();
  await expect(difference).toHaveText('$0.00');
  await dialog.getByRole('button', { name: 'Finish' }).click();
  await expect(dialog.getByText(/agrees with the statement/i)).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();

  // Close the month. The browser and the posting function both see it.
  await page.getByRole('tab', { name: /reconciliation/i }).click();
  await page.getByRole('button', { name: `Review ${monthName}` }).click();
  const close = page.getByRole('dialog', { name: `Close ${monthName}` });
  await expect(close.getByText(/each account agrees with its statement/i)).toBeVisible();
  await close.getByRole('button', { name: `Close ${monthName}` }).click();
  await expect(page.getByRole('button', { name: `Reopen ${monthName}` })).toBeVisible();
  expect((await post(day(endOfMonth(lastMonth)), 'Late entry', 5)).error?.code).toBe('LG002');

  // Reopen with a reason, then undo the reconciliation with a reason.
  await page.getByRole('button', { name: `Reopen ${monthName}` }).click();
  await page.getByRole('textbox', { name: /reason/i }).fill('A bill came late');
  await page.getByRole('button', { name: 'Reopen month' }).click();
  await expect(page.getByRole('button', { name: `Review ${monthName}` })).toBeVisible();
  await page.getByRole('button', { name: /view report: test checking/i }).click();
  const report = page.getByRole('dialog', { name: /test checking/i });
  await expect(report.getByText('$370.00').first()).toBeVisible();
  await report.getByRole('button', { name: 'Undo reconciliation' }).click();
  await report.getByRole('textbox', { name: /reason/i }).fill('Wrong statement');
  await report.getByRole('button', { name: 'Confirm undo' }).click();
  await expect(page.getByText('Undone', { exact: true })).toBeVisible();

  // A bank line has an old mark and no report. The owner reads it, then clears it.
  const { data: banks } = await db.from('connected_banks').select('id').eq('restaurant_id', restaurantId);
  const { data: oldLine, error: lineError } = await db.from('bank_transactions').insert({
    restaurant_id: restaurantId, connected_bank_id: banks![0].id, stripe_transaction_id: `tx_e2e_${restaurantId}`,
    transaction_date: `${day(startOfMonth(lastMonth))}T12:00:00Z`, description: 'Old marked line', amount: -15, is_reconciled: true,
  }).select('id').single();
  expect(lineError).toBeNull();
  await page.reload();
  await page.getByRole('tab', { name: /reconciliation/i }).click();
  const marks = page.getByRole('region', { name: 'Old reconciled marks' });
  await expect(marks.getByText(/old marked line/i)).toBeVisible();
  await marks.getByRole('button', { name: 'Clear 1 old mark' }).click();
  await marks.getByRole('button', { name: 'Confirm clear' }).click();
  await expect(marks).toBeHidden();
  const { data: cleared } = await db.from('bank_transactions').select('is_reconciled').eq('id', oldLine!.id).single();
  expect(cleared!.is_reconciled).toBe(false);

  const { data: history } = await db.from('ledger_history').select('event_type, reason')
    .eq('restaurant_id', restaurantId).in('event_type', ['reopened', 'reconciliation_undone']);
  expect(history).toEqual(expect.arrayContaining([
    { event_type: 'reopened', reason: 'A bill came late' },
    { event_type: 'reconciliation_undone', reason: 'Wrong statement' },
  ]));
});
