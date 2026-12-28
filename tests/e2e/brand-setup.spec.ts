import { expect, test, type Locator, type Page } from '@playwright/test';

import { seedCoBrandBooks } from '../helpers/e2e-brand-books';
import { getServiceRoleClient } from '../helpers/e2e-service-role';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

// A co-brand store sets up the report by brand from zero. Two registers, one with an
// exception, two bank accounts, and a delivery partner that pays both brands under one
// name. All names and amounts are invented.

const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
const cents = (text: string) => Math.round(Number(text.replace(/[$,]/g, '')) * 100);

/** The first day of the last month of the restaurant, in UTC. */
function lastMonthDay() {
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit' }).format(new Date()).split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1));
}

const pageScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tableRows = (region: Locator) => region.locator('tbody tr').evaluateAll((rows) => rows.map((row) => ({
  head: row.querySelector('th')?.textContent ?? '', cells: [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? ''),
})));

test('a co-brand store sets up the report, and the columns add up to the income statement', async ({ page }) => {
  test.setTimeout(150_000);
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('brand-setup'));
  await seedCoBrandBooks(restaurantId);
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
  await expect(dialog.getByRole('heading', { name: 'Which brands, locations or departments do you have?' })).toBeFocused();
  for (const name of ['Noodle Example', 'Pretzel Example']) {
    await dialog.getByLabel('New brand name').fill(name);
    await choose(() => page.keyboard.press('Enter'));
    await expect(dialog.getByRole('button', { name: `Delete ${name}` })).toBeVisible();
  }
  await dialog.getByRole('button', { name: 'Next' }).click();

  // 3. One answer for each register, and one exception. No raw code shows.
  await expect(dialog.getByRole('heading', { name: 'Which brand uses each register?' })).toBeFocused();
  const toast = dialog.getByRole('radiogroup', { name: 'Which brand uses Toast?' });
  const square = dialog.getByRole('radiogroup', { name: 'Which brand uses Square?' });
  await choose(() => toast.getByRole('radio', { name: 'Only Noodle Example' }).click());
  await expect(toast.getByRole('radio', { name: 'Only Noodle Example' })).toBeChecked();
  await choose(() => square.getByRole('radio', { name: 'Only Pretzel Example' }).click());
  await expect(square.getByRole('radio', { name: 'Only Pretzel Example' })).toBeChecked();
  await dialog.getByRole('button', { name: /^Exceptions/ }).first().click();
  await expect(dialog.getByText('Items such as Gyoza and Ramen')).toBeVisible();
  await expect(dialog.getByText(/"guid"|00000000/)).toHaveCount(0);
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
  // The sales of last month have no brand yet. The page explains it, and does not show an error.
  const month = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(lastMonthDay());
  const note = page.getByRole('note').filter({ hasText: `The sales of ${month} have no brand yet` });
  await expect(note).toContainText('This is not an error. The total is correct.');
  await expect(note.getByRole('button', { name: 'Apply the brands to past entries' })).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(`Share of net sales ${month}`) })).toBeVisible();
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
  await expect(dialog.getByText(/^Your answers already apply to new entries\. You added the brands on /)).toBeVisible();
  // Sales Posting covers the full month, so no deposit stands for register sales.
  await expect(dialog.getByText(/that split can be wrong/)).toHaveCount(0);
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
  await expect(page.getByRole('note')).toHaveCount(0);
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
  // No other control covers the main button.
  const main = dialog.getByRole('button', { name: /^(Next|Finish and show the report)$/ });
  expect(await main.evaluate((button) => {
    const box = button.getBoundingClientRect();
    return [0.1, 0.5, 0.9].every((part) => document.elementsFromPoint(box.left + box.width * part, box.top + box.height / 2)[0] === button);
  })).toBe(true);
  await expect(page.locator('[aria-label*="assistant" i]')).toBeHidden();
});
