import { test, expect } from '@playwright/test';
import {
  signUpAndCreateRestaurant,
  generateTestUser,
  setUserRole,
  exposeSupabaseHelpers,
  type E2EHelperWindow,
} from '../helpers/e2e-supabase';

test('Scheduling shows publish and copy only with the scheduling edit right', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser('sched-right'));

  await page.goto('/scheduling');
  const print = page.getByRole('button', { name: 'Print' });
  const publish = page.getByRole('button', { name: 'Publish', exact: true });
  const copyWeek = page.getByRole('button', { name: 'Copy week' });
  await expect(print).toBeVisible({ timeout: 15000 });
  await expect(publish).toBeVisible();
  await expect(copyWeek).toBeVisible();

  // chef has view:scheduling and does not have edit:scheduling.
  await setUserRole(page, 'chef');
  await page.goto('/scheduling');
  await expect(print).toBeVisible({ timeout: 15000 });
  await expect(publish).toHaveCount(0);
  await expect(copyWeek).toHaveCount(0);
});

test('a new purchase order gets its number', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser('po-number'));
  await exposeSupabaseHelpers(page);
  await page.evaluate(async () => {
    const w = window as unknown as E2EHelperWindow;
    const restaurantId = await w.__getRestaurantId();
    if (!restaurantId) throw new Error('No restaurant');
    const { error } = await w.__supabase.from('purchase_orders').insert({ restaurant_id: restaurantId });
    if (error) throw new Error(error.message);
  });

  await page.goto('/purchase-orders');
  await expect(page.getByText(/^PO-\d{4}-000001$/)).toBeVisible({ timeout: 15000 });
});
