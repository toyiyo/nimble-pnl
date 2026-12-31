import { expect, test, type Page } from '@playwright/test';

import { getServiceRoleClient } from '../helpers/e2e-service-role';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

// Invented data only. The column names are not the names of a real provider.
const REPORT = [
  'Worker,Gross,FIT,FICA EE,FICA ER,Take Home',
  'Zelda Quill,"1,000.00",100.00,76.50,76.50,823.50',
  'Otto Fennimore,500.00,50.00,38.25,38.25,411.75',
  'Report totals,"1,500.00",150.00,114.75,114.75,"1,235.25"',
].join('\n');

async function seedBank(restaurantId: string, lines: [day: string, text: string, amount: number][]) {
  const admin = getServiceRoleClient();
  const { error: cashError } = await admin.from('chart_of_accounts').upsert({
    restaurant_id: restaurantId, account_code: '1000', account_name: 'Cash', account_type: 'asset',
    account_subtype: 'cash', normal_balance: 'debit',
  }, { onConflict: 'restaurant_id,account_code', ignoreDuplicates: true });
  if (cashError) throw cashError;
  const { data: bank, error: bankError } = await admin.from('connected_banks').insert({
    restaurant_id: restaurantId, stripe_financial_account_id: `fa_${restaurantId}`, institution_name: 'Test Bank',
  }).select('id').single();
  if (bankError) throw bankError;
  const { error } = await admin.from('bank_transactions').insert(lines.map(([day, description, amount], index) => ({
    restaurant_id: restaurantId, connected_bank_id: bank.id, stripe_transaction_id: `any_${restaurantId}_${index}`,
    transaction_date: `${day}T12:00:00Z`, description, amount,
  })));
  if (error) throw error;
}

async function selectProvider(page: Page, name: string) {
  await page.getByRole('dialog').getByRole('combobox', { name: 'Payroll provider' }).click();
  await page.getByRole('option', { name, exact: true }).click();
}

async function fillTotals(page: Page, totals: Record<string, string>) {
  const dialog = page.getByRole('dialog');
  for (const [label, value] of Object.entries(totals)) await dialog.getByLabel(label, { exact: true }).fill(value);
  await dialog.getByRole('button', { name: 'Show the entry' }).click();
}

