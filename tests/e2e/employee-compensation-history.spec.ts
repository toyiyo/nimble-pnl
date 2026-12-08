import { test, expect, Page } from '@playwright/test';
import { signUpAndCreateRestaurant, generateTestUser } from '../helpers/e2e-supabase';

async function goToEmployeesPage(page: Page) {
  // Open home to ensure restaurant context is hydrated, then navigate to Employees
  await page.goto('/');
  const employeesNav = page.getByRole('link', { name: /^employees$/i }).first();
  if (await employeesNav.isVisible({ timeout: 5000 }).catch(() => false)) {
    await employeesNav.click();
  } else {
    await page.goto('/employees');
  }

  await expect(page.getByRole('button', { name: /add employee/i }).first()).toBeVisible({ timeout: 15000 });
}

async function fetchEmployeeId(page: Page, name: string) {
  return page.evaluate(async ({ employeeName }) => {
    const { supabase } = await import('/src/integrations/supabase/client');
    const { data, error } = await supabase
      .from('employees')
      .select('id')
      .eq('name', employeeName)
      .maybeSingle();

    if (error) throw new Error(error.message);
    return data?.id as string | undefined;
  }, { employeeName: name });
}

async function fetchRestaurantTimezone(page: Page) {
  return page.evaluate(async () => {
    const { supabase } = await import('/src/integrations/supabase/client');
    const { data, error } = await supabase
      .from('restaurants')
      .select('timezone')
      .limit(1)
      .maybeSingle();

    if (error) throw new Error(error.message);
    // RLS scopes this to the freshly signed-up user, who owns exactly one
    // restaurant, so `limit(1)` cannot pick the wrong row.
    return (data?.timezone as string | undefined) ?? 'UTC';
  });
}

/**
 * The business day in the restaurant's timezone — what EmployeeDialog seeds
 * `effective_date` with (`toBusinessDay(new Date(), restaurantTimezone)`).
 *
 * The UTC day is NOT the same thing: a US restaurant crosses into the next UTC
 * day hours before its own midnight, so a CI runner on UTC at 00:26 is still on
 * the previous business day in America/Chicago. `en-CA` formats as YYYY-MM-DD,
 * matching the date-only column.
 */
