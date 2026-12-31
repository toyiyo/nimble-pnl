/**
 * A new manager finds and completes the accounting features with the menu and
 * the text of the pages only. Invented data only.
 *
 * Set E2E_SHOTS to a folder to save screenshots.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { navigateInApp } from '../helpers/e2e-navigation';
import { getServiceRoleClient, setSubscriptionTier } from '../helpers/e2e-service-role';
import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

const SHOTS = process.env.E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const sideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const menu = (page: Page) => page.locator('[data-sidebar="sidebar"]');
const openGroup = (page: Page, group: string) => menu(page).getByRole('button', { name: `${group} pages`, exact: true });
const menuItem = (page: Page, name: string) => menu(page).getByRole('button', { name, exact: true });
const purposeBox = (page: Page) => page.getByRole('button', { name: 'What is this page for?' });

/** One payment to a lender, one deposit, and register sales of the last days. */
async function seedStore(restaurantId: string) {
  const db = getServiceRoleClient();
  const { data: bank, error: bankError } = await db.from('connected_banks').insert({
    restaurant_id: restaurantId, stripe_financial_account_id: `fa_${restaurantId}`, institution_name: 'Invented Bank',
  }).select('id').single();
  if (bankError) throw bankError;
  const day = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const line = (days: number, amount: number, description: string) => ({
    restaurant_id: restaurantId, connected_bank_id: bank.id, stripe_transaction_id: `tx_${randomUUID()}`,
    transaction_date: day(days), amount, description,
  });
  const lines = await db.from('bank_transactions').insert([
    line(3, -1600, 'INVENTED LENDER SBA LOAN PMT'),
    line(4, -212, 'INVENTED WATER COMPANY'),
  ]);
  if (lines.error) throw lines.error;
  const sale = await db.from('unified_sales').insert({
    restaurant_id: restaurantId, pos_system: 'toast', external_order_id: randomUUID(), external_item_id: randomUUID(),
    item_name: 'Pretzel', quantity: 1, unit_price: 10, total_price: 10, sale_date: day(2).slice(0, 10), item_type: 'sale',
  });
  if (sale.error) throw sale.error;
}