test('import a payroll from an invented provider with a CSV file, and match its bank lines', async ({ page }) => {
  test.slow();
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('payroll-other'));
  await seedBank(restaurantId, [
    ['2026-03-19', 'BLUE HARBOR PAYM DD', -1235.25], ['2026-03-19', 'BLUE HARBOR PAYM TAX', -379.5],
  ]);
  const sent: string[] = [];
  page.on('request', (request) => sent.push(request.postData() ?? ''));

  await page.goto('/payroll/books');
  await expect(page.getByText('from your payroll provider.')).toBeVisible();
  await page.getByRole('button', { name: 'Set up accounts' }).click();
  await expect(page.getByText(/payroll accounts are/)).toBeVisible();
  await page.getByRole('button', { name: 'Import payroll' }).click();
  const dialog = page.getByRole('dialog');

  // No provider: nothing goes out.
  await dialog.getByRole('button', { name: 'Show the entry' }).click();
  await expect(dialog.getByText('Select the payroll provider.')).toBeVisible();
  await selectProvider(page, 'Other');
  await dialog.getByLabel('Name of the provider').fill('Blue Harbor Paymasters');

  await dialog.getByRole('button', { name: 'Journal file' }).click();
  await dialog.getByLabel(/payroll journal/i).setInputFiles({ name: 'report.csv', mimeType: 'text/csv', buffer: Buffer.from(REPORT) });
  const columns = dialog.getByRole('region', { name: 'Select the columns' });
  await expect(columns.getByRole('alert')).toContainText('Net Pay');
  for (const [column, use] of Object.entries({
    Worker: 'Employee name', Gross: 'Other Earnings', FIT: 'Employee Taxes', 'FICA EE': 'Employee Taxes',
    'FICA ER': 'Employer Taxes', 'Take Home': 'Net Pay',
  })) {
    await columns.getByRole('combobox', { name: column, exact: true }).click();
    await page.getByRole('option', { name: use, exact: true }).click();
  }
  await columns.getByLabel('Pay Period Start').fill('2026-03-02');
  await columns.getByLabel('Pay Period End').fill('2026-03-15');
  await columns.getByLabel('Check Date').fill('2026-03-20');
  await columns.getByRole('button', { name: 'Read the file again' }).click();

  // Wages 1,500.00 and employer taxes 114.75.
  await expect(dialog.getByRole('cell', { name: '$1,235.25' })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '$1,500.00' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Post payroll' }).click();
  await expect(dialog.getByText('This payroll is now in the books.')).toBeVisible();
  expect(sent.filter((body) => /zelda|quill|fennimore/i.test(body))).toEqual([]);
  await page.keyboard.press('Escape');

  const list = page.getByRole('region', { name: 'Payrolls' });
  await expect(list.getByText(/Blue Harbor Paymasters · Regular/)).toBeVisible();
  await list.getByRole('button', { name: /Bank lines for/ }).click();
  await dialog.getByRole('button', { name: 'Match $1,235.25 on Mar 19, 2026' }).click();
  await expect(dialog.getByText(/Net pay \$1,235\.25/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Match $379.50 on Mar 19, 2026' }).click();
  await expect(dialog.getByText(/Payroll taxes \$379\.50/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list.getByText('Cleared', { exact: true })).toBeVisible();

  // The database remembers the provider. The same payroll under a different provider needs a decision.
  await page.reload();
  await page.getByRole('button', { name: 'Import payroll' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Payroll provider' })).toHaveText('Other');
  await expect(dialog.getByLabel('Name of the provider')).toHaveValue('Blue Harbor Paymasters');
  await selectProvider(page, 'Paychex');
  const totals = {
    'Pay period start': '2026-03-02', 'Pay period end': '2026-03-15', 'Check date': '2026-03-20',
    'Gross pay, with paycheck tips': '1500', 'Employee taxes': '264.75', 'Employer taxes': '114.75', 'Net pay': '1235.25',
  };
  await fillTotals(page, totals);
  await expect(dialog.getByText('Provider: Blue Harbor Paymasters → Paychex')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'This is a second payroll' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Replace the entry' })).toBeVisible();
});

test('import the totals of a known provider, and match a line that includes a fee', async ({ page }) => {
  test.slow();
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('payroll-known'));
  await seedBank(restaurantId, [
    ['2026-03-19', 'Toast Payroll TOAST PAYR', -849], ['2026-03-19', 'UNKNOWN CO 77', -300.5],
    ['2026-03-20', 'Toast Payroll Tax Collect', -300],
  ]);
  await page.goto('/payroll/books');
  await page.getByRole('button', { name: 'Set up accounts' }).click();
  await expect(page.getByText(/payroll accounts are/)).toBeVisible();
  await page.getByRole('button', { name: 'Import payroll' }).click();
  await selectProvider(page, 'Toast Payroll');
  const dialog = page.getByRole('dialog');
  await fillTotals(page, {
    'Pay period start': '2026-03-02', 'Pay period end': '2026-03-15', 'Check date': '2026-03-20',
    'Gross pay, with paycheck tips': '1000', 'Employee taxes': '200', 'Employer taxes': '100', 'Net pay': '800',
    'Toast Payroll payroll id (optional)': 'Run 12',
  });
  await dialog.getByRole('button', { name: 'Post payroll' }).click();
  await expect(dialog.getByText('This payroll is now in the books.')).toBeVisible();
  await page.keyboard.press('Escape');

  const list = page.getByRole('region', { name: 'Payrolls' });
  await list.getByRole('button', { name: /Bank lines for/ }).click();
  await expect(dialog.getByText('Toast Payroll TOAST PAYR')).toBeVisible();
  await expect(dialog.getByText('UNKNOWN CO 77')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Show all bank lines near this date' }).click();
  await expect(dialog.getByText('UNKNOWN CO 77')).toBeVisible();

  await dialog.getByRole('button', { name: 'Split $849.00 on Mar 19, 2026' }).click();
  await dialog.getByLabel(/Payroll fee/).fill('849');
  await expect(dialog.getByRole('button', { name: 'Match the split' })).toBeDisabled();
  await dialog.getByLabel(/Payroll fee/).fill('49');
  await dialog.getByLabel(/Net pay, check date/).fill('800');
  await dialog.getByRole('button', { name: 'Match the split' }).click();
  await expect(dialog.getByText(/Net pay \$800\.00/)).toBeVisible();
  await expect(dialog.getByText(/Payroll fee \$49\.00/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Match $300.00 on Mar 20, 2026' }).click();
  await expect(dialog.getByText(/Payroll taxes \$300\.00/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list.getByText('Cleared', { exact: true })).toBeVisible();
});
