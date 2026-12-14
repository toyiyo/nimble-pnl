import { test, expect, type Page } from '@playwright/test';
import { format } from 'date-fns';
import {
  signUpAndCreateRestaurant,
  generateTestUser,
  exposeSupabaseHelpers,
  type E2EHelperWindow,
} from '../helpers/e2e-supabase';

// Use the Wednesday of the current week. The schedule grid opens on the
// current week, and a mid-week day stays in that week in most time zones.
function wednesdayOfCurrentWeek(): Date {
  const now = new Date();
  const day = now.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const wed = new Date(now);
  wed.setDate(now.getDate() + diffToMonday + 2);
  wed.setHours(12, 0, 0, 0);
  return wed;
}

const TARGET_DAY = wednesdayOfCurrentWeek();
const TARGET_KEY = format(TARGET_DAY, 'yyyy-MM-dd');
const TARGET_SHORT = format(TARGET_DAY, 'EEE, MMM d');
const TARGET_MOBILE_DAY = format(TARGET_DAY, 'EEE d');

// The schedule grid shows its day headers only when the restaurant has an employee.
async function setupOwner(page: Page, prefix: string) {
  await signUpAndCreateRestaurant(page, generateTestUser(prefix));
  await exposeSupabaseHelpers(page);
  const restaurantId = await page.evaluate(() =>
    (window as unknown as E2EHelperWindow).__getRestaurantId(),
  );
  expect(restaurantId).toBeTruthy();
  await page.evaluate(
    ({ emps, restId }) =>
      (window as unknown as E2EHelperWindow).__insertEmployees(emps, restId as string),
    {
      emps: [
        {
          name: 'Maria Rodriguez',
          position: 'Server',
          status: 'active',
          is_active: true,
          compensation_type: 'hourly',
          hourly_rate: 1500,
        },
      ],
      restId: restaurantId,
    },
  );
}

// On Thursday to Sunday the target Wednesday is in the past. The list hides
// past rows by default, so turn on "Show past" each time the tab opens.
async function showPastRows(page: Page) {
  const toggle = page.getByRole('switch', { name: 'Show past' });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
}

async function openHoursTab(page: Page) {
  await page.goto('/scheduling?tab=hours');
  await expect(page.getByRole('tab', { name: 'Hours', exact: true })).toHaveAttribute(
    'data-state',
    'active',
    { timeout: 15000 },
  );
  await showPastRows(page);
}

async function switchToHoursTab(page: Page) {
  await page.getByRole('tab', { name: 'Hours', exact: true }).click();
  await showPastRows(page);
}

async function addClosedException(page: Page, label: string) {
  // The empty state also has an "Add exception" button. Use the header button.
  await page.getByRole('button', { name: 'Add exception' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add exception' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Date').fill(TARGET_KEY);
  // The default kind is "Closed all day".
  await expect(dialog.getByRole('combobox', { name: 'Kind' })).toContainText('Closed all day');
  await dialog.getByLabel('Label (optional)').fill(label);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: `Edit ${TARGET_SHORT}` })).toBeVisible();
}

// The desktop grid header cell for the target day, for example "Wed Dec 16".
// The pill text ("Closed", "Closes 3:00 PM") is inside that cell.
const TARGET_HEADER = new RegExp(`^${format(TARGET_DAY, 'EEE MMM d')}\\b`);

function gridHeaderPill(page: Page, text: string) {
  return page
    .getByRole('table')
    .locator('thead')
    .getByRole('cell', { name: TARGET_HEADER })
    .getByText(text, { exact: true });
}

test.describe('Restaurant hour exceptions', () => {
  test('an owner adds, edits, and deletes an hour exception', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupOwner(page, 'hours');

    await openHoursTab(page);
    await addClosedException(page, 'Staff party');

    // The grid header shows the "Closed" pill on the target day.
    await page.getByRole('tab', { name: 'Schedule', exact: true }).click();
    await expect(gridHeaderPill(page, 'Closed')).toHaveCount(1, { timeout: 10000 });

    // Edit the exception to "Closes early" at 15:00.
    await switchToHoursTab(page);
    await page.getByRole('button', { name: `Edit ${TARGET_SHORT}` }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit exception' });
    await expect(editDialog).toBeVisible();
    await editDialog.getByRole('combobox', { name: 'Kind' }).click();
    await page.getByRole('option', { name: 'Closes early' }).click();
    await editDialog.getByLabel('Close time').fill('15:00');
    await editDialog.getByRole('button', { name: 'Save' }).click();
    await expect(editDialog).toBeHidden();
    await expect(page.getByText('Closes 3:00 PM')).toBeVisible();

    await page.getByRole('tab', { name: 'Schedule', exact: true }).click();
    await expect(gridHeaderPill(page, 'Closes 3:00 PM')).toHaveCount(1, { timeout: 10000 });
    await expect(gridHeaderPill(page, 'Closed')).toHaveCount(0);

    // Delete the exception. The pill goes away.
    await switchToHoursTab(page);
    await page.getByRole('button', { name: `Delete ${TARGET_SHORT}` }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete exception?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByRole('button', { name: `Edit ${TARGET_SHORT}` })).toHaveCount(0);

    await page.getByRole('tab', { name: 'Schedule', exact: true }).click();
    await expect(page.getByRole('table')).toBeVisible({ timeout: 10000 });
    await expect(gridHeaderPill(page, 'Closes 3:00 PM')).toHaveCount(0);
    await expect(gridHeaderPill(page, 'Closed')).toHaveCount(0);
  });

  test('the tab bar and the mobile day bar work at 390px', async ({ page }) => {
    // The signup flow needs a wide viewport.
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupOwner(page, 'hours-m');
    await openHoursTab(page);
    await addClosedException(page, 'Christmas');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/scheduling');

    // The tab bar scrolls inside itself. The page does not scroll sideways.
    const hoursTab = page.getByRole('tab', { name: 'Hours', exact: true });
    await hoursTab.scrollIntoViewIfNeeded();
    await expect(hoursTab).toBeVisible({ timeout: 15000 });
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(pageOverflow).toBeLessThanOrEqual(0);

    // The mobile day strip marks the closed day with a bar.
    const dayButton = page.getByRole('button', { name: `${TARGET_MOBILE_DAY}, Closed`, exact: true });
    await expect(dayButton).toBeVisible({ timeout: 10000 });
    await expect(dayButton.getByTestId('mobile-exception-bar')).toHaveCount(1);

    // The selected day shows the pill and the label as visible text.
    await dayButton.click();
    const dayException = page.getByTestId('mobile-day-exception');
    await expect(dayException).toBeVisible();
    await expect(dayException).toContainText('Closed');
    await expect(dayException).toContainText('Christmas');
  });
});
