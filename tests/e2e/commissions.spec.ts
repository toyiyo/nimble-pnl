/**
 * E2E: POS item commissions (design D9, task 21).
 *
 * The service-role client in the Node process seeds a Focus connection with
 * the item feed, two employees, and Focus item lines with POS logins.
 * The browser then runs the setup, checks the preview, turns commissions on,
 * checks the Payroll column and popover, re-matches a POS name with a
 * "Starts on" date, and checks that an Accountant sees the page read-only.
 */
import { test, expect } from '@playwright/test';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient } from '../helpers/e2e-service-role';
import { commissionSetupDates } from '@/lib/commissions/commissionDates';
import { addDaysToDateStr } from '@/lib/restaurantClock';

const ITEM = 'Lobster Tail';
const MARIA = 'Maria Lopez';
const BEN = 'Ben Carter';

interface SeedLine {
  date: string;
  checkId: string;
  posId: string;
  posName: string;
  quantity: number;
}

async function restaurantTimeZone(restaurantId: string): Promise<string> {
  const { data, error } = await getServiceRoleClient()
    .from('restaurants')
    .select('timezone')
    .eq('id', restaurantId)
    .single();
  if (error) throw new Error(`Failed to read the restaurant time zone: ${error.message}`);
  return data.timezone ?? 'America/Chicago';
}

async function seedFocusData(restaurantId: string, lines: SeedLine[]): Promise<void> {
  const admin = getServiceRoleClient();

  const { error: connError } = await admin.from('focus_connections').insert({
    restaurant_id: restaurantId,
    store_id: 'e2e-store',
    api_key: 'e2e-api-key',
    is_active: true,
    connection_status: 'connected',
    initial_sync_done: true,
  });
  if (connError) throw new Error(`Failed to seed the Focus connection: ${connError.message}`);

  const { error: empError } = await admin.from('employees').insert(
    [MARIA, BEN].map((name) => ({
      restaurant_id: restaurantId,
      name,
      position: 'Server',
      status: 'active',
      is_active: true,
      compensation_type: 'hourly',
      hourly_rate: 1500,
    })),
  );
  if (empError) throw new Error(`Failed to seed the employees: ${empError.message}`);

  const orders = lines.map((line) => ({
    restaurant_id: restaurantId,
    business_date: line.date,
    focus_check_id: line.checkId,
    total: 40 * line.quantity,
  }));
  const { error: orderError } = await admin.from('focus_orders').insert(orders);
  if (orderError) throw new Error(`Failed to seed the Focus orders: ${orderError.message}`);

  // One item line for each unit sold. Each line has a price of $40.
  const items = lines.flatMap((line) =>
    Array.from({ length: line.quantity }, (_, i) => ({
      restaurant_id: restaurantId,
      business_date: line.date,
      focus_check_id: line.checkId,
      item_key: `${line.checkId}-${i + 1}`,
      name: ITEM,
      price: 40,
      pos_employee_id: line.posId,
      pos_employee_name: line.posName,
    })),
  );
  const { error: itemError } = await admin.from('focus_order_items').insert(items);
  if (itemError) throw new Error(`Failed to seed the Focus item lines: ${itemError.message}`);
}

/** Change the role of the only member of the restaurant (the test user). */
async function setOnlyMemberRole(restaurantId: string, role: string): Promise<void> {
  const { error } = await getServiceRoleClient()
    .from('user_restaurants')
    .update({ role })
    .eq('restaurant_id', restaurantId);
  if (error) throw new Error(`Failed to set the role: ${error.message}`);
}

function payrollUrl(start: string, end: string): string {
  return `/payroll?period=custom&start=${start}&end=${end}`;
}

