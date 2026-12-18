import { test, expect, type Page } from '@playwright/test';
import { format, subDays } from 'date-fns';
import { signUpAndCreateRestaurant, generateTestUser, exposeSupabaseHelpers } from '../helpers/e2e-supabase';

/**
 * Tip auto-include: every tip-eligible employee with hours is in the split.
 * - A person new since the previous split gets a badge and a banner.
 * - To leave a person with hours out, the manager must give a reason.
 * - A save that gives $0 to a person with hours stops until the manager adds
 *   them or gives a reason. The reason is stored in tip_split_exclusions.
 */

// The banner copy comes from src/utils/tipParticipantText.ts.
const BOB_ADDED_BANNER = /added to tips: Bob Newhire\. Review before saving/i;

/** The banner has role="status" (src/components/tips/TipParticipantNotices.tsx). */
const bobAddedBanner = (page: Page) => page.getByRole('status').filter({ hasText: BOB_ADDED_BANNER });

interface Seeded {
  restaurantId: string;
  aliceId: string;
  bobId: string;
}

/** Local 10:00-14:00 today, in the browser time zone (the Tips page uses it). */
function todayShift(employeeId: string) {
  const start = new Date();
  start.setHours(10, 0, 0, 0);
  const end = new Date(start);
  end.setHours(14, 0, 0, 0);
  return [
    { employee_id: employeeId, punch_type: 'clock_in', punch_time: start.toISOString() },
    { employee_id: employeeId, punch_type: 'clock_out', punch_time: end.toISOString() },
  ];
}

async function seed(page: Page): Promise<Seeded> {
  await exposeSupabaseHelpers(page);
  const yesterday = format(subDays(new Date(), 1), 'yyyy-MM-dd');

  const ids = await page.evaluate(async ({ previousDay }) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any; // helpers that exposeSupabaseHelpers attaches to window
    const user = await w.__getAuthUser();
    const restaurantId: string = await w.__getRestaurantId(user.id);
    const [alice, bob] = await w.__insertEmployees(
      [
        { name: 'Alice Regular', position: 'Server', status: 'active', compensation_type: 'hourly', hourly_rate: 1200, is_active: true, tip_eligible: true },
        { name: 'Bob Newhire', position: 'Server', status: 'active', compensation_type: 'hourly', hourly_rate: 1200, is_active: true, tip_eligible: true },
      ],
      restaurantId,
    );

    // The previous split (yesterday) has Alice only.
    const { data: split, error } = await w.__supabase
      .from('tip_splits')
      .insert({ restaurant_id: restaurantId, split_date: previousDay, total_amount: 5000, status: 'approved', share_method: 'hours', tip_source: 'manual' })
      .select('id')
      .single();
    if (error) throw new Error(error.message);
    const { error: itemError } = await w.__supabase
      .from('tip_split_items')
      .insert({ tip_split_id: split.id, employee_id: alice.id, amount: 5000, hours_worked: 4 });
    if (itemError) throw new Error(itemError.message);

    return { restaurantId, aliceId: alice.id as string, bobId: bob.id as string };
  }, { previousDay: yesterday });

  await page.evaluate(
    async ({ punches, restaurantId }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (window as any).__insertTimePunches(punches, restaurantId); // helper attached by exposeSupabaseHelpers
    },
    { punches: [...todayShift(ids.aliceId), ...todayShift(ids.bobId)], restaurantId: ids.restaurantId },
  );

  return ids;
}

async function openReview(page: Page) {
  await page.goto('/tips');
  await expect(page.getByRole('heading', { name: /^tips$/i }).first()).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: /daily entry/i }).click();
  await page.getByRole('button', { name: /enter.*tips/i }).first().click();
  await expect(page.locator('#tip-amount')).toBeVisible({ timeout: 10000 });
  await page.locator('#tip-amount').fill('100');
  await page.getByRole('button', { name: /continue/i }).click();
  await expect(page.getByRole('heading', { name: /review tip split/i })).toBeVisible({ timeout: 10000 });
}

test.describe('Tip auto-include', () => {
  test('badges a new worker, needs a reason to leave them out, and blocks a $0 share', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('tipauto'));
    const { restaurantId, bobId } = await seed(page);

    await openReview(page);

    // Banner and badge: Bob is new since the previous split, Alice is not.
    await expect(
      bobAddedBanner(page),
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('New - added automatically')).toHaveCount(1);

    // Uncheck Bob: a reason is needed. Cancel keeps him in.
    const bobBox = page.getByRole('checkbox', { name: 'Include Bob Newhire in tips' });
    await expect(bobBox).toBeChecked();
    await bobBox.click();
    const reasonDialog = page.getByRole('dialog', { name: /leave bob newhire out of tips/i });
    await expect(reasonDialog).toBeVisible();
    await expect(reasonDialog.getByRole('button', { name: 'Leave out' })).toBeDisabled();
    await reasonDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(bobBox).toBeChecked();

    // Each gets $50 by hours. Edit Bob to $0: Alice is rebalanced to $100.
    await page.getByRole('button', { name: 'Edit tip amount for Bob Newhire' }).click();
    const amountInput = page.locator('input[type="number"][max="100"]');
    await amountInput.fill('0');
    await amountInput.press('Enter');

    // Approve stops: Bob worked and gets no tips.
    await page.getByRole('button', { name: /approve tips/i }).click();
    const blocker = page.getByRole('alertdialog');
    await expect(blocker).toContainText('1 person worked and gets no tips');
    await expect(blocker).toContainText('Bob Newhire');
    await expect(blocker.getByRole('button', { name: 'Add them' })).toBeFocused();
    await expect(blocker.getByRole('button', { name: 'Exclude anyway' })).toBeDisabled();

    // Exclude anyway, with a reason: the split saves and stores the reason.
    await blocker.getByLabel('Reason to leave them out').fill('Trainee shift, not tipped');
    await blocker.getByRole('button', { name: 'Exclude anyway' }).click();

    await expect(async () => {
      const rows = await page.evaluate(async ({ rid }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data, error } = await (window as any).__supabase // client attached by exposeSupabaseHelpers
          .from('tip_split_exclusions')
          .select('employee_id, reason, excluded_by')
          .eq('restaurant_id', rid);
        if (error) throw new Error(error.message);
        return data;
      }, { rid: restaurantId });
      expect(rows).toHaveLength(1);
      expect(rows[0].employee_id).toBe(bobId);
      expect(rows[0].reason).toBe('Trainee shift, not tipped');
      expect(rows[0].excluded_by).toBeTruthy();
    }).toPass({ timeout: 10000 });
  });

  test('"Add them" puts the person back and calculates the shares again', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('tipadd'));
    await seed(page);

    await openReview(page);

    // Wait for the final shares. The banner needs the hours of Bob from the punches.
    // A reset of the shares before that point can delete the hand edit.
    await expect(
      bobAddedBanner(page),
    ).toBeVisible({ timeout: 10000 });
    const bobEdit = page.getByRole('button', { name: 'Edit tip amount for Bob Newhire' });
    await expect(bobEdit).toHaveText('$50.00');
    await bobEdit.click();
    const amountInput = page.locator('input[type="number"][max="100"]');
    await amountInput.fill('0');
    await amountInput.press('Enter');

    await page.getByRole('button', { name: /approve tips/i }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Add them' }).click();
    await expect(page.getByRole('alertdialog')).toBeHidden();

    // The hand edit is dropped: Bob is back at $50.00.
    await expect(bobEdit).toHaveText('$50.00');
  });
});
