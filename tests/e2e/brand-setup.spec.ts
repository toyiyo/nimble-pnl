import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';

import { getServiceRoleClient } from '../helpers/e2e-service-role';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

// A co-brand store sets up the report by brand from zero. Two registers, one with an
// exception, two bank accounts, and a delivery partner that pays both brands under one
// name. All names and amounts are invented.

const NO_NAME = '{"guid":"00000000-0000-4000-8000-000000000001","entityType":"MenuGroup"}';
const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
const cents = (text: string) => Math.round(Number(text.replace(/[$,]/g, '')) * 100);

/** A day of the last month. New restaurants use Central time. */
function lastMonth() {
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit' })
    .format(new Date()).split('-').map(Number);
  const day = (d: number) => new Date(Date.UTC(year, month - 2, d)).toISOString().slice(0, 10);
  return { day, end: new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10) };
}

async function seedBooks(restaurantId: string) {
  const db = getServiceRoleClient();
  const { day, end } = lastMonth();
  const must = async <T>(request: PromiseLike<{ data: T; error: { message: string } | null }>) => {
    const { data, error } = await request;
    if (error) throw new Error(error.message);
    return data;
  };
  const accounts = [
    ['1000', 'Cash', 'asset', 'cash', 'debit'], ['1190', 'Test Undeposited', 'asset', 'cash', 'debit'],
    ['4000', 'Food Sales', 'revenue', 'food_sales', 'credit'], ['6020', 'Rent', 'expense', 'rent', 'debit'],
    ['6120', 'Franchise Royalties', 'expense', 'other_expenses', 'debit'],
  ].map(([account_code, account_name, account_type, account_subtype, normal_balance]) => ({
    restaurant_id: restaurantId, account_code, account_name, account_type, account_subtype, normal_balance,
  }));
  const saved = await must(db.from('chart_of_accounts')
    .upsert(accounts as never, { onConflict: 'restaurant_id,account_code' }).select('id, account_code'));
  const account = (code: string) => saved!.find((row) => row.account_code === code)!.id;

  // The register sales
  await must(db.from('ledger_account_roles').upsert([
    { restaurant_id: restaurantId, role: 'sales', qualifier: '', account_id: account('4000') },
    { restaurant_id: restaurantId, role: 'cash_receivable', qualifier: '', account_id: account('1190') },
  ], { onConflict: 'restaurant_id,role,qualifier' }).select('role'));
  await must(db.from('pos_tender_kinds').insert(['toast', 'square'].map((pos_source) => ({ restaurant_id: restaurantId, pos_source, tender_name: '', kind: 'cash' }))).select('pos_source'));
  const sale = (pos_system: string, item_name: string, pos_category: string, total_price: number, d: number) => ({
    restaurant_id: restaurantId, pos_system, external_order_id: randomUUID(), external_item_id: randomUUID(), item_name, pos_category,
    quantity: 1, unit_price: total_price, total_price, sale_date: day(d), item_type: 'sale',
  });
  await must(db.from('unified_sales').insert([
    sale('toast', 'Ramen', NO_NAME, 300.1, 4), sale('toast', 'Gyoza', NO_NAME, 99.9, 5), sale('toast', 'Pretzel Bites', 'Snacks', 50, 5),
    sale('square', 'Soft Pretzel', 'Bakery', 200.05, 4),
  ]).select('id'));
  await must(db.rpc('save_sales_posting_settings', { p_restaurant_id: restaurantId, p_start_date: day(1), p_difference_limit: 0 }));
  await must(db.from('sales_posting_settings').update({ sources: { toast: true, square: true } }).eq('restaurant_id', restaurantId).select('restaurant_id'));
  const days = await must(db.rpc('post_pos_sales_days', { p_restaurant_id: restaurantId, p_start: day(1), p_end: end }));
  expect(days!.map((row) => row.status)).toEqual(['posted', 'posted', 'posted']);

  // The bank lines
  const banks = await must(db.from('connected_banks').insert(['0001', '0002'].map((account_mask) => ({
    restaurant_id: restaurantId, stripe_financial_account_id: `test-bank-${randomUUID()}`, institution_name: 'Invented Bank', account_mask,
  }))).select('id, account_mask'));
  const bank = (mask: string) => banks!.find((row) => row.account_mask === mask)!.id;
  const lines: [mask: string, description: string, amount: number, code: string][] = [
    ['0001', 'MEAL COURIER PAYOUT', 80.4, '4000'], ['0002', 'MEAL COURIER PAYOUT', 40.3, '4000'],
    ['0001', 'INVENTED LANDLORD', -100.01, '6020'], ['0001', 'PRETZEL EXAMPLE ROYALTY', -12.34, '6120'],
  ];
  for (const [mask, description, amount, code] of lines) {
    const [line] = (await must(db.from('bank_transactions').insert({
      restaurant_id: restaurantId, connected_bank_id: bank(mask), stripe_transaction_id: `test-txn-${randomUUID()}`,
      transaction_date: `${day(9)}T18:00:00Z`, description, amount, category_id: account(code), is_categorized: true, status: 'posted',
    }).select('id')))!;
    const [debit, credit] = amount > 0 ? ['1000', code] : [code, '1000'];
    await must(db.rpc('post_journal_entry', {
      p_restaurant_id: restaurantId, p_entry_date: day(9), p_description: description, p_reference_type: 'bank_transaction', p_reference_id: line.id,
      p_lines: [{ account_id: account(debit), debit: Math.abs(amount) }, { account_id: account(credit), credit: Math.abs(amount) }],
    }));
  }
}

const pageScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tableRows = (region: Locator) => region.locator('tbody tr').evaluateAll((rows) => rows.map((row) => ({
  head: row.querySelector('th')?.textContent ?? '', cells: [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? ''),
})));

test('a co-brand store sets up the report, and the columns add up to the income statement', async ({ page }) => {
  test.setTimeout(150_000);
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('brand-setup'));
  await seedBooks(restaurantId);
  let choices = 0;
  const choose = async (action: () => Promise<unknown>) => { choices += 1; await action(); };

  await page.goto('/financial-statements');
  await page.getByRole('button', { name: 'Last Month' }).click();
  await expect(page.getByTestId('line-net_income')).toBeVisible({ timeout: 15_000 });

  // 1. No tab. One line gives the way in.
  await expect(page.getByRole('tab', { name: /^By / })).toHaveCount(0);
  await page.getByRole('button', { name: 'See a profit and loss for each' }).click();
  const dialog = page.getByRole('dialog');
  for (const name of ['What you get', 'Who needs it', 'Who does not need it', 'An example']) {
    await expect(dialog.getByRole('heading', { name, exact: true })).toBeVisible();
  }

  // Escape closes the dialog, and the focus goes back to the line.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'See a profit and loss for each' })).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Start the setup' }).click();

  // 2. The names. The dialog stays open after the first one.
  await expect(dialog.getByRole('heading', { name: 'What do you want to compare?' })).toBeFocused();
  for (const name of ['Noodle Example', 'Pretzel Example']) {
    await dialog.getByLabel('New brand name').fill(name);
    await choose(() => page.keyboard.press('Enter'));
    await expect(dialog.getByRole('button', { name: `Delete ${name}` })).toBeVisible();
  }
  await dialog.getByRole('button', { name: 'Next' }).click();

  // 3. One answer for each register, and one exception. No raw code shows.
  await expect(dialog.getByRole('heading', { name: 'Which brand does each register sell?' })).toBeFocused();
  const toast = dialog.getByRole('radiogroup', { name: 'Which brand does Toast sell?' });
  const square = dialog.getByRole('radiogroup', { name: 'Which brand does Square sell?' });
  await choose(() => toast.getByRole('radio', { name: 'All of it is Noodle Example' }).click());
  await expect(toast.getByRole('radio', { name: 'All of it is Noodle Example' })).toBeChecked();
  await choose(() => square.getByRole('radio', { name: 'All of it is Pretzel Example' }).click());
  await expect(square.getByRole('radio', { name: 'All of it is Pretzel Example' })).toBeChecked();
  await dialog.getByRole('button', { name: /^Exceptions/ }).first().click();
  await expect(dialog.getByText('Items such as Gyoza and Ramen')).toBeVisible();
  await expect(dialog.getByText(/guid|00000000/)).toHaveCount(0);
  await dialog.getByRole('combobox', { name: 'Choice for Snacks' }).click();
  await choose(() => page.getByRole('option', { name: 'Pretzel Example' }).click());
  await expect(dialog.getByRole('button', { name: /^Exceptions.*\(1\)$/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Next' }).click();

  // 4. The owner stops, and continues later at the same step.
  await expect(dialog.getByRole('heading', { name: 'Is a bank account for one brand only?' })).toBeFocused();
  await expect(dialog.getByText(/^Step 3 of 5/)).toBeVisible();
  await expect.poll(async () => (await getServiceRoleClient().from('ledger_segment_setup').select('step').eq('restaurant_id', restaurantId).maybeSingle()).data?.step).toBe('banks');
  await page.reload();
  await page.getByRole('button', { name: 'Last Month' }).click();
  await page.getByRole('tab', { name: 'By brand' }).click();
  await expect(page.getByText('The setup is not complete')).toBeVisible();
  await page.getByRole('button', { name: 'Continue the setup' }).click();
  await expect(dialog.getByRole('heading', { name: 'Is a bank account for one brand only?' })).toBeFocused();

  // 5. One name pays both brands. The bank account tells the brand. The rent stays for all.
  for (const [mask, brand] of [['0001', 'Noodle Example'], ['0002', 'Pretzel Example']]) {
    await dialog.getByRole('combobox', { name: `Who uses Invented Bank ••${mask}` }).click();
    await choose(() => page.getByRole('option', { name: brand }).click());
    await expect(dialog.getByRole('combobox', { name: `Which money of Invented Bank ••${mask}` })).toBeEnabled();
  }
  await dialog.getByRole('combobox', { name: 'Which money of Invented Bank ••0001' }).click();
  await choose(() => page.getByRole('option', { name: 'Only the money that comes in' }).click());
  await expect(dialog.getByRole('combobox', { name: 'Which money of Invented Bank ••0001' })).toHaveText('Only the money that comes in');
  await dialog.getByRole('button', { name: 'Next' }).click();

  // 6. The royalty has the name of a brand.
  await expect(dialog.getByText(/Suggestion: Pretzel Example/)).toBeVisible();
  await choose(() => dialog.getByRole('button', { name: 'Use the suggestion' }).click());
  await expect(dialog.getByRole('combobox', { name: 'Choice for Pretzel Example Royalty' })).toHaveText('Pretzel Example');
  await dialog.getByRole('button', { name: 'Next' }).click();

  // 7. The result before the change. The books do not change before the click.
  await expect(dialog.getByText(/^3 register days and 3 bank transactions get a new brand/)).toBeVisible({ timeout: 20_000 });
  const preview = dialog.getByRole('region', { name: /^Result for/ });
  expect((await tableRows(preview)).map((row) => row.cells.map((cell) => cell.split('now')[0].trim()))).toEqual([
    [usd(480.4), usd(290.35), usd(0), usd(770.75)], [usd(0), usd(12.34), usd(100.01), usd(112.35)],
  ]);
  const activeSplit = async () => (await getServiceRoleClient().from('journal_entry_lines')
    .select('id, journal_entries!inner(restaurant_id)', { count: 'exact', head: true })
    .eq('journal_entries.restaurant_id', restaurantId).not('segment_id', 'is', null)).count;
  expect(await activeSplit()).toBe(0);
  await choose(() => dialog.getByRole('button', { name: 'Change 6 past entries' }).click());
  await expect(dialog.getByText('Done. 3 register days and 3 bank transactions changed.')).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByText(/^No past entry needs a change/)).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Finish and show the report' }).click();

  // 7 answers and the confirm, plus the exceptions: one category and one bank account
  expect(choices - 2).toBeLessThan(10);

  // 8. The report. Each row adds up, and the total column is the income statement.
  const report = page.getByRole('region', { name: 'Income statement by column' });
  await expect(report).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue the setup' })).toHaveCount(0);
  await expect(page.getByText(/Shared holds the amounts for all brands, such as rent/)).toBeVisible();
  expect(await report.locator('thead tr').first().locator('th').allTextContents()).toEqual(['Line', 'Noodle Example', 'Pretzel Example', 'Shared', 'Total']);
  const rows = (await tableRows(report)).filter((row) => row.cells.length === 4);
  for (const { head, cells } of rows) {
    const [noodle, pretzel, shared, total] = cells.map(cents);
    expect(noodle + pretzel + shared, head).toBe(total);
  }
  const net = rows.find((row) => /^Net sales/i.test(row.head))!;
  expect(net.cells).toEqual([usd(480.4), usd(290.35), usd(0), usd(770.75)]);

  await page.getByRole('tab', { name: 'Income Statement' }).click();
  await expect(page.getByTestId('line-net_income')).toBeVisible();
  const statement = await page.locator('[data-testid^="line-"]').evaluateAll((lines) => lines.map((line) => (line.textContent ?? '').match(/-?\$[\d,]+\.\d{2}/)?.[0]));
  expect(rows.map((row) => row.cells[3])).toEqual(statement);

  // 9. A phone
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('tab', { name: 'By brand' }).click();
  await page.getByRole('button', { name: 'Setup guide' }).click();
  await expect(dialog).toBeVisible();
  expect(await pageScroll(page)).toBeLessThanOrEqual(0);
});
