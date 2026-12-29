import { expect, test } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';

import { getServiceRoleClient } from '../helpers/e2e-service-role';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

// Invented data. Each day is some days ago, so that it is complete in each time zone.
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const label = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const PAID = daysAgo(9);
const CASH = daysAgo(7);
const SHORT = daysAgo(6);
const ORDER = daysAgo(4);

/** Write the register rows that a Focus file and a Toast sync write. */
async function seedRegisters(restaurantId: string) {
  const db = getServiceRoleClient();
  const sale = (pos: string, id: string, date: string, amount: number) => ({
    restaurant_id: restaurantId, pos_system: pos, external_order_id: id, external_item_id: `${id}-item`,
    item_name: 'Party tray', quantity: 1, unit_price: amount, total_price: amount, sale_date: date, item_type: 'sale',
  });
  const check = (id: string, date: string, total: number) =>
    ({ restaurant_id: restaurantId, business_date: date, focus_check_id: id, total });
  const tender = (id: string, date: string, name: string, amount: number) =>
    ({ restaurant_id: restaurantId, business_date: date, focus_check_id: id, payment_key: '1', name, amount });

  const results = [
    await db.from('focus_orders').insert([check('c1', CASH, 6.5), check('c2', SHORT, 40)]),
    // A bill of 10.00 for a check of 6.50, and 28.00 for a check of 40.00
    await db.from('focus_payments').insert([tender('c1', CASH, 'Next $10', 10), tender('c2', SHORT, 'Cash', 28)]),
    await db.from('toast_orders').insert({
      restaurant_id: restaurantId, toast_order_guid: 'o1', toast_restaurant_guid: 'r1', order_date: ORDER, raw_json: {},
    }),
    await db.from('toast_payments').insert({
      restaurant_id: restaurantId, toast_order_guid: 'o1', toast_payment_guid: 'p1', payment_type: 'CREDIT',
      amount: 108, payment_date: PAID, payment_status: 'CAPTURED', raw_json: {},
    }),
    await db.from('unified_sales').insert([
      sale('focus', 'c1', CASH, 6.5), sale('focus', 'c2', SHORT, 40), sale('toast', 'o1', ORDER, 108),
    ]),
  ];
  for (const { error } of results) expect(error).toBeNull();
}

test('cash change and a prepaid order post with no difference, and a cash shortage waits', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser('sales-posting'));
  const restaurantId = await page.evaluate(() =>
    (window as unknown as { __getRestaurantId: () => Promise<string> }).__getRestaurantId());

  // The setup screen is not the subject of this test, so start with the function that it uses.
  const startError = await page.evaluate(async ({ id, date }) => {
    const { __supabase: db } = window as unknown as { __supabase: SupabaseClient };
    const { error } = await db.rpc('save_sales_posting_settings', { p_restaurant_id: id, p_start_date: date });
    return error?.message ?? null;
  }, { id: restaurantId, date: daysAgo(12) });
  expect(startError).toBeNull();
  await seedRegisters(restaurantId);
  await page.goto('/banking/sales-posting');

  // Set each account: first the suggested ones, then add the others.
  await page.getByRole('tab', { name: 'Accounts' }).click();
  await expect(page.getByText('Orders paid before their day')).toBeVisible();
  await expect(page.getByText('Orders paid after their day')).toBeVisible();
  await page.getByRole('button', { name: /^Use \d+ suggested/ }).click();
  await expect(page.getByRole('button', { name: /^Use \d+ suggested/ })).toBeHidden();
  const add = page.getByRole('button', { name: /^Add an account for / });
  for (let left = await add.count(); left > 0; left -= 1) {
    await add.first().click();
    await expect(add).toHaveCount(left - 1);
  }

  await page.getByRole('tab', { name: 'Days' }).click();
  await page.getByRole('button', { name: 'Post now' }).click();
  const row = (date: string) => page.getByRole('row', { name: new RegExp(label(date)) });
  for (const date of [PAID, CASH, ORDER]) {
    await expect(row(date)).toContainText('Posted');
    await expect(row(date)).toContainText('Payments and sales agree');
  }
  await expect(row(SHORT)).not.toContainText('Posted');
  await expect(row(SHORT)).toContainText('$12.00');
});