test('a new manager finds and adds a loan, starts sales posting and opens the profit and loss', async ({ page }) => {
  test.slow();
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('guide'));
  await seedStore(restaurantId);
  await page.goto('/');

  // The first group is open on the dashboard, so Accounting is one click away.
  await menuItem(page, 'Accounting').click();
  await expect(page.getByRole('heading', { name: 'Accounting', level: 1 })).toBeVisible();
  const steps = page.getByRole('region', { name: 'Set up your books' });
  await expect(page.getByTestId('step-loan').getByText('Not done')).toBeVisible();
  await expect(page.getByTestId('step-bank').getByText('Done', { exact: true })).toBeVisible();
  await expect(page.getByTestId('attention-lines')).toContainText('2 bank lines need a category');
  await shot(page, 'home-1-new-store');

  // The loan. The text of the step is enough to find it.
  await steps.getByRole('link', { name: 'Add a loan' }).click();
  await expect(page).toHaveURL(/\/loans$/);
  const form = page.getByRole('dialog', { name: 'Add loan' });
  await form.getByLabel('Lender').fill('Invented Lender');
  await form.getByLabel('Start date').fill('2026-01-01');
  await form.getByLabel('Annual rate (%)').fill('7.5');
  await form.getByLabel('Usual payment').fill('1600');
  await form.getByLabel('Balance before this record').fill('90000');
  await form.getByLabel('Date of that balance').fill('2026-06-30');
  await shot(page, 'loan-1-form');
  await form.getByRole('button', { name: 'Save loan' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText(/Payments to split \(1\)/)).toBeVisible();
  // The menu shows where the page is.
  await expect(menuItem(page, 'Loans')).toBeVisible();
  await expect(purposeBox(page)).toBeVisible();
  await shot(page, 'loan-2-page');

  // The state comes from the data.
  await menuItem(page, 'Accounting').click();
  await expect(page.getByTestId('step-loan').getByText('Done', { exact: true })).toBeVisible();
  await expect(page.getByTestId('attention-loan-payments')).toContainText('1 loan payment needs a split');

  // Sales posting
  await page.getByRole('link', { name: 'Set up sales posting' }).click();
  await expect(page.getByText('Set up in 4 steps')).toBeVisible();
  await page.getByRole('button', { name: /2\. Accounts/ }).click();
  await page.getByRole('button', { name: /^Use \d+ suggested accounts?$/ }).first().click();
  await expect(page.getByRole('button', { name: /^Use \d+ suggested accounts?$/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Start sales posting' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Start sales posting' }).click();
  await expect(page.getByText('Set up in 4 steps')).toHaveCount(0);
  await menuItem(page, 'Accounting').click();
  await expect(page.getByTestId('step-sales-posting').getByText('Done', { exact: true })).toBeVisible();
  await shot(page, 'home-2-after-setup');

  // The P&L, from the dashboard, in two clicks
  await menuItem(page, 'Dashboard').click();
  await expect(page).toHaveURL(/\/$/);
  await openGroup(page, 'Reports & Taxes').click();
  await menuItem(page, 'Profit & Loss').click();
  await expect(page).toHaveURL(/\/financial-statements$/);
  await expect(page.getByText(/The first tab, Income Statement, is your profit and loss/)).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Income Statement' })).toHaveAttribute('data-state', 'active');
  await shot(page, 'profit-and-loss');
});

test('a bank line that looks like a loan payment opens the loan form with its values', async ({ page }) => {
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('guide-hint'));
  await seedStore(restaurantId);
  await page.goto('/transactions');

  // The newest line is first. It is the payment to the lender.
  await expect(page.getByText('INVENTED LENDER SBA LOAN PMT').first()).toBeVisible();
  await page.getByRole('button', { name: 'Transaction actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Transaction Details' });
  const hint = sheet.getByRole('note');
  await expect(hint).toContainText('This looks like a loan payment.');
  await shot(page, 'hint-loan');
  await hint.getByRole('link', { name: 'Add the loan' }).click();
  const form = page.getByRole('dialog', { name: 'Add loan' });
  await expect(form.getByLabel('Usual payment')).toHaveValue('1600.00');
  await expect(form.getByLabel('Text on the bank line')).toHaveValue('INVENTED LENDER SBA LOAN PMT');
  // The parameter is gone, so a refresh does not open the form again.
  await expect(page).toHaveURL(/\/loans$/);

  // The split rule says why it does not fit a loan.
  await page.goto('/banking?open=rules');
  const rules = page.getByRole('dialog');
  await rules.getByRole('button', { name: 'Add New Rule' }).click();
  await rules.getByLabel(/Split rule/).click();
  await expect(rules.getByRole('note')).toContainText('the interest part changes each month');
  await shot(page, 'hint-split-rule');
});

test('the setup drawer has a step that opens the checklist', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser('guide-drawer'));
  await page.evaluate(() => localStorage.removeItem('onboarding_drawer_dismissed'));
  await page.goto('/');
  const drawer = page.getByRole('dialog').filter({ hasText: 'Getting Started' });
  await drawer.getByRole('button', { name: /^Start Your Books/ }).click();
  await expect(page.getByRole('heading', { name: 'Set up your books' })).toBeVisible();
});