function businessDay(timeZone: string, date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** Shift a YYYY-MM-DD business day by whole days, staying in date-only space. */
function addDays(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return businessDay('UTC', new Date(Date.UTC(year, month - 1, date + days)));
}

async function fetchCompHistory(page: Page, employeeId: string) {
  return page.evaluate(async ({ employeeId }) => {
    const { supabase } = await import('/src/integrations/supabase/client');
    const { data, error } = await supabase
      .from('employee_compensation_history')
      .select('amount_cents, compensation_type, pay_period_type, effective_date')
      .eq('employee_id', employeeId)
      .order('effective_date', { ascending: true });

    if (error) throw new Error(error.message);
    return data || [];
  }, { employeeId });
}

test.describe('Employee compensation history', () => {
  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('changing hourly rate prompts effective date and appends history', async ({ page }) => {
    const testUser = generateTestUser();
    const employee = {
      name: `Hourly Tester ${Date.now()}`,
      position: 'Server',
      initialRate: '10.00',
      newRate: '12.00',
    };

    await signUpAndCreateRestaurant(page, testUser);

    // Create an hourly employee
    await goToEmployeesPage(page);
    await page.getByRole('button', { name: /add employee/i }).first().click();
    const dialog = page.getByRole('dialog', { name: /add new employee|edit employee/i });
    await expect(dialog).toBeVisible();

    await dialog.getByLabel(/name/i).fill(employee.name);

    const positionCombobox = dialog.getByRole('combobox').filter({ hasText: /position|select/i });
    if (await positionCombobox.isVisible().catch(() => false)) {
      await positionCombobox.click();
      const option = page.getByRole('option', { name: new RegExp(employee.position, 'i') });
      if (await option.isVisible({ timeout: 1000 }).catch(() => false)) {
        await option.click();
      } else {
        await page.keyboard.type(employee.position);
        await page.keyboard.press('Enter');
      }
    }

    await dialog.getByLabel(/hourly rate/i).fill(employee.initialRate);
    await dialog.getByRole('button', { name: /add employee|save/i }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5000 });

    const employeeId = await fetchEmployeeId(page, employee.name);
    expect(employeeId).toBeTruthy();

    // The dialog seeds effective_date from the RESTAURANT's business day.
    const timezone = await fetchRestaurantTimezone(page);
    const today = businessDay(timezone);
    const initialHistory = await fetchCompHistory(page, employeeId!);
    expect(initialHistory).toHaveLength(1);
    expect(initialHistory[0]).toMatchObject({
      compensation_type: 'hourly',
      amount_cents: 1000,
      effective_date: today,
    });

    // Update hourly rate and confirm modal flow
    await page.getByRole('button', { name: `Edit ${employee.name}` }).click();
    const editDialog = page.getByRole('dialog', { name: /add new employee|edit employee/i });
    await expect(editDialog).toBeVisible();

    await editDialog.getByLabel(/hourly rate/i).fill(employee.newRate);
    await editDialog.getByRole('button', { name: /update employee/i }).click();

    const modal = page.getByRole('dialog', { name: /apply new compensation rate/i });
    await expect(modal).toBeVisible({ timeout: 5000 });

    const effectiveDateInput = modal.getByLabel(/effective date/i);
    // Input should default to the restaurant's business day
    await expect(effectiveDateInput).toHaveValue(today);

    // Move off `today` so the new row cannot collide with the initial one on
    // the (employee_id, effective_date) unique constraint.
    const futureDate = addDays(today, 3);
    await effectiveDateInput.fill(futureDate);
    await modal.getByRole('button', { name: /save new rate|apply new rate/i }).click();

    await expect(modal).not.toBeVisible({ timeout: 5000 });
    await expect(editDialog).not.toBeVisible({ timeout: 5000 });

    const historyAfter = await fetchCompHistory(page, employeeId!);
    expect(historyAfter).toHaveLength(2);
    expect(historyAfter[0].amount_cents).toBe(1000);
    expect(historyAfter[1]).toMatchObject({
      compensation_type: 'hourly',
      amount_cents: 1200,
      effective_date: futureDate,
    });

    await expect(page.getByText('$12.00/hr')).toBeVisible();
  });

  test('changing salary captures pay period and protects history', async ({ page }) => {
    const testUser = generateTestUser();
    const employee = {
      name: `Salary Tester ${Date.now()}`,
      position: 'Manager',
      initialSalary: '52000',
      initialPeriod: 'bi-weekly',
      newSalary: '54000',
      newPeriodLabel: 'Monthly',
      newPeriodValue: 'monthly',
    };

    await signUpAndCreateRestaurant(page, testUser);

    await goToEmployeesPage(page);
    await page.getByRole('button', { name: /add employee/i }).first().click();
    const dialog = page.getByRole('dialog', { name: /add new employee|edit employee/i });
    await expect(dialog).toBeVisible();

    await dialog.getByLabel(/name/i).fill(employee.name);

    const positionCombobox = dialog.getByRole('combobox').filter({ hasText: /position|select/i });
    if (await positionCombobox.isVisible().catch(() => false)) {
      await positionCombobox.click();
      const option = page.getByRole('option', { name: new RegExp(employee.position, 'i') });
      if (await option.isVisible({ timeout: 1000 }).catch(() => false)) {
        await option.click();
      } else {
        await page.keyboard.type(employee.position);
        await page.keyboard.press('Enter');
      }
    }

    const compensationTypeSelect = dialog.getByLabel(/compensation type/i);
    await compensationTypeSelect.click();
    await page.getByRole('option', { name: /^salary$/i }).click();

    await dialog.getByLabel(/salary amount/i).fill(employee.initialSalary);
    await dialog.getByLabel(/pay period/i).click();
    await page.getByRole('option', { name: /bi-weekly/i }).click();

    await dialog.getByRole('button', { name: /add employee|save/i }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5000 });

    const employeeId = await fetchEmployeeId(page, employee.name);
    expect(employeeId).toBeTruthy();

    // The dialog seeds effective_date from the RESTAURANT's business day.
    const timezone = await fetchRestaurantTimezone(page);
    const today = businessDay(timezone);
    const initialHistory = await fetchCompHistory(page, employeeId!);
    expect(initialHistory).toHaveLength(1);
    expect(initialHistory[0]).toMatchObject({
      compensation_type: 'salary',
      pay_period_type: employee.initialPeriod,
      amount_cents: 52000 * 100, // $52,000 → cents
      effective_date: today,
    });

    // Update salary + pay period
    await page.getByRole('button', { name: `Edit ${employee.name}` }).click();
    const editDialog = page.getByRole('dialog', { name: /add new employee|edit employee/i });
    await expect(editDialog).toBeVisible();

    await editDialog.getByLabel(/salary amount/i).fill(employee.newSalary);
    await editDialog.getByLabel(/pay period/i).click();
    await page.getByRole('option', { name: employee.newPeriodLabel, exact: true }).click();
    await editDialog.getByRole('button', { name: /update employee/i }).click();

    const modal = page.getByRole('dialog', { name: /apply new compensation rate/i });
    await expect(modal).toBeVisible({ timeout: 5000 });

    const effectiveDateInput = modal.getByLabel(/effective date/i);
    // Move off `today` so the new row cannot collide with the initial one on
    // the (employee_id, effective_date) unique constraint.
    const futureDate = addDays(today, 1);
    await effectiveDateInput.fill(futureDate);
    await modal.getByRole('button', { name: /save new rate|apply new rate/i }).click();

    await expect(modal).not.toBeVisible({ timeout: 5000 });
    await expect(editDialog).not.toBeVisible({ timeout: 5000 });

    const historyAfter = await fetchCompHistory(page, employeeId!);
    expect(historyAfter).toHaveLength(2);
    expect(historyAfter[0].pay_period_type).toBe(employee.initialPeriod);
    expect(historyAfter[1]).toMatchObject({
      compensation_type: 'salary',
      pay_period_type: employee.newPeriodValue,
      amount_cents: 54000 * 100,
      effective_date: futureDate,
    });

    await expect(page.getByText('$54000.00/month')).toBeVisible();
  });

  test('salary -> hourly clears the salary fields and keeps the period of the salary history', async ({ page }) => {
    const testUser = generateTestUser();
    const name = `Salary To Hourly ${Date.now()}`;

    await signUpAndCreateRestaurant(page, testUser);

    await goToEmployeesPage(page);
    await page.getByRole('button', { name: /add employee/i }).first().click();
    const dialog = page.getByRole('dialog', { name: /add new employee|edit employee/i });
    await expect(dialog).toBeVisible();

    await dialog.getByLabel(/name/i).fill(name);
    await dialog.getByLabel(/compensation type/i).click();
    await page.getByRole('option', { name: /^salary$/i }).click();
    await dialog.getByLabel(/salary amount/i).fill('52000');
    await dialog.getByLabel(/pay period/i).click();
    await page.getByRole('option', { name: /bi-weekly/i }).click();
    await dialog.getByRole('button', { name: /add employee|save/i }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5000 });

    const employeeId = await fetchEmployeeId(page, name);
    expect(employeeId).toBeTruthy();

    // A salary history row from an older write path has no pay period. It
    // reads the period of the employee record, which the change clears.
    await page.evaluate(async ({ id }) => {
      const { supabase } = await import('/src/integrations/supabase/client');
      const { error } = await supabase
        .from('employee_compensation_history')
        .update({ pay_period_type: null })
        .eq('employee_id', id)
        .eq('compensation_type', 'salary');
      if (error) throw new Error(error.message);
    }, { id: employeeId! });

    // Change the type to hourly in the dialog.
    await page.getByRole('button', { name: `Edit ${name}` }).click();
    const editDialog = page.getByRole('dialog', { name: /add new employee|edit employee/i });
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel(/compensation type/i).click();
    await page.getByRole('option', { name: /^hourly$/i }).click();
    await editDialog.getByLabel(/hourly rate/i).fill('15.00');
    await editDialog.getByRole('button', { name: /update employee/i }).click();

    // A change of type can ask for an effective date. Use tomorrow, so the
    // new row does not replace the salary row of today.
    const modal = page.getByRole('dialog', { name: /apply new compensation rate/i });
    if (await modal.isVisible({ timeout: 3000 }).catch(() => false)) {
      const today = businessDay(await fetchRestaurantTimezone(page));
      await modal.getByLabel(/effective date/i).fill(addDays(today, 1));
      await modal.getByRole('button', { name: /save new rate|apply new rate/i }).click();
      await expect(modal).not.toBeVisible({ timeout: 5000 });
    }
    await expect(editDialog).not.toBeVisible({ timeout: 5000 });

    const stored = await page.evaluate(async ({ id }) => {
      const { supabase } = await import('/src/integrations/supabase/client');
      // The pay columns are readable only through employees_secure. The owner
      // sees the real values, so a null here is a null in the table.
      const { data, error } = await supabase
        .from('employees_secure')
        .select('compensation_type, salary_amount, pay_period_type, allocate_daily')
        .eq('id', id)
        .single();
      if (error) throw new Error(error.message);
      return data;
    }, { id: employeeId! });
    expect(stored).toEqual({
      compensation_type: 'hourly',
      salary_amount: null,
      pay_period_type: null,
      allocate_daily: null,
    });

    // The earlier salary days keep their pay period, so their cost stays.
    const history = await fetchCompHistory(page, employeeId!);
    const salaryRow = history.find((h) => h.compensation_type === 'salary');
    expect(salaryRow).toMatchObject({ amount_cents: 52000 * 100, pay_period_type: 'bi-weekly' });
  });

  test('an hourly save with stale salary fields clears them and keeps the period of an older salary row', async ({ page }) => {
    const testUser = generateTestUser();
    const name = `Hourly Stale Salary ${Date.now()}`;

    await signUpAndCreateRestaurant(page, testUser);

    await goToEmployeesPage(page);
    await page.getByRole('button', { name: /add employee/i }).first().click();
    const dialog = page.getByRole('dialog', { name: /add new employee|edit employee/i });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/name/i).fill(name);
    await dialog.getByLabel(/hourly rate/i).fill('15.00');
    await dialog.getByRole('button', { name: /add employee|save/i }).click();
    await expect(dialog).not.toBeVisible({ timeout: 5000 });

    const employeeId = await fetchEmployeeId(page, name);
    expect(employeeId).toBeTruthy();
    const today = businessDay(await fetchRestaurantTimezone(page));

    // An older write path left salary fields on this hourly employee, and an
    // older salary history row with no period reads the employee's period.
    await page.evaluate(async ({ id, salaryDay }) => {
      const { supabase } = await import('/src/integrations/supabase/client');
      const { data: emp, error: readError } = await supabase
        .from('employees')
        .select('restaurant_id')
        .eq('id', id)
        .single();
      if (readError) throw new Error(readError.message);
      const { error: empError } = await supabase
        .from('employees')
        .update({ salary_amount: 5200000, pay_period_type: 'weekly', allocate_daily: true })
        .eq('id', id);
      if (empError) throw new Error(empError.message);
      const { error: histError } = await supabase.from('employee_compensation_history').insert({
        employee_id: id,
        restaurant_id: emp.restaurant_id,
        compensation_type: 'salary',
        amount_cents: 5200000,
        pay_period_type: null,
        effective_date: salaryDay,
      });
      if (histError) throw new Error(histError.message);
    }, { id: employeeId!, salaryDay: addDays(today, -30) });

    // Save the employee in the dialog with no change of type or rate.
    await page.getByRole('button', { name: `Edit ${name}` }).click();
    const editDialog = page.getByRole('dialog', { name: /add new employee|edit employee/i });
    await expect(editDialog).toBeVisible();
    await editDialog.getByRole('button', { name: /update employee/i }).click();
    await expect(editDialog).not.toBeVisible({ timeout: 5000 });

    const stored = await page.evaluate(async ({ id }) => {
      const { supabase } = await import('/src/integrations/supabase/client');
      const { data, error } = await supabase
        .from('employees_secure')
        .select('compensation_type, salary_amount, pay_period_type, allocate_daily')
        .eq('id', id)
        .single();
      if (error) throw new Error(error.message);
      return data;
    }, { id: employeeId! });
    expect(stored).toEqual({
      compensation_type: 'hourly',
      salary_amount: null,
      pay_period_type: null,
      allocate_daily: null,
    });

    // The older salary row keeps the period that the save cleared.
    const history = await fetchCompHistory(page, employeeId!);
    const salaryRow = history.find((h) => h.compensation_type === 'salary');
    expect(salaryRow).toMatchObject({ amount_cents: 5200000, pay_period_type: 'weekly' });
  });
});
