import { test, expect, type Page } from '@playwright/test';
import {
  signUpAndCreateRestaurant,
  generateTestUser,
  exposeSupabaseHelpers,
  type E2EHelperWindow,
} from '../helpers/e2e-supabase';

/**
 * E2E: the punch reminder screens
 *
 * Design: docs/superpowers/specs/2026-12-24-punch-reminders-design.md
 * (sections 3 and 6.4)
 *
 * 1. An owner turns off one punch reminder channel in Settings, and the
 *    choice stays after a reload.
 * 2. The employee clock page shows the notification banner.
 */

/** Link an employee record to the signed-in user, for the clock page. */
async function linkOwnerToEmployee(page: Page, name: string) {
  await exposeSupabaseHelpers(page);

  await page.evaluate(async (employeeName) => {
    const win = window as unknown as E2EHelperWindow;
    const user = await win.__getAuthUser();
    if (!user) throw new Error('No signed-in user');
    const restaurantId = await win.__getRestaurantId(user.id);
    if (!restaurantId) throw new Error('No restaurant id');

    const { error } = await win.__supabase.from('employees').insert({
      restaurant_id: restaurantId,
      user_id: user.id,
      name: employeeName,
      position: 'Server',
      status: 'active',
    });
    if (error) throw new Error(error.message);
  }, name);
}

test('owner turns off a punch reminder email and the choice stays', async ({ page }) => {
  const user = generateTestUser('punch-settings');
  await signUpAndCreateRestaurant(page, user);

  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Notifications' }).click();

  await expect(page.getByRole('rowheader', { name: 'Late clock-in' })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('rowheader', { name: 'Missed clock-out' })).toBeVisible();

  const lateEmail = page.getByRole('switch', { name: 'Late clock-in — Email' });
  await expect(lateEmail).toBeChecked();

  // The switch changes before the server replies. Wait for the save, or the
  // reload can cancel it.
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes('/rest/v1/notification_channel_settings') &&
      response.request().method() === 'POST',
  );
  await lateEmail.click();
  expect((await saved).ok()).toBe(true);
  await expect(lateEmail).not.toBeChecked();

  await page.reload();
  await page.getByRole('tab', { name: 'Notifications' }).click();

  await expect(lateEmail).not.toBeChecked({ timeout: 15000 });
  await expect(page.getByRole('switch', { name: 'Late clock-in — Push' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Missed clock-out — Email' })).toBeChecked();
});

test('clock page offers notifications', async ({ page }) => {
  // Headless browsers can report `denied`, and the banner then stays hidden.
  await page.addInitScript(() => {
    if ('Notification' in window) {
      Object.defineProperty(window.Notification, 'permission', {
        configurable: true,
        get: () => 'default',
      });
    }
  });

  const user = generateTestUser('punch-banner');
  await signUpAndCreateRestaurant(page, user);
  await linkOwnerToEmployee(page, user.fullName);

  await page.goto('/employee/clock');

  await expect(page.getByText(`Welcome, ${user.fullName}`)).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Enable notifications to know immediately when your shifts change')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enable', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Not now' })).toBeVisible();
});
