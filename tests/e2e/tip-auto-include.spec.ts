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

/**
 * A late read calculates the shares again on the review screen.
 * - Equal amounts and the same people: the hand edit stays.
 * - A real change: the shares are calculated again, and a message shows.
 */
test.describe('Tip review hand edit', () => {
  /** Hold the read of the previous split until the test calls the returned function. */
  async function holdPreviousSplitRead(page: Page): Promise<() => void> {
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    await page.route(
      (url) => url.pathname.endsWith('/rest/v1/tip_splits') && (url.searchParams.get('split_date') ?? '').startsWith('lt.'),
      async (route) => {
        await released;
        await route.continue();
      },
    );
    return release;
  }

  /** Change the tip amount of one person by hand. The other shares balance the total. */
  async function editAmount(page: Page, name: string, dollars: string) {
    const amount = page.getByRole('button', { name: `Edit tip amount for ${name}` });
    await amount.click();
    const amountInput = page.locator('input[type="number"][max="100"]');
    await amountInput.fill(dollars);
    await amountInput.press('Enter');
    await expect(amount).toHaveText(`$${dollars}.00`);
  }

  test('keeps the edit when the previous split loads after it', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('tiplate'));
    await seed(page);
    const release = await holdPreviousSplitRead(page);

    await openReview(page);
    await expect(page.getByRole('button', { name: 'Edit tip amount for Bob Newhire' })).toHaveText('$50.00');
    await expect(page.getByText('New - added automatically')).toHaveCount(0);
    await editAmount(page, 'Bob Newhire', '0');

    // The badge shows that the late read ended and the page used its data.
    release();
    await expect(page.getByText('New - added automatically')).toHaveCount(1);

    await expect(page.getByRole('button', { name: 'Edit tip amount for Bob Newhire' })).toHaveText('$0.00');
    await expect(page.getByRole('button', { name: 'Edit tip amount for Alice Regular' })).toHaveText('$100.00');
    await expect(page.getByText('The tip shares changed', { exact: true })).toHaveCount(0);
  });

  test('shows a message when a new total replaces the edit', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('tiptotal'));
    await seed(page);

    await openReview(page);
    await expect(page.getByText('New - added automatically')).toHaveCount(1);
    await editAmount(page, 'Bob Newhire', '0');

    await page.getByLabel('Tip amount', { exact: true }).fill('200');

    await expect(page.getByText('The tip shares changed', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit tip amount for Bob Newhire' })).toHaveText('$100.00');
    await expect(page.getByRole('button', { name: 'Edit tip amount for Alice Regular' })).toHaveText('$100.00');
  });

  test('shows a message when "Put back" replaces the edit', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('tipback'));
    const { restaurantId } = await seed(page);
    // Two people stay in the split after Bob leaves, so an edit is possible.
    await page.evaluate(
      async ({ rid, start, end }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const w = window as any; // helpers that exposeSupabaseHelpers attaches to window
        const [cam] = await w.__insertEmployees(
          [{ name: 'Cam Third', position: 'Server', status: 'active', compensation_type: 'hourly', hourly_rate: 1200, is_active: true, tip_eligible: true }],
          rid,
        );
        await w.__insertTimePunches(
          [
            { employee_id: cam.id, punch_type: 'clock_in', punch_time: start },
            { employee_id: cam.id, punch_type: 'clock_out', punch_time: end },
          ],
          rid,
        );
      },
      { rid: restaurantId, start: todayShift('')[0].punch_time, end: todayShift('')[1].punch_time },
    );

    await openReview(page);
    await page.getByRole('checkbox', { name: 'Include Bob Newhire in tips' }).click();
    const reasonDialog = page.getByRole('dialog', { name: /leave bob newhire out of tips/i });
    await reasonDialog.getByLabel('Reason').fill('Trainee shift');
    await reasonDialog.getByRole('button', { name: 'Leave out' }).click();
    const camAmount = page.getByRole('button', { name: 'Edit tip amount for Cam Third' });
    await expect(camAmount).toHaveText('$50.00');
    await editAmount(page, 'Cam Third', '20');

    await page.getByRole('button', { name: 'Put Bob Newhire back in tips' }).click();

    await expect(page.getByText('The tip shares changed', { exact: true })).toBeVisible();
    await expect(camAmount).toHaveText(/^\$33\.3[34]$/);
  });
});
