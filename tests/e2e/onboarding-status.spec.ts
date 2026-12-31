import { test, expect, type Page } from '@playwright/test';
import { generateTestUser, signUpAndCreateRestaurant, exposeSupabaseHelpers, type E2EHelperWindow } from '../helpers/e2e-supabase';
import { seedInventoryUsage } from '../helpers/e2e-service-role';

/** Open the dashboard with the onboarding drawer open. */
async function openDrawer(page: Page) {
  await page.evaluate(() => localStorage.removeItem('onboarding_drawer_dismissed'));
  await page.goto('/');
  const drawer = page.getByRole('dialog').filter({ hasText: 'Getting Started' });
  await expect(drawer).toBeVisible({ timeout: 15000 });
  return drawer;
}

test.describe('onboarding status', () => {
  test('shows the completed steps and asks for no exact count', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser());

    // The owner is the only member, so the collaborators step is not complete.
    let drawer = await openDrawer(page);
    await expect(drawer.getByText('0 / 8 completed')).toBeVisible();

    await exposeSupabaseHelpers(page);
    const restaurantId = await page.evaluate(() =>
      (window as unknown as E2EHelperWindow).__getRestaurantId()
    );
    if (!restaurantId) throw new Error('No restaurant');
    await seedInventoryUsage(restaurantId, [
      { totalCost: 5, transactionDate: '2026-01-05' },
      { totalCost: 6, transactionDate: '2026-01-06' },
    ]);

    const rowChecks: Array<{ prefer: string; url: URL }> = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/rest/v1/inventory_transactions' && url.searchParams.get('select') === 'id') {
        rowChecks.push({ prefer: request.headers()['prefer'] ?? '', url });
      }
    });

    drawer = await openDrawer(page);
    await expect(drawer.getByText('1 / 8 completed')).toBeVisible();

    expect(rowChecks.length).toBeGreaterThan(0);
    for (const { prefer, url } of rowChecks) {
      expect(prefer).not.toContain('count=');
      expect(url.searchParams.get('limit')).toBe('1');
    }
  });
});
