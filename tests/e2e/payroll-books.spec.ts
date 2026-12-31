import path from 'node:path';

import { expect, test } from '@playwright/test';

import { getServiceRoleClient } from '../helpers/e2e-service-role';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

// Invented data only: tests/fixtures/gusto-payroll-journal.csv.
const PRIVATE = /quill|zelda|fennimore|brambleby|invented way|000-00|gusto-payroll-journal/i;
const FILE = path.resolve('tests/fixtures/gusto-payroll-journal.csv');

test('import payroll, match the bank lines, and post the month end entry', async ({ page }) => {
  test.slow();
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('payroll-books'));

  // Package 2 sets the tips account. This test sets its own.
  const admin = getServiceRoleClient();
  const { data: account, error } = await admin.from('chart_of_accounts').insert({
    restaurant_id: restaurantId, account_code: '2999', account_name: 'Tips To Pay Test', account_type: 'liability',
    account_subtype: 'payroll_liabilities', normal_balance: 'credit',
  }).select('id').single();
  if (error) throw error;
  const { error: roleError } = await admin.from('ledger_account_roles' as never)
    .insert({ restaurant_id: restaurantId, role: 'tips_payable', account_id: account.id } as never);
  if (roleError) throw roleError;

  // One line for net pay and taxes, and two lines for the deductions. Cash has an account.
  const { error: cashError } = await admin.from('chart_of_accounts').upsert({
    restaurant_id: restaurantId, account_code: '1000', account_name: 'Cash', account_type: 'asset',
    account_subtype: 'cash', normal_balance: 'debit',
  }, { onConflict: 'restaurant_id,account_code', ignoreDuplicates: true });
  if (cashError) throw cashError;
  const { data: bank, error: bankError } = await admin.from('connected_banks').insert({
    restaurant_id: restaurantId, stripe_financial_account_id: `fa_${restaurantId}`, institution_name: 'Test Bank',
  }).select('id').single();
  if (bankError) throw bankError;
  const { error: lineError } = await admin.from('bank_transactions').insert([-2020, -30, -20].map((amount, index) => ({
    restaurant_id: restaurantId, connected_bank_id: bank.id, stripe_transaction_id: `pay_${restaurantId}_${index}`,
    transaction_date: '2026-03-18T12:00:00Z', description: `GUSTO TEST ${index}`, amount,
  })));
  if (lineError) throw lineError;

  const sent: string[] = [];
  page.on('request', (request) => sent.push(`${request.url()} ${request.postData() ?? ''}`));
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));

  await page.goto('/payroll/books');
  await expect(page.getByText('No payroll is in the books.')).toBeVisible();
  await page.getByRole('button', { name: 'Set up accounts' }).click();
  await expect(page.getByText(/payroll accounts are/)).toBeVisible();

  // The list of departments. "Front" comes from the file later.
  const departments = page.getByRole('region', { name: 'Departments' });
  await departments.getByRole('button', { name: 'Kitchen' }).click();
  await expect(departments.getByRole('switch', { name: 'Kitchen is private' })).toBeVisible();

  await page.getByRole('button', { name: 'Import payroll' }).click();
  const dialog = page.getByRole('dialog');
  // The first import has no provider. The app remembers it for the later imports.
  await dialog.getByRole('combobox', { name: 'Payroll provider' }).click();
  await page.getByRole('option', { name: 'Gusto', exact: true }).click();
  await dialog.getByRole('button', { name: 'Journal file' }).click();
  await dialog.getByLabel(/payroll journal/i).setInputFiles(FILE);
  // No payroll request leaves the browser before the user decides on the label.
  await expect(dialog.getByText('Choose the departments')).toBeVisible();
  expect(sent.some((request) => request.includes('/rpc/import_payroll'))).toBe(false);
  await dialog.getByRole('combobox', { name: 'Front' }).click();
  await page.getByRole('option', { name: 'Add this label to the list' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Front' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Show the entry' }).click();
  // The kitchen has one employee, so both departments post under one shared line.
  await expect(dialog.getByText('Other departments: paycheck tips')).toBeVisible();
  await expect(dialog.getByText('Other departments: wages')).toBeVisible();
  await expect(dialog).not.toContainText('Kitchen');
  await expect(dialog).not.toContainText(PRIVATE);
  await dialog.getByRole('button', { name: 'Post payroll' }).click();
  await expect(dialog.getByText('This payroll is now in the books.')).toBeVisible();

  // The same file again.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Import payroll' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Payroll provider' })).toHaveText('Gusto');
  await dialog.getByRole('button', { name: 'Journal file' }).click();
  await dialog.getByLabel(/payroll journal/i).setInputFiles(FILE);
  await expect(dialog.getByText('This payroll is already in the books. There is no change.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Post payroll' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The same payroll from the totals of Gusto. It needs no second entry.
  await page.getByRole('button', { name: 'Import payroll' }).click();
  await dialog.getByRole('button', { name: 'Type the totals' }).click();
  await dialog.getByLabel('Pay period start').fill('2026-03-02');
  await dialog.getByLabel('Pay period end').fill('2026-03-15');
  await dialog.getByLabel('Check date').fill('2026-03-20');
  for (const [label, value] of Object.entries({
    'Gross pay, with paycheck tips': '1900', 'Paycheck tips (optional)': '300', 'Employee taxes': '350',
    'Employer taxes': '150', 'Reimbursements (optional)': '20', 'Employee deductions (optional)': '50', 'Net pay': '1519',
  })) await dialog.getByLabel(label, { exact: true }).fill(value);
  await dialog.getByRole('button', { name: 'Show the entry' }).click();
  await expect(dialog.getByText('The net pay does not agree with the other amounts. The difference is -1.00.')).toBeVisible();
  await dialog.getByLabel('Net pay', { exact: true }).fill('1520');
  await dialog.getByRole('button', { name: 'Show the entry' }).click();
  await expect(dialog.getByText('This payroll is already in the books. These values are different:')).toBeVisible();
  await expect(dialog.getByText('Cash tips: $40.00 → $0.00')).toBeVisible();
  await page.keyboard.press('Escape');

  const list = page.getByRole('region', { name: 'Payrolls' });
  await expect(list.getByText('$1,520.00 open')).toBeVisible();
  await expect(list.getByText('Not cleared')).toBeVisible();

  await list.getByRole('button', { name: /Bank lines for/ }).click();
  await dialog.getByRole('button', { name: 'Match $2,020.00 on Mar 18, 2026' }).click();
  await expect(dialog.getByText(/Net pay \$1,520\.00 · Payroll taxes \$500\.00/)).toBeVisible();
  for (const amount of ['30', '20']) {
    await dialog.getByRole('button', { name: `Split $${amount}.00 on Mar 18, 2026` }).click();
    await dialog.getByLabel(/Deductions, check date/).fill(amount);
    await dialog.getByRole('button', { name: 'Match the split' }).click();
    await expect(dialog.getByText(`Deductions $${amount}.00`)).toBeVisible();
  }
  await expect(dialog.getByText('There is no bank line that can pay this payroll.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list.getByText('Cleared', { exact: true })).toBeVisible();

  const monthEnd = page.getByRole('region', { name: 'Days worked and not yet paid' });
  await page.getByLabel('Month', { exact: true }).fill('2026-03');
  await expect(monthEnd.getByLabel('Wages', { exact: true })).toHaveValue('1828.57');
  await page.getByRole('button', { name: 'Post entry' }).click();
  await expect(page.getByText('The books have an entry of $2,000.00 on Mar 31, 2026.')).toBeVisible();

  // Two off-cycle payrolls with the same dates and totals.
  for (const isSecond of [false, true]) {
    await page.getByRole('button', { name: 'Import payroll' }).click();
    await dialog.getByRole('button', { name: 'Type the totals' }).click();
    await dialog.getByLabel('Pay period start').fill('2026-03-16');
    await dialog.getByLabel('Pay period end').fill('2026-03-31');
    await dialog.getByLabel('Check date').fill('2026-03-31');
    await dialog.getByRole('switch', { name: 'Off-cycle payroll' }).click();
    for (const [label, value] of Object.entries({
      'Gross pay, with paycheck tips': '100', 'Employee taxes': '20', 'Employer taxes': '10', 'Net pay': '80',
    })) await dialog.getByLabel(label, { exact: true }).fill(value);
    await dialog.getByRole('button', { name: 'Show the entry' }).click();
    if (isSecond) await dialog.getByRole('button', { name: 'This is a second payroll' }).click();
    await dialog.getByRole('button', { name: 'Post payroll' }).click();
    await expect(dialog.getByText('This payroll is now in the books.')).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await expect(list.getByText(/Off-cycle/)).toHaveCount(2);

  // The regular payroll arrives after the month end entry.
  await page.getByRole('button', { name: 'Import payroll' }).click();
  await dialog.getByRole('button', { name: 'Type the totals' }).click();
  await dialog.getByLabel('Pay period start').fill('2026-03-16');
  await dialog.getByLabel('Pay period end').fill('2026-03-31');
  await dialog.getByLabel('Check date').fill('2026-03-31');
  for (const [label, value] of Object.entries({
    'Gross pay, with paycheck tips': '1000', 'Employee taxes': '200', 'Employer taxes': '100', 'Net pay': '800',
  })) await dialog.getByLabel(label, { exact: true }).fill(value);
  await dialog.getByRole('button', { name: 'Show the entry' }).click();
  await dialog.getByRole('button', { name: 'Post payroll' }).click();
  await expect(dialog.getByText('This payroll is now in the books.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(monthEnd.getByRole('alert')).toContainText('March 2026');
  await monthEnd.getByRole('button', { name: 'Nothing is owed' }).click();
  await expect(monthEnd.getByText('You recorded that no pay is owed at the end of this month.')).toBeVisible();
  await expect(monthEnd.getByRole('alert')).toHaveCount(0);

  expect(sent.some((request) => request.includes('/rpc/import_payroll'))).toBe(true);
  expect(sent.filter((request) => PRIVATE.test(request))).toEqual([]);
  expect(logged.filter((text) => PRIVATE.test(text))).toEqual([]);
});
