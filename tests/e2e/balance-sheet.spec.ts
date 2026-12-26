import { test, expect } from '@playwright/test';
import { signUpAndCreateRestaurant, generateTestUser, exposeSupabaseHelpers } from '../helpers/e2e-supabase';

test('Balance Sheet, Cash Flow and Trial Balance agree with each other', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser());
  await exposeSupabaseHelpers(page);
  await page.evaluate(async () => {
    const w = window as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    await w.__seedBalanceSheet({ restaurantId: await w.__getRestaurantId() });
  });

  await page.goto('/financial-statements');
  await page.getByRole('tab', { name: 'Balance Sheet' }).click();
  const sheet = page.getByRole('region', { name: 'Balance Sheet' });
  await expect(sheet.getByRole('button', { name: /1000 Cash, \$7,800\.00/ })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /1200 Inventory, \$800\.00/ })).toBeVisible();
  await expect(sheet.getByTestId('line-total_assets')).toContainText('$8,600.00');
  await expect(sheet.getByTestId('line-total_liabilities')).toContainText('$900.00');
  await expect(sheet.getByTestId('line-retained_earnings_prior')).toContainText('$0.00');
  await expect(sheet.getByTestId('line-current_year_net_income')).toContainText('$700.00');
  await expect(sheet.getByTestId('line-total_equity')).toContainText('$7,700.00');
  await expect(sheet.getByTestId('line-total_liabilities_and_equity')).toContainText('$8,600.00');
  await expect(sheet.getByRole('alert')).toHaveCount(0);

  await page.getByRole('tab', { name: 'Cash Flow' }).click();
  const cash = page.getByRole('region', { name: 'Cash Flow Statement' });
  await expect(cash.getByTestId('line-net_change')).toContainText('$7,800.00');
  await expect(cash.getByTestId('line-closing_cash')).toContainText('$7,800.00');

  await page.getByRole('tab', { name: 'Trial Balance' }).click();
  const trial = page.getByRole('region', { name: 'Trial Balance' });
  await expect(trial.getByRole('button', { name: /1000 Cash, Debit \$7,800\.00/ })).toBeVisible();
  await expect(trial.getByRole('alert')).toHaveCount(0);
});
