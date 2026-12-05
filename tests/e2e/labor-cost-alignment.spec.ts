import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'crypto';
import { signUpAndCreateRestaurant, generateTestUser, exposeSupabaseHelpers } from '../helpers/e2e-supabase';
import type { E2EAllHelpersWindow, E2EHelperWindow } from '../helpers/e2e-supabase';

const formatDate = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};
const parseCurrency = (value: string) => Number(value.replace(/[^0-9.-]/g, ''));

test.describe('Labor cost alignment across Payroll and Dashboard', () => {
  test('Dashboard labor matches Payroll for month-to-date with mixed compensation types', async ({ page }) => {
    // Capture browser console logs  
    page.on('console', msg => {
      if (msg.text().includes('[usePayroll]')) {
        console.log('BROWSER:', msg.text());
      }
    });
    
    const user = generateTestUser();

    await signUpAndCreateRestaurant(page, user);
    await exposeSupabaseHelpers(page);

    const restaurantId = await page.evaluate(async () => {
      const fn = (window as unknown as E2EHelperWindow).__getRestaurantId;
      return fn ? await fn() : null;
    });
    expect(restaurantId).toBeTruthy();

    const today = new Date();
    const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const monthStart = new Date(todayMidnight.getFullYear(), todayMidnight.getMonth(), 1);

    const hourlyId = randomUUID();
    const salaryId = randomUUID();
    const contractorId = randomUUID();

    const salaryAmountCents = 70000; // $700/week → $100/day
    const contractorAmountCents = 35000; // $350/week → $50/day
    const hourlyRateCents = 1000; // $10/hr
    const hoursWorked = 8;

    const clockIn = new Date(todayMidnight);
    clockIn.setHours(10, 0, 0, 0);
    const clockOut = new Date(todayMidnight);
    clockOut.setHours(18, 0, 0, 0);

    const monthStartStr = formatDate(monthStart);
    const todayStr = formatDate(todayMidnight);

    await page.evaluate(
      async ({
        restaurantId,
        monthStartStr,
        todayStr,
        hourlyId,
        salaryId,
        contractorId,
        salaryAmountCents,
        contractorAmountCents,
        hourlyRateCents,
        clockIn,
        clockOut,
      }) => {
        const insertEmployees = (window as unknown as E2EHelperWindow).__insertEmployees;
        const insertTimePunches = (window as unknown as E2EAllHelpersWindow).__insertTimePunches;
        if (!insertEmployees || !insertTimePunches) throw new Error('Supabase helpers not available');

        await insertEmployees(
          [
            {
              id: hourlyId,
              name: 'Hourly Worker',
              position: 'Server',
              compensation_type: 'hourly',
              hourly_rate: hourlyRateCents,
              status: 'inactive',
              is_active: false,
              tip_eligible: false,
              requires_time_punch: true,
              hire_date: monthStartStr,
              termination_date: todayStr,
            },
            {
              id: salaryId,
              name: 'Salary Manager',
              position: 'Manager',
              compensation_type: 'salary',
              hourly_rate: 0,
              salary_amount: salaryAmountCents,
              pay_period_type: 'weekly',
              status: 'inactive',
              is_active: false,
              hire_date: monthStartStr,
              termination_date: todayStr,
            },
            {
              id: contractorId,
              name: 'Weekly Contractor',
              position: 'Consultant',
              compensation_type: 'contractor',
              hourly_rate: 0,
              contractor_payment_amount: contractorAmountCents,
              contractor_payment_interval: 'weekly',
              status: 'inactive',
              is_active: false,
              hire_date: monthStartStr,
              termination_date: todayStr,
            },
          ],
          restaurantId
        );

        await insertTimePunches(
          [
            {
              employee_id: hourlyId,
              punch_type: 'clock_in',
              punch_time: clockIn,
            },
            {
              employee_id: hourlyId,
              punch_type: 'clock_out',
              punch_time: clockOut,
            },
          ],
          restaurantId
        );
      },
      {
        restaurantId,
        monthStartStr,
        todayStr,
        hourlyId,
        salaryId,
        contractorId,
        salaryAmountCents,
        contractorAmountCents,
        hourlyRateCents,
        clockIn: clockIn.toISOString(),
        clockOut: clockOut.toISOString(),
      }
    );

    await page.goto('/payroll');
    await expect(page.getByRole('heading', { name: 'Payroll', exact: true })).toBeVisible({ timeout: 20000 });

    // Set payroll to month-to-date to align with dashboard/monthly metrics
    // Wait for payroll data to load first
    await expect(page.getByText('Employee Payroll Details')).toBeVisible({ timeout: 15000 });

    // Find the Pay Period select (it's the second combobox, first is restaurant selector)
    const payPeriodSelect = page.locator('button[role="combobox"]').nth(1);
    await expect(payPeriodSelect).toBeEnabled();
    await payPeriodSelect.click();

    // Wait a moment for dropdown to render
    await page.waitForTimeout(300);

    // Click Custom Range option
    await page.locator('[role="option"]').filter({ hasText: 'Custom Range' }).click();

    // Wait for date inputs to appear and fill them
    const dateInputs = page.locator('input[type="date"]');
    await expect(dateInputs.first()).toBeVisible({ timeout: 5000 });
    await dateInputs.first().fill(formatDate(monthStart));
    await dateInputs.nth(1).fill(formatDate(todayMidnight));

    // Wait for payroll to refetch with the new date range
    await page.waitForTimeout(2000);

    // Read actual payroll total (source of truth) and validate it's reasonable
    const grossWagesCard = page
      .getByText('Gross Wages')
      .locator('xpath=ancestor::div[contains(@class,"rounded-lg")][1]');
    const grossWagesText = await grossWagesCard.locator('.text-2xl').first().innerText();
    const payrollTotal = parseCurrency(grossWagesText);
    const payrollRounded = Math.round(payrollTotal);

    // Sanity check: payroll total should be positive and within expected range
    // (salary + contractor daily rate ≈ $150/day, plus $80 hourly)
    const daysMonthToDate =
      Math.floor((todayMidnight.getTime() - monthStart.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    const minExpected = (salaryAmountCents / 7 / 100 + contractorAmountCents / 7 / 100) * (daysMonthToDate - 1) + (hourlyRateCents / 100) * hoursWorked;
    const maxExpected = (salaryAmountCents / 7 / 100 + contractorAmountCents / 7 / 100) * (daysMonthToDate + 1) + (hourlyRateCents / 100) * hoursWorked;
    expect(payrollTotal).toBeGreaterThanOrEqual(minExpected);
    expect(payrollTotal).toBeLessThanOrEqual(maxExpected);

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Performance Overview' })).toBeVisible({ timeout: 20000 });
    await page.getByRole('button', { name: /this month/i }).click();

    // The card title is now basis-aware — "Labor Cost · Accrued" or "Labor Cost · Paid"
    // (was "Labor Cost (Wages + Payroll)"). Match on the "Labor Cost ·" prefix so the
    // test is basis-agnostic; this run seeds time punches, so the basis is accrued.
    const laborCard = page.getByText(/Labor Cost ·/).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
    const laborValueCell = laborCard.locator('[class*="text-[22px]"], .text-3xl, .text-2xl').first();

    // After the period click, the dashboard keeps the previous period's
    // numbers on screen, dimmed, while the This Month queries run
    // (placeholderData in the period hooks). An immediate read can catch
    // the Today value. Poll until the card shows the month-to-date total.
    await expect
      .poll(async () => parseCurrency(await laborValueCell.innerText()), { timeout: 20000 })
      .toBeCloseTo(payrollRounded, 0);

    // Pending payroll moved out of the card subtitle into a labeled summary cell:
    // a "Pending Payroll" label with the dollar value in the sibling <p> below it.
    const pendingCell = page
      .getByText('Pending Payroll', { exact: true })
      .locator('xpath=following-sibling::p[1]');
    await expect
      .poll(async () => parseCurrency(await pendingCell.innerText()), { timeout: 20000 })
      .toBeCloseTo(payrollRounded, 0);

    const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' }).format(todayMidnight);
    await page.getByRole('heading', { name: 'Monthly Performance' }).first().scrollIntoViewIfNeeded();
    const monthRow = page.getByRole('row', { name: new RegExp(monthLabel, 'i') });
    await expect(monthRow).toBeVisible({ timeout: 20000 });

    // Extract pending value from the row - format is like "Pending: $1,580.00 (30.0%)"
    const pendingRowText = await monthRow.getByText(/Pending:/i).innerText();
    const monthlyPendingMatch = pendingRowText.match(/Pending:\s*\$([0-9,]+(?:\.[0-9]{2})?)/);
    const monthlyPending = monthlyPendingMatch ? parseCurrency(monthlyPendingMatch[1]) : 0;

    expect(monthlyPending).toBeCloseTo(payrollRounded, 0);
  });
});
