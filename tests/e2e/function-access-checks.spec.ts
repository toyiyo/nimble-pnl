import { test, expect } from '@playwright/test';
import {
  signUpAndCreateRestaurant,
  generateTestUser,
  setUserRole,
  exposeSupabaseHelpers,
  type E2EHelperWindow,
} from '../helpers/e2e-supabase';

test('a chef publishes the week from the Scheduling page', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser('chef-publish'));
  await exposeSupabaseHelpers(page);
  await page.evaluate(async () => {
    const w = window as unknown as E2EHelperWindow;
    const restaurantId = await w.__getRestaurantId();
    if (!restaurantId) throw new Error('No restaurant');
    const [employee] = await w.__insertEmployees(
      [{ name: 'Pat Publisher', position: 'Server', status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1500 }],
      restaurantId,
    );

    // Wednesday of the current local week.
    const start = new Date();
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7) + 2);
    start.setHours(10, 0, 0, 0);
    const end = new Date(start);
    end.setHours(16, 0, 0, 0);
    const { error } = await w.__supabase.from('shifts').insert({
      restaurant_id: restaurantId,
      employee_id: employee.id,
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      position: 'Server',
    });
    if (error) throw new Error(error.message);
  });

  await setUserRole(page, 'chef');
  await page.goto('/scheduling');
  const publish = page.getByRole('button', { name: 'Publish', exact: true });
  await expect(publish).toBeEnabled({ timeout: 15000 });
  await publish.click();

  const response = page.waitForResponse((resp) => resp.url().includes('/rpc/publish_schedule'));
  await page
    .getByRole('dialog', { name: /publish schedule/i })
    .getByRole('button', { name: /publish schedule/i })
    .click();
  expect((await response).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Unpublish', exact: true })).toBeVisible({ timeout: 15000 });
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