test('the menu, the old links and the new links work', async ({ page }) => {
  test.slow();
  await signUpAndCreateRestaurant(page, generateTestUser('guide-links'));

  // The keyboard opens a group and an item.
  await page.goto('/');
  await openGroup(page, 'Books').focus();
  await page.keyboard.press('Enter');
  await expect(openGroup(page, 'Books')).toHaveAttribute('aria-expanded', 'true');
  await menuItem(page, 'Month Close').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Month Close', level: 1 })).toBeVisible();
  await shot(page, 'month-close');

  // Each accounting page has the purpose box, on a phone without sideways scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  const PAGES = [
    '/banking', '/transactions', '/banking/deposit-match', '/expenses', '/print-checks', '/customers', '/invoices',
    '/stripe-account', '/chart-of-accounts', '/banking/sales-posting', '/payroll/books', '/loans', '/assets',
    '/journal-entries', '/banking/reconcile', '/banking/month-close', '/financial-statements', '/budget',
    '/financial-intelligence', '/tax-package',
  ];
  for (const path of PAGES) {
    await navigateInApp(page, path);
    await expect(purposeBox(page), path).toBeVisible({ timeout: 15000 });
    expect(await sideScroll(page), path).toBeLessThanOrEqual(0);
    await shot(page, `phone${path.replace(/\//g, '-')}`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  // The views that no link could open before
  await navigateInApp(page, '/accounting/banks');
  await expect(page).toHaveURL(/\/banking$/);
  await page.goto('/assets?tab=loans');
  await expect(page.getByText('No loan yet')).toBeVisible();
  await page.goto('/assets?tab=monthly');
  await expect(page.getByRole('tab', { name: 'Monthly entries' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Review' }).click();
  await expect(page).toHaveURL(/\/assets\?tab=review$/);
  await page.goto('/assets?tab=unknown');
  await expect(page.getByRole('tab', { name: 'Equipment' })).toHaveAttribute('aria-selected', 'true');
  await page.goto('/banking?tab=reconciliation');
  await expect(page.getByRole('tab', { name: 'Reconciliation' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Month close' })).toBeVisible();
  await page.goto('/banking?open=rules');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/banking$/);
  await expect(page.getByText('No bank line yet')).toBeVisible();
});

test('a phone reaches each accounting page in two taps from the dashboard', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser('guide-phone'));
  await page.setViewportSize({ width: 390, height: 844 });
  // The setup drawer covers a phone until the user closes it one time.
  await page.evaluate(() => localStorage.setItem('onboarding_drawer_dismissed', 'true'));
  await page.goto('/');

  await page.getByRole('main').getByRole('link', { name: /^Accounting / }).click();
  await expect(page.getByRole('heading', { name: 'All accounting pages' })).toBeVisible();
  expect(await sideScroll(page)).toBeLessThanOrEqual(0);
  await shot(page, 'phone-home');
  const links = page.getByRole('region', { name: 'All accounting pages' }).getByRole('link');
  // 20 pages of the menu and 5 views with no menu entry
  await expect(links).toHaveCount(25);
  await links.filter({ hasText: 'Month Close' }).click();
  await expect(page.getByRole('heading', { name: 'Month Close', level: 1 })).toBeVisible();
});

/** Only an owner can change a role, so the service role does it here. */
async function becomeRole(page: Page, restaurantId: string, role: string, path: string) {
  const { error } = await getServiceRoleClient().from('user_restaurants').update({ role }).eq('restaurant_id', restaurantId);
  if (error) throw error;
  await page.goto(path);
}

test('each role sees only what it can open, and the plan limits apply', async ({ page }) => {
  test.slow();
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('guide-roles'));

  await setSubscriptionTier(restaurantId, 'starter', 'active');
  await page.goto('/accounting');
  await expect(page.getByTestId('step-loan')).toContainText('This step needs the Pro plan.');
  await page.goto('/loans');
  await expect(page.getByRole('button', { name: 'Upgrade to Pro' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add loan' })).toHaveCount(0);
  await setSubscriptionTier(restaurantId, 'pro', 'active');

  await becomeRole(page, restaurantId, 'manager', '/accounting');
  await expect(page.getByTestId('step-month-close')).toContainText('Only the owner closes a month.');
  await expect(page.getByRole('link', { name: /^Stripe Account/ })).toHaveCount(0);

  await becomeRole(page, restaurantId, 'collaborator_accountant', '/accounting');
  await expect(page.getByTestId('step-rules')).toContainText('The owner or a manager does this step.');
  await expect(page.getByRole('link', { name: /^Card Deposit Match/ })).toHaveCount(0);
  await navigateInApp(page, '/loans');
  await expect(page.getByRole('heading', { name: 'Loans', level: 1 })).toBeVisible();

  await becomeRole(page, restaurantId, 'collaborator_tax_preparer', '/accounting');
  await expect(page).toHaveURL(/\/tax-package$/);
  await navigateInApp(page, '/loans');
  await expect(page).toHaveURL(/\/tax-package$/);

  await becomeRole(page, restaurantId, 'chef', '/');
  await expect(menuItem(page, 'Dashboard')).toBeVisible();
  await expect(menuItem(page, 'Accounting')).toHaveCount(0);
  await expect(openGroup(page, 'Books')).toHaveCount(0);
  await navigateInApp(page, '/accounting');
  await expect(page.getByText('You cannot open Accounting.')).toBeVisible();

  await becomeRole(page, restaurantId, 'staff', '/accounting');
  await expect(page).toHaveURL(/\/employee\/schedule$/);
});
