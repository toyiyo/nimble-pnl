import { test, expect, type Locator, type Page } from '@playwright/test';
import { signUpAndCreateRestaurant, exposeSupabaseHelpers, generateTestUser } from '../helpers/e2e-supabase';

/* eslint-disable @typescript-eslint/no-explicit-any -- the e2e helpers are untyped globals on window, as in copy-week-shifts.spec.ts */

/** Click one in-month day cell in a react-day-picker calendar (see copy-week-shifts.spec.ts). */
async function clickCalendarDay(scope: Locator, day: number) {
  const cells = scope.getByRole('gridcell', { name: String(day), exact: true });
  await cells.first().waitFor({ state: 'visible' });
  const inMonth = cells.and(scope.locator(':not(.day-outside)'));
  if (await inMonth.count()) await inMonth.first().click();
  else await cells.first().click();
}

const RESTAURANT_TZ = 'America/Chicago';

/**
 * Next Monday on the BROWSER calendar, which is the calendar the week picker
 * shows. The test process can run in another zone, so read it in the page.
 */
async function nextMonday(page: Page): Promise<WeekTarget> {
  return page.evaluate(() => {
    const d = new Date();
    const thisMonth = d.getMonth();
    const day = d.getDay();
    d.setDate(d.getDate() + (day === 0 ? 1 : 8 - day));
    return { year: d.getFullYear(), month: d.getMonth(), date: d.getDate(), thisMonth };
  });
}

async function setRestaurantTimezone(page: Page, restaurantId: string, tz: string) {
  const error = await page.evaluate(
    async ({ restId, zone }) => {
      const supabase = (window as any).__supabase;
      const { error } = await supabase.from('restaurants').update({ timezone: zone }).eq('id', restId);
      return error?.message ?? null;
    },
    { restId: restaurantId, zone: tz },
  );
  expect(error).toBeNull();
}

async function openWeekTemplates(page: Page) {
  await page.goto('/scheduling');
  await page.waitForURL(/\/scheduling/, { timeout: 8000 });
  const tab = page.getByRole('tab', { name: 'Week Templates' });
  await expect(tab).toBeVisible({ timeout: 10000 });
  await tab.click();
}

type WeekTarget = { year: number; month: number; date: number; thisMonth: number };

/** Open the Apply template dialog of the open template and pick the target week. */
async function openApplyDialog(page: Page, target: WeekTarget): Promise<Locator> {
  await page.getByRole('button', { name: 'Apply to week' }).click();
  const dialog = page.getByRole('dialog', { name: 'Apply template' });
  await expect(dialog).toBeVisible();
  if (target.month !== target.thisMonth) {
    await dialog.getByRole('button', { name: /next month|chevron/i }).last().click();
  }
  await clickCalendarDay(dialog, target.date);
  return dialog;
}

/** One count tile (Add, Change, Delete, Skip) of the plan review. */
function planCount(scope: Locator, label: string): Locator {
  return scope.getByRole('listitem').filter({ has: scope.page().getByText(label, { exact: true }) });
}

/**
 * The shifts of the target week, read in the restaurant zone. A wide UTC
 * window covers any zone offset.
 */
async function readWeekShifts(page: Page, restaurantId: string, target: WeekTarget) {
  return page.evaluate(
    async ({ restId, y, m, d, tz }) => {
      const supabase = (window as any).__supabase; // untyped e2e window global
      const start = new Date(Date.UTC(y, m, d - 1));
      const end = new Date(Date.UTC(y, m, d + 8));
      const { data, error } = await supabase
        .from('shifts')
        .select('start_time, end_time, position')
        .eq('restaurant_id', restId)
        .gte('start_time', start.toISOString())
        .lt('start_time', end.toISOString())
        .order('start_time');
      if (error) throw new Error(error.message);
      const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
      const local = (iso: string) => {
        const parts = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
        return { weekday: parts.weekday, hour: Number(parts.hour) };
      };
      return (data as any[]).map((s) => ({ // untyped e2e query rows
        day: local(s.start_time).weekday,
        start: local(s.start_time).hour,
        end: local(s.end_time).hour,
        position: s.position,
      }));
    },
    { restId: restaurantId, y: target.year, m: target.month, d: target.date, tz: RESTAURANT_TZ },
  );
}

