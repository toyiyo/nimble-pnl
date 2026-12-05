import { test, expect } from '@playwright/test';
import { exposeSupabaseHelpers, generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import type { E2EHelperWindow } from '../helpers/e2e-supabase';

test.describe('Bank Transactions Bulk Edit', () => {
  test('should enable selection mode and select transactions', async ({ page }) => {
    const user = generateTestUser('bulk-edit');
    await signUpAndCreateRestaurant(page, user);

    // Navigate to Banking page
    await page.goto('/banking');
    await expect(page.getByRole('heading', { name: /banking/i })).toBeVisible();

    // Create test transactions using Supabase helpers
    await exposeSupabaseHelpers(page);
    
    const transactions = await page.evaluate(async () => {
      const user = await (window as unknown as E2EHelperWindow).__getAuthUser();
      if (!user?.id) throw new Error('No user session');

      const restaurantId = await (window as unknown as E2EHelperWindow).__getRestaurantId(user.id);
      if (!restaurantId) throw new Error('No restaurant');

      // Create a connected bank first
      const stripeAccountId = `test-bank-${crypto.randomUUID()}`;
      const { data: bank, error: bankError } = await (window as unknown as E2EHelperWindow).__supabase
        .from('connected_banks')
        .insert({
          restaurant_id: restaurantId,
          stripe_financial_account_id: stripeAccountId,
          institution_name: 'Test Bank',
          status: 'connected',
        })
        .select()
        .single();

      if (bankError) throw bankError;

      // Create test transactions
      const txns = [
        {
          restaurant_id: restaurantId,
          connected_bank_id: bank.id,
          stripe_transaction_id: `test-txn-${crypto.randomUUID()}`,
          description: 'Test Transaction 1',
          amount: -100.00,
          transaction_date: new Date().toISOString().split('T')[0],
          is_categorized: false,
        },
        {
          restaurant_id: restaurantId,
          connected_bank_id: bank.id,
          stripe_transaction_id: `test-txn-${crypto.randomUUID()}`,
          description: 'Test Transaction 2',
          amount: -50.00,
          transaction_date: new Date().toISOString().split('T')[0],
          is_categorized: false,
        },
        {
          restaurant_id: restaurantId,
          connected_bank_id: bank.id,
          stripe_transaction_id: `test-txn-${crypto.randomUUID()}`,
          description: 'Test Transaction 3',
          amount: -75.00,
          transaction_date: new Date().toISOString().split('T')[0],
          is_categorized: false,
        },
      ];

      const { data, error } = await (window as unknown as E2EHelperWindow).__supabase
        .from('bank_transactions')
        .insert(txns)
        .select();

      if (error) throw error;
      return data;
    });

    expect(transactions).toHaveLength(3);

    // Reload page to see transactions
    await page.reload();
    await expect(page.getByRole('heading', { name: /banking/i })).toBeVisible();

    // Wait for transactions to load
    await page.waitForTimeout(2000);

    // Click "Select" button to enter selection mode
    const selectButton = page.getByRole('button', { name: /^select$/i });
    await expect(selectButton).toBeVisible({ timeout: 10000 });
    await selectButton.click();

    // Verify selection mode is active (button changes to "Done")
    await expect(page.getByRole('button', { name: /^done$/i })).toBeVisible();

    // Verify row checkboxes appear
    const rowCheckboxes = page.locator('[data-testid="bank-transaction-row"]').getByRole('checkbox');
    const checkboxCount = await rowCheckboxes.count();
    expect(checkboxCount).toBeGreaterThan(0);

    // Select first transaction by clicking checkbox
    await rowCheckboxes.first().click();

    // Verify bulk action bar appears
    await expect(page.getByText(/1 selected/i)).toBeVisible({ timeout: 5000 });

    // Select second transaction
    await rowCheckboxes.nth(1).click();

    // Verify count updates
    await expect(page.getByText(/2 selected/i)).toBeVisible();

    // Test bulk categorize action
    const categorizeButton = page.getByRole('button', { name: /categorize/i }).last();
    await categorizeButton.click();

    // Verify side panel opens
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('heading', { name: /categorize.*transaction/i })).toBeVisible();

    // Pick a category from the restaurant's default chart of accounts.
    // The account selector's role is combobox but it carries no accessible
    // name, so scope the query to the dialog to find it. The popover's
    // search input also carries role combobox and can outlive its close
    // animation in the DOM, so pin to the first match: the trigger button,
    // which renders before the portaled popover content in DOM order.
    const categorySelector = page.getByRole('dialog').getByRole('combobox').first();
    await expect(categorySelector).toBeVisible({ timeout: 10000 });
    await categorySelector.click();
    await page.getByPlaceholder(/search accounts/i).fill('Office Supplies');
    await page.getByRole('option', { name: /office supplies/i }).click();
    await expect(categorySelector).toContainText(/office supplies/i);

    // Apply the category to both selected transactions
    await page.getByRole('button', { name: /apply to 2 transactions/i }).click();

    // Verify the success toast
    await expect(page.getByText(/2 transactions categorized/i)).toBeVisible({ timeout: 10000 });

    // A successful apply exits selection mode automatically
    await expect(page.getByRole('button', { name: /^select$/i })).toBeVisible({ timeout: 10000 });

    // Switch to the Categorized tab and confirm both rows show the new category
    await page.getByRole('tab', { name: /categorized/i }).click();
    const categorizedRows = page
      .locator('[data-testid="bank-transaction-row"]')
      .filter({ hasText: 'Office Supplies' });
    await expect(categorizedRows).toHaveCount(2, { timeout: 10000 });
  });

  test('should support range selection with shift+click', async ({ page }) => {
    const user = generateTestUser();
    await signUpAndCreateRestaurant(page, user);

    // Navigate to Banking page
    await page.goto('/banking');
    
    // Create test transactions
    await exposeSupabaseHelpers(page);
    
    await page.evaluate(async () => {
      const user = await (window as unknown as E2EHelperWindow).__getAuthUser();
      const restaurantId = await (window as unknown as E2EHelperWindow).__getRestaurantId(user.id);

      const stripeAccountId = `test-bank-${crypto.randomUUID()}`;
      const { data: bank, error: bankError } = await (window as unknown as E2EHelperWindow).__supabase
        .from('connected_banks')
        .insert({
          restaurant_id: restaurantId,
          stripe_financial_account_id: stripeAccountId,
          institution_name: 'Test Bank',
          status: 'connected',
        })
        .select()
        .single();
      if (bankError) throw bankError;

      const txns = Array.from({ length: 5 }, (_, i) => ({
        restaurant_id: restaurantId,
        connected_bank_id: bank.id,
        stripe_transaction_id: `test-txn-${crypto.randomUUID()}`,
        description: `Transaction ${i + 1}`,
        amount: -100.00,
        transaction_date: new Date().toISOString().split('T')[0],
        is_categorized: false,
      }));

      const { error } = await (window as unknown as E2EHelperWindow).__supabase
        .from('bank_transactions')
        .insert(txns);
      if (error) throw error;
    });

    await page.reload();
    await page.waitForTimeout(2000);

    // Enter selection mode
    await page.getByRole('button', { name: /^select$/i }).click();

    // Click first transaction
    const rows = page.locator('[data-testid="bank-transaction-row"]');
    await rows.first().click();
    await expect(page.getByText(/1 selected/i)).toBeVisible();

    // Shift+click third transaction to select range
    await rows.nth(2).click({ modifiers: ['Shift'] });
    
    // Should have selected 3 transactions (first, second, third)
    await expect(page.getByText(/3 selected/i)).toBeVisible({ timeout: 5000 });
  });
});
