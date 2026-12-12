import { test, expect, type Page } from '@playwright/test';
import {
  exposeSupabaseHelpers,
  generateTestUser,
  signUpAndCreateRestaurant,
  type E2EHelperWindow,
} from '../helpers/e2e-supabase';

// The check uses today in the restaurant time zone. A base date 30 days ago
// stays in the past in every time zone, so the suggested date is the base date.
function buildDates() {
  const base = new Date();
  base.setDate(base.getDate() - 30);
  if (base.getMonth() === 1 && base.getDate() === 29) base.setDate(28);
  const pad = (n: number) => String(n).padStart(2, '0');
  const md = `${pad(base.getMonth() + 1)}-${pad(base.getDate())}`;
  return {
    oldDate: `${base.getFullYear() - 3}-${md}`,
    suggestedDate: `${base.getFullYear()}-${md}`,
  };
}

async function seedSupplier(page: Page, name: string) {
  await exposeSupabaseHelpers(page);
  return page.evaluate(async (supplierName) => {
    const win = window as unknown as E2EHelperWindow;
    const authUser = await win.__getAuthUser();
    if (!authUser?.id) throw new Error('No user session');
    const restaurantId = await win.__getRestaurantId(authUser.id);
    if (!restaurantId) throw new Error('No restaurant');
    const { error } = await win.__supabase
      .from('suppliers')
      .insert({ restaurant_id: restaurantId, name: supplierName });
    if (error) throw error;
    return restaurantId;
  }, name);
}

async function readIssueDate(page: Page, restaurantId: string, vendor: string) {
  return page.evaluate(
    async ({ rid, vendorName }) => {
      const win = window as unknown as E2EHelperWindow;
      const { data, error } = await win.__supabase
        .from('pending_outflows')
        .select('issue_date')
        .eq('restaurant_id', rid)
        .eq('vendor_name', vendorName)
        .single();
      if (error) throw error;
      return data.issue_date as string;
    },
    { rid: restaurantId, vendorName: vendor },
  );
}

async function enterOldExpense(page: Page, vendor: string, oldDate: string) {
  await page.goto('/expenses');
  await expect(page.getByRole('heading', { name: 'Expenses', exact: true })).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: 'Add expense' }).first().click();

  const sheet = page.getByRole('dialog', { name: 'Add expense' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: /enter manually/i }).click();

  await sheet.getByRole('combobox').first().click();
  await page.getByPlaceholder('Select or create vendor...').fill(vendor);
  await page.getByRole('option', { name: vendor, exact: true }).click();

  await sheet.getByLabel('Invoice date').fill(oldDate);
  await sheet.getByLabel('Total amount').fill('42.50');
  await sheet.getByRole('button', { name: /save expense/i }).click();

  const confirm = page.getByRole('alertdialog', { name: 'Check the invoice date' });
  await expect(confirm).toBeVisible();
  return confirm;
}

test.describe('Expense date check', () => {
  test('Keep saves the old date after the confirm dialog', async ({ page }) => {
    const user = generateTestUser('expense-date-keep');
    await signUpAndCreateRestaurant(page, user);
    const vendor = `Old Date Vendor ${Date.now()}`;
    const restaurantId = await seedSupplier(page, vendor);
    const { oldDate } = buildDates();

    const confirm = await enterOldExpense(page, vendor, oldDate);
    await confirm.getByRole('button', { name: /^Keep / }).click();

    await expect(confirm).toBeHidden({ timeout: 10000 });
    await expect(page.getByRole('button', { name: `Edit expense for ${vendor}` })).toBeVisible({ timeout: 10000 });
    expect(await readIssueDate(page, restaurantId, vendor)).toBe(oldDate);
  });

  test('Use saves the suggested date after the confirm dialog', async ({ page }) => {
    const user = generateTestUser('expense-date-use');
    await signUpAndCreateRestaurant(page, user);
    const vendor = `Suggested Date Vendor ${Date.now()}`;
    const restaurantId = await seedSupplier(page, vendor);
    const { oldDate, suggestedDate } = buildDates();

    const confirm = await enterOldExpense(page, vendor, oldDate);
    await confirm.getByRole('button', { name: /^Use / }).click();

    await expect(confirm).toBeHidden({ timeout: 10000 });
    await expect(page.getByRole('button', { name: `Edit expense for ${vendor}` })).toBeVisible({ timeout: 10000 });
    expect(await readIssueDate(page, restaurantId, vendor)).toBe(suggestedDate);
  });
});