test.describe('POS item commissions', () => {
  test('setup, payroll column, re-match with Starts on, and Accountant read-only', async ({ page }) => {
    test.setTimeout(180_000);

    const user = generateTestUser('commissions');
    const restaurantId = await signUpAndCreateRestaurant(page, user);
    const timeZone = await restaurantTimeZone(restaurantId);
    const dates = commissionSetupDates(new Date(), timeZone);
    const weekEnd = addDaysToDateStr(dates.startDate, 6);

    // Last full week (the preview): Maria sells 2, Ben sells 1.
    // This week (paid): Maria sells 1, Ben sells 1.
    await seedFocusData(restaurantId, [
      { date: dates.previewStart, checkId: 'e2e-prev-1', posId: '101', posName: MARIA, quantity: 2 },
      { date: dates.previewStart, checkId: 'e2e-prev-2', posId: '102', posName: BEN, quantity: 1 },
      { date: dates.startDate, checkId: 'e2e-cur-1', posId: '101', posName: MARIA, quantity: 1 },
      { date: dates.startDate, checkId: 'e2e-cur-2', posId: '102', posName: BEN, quantity: 1 },
    ]);

    // ---- Setup step 1: pick the item and a flat rate ----
    await page.goto('/payroll/commissions');
    const setup = page.getByRole('region', { name: 'Set up commissions' });
    await expect(setup).toBeVisible({ timeout: 15000 });

    await setup.getByRole('combobox').filter({ hasText: 'Add an item…' }).click();
    await page.getByRole('option', { name: new RegExp(ITEM) }).click();
    await expect(setup.getByText(`${ITEM}`, { exact: false }).first()).toBeVisible();
    await setup.getByLabel('Amount').fill('5');
    await setup.getByRole('button', { name: 'Next' }).first().click();

    // ---- Setup step 2: confirm the suggested matches ----
    await expect(setup.getByText('These POS names sold your items in the last 30 days.')).toBeVisible({
      timeout: 10000,
    });
    await setup.getByRole('button', { name: 'Confirm all suggestions' }).click();
    await expect(setup.getByRole('button', { name: `Confirm the match for ${MARIA}` })).toHaveCount(0, {
      timeout: 10000,
    });
    await expect(setup.getByRole('button', { name: `Confirm the match for ${BEN}` })).toHaveCount(0);
    await setup.getByRole('button', { name: 'Next' }).last().click();

    // ---- Setup step 3: the preview of the last full week ----
    // 3 sold x $5 = $15.00 for 2 people.
    const preview = setup.getByRole('list', { name: /^Payout for / });
    await expect(preview).toBeVisible({ timeout: 10000 });
    await expect(setup.getByText('$15.00')).toBeVisible();
    await expect(preview.getByRole('listitem').filter({ hasText: MARIA })).toContainText('$10.00');
    await expect(preview.getByRole('listitem').filter({ hasText: BEN })).toContainText('$5.00');

    await setup.getByRole('button', { name: 'Turn on commissions' }).click();
    await expect(page.getByRole('tab', { name: 'Payouts' })).toBeVisible({ timeout: 10000 });
    await expect(setup).toHaveCount(0);

    // ---- Payroll: the Commission column and the popover ----
    await page.goto(payrollUrl(dates.startDate, weekEnd));
    // The sortable header is a button inside the header cell.
    await expect(page.getByRole('button', { name: 'Commission', exact: true })).toBeVisible({ timeout: 15000 });

    const mariaRow = page.getByRole('row').filter({ hasText: MARIA });
    const benRow = page.getByRole('row').filter({ hasText: BEN });
    await expect(mariaRow.getByRole('button', { name: `Commission details for ${MARIA}` })).toContainText('$5.00');
    await expect(benRow.getByRole('button', { name: `Commission details for ${BEN}` })).toContainText('$5.00');

    await mariaRow.getByRole('button', { name: `Commission details for ${MARIA}` }).click();
    const popoverRow = page.getByRole('row').filter({ hasText: ITEM });
    await expect(popoverRow).toBeVisible();
    await expect(popoverRow.getByRole('cell')).toHaveText([ITEM, '1', '$5.00']);
    await page.keyboard.press('Escape');

    // ---- People tab: re-match Ben's POS name to Maria from this week ----
    await page.goto('/payroll/commissions?tab=people');
    const benCombobox = page.getByRole('combobox', { name: `Employee for ${BEN} (Focus #102): ${BEN}` });
    await expect(benCombobox).toBeVisible({ timeout: 15000 });
    await benCombobox.click();
    await page.getByRole('option', { name: MARIA }).click();

    const dialog = page.getByRole('dialog', { name: 'Change match' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Starts on').fill(dates.startDate);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 10000 });
    await expect(page.getByRole('combobox', { name: `Employee for ${BEN} (Focus #102): ${MARIA}` })).toBeVisible({
      timeout: 10000,
    });

    // The old match stays for sales before the date. The new one starts on it.
    const { data: links, error: linksError } = await getServiceRoleClient()
      .from('pos_employee_links')
      .select('effective_from')
      .eq('restaurant_id', restaurantId)
      .eq('pos_employee_id', '102')
      .order('effective_from');
    expect(linksError).toBeNull();
    expect((links ?? []).map((l) => l.effective_from)).toEqual(['-infinity', dates.startDate]);

    // This week, Maria now gets both sales. Ben gets none.
    await page.goto(payrollUrl(dates.startDate, weekEnd));
    await expect(
      page.getByRole('row').filter({ hasText: MARIA }).getByRole('button', { name: `Commission details for ${MARIA}` }),
    ).toContainText('$10.00', { timeout: 15000 });
    await expect(
      page.getByRole('row').filter({ hasText: BEN }).getByRole('button', { name: `Commission details for ${BEN}` }),
    ).toHaveCount(0);

    // ---- Accountant: the page is read-only ----
    await setOnlyMemberRole(restaurantId, 'collaborator_accountant');
    await page.goto('/payroll/commissions?tab=items');
    const items = page.getByRole('list', { name: 'Commission items' });
    await expect(items).toBeVisible({ timeout: 15000 });
    await expect(items).toContainText(ITEM);
    await expect(page.getByRole('button', { name: `Change rate for ${ITEM}` })).toHaveCount(0);
    await expect(page.getByRole('button', { name: `Stop paying for ${ITEM}` })).toHaveCount(0);

    await page.getByRole('tab', { name: 'People' }).click();
    const readOnlyCombobox = page.getByRole('combobox', { name: `Employee for ${BEN} (Focus #102): ${MARIA}` });
    await expect(readOnlyCombobox).toBeVisible({ timeout: 10000 });
    await expect(readOnlyCombobox).toBeDisabled();
  });
});
