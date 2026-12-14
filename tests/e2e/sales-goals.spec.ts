import { test, expect, type Page } from '@playwright/test';
import { signUpAndCreateRestaurant, generateTestUser, exposeSupabaseHelpers } from '../helpers/e2e-supabase';

/**
 * E2E: Sales goals (/goals)
 *
 * Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md
 * Plan: docs/superpowers/plans/2026-12-13-sales-goals-plan.md (task 15)
 *
 * The owner sees the intro, creates a units goal for one item on all POS,
 * sees progress that matches the seeded sales, changes the target, and
 * archives the goal. The intro then shows again.
 */

interface WindowHelpers {
  __supabase: {
    from: (table: string) => {
      insert: (rows: unknown[]) => Promise<{ error: { message: string } | null }>;
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          single: () => Promise<{ data: { timezone: string | null } | null; error: { message: string } | null }>;
        };
      };
    };
  };
  __getRestaurantId: (userId?: string) => Promise<string | null>;
}

const GOAL_ITEM = 'E2E Goal Burger';
const OTHER_ITEM = 'E2E Goal Fries';

/**
 * Seed today's sales in the restaurant time zone. The progress RPC counts
 * sales up to "today" in that zone, so a row dated today is always in the
 * current week. Two POS values make the dialog show the POS select.
 *
 * GOAL_ITEM: 5 on square + 3 on toast = 8 units on all POS.
 * OTHER_ITEM: 4 on square.
 */
async function seedSales(page: Page) {
  await page.evaluate(
    async ({ goalItem, otherItem }) => {
      const win = window as unknown as WindowHelpers;
      const supabase = win.__supabase;
      const restaurantId = await win.__getRestaurantId();
      if (!restaurantId) throw new Error('No restaurant id');

      const { data: restaurant, error: tzError } = await supabase
        .from('restaurants')
        .select('timezone')
        .eq('id', restaurantId)
        .single();
      if (tzError) throw new Error(tzError.message);

      // Same fallback as _sales_goal_local_today.
      const formatToday = (timeZone: string) =>
        new Intl.DateTimeFormat('en-CA', {
          timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date());
      let today: string;
      try {
        today = formatToday(restaurant?.timezone || 'America/Chicago');
      } catch {
        today = formatToday('America/Chicago');
      }

      const row = (posSystem: string, orderId: string, itemName: string, quantity: number) => ({
        restaurant_id: restaurantId,
        pos_system: posSystem,
        external_order_id: orderId,
        item_name: itemName,
        quantity,
        total_price: quantity * 10,
        sale_date: today,
      });

      const { error } = await supabase.from('unified_sales').insert([
        row('square', 'e2e-goal-order-1', goalItem, 5),
        row('toast', 'e2e-goal-order-2', goalItem, 3),
        row('square', 'e2e-goal-order-3', otherItem, 4),
      ]);
      if (error) throw new Error(error.message);
    },
    { goalItem: GOAL_ITEM, otherItem: OTHER_ITEM },
  );
}

test.describe('Sales goals', () => {
  test('owner creates, edits, and archives a units goal', async ({ page }) => {
    const user = generateTestUser('sales-goals');
    await signUpAndCreateRestaurant(page, user);
    await exposeSupabaseHelpers(page);
    await seedSales(page);

    await page.goto('/goals');

    // Empty state: the intro shows.
    const intro = page.getByRole('region', { name: 'Set sales goals for your menu items' });
    await expect(intro).toBeVisible({ timeout: 15000 });
    await intro.getByRole('button', { name: 'Create your first goal' }).click();

    // Create a units goal for one item on all POS.
    const dialog = page.getByRole('dialog', { name: 'New goal' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Name').fill('Burger push');

    await dialog.getByRole('combobox', { name: 'Items' }).click();
    await page.getByPlaceholder('Search items...').fill('Burger');
    await page.getByRole('option', { name: new RegExp(GOAL_ITEM) }).click();
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('list', { name: 'Selected items' })).toContainText(GOAL_ITEM);

    // Two POS values: the POS select shows, with "All POS" as the default.
    await expect(dialog.getByRole('combobox', { name: 'POS' })).toHaveText('All POS');
    await expect(dialog.getByRole('radio', { name: 'Number of units' })).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByRole('radio', { name: 'Each week' })).toHaveAttribute('aria-checked', 'true');

    await dialog.getByLabel('Target').fill('20');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).not.toBeVisible();

    // Progress matches the seed: 5 + 3 = 8 units on all POS.
    // The page has one goal, so the grid holds only this card.
    const card = page.getByTestId('goals-grid');
    await expect(card.getByRole('heading', { name: 'Burger push' })).toBeVisible({ timeout: 15000 });
    await expect(card.getByText('All POS')).toBeVisible();
    await expect(card.getByText('8 / 20 units')).toBeVisible({ timeout: 15000 });
    await expect(card.getByRole('progressbar', { name: 'Burger push' })).toHaveAttribute(
      'aria-valuetext',
      '8 of 20 units',
    );

    // Change the target.
    await page.getByRole('button', { name: 'Actions for Burger push' }).click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit goal' });
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByLabel('Target')).toHaveValue('20');
    await editDialog.getByLabel('Target').fill('10');
    await editDialog.getByRole('button', { name: 'Save' }).click();
    await expect(editDialog).not.toBeVisible();
    await expect(card.getByText('8 / 10 units')).toBeVisible({ timeout: 15000 });

    // Archive the goal. The intro shows again.
    await page.getByRole('button', { name: 'Actions for Burger push' }).click();
    await page.getByRole('menuitem', { name: 'Archive' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Archive goal?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Archive' }).click();
    await expect(confirm).not.toBeVisible();
    await expect(page.getByRole('region', { name: 'Set sales goals for your menu items' })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByRole('heading', { name: 'Burger push' })).toHaveCount(0);
  });
});
