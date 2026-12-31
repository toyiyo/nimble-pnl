import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

import { getServiceRoleClient } from '../helpers/e2e-service-role';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** signUpAndCreateRestaurant uses this time zone. The UTC date can already be the next day. */
const todayInChicago = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());

/** Two registers with sales on the same day, and one deposit of today in the food sales account. */
async function seedSales(restaurantId: string) {
  const db = getServiceRoleClient();
  const { data: account, error: accountError } = await db.from('chart_of_accounts')
    .select('id').eq('restaurant_id', restaurantId).eq('account_code', '4000').single();
  if (accountError) throw accountError;
  const { data: bank, error: bankError } = await db.from('connected_banks').insert({
    restaurant_id: restaurantId, stripe_financial_account_id: `test-bank-${randomUUID()}`, institution_name: 'Invented Bank',
  }).select('id').single();
  if (bankError) throw bankError;
  const { error: depositError } = await db.from('bank_transactions').insert({
    restaurant_id: restaurantId, connected_bank_id: bank.id, stripe_transaction_id: `test-txn-${randomUUID()}`,
    transaction_date: new Date().toISOString(), description: 'INVENTED DEPOSIT', amount: 1164,
    category_id: account.id, is_categorized: true,
  });
  if (depositError) throw depositError;
  const sale = (pos_system: string, item_name: string, pos_category: string | null) => ({
    restaurant_id: restaurantId, pos_system, external_order_id: randomUUID(), external_item_id: randomUUID(), item_name,
    quantity: 1, unit_price: 10, total_price: 10, sale_date: daysAgo(40), item_type: 'sale', pos_category,
  });
  const { error: saleError } = await db.from('unified_sales').insert([
    sale('toast', 'Pretzel', '{"guid": "00000000-0000-4000-8000-000000000001"}'),
    sale('toast', 'Lemonade', '12'),
    sale('shift4', 'Card sale', null),
  ]);
  if (saleError) throw saleError;
  // An older choice with no sale in the last 90 days, and the account of the delivery fees.
  const choice = (qualifier: string) => ({ restaurant_id: restaurantId, role: 'sales', qualifier, account_id: account.id });
  const { error: choiceError } = await db.from('ledger_account_roles').insert([choice('Winter'), choice('fee')]);
  if (choiceError) throw choiceError;
}

const step = (page: Page, name: RegExp) => page.getByRole('button', { name });

/** The page must not scroll to the side. */
const sideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('an owner sets up sales posting, and sees one status line after the start', async ({ page }) => {
  test.slow();
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('sales-setup'));
  await seedSales(restaurantId);
  await page.goto('/banking/sales-posting');

  // 1. The explanation and the suggested date
  await expect(page.getByRole('heading', { name: 'What Sales Posting changes' })).toBeVisible();
  await expect(page.getByText(/1 deposit of this month is already in a sales account/)).toBeVisible();
  const date = page.getByLabel('Start date', { exact: true });
  const suggested = await date.inputValue();
  expect(suggested).toMatch(/-01$/);
  expect(suggested > todayInChicago()).toBe(true);

  // 2. The warning for a date that counts the deposit two times
  await date.fill(daysAgo(20));
  await expect(page.getByText('1 deposit from this date can count two times.')).toBeVisible();
  await expect(page.getByText(/with a total of \$1,164\.00/)).toBeVisible();
  await page.getByRole('button', { name: /^Start on / }).click();
  await expect(date).toHaveValue(suggested);
  await expect(step(page, /1\. Start date .* Done$/)).toBeVisible();

  // 3. The accounts. No raw code shows.
  await step(page, /2\. Accounts/).press('Enter');
  await expect(page.getByText('Items such as Pretzel')).toBeVisible();
  await expect(page.getByText('Register code 12')).toBeVisible();
  await expect(page.getByText(/\bguid\b/)).toHaveCount(0);

  // All categories go back in the main account. The other main accounts stay.
  await page.getByRole('button', { name: /^Use \d+ suggested accounts?$/ }).first().click();
  await page.getByRole('button', { name: 'Put all in the main sales account' }).click();
  await expect(page.getByRole('alertdialog').getByRole('listitem')).toHaveText(['Winter']);
  await page.getByRole('button', { name: 'Use the main account' }).click();
  await expect(page.getByText(/^All categories go in the main sales account/)).toBeVisible();
  const { data: saved } = await getServiceRoleClient().from('ledger_account_roles')
    .select('qualifier').eq('restaurant_id', restaurantId).eq('role', 'sales').order('qualifier');
  expect(saved?.map((row) => row.qualifier)).toEqual(['', 'fee', 'service_charge']);

  // 4. The registers show with a start date in the future
  await step(page, /4\. Registers Choose Shift4 and Toast Not done/).click();
  await page.getByRole('button', { name: 'Turn Shift4 off' }).click();
  await expect(step(page, /4\. Registers Toast Done$/)).toBeVisible();

  // 5. A phone
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await sideScroll(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });

  // 6. The start
  await page.getByRole('button', { name: 'Start sales posting' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('After a day posts, you cannot move the start date to a later day.');
  // The focus returns to the button after Escape
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Start sales posting' })).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Start sales posting' }).click();
  await expect(page.locator('p[role="status"]', { hasText: /^Sales posting starts on / })).toBeFocused();
  await expect(page.getByText('Set up in 4 steps')).toHaveCount(0);

  // 7. The choice of the register is in the database
  await page.reload();
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.getByRole('switch', { name: /Shift4/ })).not.toBeChecked();

  // 8. An earlier date brings the deposit back, and the status line says so
  await page.getByLabel('Start date', { exact: true }).fill(daysAgo(20));
  await expect(page.getByText('1 deposit from this date can count two times.')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').filter({ hasText: '1 deposit needs you.' })).toBeVisible();
  await page.getByRole('button', { name: 'Show the deposits' }).click();
  await expect(page.getByText('INVENTED DEPOSIT')).toBeVisible();
});