test.describe('Week Templates', () => {
  // The browser zone is not the restaurant zone. The template must apply at
  // restaurant wall-clock hours, not at browser hours.
  test.describe('with a browser zone that is not the restaurant zone', () => {
    test.use({ timezoneId: 'Asia/Tokyo' });

    test('create, edit and apply a week template without a live week', async ({ page }) => {
      const user = generateTestUser('week-tmpl');
      await signUpAndCreateRestaurant(page, user);
      await exposeSupabaseHelpers(page);

      const restaurantId = await page.evaluate(() => (window as any).__getRestaurantId());
      expect(restaurantId).toBeTruthy();

      const employees = await page.evaluate(
        ({ emps, restId }) => (window as any).__insertEmployees(emps, restId),
        {
          emps: [
            { name: 'Alice Johnson', position: 'Server', status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1500 },
            { name: 'Bob Smith', position: 'Cook', status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1800 },
          ],
          restId: restaurantId,
        },
      );
      expect((employees as any[]).length).toBe(2);

      // The page load in openWeekTemplates reads the pinned zone.
      await setRestaurantTimezone(page, restaurantId, RESTAURANT_TZ);

      // 1. Open the tab: empty state.
      await openWeekTemplates(page);
      await expect(page.getByText('Create your first week template')).toBeVisible();

      // 2. New template, name it, add Alice, add a 9-5 shift on Mon, Tue, Wed.
      await page.getByRole('button', { name: 'New template' }).click();
      const name = page.getByLabel('Template name');
      await name.fill('Weekday Lunch');

      await page.getByRole('button', { name: 'Add employee' }).click();
      await page.getByRole('button', { name: 'Add Alice Johnson to template' }).click();
      await page.getByRole('button', { name: 'Add shift for Alice Johnson on Monday' }).click();

      const shiftDialog = page.getByRole('dialog', { name: 'Add shift' });
      await expect(shiftDialog).toBeVisible();
      await shiftDialog.getByLabel('Start').fill('09:00');
      await shiftDialog.getByLabel('End').fill('17:00');
      await shiftDialog.getByRole('button', { name: 'Tuesday' }).click();
      await shiftDialog.getByRole('button', { name: 'Wednesday' }).click();
      await shiftDialog.getByRole('button', { name: 'Add shift' }).click();
      await expect(shiftDialog).not.toBeVisible();

      await expect(page.getByRole('button', { name: /^Edit shift: Alice Johnson/ })).toHaveCount(3);
      await expect(page.getByText('Unsaved changes')).toBeVisible();

      // 3. Save. The template shows in the list and the draft is clean.
      const saveResp = page.waitForResponse((r) => r.url().includes('rpc/save_schedule_plan_template'));
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await saveResp).ok()).toBe(true);
      await expect(page.getByText('Unsaved changes')).not.toBeVisible();
      await expect(page.getByRole('button', { name: /Weekday Lunch.*3 shifts/ })).toBeVisible();

      // 4. Reload and edit: Monday ends at 6p. The update RPC succeeds.
      await openWeekTemplates(page);
      await expect(page.getByLabel('Template name')).toHaveValue('Weekday Lunch');
      await page.getByRole('button', { name: 'Edit shift: Alice Johnson, Monday, 9a to 5p' }).click();
      const editDialog = page.getByRole('dialog', { name: 'Edit shift' });
      await editDialog.getByLabel('End').fill('18:00');
      await editDialog.getByRole('button', { name: 'Save shift' }).click();
      await expect(page.getByRole('button', { name: 'Edit shift: Alice Johnson, Monday, 9a to 6p' })).toBeVisible();

      // Apply is blocked while there are unsaved changes.
      await expect(page.getByRole('button', { name: 'Apply to week' })).toBeDisabled();

      const updateResp = page.waitForResponse((r) => r.url().includes('rpc/update_schedule_plan_template'));
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      expect((await updateResp).ok()).toBe(true);
      await expect(page.getByText('Unsaved changes')).not.toBeVisible();

      // 5. Apply to next week. The summary shows before the confirm, and no
      // write happens until the user confirms.
      const target = await nextMonday(page);
      const applyDialog = await openApplyDialog(page, target);
      const applyCalls: string[] = [];
      page.on('request', (r) => {
        if (r.url().includes('rpc/apply_week_template_plan')) applyCalls.push(r.url());
      });

      await applyDialog.getByRole('button', { name: 'Review changes' }).click();
      await expect(applyDialog.getByRole('heading', { name: 'Review the changes' })).toBeVisible();
      await expect(planCount(applyDialog, 'Add')).toHaveText(/3/);
      await expect(applyDialog.getByText('First apply of this week.')).toBeVisible();
      expect(applyCalls).toHaveLength(0);

      const applyResp = page.waitForResponse((r) => r.url().includes('rpc/apply_week_template_plan'));
      await applyDialog.getByRole('button', { name: 'Apply 3 changes' }).click();
      expect((await applyResp).ok()).toBe(true);
      await expect(applyDialog.getByRole('heading', { name: 'Template applied' })).toBeVisible();
      await expect(applyDialog.getByText('3 added, 0 changed, 0 deleted.')).toBeVisible();
      expect(applyCalls).toHaveLength(1);

      // 6. The shifts exist in the database at the template times.
      const rows = await readWeekShifts(page, restaurantId, target);
      expect(rows).toEqual([
        { day: 'Mon', start: 9, end: 18, position: 'Server' },
        { day: 'Tue', start: 9, end: 17, position: 'Server' },
        { day: 'Wed', start: 9, end: 17, position: 'Server' },
      ]);

      // 7. A second apply of the same week has nothing to do.
      // The footer button comes first. The second one is the X icon.
      await applyDialog.getByRole('button', { name: 'Close' }).first().click();
      await expect(applyDialog).not.toBeVisible();
      const again = await openApplyDialog(page, target);
      await again.getByRole('button', { name: 'Review changes' }).click();
      await expect(again.getByText('This week already matches the template.')).toBeVisible();
      await expect(again.getByRole('button', { name: 'Apply 0 changes' })).toBeDisabled();
      await again.getByRole('button', { name: 'Back' }).click();

      // 8. Fill gaps keeps an edited shift. Edit Monday, delete Tuesday, then
      // fill gaps adds only Tuesday back.
      const edit = await page.evaluate(
        async ({ restId, y, m, d }) => {
          const supabase = (window as any).__supabase;
          const start = new Date(Date.UTC(y, m, d - 1));
          const end = new Date(Date.UTC(y, m, d + 8));
          const { data, error } = await supabase
            .from('shifts')
            .select('id, start_time, end_time')
            .eq('restaurant_id', restId)
            .gte('start_time', start.toISOString())
            .lt('start_time', end.toISOString())
            .order('start_time');
          if (error) return error.message;
          const [mon, tue] = data as any[]; // untyped e2e query rows
          const newEnd = new Date(new Date(mon.end_time).getTime() + 2 * 3600_000).toISOString();
          const upd = await supabase.from('shifts').update({ end_time: newEnd }).eq('id', mon.id);
          if (upd.error) return upd.error.message;
          const del = await supabase.from('shifts').delete().eq('id', tue.id);
          return del.error?.message ?? null;
        },
        { restId: restaurantId, y: target.year, m: target.month, d: target.date },
      );
      expect(edit).toBeNull();

      await again.getByRole('radio', { name: /^Fill gaps/ }).check();
      await again.getByRole('button', { name: 'Review changes' }).click();
      await expect(again.getByRole('heading', { name: 'Review the changes' })).toBeVisible();
      await expect(planCount(again, 'Add')).toHaveText(/1/);
      await expect(planCount(again, 'Change')).toHaveCount(0);
      await expect(planCount(again, 'Delete')).toHaveCount(0);
      const fillResp = page.waitForResponse((r) => r.url().includes('rpc/apply_week_template_plan'));
      await again.getByRole('button', { name: 'Apply 1 change' }).click();
      expect((await fillResp).ok()).toBe(true);
      await expect(again.getByText('1 added, 0 changed, 0 deleted.')).toBeVisible();

      const afterFill = await readWeekShifts(page, restaurantId, target);
      expect(afterFill).toEqual([
        { day: 'Mon', start: 9, end: 20, position: 'Server' },
        { day: 'Tue', start: 9, end: 17, position: 'Server' },
        { day: 'Wed', start: 9, end: 17, position: 'Server' },
      ]);

      // 9. View week opens the Schedule tab on that week.
      await again.getByRole('button', { name: 'View week' }).click();
      await expect(page.getByRole('tab', { name: /Schedule/ }).first()).toHaveAttribute('data-state', 'active');
      await expect(page.getByText('Alice Johnson').first()).toBeVisible({ timeout: 10000 });
    });
  });

  test('asks before it leaves the tab with unsaved changes', async ({ page }) => {
    const user = generateTestUser('week-tmpl-guard');
    await signUpAndCreateRestaurant(page, user);
    await exposeSupabaseHelpers(page);
    const restaurantId = await page.evaluate(() => (window as any).__getRestaurantId());
    await page.evaluate(
      ({ emps, restId }) => (window as any).__insertEmployees(emps, restId),
      {
        emps: [{ name: 'Alice Johnson', position: 'Server', status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1500 }],
        restId: restaurantId,
      },
    );

    await openWeekTemplates(page);
    await page.getByRole('button', { name: 'New template' }).click();
    await page.getByRole('button', { name: 'Add employee' }).click();
    await page.getByRole('button', { name: 'Add Alice Johnson to template' }).click();
    await page.getByRole('button', { name: 'Add shift for Alice Johnson on Friday' }).click();
    await page.getByRole('dialog', { name: 'Add shift' }).getByRole('button', { name: 'Add shift' }).click();

    await page.getByRole('tab', { name: 'Planner' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Discard unsaved template changes?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByRole('tab', { name: 'Week Templates' })).toHaveAttribute('data-state', 'active');

    await page.getByRole('tab', { name: 'Planner' }).click();
    await confirm.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.getByRole('tab', { name: 'Planner' })).toHaveAttribute('data-state', 'active');
  });

  test('Copy Week applies a saved template through the plan review', async ({ page }) => {
    const user = generateTestUser('week-tmpl-copy');
    await signUpAndCreateRestaurant(page, user);
    await exposeSupabaseHelpers(page);
    const restaurantId = await page.evaluate(() => (window as any).__getRestaurantId()); // untyped e2e window global
    const employees = await page.evaluate(
      ({ emps, restId }) => (window as any).__insertEmployees(emps, restId), // untyped e2e window global
      {
        emps: [{ name: 'Alice Johnson', position: 'Server', status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1500 }],
        restId: restaurantId,
      },
    );
    const aliceId = (employees as any[])[0].id; // untyped e2e query rows

    // One noon shift on Wednesday of this week, so no zone offset moves its day.
    const seedError = await page.evaluate(
      async ({ restId, empId }) => {
        const supabase = (window as any).__supabase; // untyped e2e window global
        const now = new Date();
        const day = now.getDay();
        const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (day === 0 ? -6 : 1 - day));
        const start = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 2, 12, 0, 0);
        const end = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 2, 16, 0, 0);
        const { error } = await supabase.from('shifts').insert({
          restaurant_id: restId,
          employee_id: empId,
          start_time: start.toISOString(),
          end_time: end.toISOString(),
          position: 'Server',
          status: 'scheduled',
          break_duration: 0,
          is_published: false,
          locked: false,
        });
        return error?.message ?? null;
      },
      { restId: restaurantId, empId: aliceId },
    );
    expect(seedError).toBeNull();

    await page.goto('/scheduling');
    await page.waitForURL(/\/scheduling/, { timeout: 8000 });
    await expect(page.getByText('Alice Johnson').first()).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /copy week/i }).click();
    const dialog = page.getByRole('dialog', { name: /copy schedule/i });
    await expect(dialog).toBeVisible();

    // Save this week as a template.
    await dialog.getByRole('button', { name: 'Save current week as template' }).click();
    await dialog.getByRole('textbox', { name: 'Template name' }).fill('Midweek');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();

    // Apply it to next week from the Templates tab.
    await dialog.getByRole('tab', { name: /Templates/ }).click();
    await dialog.getByRole('button', { name: /^Midweek/ }).click();
    const target = await nextMonday(page);
    if (target.month !== target.thisMonth) {
      await dialog.getByRole('button', { name: /next month|chevron/i }).last().click();
    }
    await clickCalendarDay(dialog.getByRole('tabpanel'), target.date);

    await dialog.getByRole('button', { name: 'Review changes' }).click();
    await expect(dialog.getByRole('heading', { name: 'Review the changes' })).toBeVisible();
    await expect(planCount(dialog, 'Add')).toHaveText(/1/);

    const applyResp = page.waitForResponse((r) => r.url().includes('rpc/apply_week_template_plan'));
    await dialog.getByRole('button', { name: 'Apply 1 change' }).click();
    expect((await applyResp).ok()).toBe(true);
    await expect(dialog.getByText('1 added, 0 changed, 0 deleted.')).toBeVisible();

    const count = await page.evaluate(
      async ({ restId, y, m, d }) => {
        const supabase = (window as any).__supabase; // untyped e2e window global
        const { count, error } = await supabase
          .from('shifts')
          .select('id', { count: 'exact', head: true })
          .eq('restaurant_id', restId)
          .gte('start_time', new Date(Date.UTC(y, m, d - 1)).toISOString())
          .lt('start_time', new Date(Date.UTC(y, m, d + 8)).toISOString());
        if (error) throw new Error(error.message);
        return count;
      },
      { restId: restaurantId, y: target.year, m: target.month, d: target.date },
    );
    expect(count).toBe(1);
  });
});
