import { test, expect } from '@playwright/test';
import { signUpAndCreateRestaurant, generateTestUser, exposeSupabaseHelpers } from '../helpers/e2e-supabase';

test('Income Statement reads the ledger, and register sales stay on Operations', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser());
  await exposeSupabaseHelpers(page);
  await page.evaluate(async () => {
    const w = window as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    await w.__seedIncomeStatement({ restaurantId: await w.__getRestaurantId() });
  });

  await page.goto('/financial-statements');
  const statement = page.getByRole('region', { name: 'Income Statement' });
  await expect(statement).toBeVisible({ timeout: 15000 });

  // The seed posts 1,500 of sales, 500 of cost of goods and 400 of expenses.
  await expect(statement.getByTestId('line-net_sales')).toContainText('$1,500.00');
  await expect(statement.getByTestId('line-gross_profit')).toContainText('$1,000.00');
  await expect(statement.getByTestId('line-prime_cost')).toContainText('$500.00');
  await expect(statement.getByTestId('line-total_controllable')).toContainText('$400.00');
  await expect(statement.getByTestId('line-net_income')).toContainText('$600.00');
  await expect(statement.getByTestId('line-net_income')).toContainText('40.0%');

  // A number opens its ledger lines.
  await statement.getByRole('button', { name: /4000 Food Sales/ }).click();
  const ledger = page.getByRole('dialog');
  await expect(ledger.getByText('Seed revenue')).toBeVisible();
  await expect(ledger.getByText('Lines 1 to 1 of 1')).toBeVisible();
  await page.keyboard.press('Escape');

  // The register sold 1,400 net of discounts. That number is an estimate.
  await page.getByRole('tab', { name: 'Operations' }).click();
  await expect(page.getByText('Estimates, not the books')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Operations' }).getByText('$1,400.00')).toBeVisible();
});
