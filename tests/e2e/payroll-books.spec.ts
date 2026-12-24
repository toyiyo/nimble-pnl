import path from 'node:path';

import { expect, test } from '@playwright/test';

import { getServiceRoleClient } from '../helpers/e2e-service-role';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

// Invented data only: tests/fixtures/gusto-payroll-journal.csv.
const PRIVATE = /quill|zelda|fennimore|brambleby|invented way|000-00|gusto-payroll-journal/i;
const FILE = path.resolve('tests/fixtures/gusto-payroll-journal.csv');

test('import a payroll, import it again, and post the month end entry', async ({ page }) => {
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

  const sent: string[] = [];
  page.on('request', (request) => sent.push(`${request.url()} ${request.postData() ?? ''}`));
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));

  await page.goto('/payroll/books');
  await expect(page.getByText('No payroll is in the books.')).toBeVisible();
  await page.getByRole('button', { name: 'Set up accounts' }).click();
  await expect(page.getByText(/payroll accounts are/)).toBeVisible();

  await page.getByRole('button', { name: 'Import payroll' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/gusto payroll journal/i).setInputFiles(FILE);
  await expect(dialog.getByText('Front: paycheck tips')).toBeVisible();
  await expect(dialog).not.toContainText(PRIVATE);
  await dialog.getByRole('button', { name: 'Post payroll' }).click();
  await expect(dialog.getByText('This payroll is in the books. There is no change.')).toBeVisible();

  // The same file again.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Import payroll' }).click();
  await dialog.getByLabel(/gusto payroll journal/i).setInputFiles(FILE);
  await expect(dialog.getByText('This payroll is in the books. There is no change.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Post payroll' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  const list = page.getByRole('region', { name: 'Payrolls' });
  await expect(list.getByText('$1,520.00 open')).toBeVisible();
  await expect(list.getByText('Not cleared')).toBeVisible();

  await page.getByLabel('Month', { exact: true }).fill('2026-03');
  await expect(page.getByLabel('Wages').first()).toHaveValue('571.43');
  await page.getByRole('button', { name: 'Post entry' }).click();
  await expect(page.getByText('The books have an entry of $2,000.00 on Mar 31, 2026.')).toBeVisible();

  expect(sent.some((request) => request.includes('/rpc/import_payroll'))).toBe(true);
  expect(sent.filter((request) => PRIVATE.test(request))).toEqual([]);
  expect(logged.filter((text) => PRIVATE.test(text))).toEqual([]);
});
