import { test, expect } from '@playwright/test';
import { format } from 'date-fns';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient } from '../helpers/e2e-service-role';

const VENDOR = 'E2E Receipt Produce Co';
const TOTAL = 42.5;

/**
 * Seed one processed receipt with one mapped line item, as the service role.
 * The line item maps to a seeded product, so the import creates no product.
 */
async function seedProcessedReceipt(restaurantId: string): Promise<string> {
  const supabase = getServiceRoleClient();

  const { data: product, error: productError } = await supabase
    .from('products')
    .insert({
      restaurant_id: restaurantId,
      sku: `E2E-RCPT-${Date.now()}`,
      name: 'E2E Receipt Tomatoes',
    })
    .select('id')
    .single();
  if (productError || !product) {
    throw new Error(`Failed to seed product: ${productError?.message}`);
  }

  // Use the local date. The UTC date is the next day on a US evening.
  const today = format(new Date(), 'yyyy-MM-dd');
  const { data: receipt, error: receiptError } = await supabase
    .from('receipt_imports')
    .insert({
      restaurant_id: restaurantId,
      vendor_name: VENDOR,
      purchase_date: today,
      total_amount: TOTAL,
      status: 'processed',
      file_name: 'e2e-receipt.jpg',
    })
    .select('id')
    .single();
  if (receiptError || !receipt) {
    throw new Error(`Failed to seed receipt: ${receiptError?.message}`);
  }

  const { error: lineError } = await supabase.from('receipt_line_items').insert({
    receipt_id: receipt.id,
    raw_text: 'TOMATOES 5 LB 42.50',
    parsed_name: 'Tomatoes',
    parsed_quantity: 5,
    parsed_unit: 'lb',
    parsed_price: TOTAL,
    unit_price: 8.5,
    line_sequence: 1,
    mapping_status: 'mapped',
    matched_product_id: product.id,
  });
  if (lineError) {
    throw new Error(`Failed to seed receipt line item: ${lineError.message}`);
  }

  return receipt.id;
}

test.describe('Receipt to expense', () => {
  test('owner imports a receipt and adds it as an expense', async ({ page }) => {
    const user = generateTestUser('receipt-expense');
    const restaurantId = await signUpAndCreateRestaurant(page, user);
    const receiptId = await seedProcessedReceipt(restaurantId);

    await page.goto('/receipt-import');
    await page.getByRole('tab', { name: /receipt history/i }).click();

    const receiptRow = page.getByRole('listitem', { name: new RegExp(`Receipt from ${VENDOR}`) });
    await expect(receiptRow).toBeVisible({ timeout: 10000 });
    await receiptRow.click();

    // Turn on the expense step before the import.
    const addExpense = page.getByLabel(/also add as expense/i);
    await expect(addExpense).toBeVisible({ timeout: 10000 });
    await addExpense.click();
    await expect(page.getByLabel(/amount/i)).toHaveValue(String(TOTAL));

    await page.getByRole('button', { name: /import \+ add expense/i }).click();
    await expect(page.getByText('Imported and added $42.50 to expenses').first()).toBeVisible({
      timeout: 10000,
    });

    // The import returns to the receipt list. Reopen the receipt.
    await page.getByRole('tab', { name: /receipt history/i }).click();
    await expect(receiptRow).toBeVisible({ timeout: 10000 });
    await receiptRow.click();
    await expect(page.getByText('Added to expenses · $42.50')).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel(/also add as expense/i)).toHaveCount(0);

    // The expense shows on the Expenses page.
    await page.getByRole('link', { name: /view in expenses/i }).click();
    await expect(page).toHaveURL(/\/expenses/);
    await expect(page.getByRole('button', { name: `Edit expense for ${VENDOR}` })).toBeVisible({
      timeout: 10000,
    });

    // The receipt links to exactly one expense with the receipt total.
    const { data: linked, error: linkedError } = await getServiceRoleClient()
      .from('receipt_imports')
      .select('status, pending_outflow:pending_outflows!pending_outflow_id(amount, vendor_name)')
      .eq('id', receiptId)
      .single();
    if (linkedError) throw linkedError;
    expect(linked.status).toBe('imported');
    expect(linked.pending_outflow).toMatchObject({ amount: TOTAL, vendor_name: VENDOR });
  });

  test('the import button fits at a 390px width with the expense label', async ({ page }) => {
    const user = generateTestUser('receipt-expense-mobile');
    const restaurantId = await signUpAndCreateRestaurant(page, user);
    await seedProcessedReceipt(restaurantId);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/receipt-import');
    await page.getByRole('tab', { name: /receipt history/i }).click();
    const receiptRow = page.getByRole('listitem', { name: new RegExp(`Receipt from ${VENDOR}`) });
    await expect(receiptRow).toBeVisible({ timeout: 10000 });
    await receiptRow.click();

    await page.getByLabel(/also add as expense/i).click();
    const importButton = page.getByRole('button', { name: /import \+ add expense/i });
    await expect(importButton).toBeVisible();

    // The full button is on screen. A clipped button hides the end of the label.
    const box = await importButton.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  });
});
