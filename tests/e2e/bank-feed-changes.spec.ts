import { expect, test, type Page } from '@playwright/test';

import { exposeSupabaseHelpers, generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient } from '../helpers/e2e-service-role';

// The bank changes a stored transaction. The spec calls the same database
// function as the sync, because the tests have no Stripe account. All data is invented.

const LONG_AGO = 1_600_000_000;
const now = () => Math.floor(Date.now() / 1000);

async function setUp(page: Page) {
  await signUpAndCreateRestaurant(page, generateTestUser());
  await exposeSupabaseHelpers(page);
  const restaurantId = await page.evaluate(() =>
    (window as unknown as { __getRestaurantId: () => Promise<string> }).__getRestaurantId());
  const admin = getServiceRoleClient();
  const ok = <T>({ data, error }: { data: T; error: { message: string } | null }) => {
    if (error) throw new Error(error.message);
    return data as NonNullable<T>;
  };

  const accounts = ok(await admin.from('chart_of_accounts').upsert([
    { restaurant_id: restaurantId, account_code: '1021', account_name: 'Test Checking', account_type: 'asset', account_subtype: 'cash', normal_balance: 'debit' },
    { restaurant_id: restaurantId, account_code: '6990', account_name: 'Test Supplies', account_type: 'expense', account_subtype: 'operating_expenses', normal_balance: 'debit' },
    { restaurant_id: restaurantId, account_code: '6991', account_name: 'Test Repairs', account_type: 'expense', account_subtype: 'operating_expenses', normal_balance: 'debit' },
  ] as never, { onConflict: 'restaurant_id,account_code' }).select('id, account_code'));
  const account = (code: string) => accounts.find((a) => a.account_code === code)!.id;
  const bank = ok(await admin.from('connected_banks').insert({
    restaurant_id: restaurantId, stripe_financial_account_id: `fa_${restaurantId}`, institution_name: 'Test Bank',
    account_mask: '0001', status: 'connected', ledger_account_id: account('1021'),
  } as never).select('id').single()) as { id: string };

  const stripe = (name: string, status: string, amount: number, event: number, updated: number) => ({
    id: `fctxn_${restaurantId}_${name}`, status, amount: amount * 100, description: name, transacted_at: event, updated,
    status_transitions: { posted_at: status === 'posted' ? event : null, void_at: status === 'void' ? event : null },
  });
  /** Adds a pending line. An old line is from before the release. */
  const addLine = async (name: string, amount: number, { old = false, category = '' } = {}) => {
    const line = ok(await admin.from('bank_transactions').insert({
      restaurant_id: restaurantId, connected_bank_id: bank.id, stripe_transaction_id: `fctxn_${restaurantId}_${name}`,
      transaction_date: new Date().toISOString(), description: name, amount, status: 'pending',
      raw_data: stripe(name, 'pending', amount, now(), 1), ...(old && { created_at: new Date(LONG_AGO * 1000).toISOString() }),
    } as never).select('id').single()) as { id: string };
    if (category) {
      ok(await admin.rpc('categorize_bank_transaction', { p_transaction_id: line.id, p_category_id: account(category) } as never));
    }
    return line.id;
  };
  const bankSends = async (...txns: ReturnType<typeof stripe>[]) =>
    ok(await admin.rpc('apply_bank_feed_updates', {
      p_restaurant_id: restaurantId, p_connected_bank_id: bank.id, p_transactions: txns,
    })) as Record<string, number>;
  const line = async (id: string) => ok(await admin.from('bank_transactions')
    .select('amount, status, is_split, is_categorized, excluded_reason, stripe_transaction_id').eq('id', id).single());
  const split = async (id: string, shares: Record<string, number>) => ok(await admin.rpc('split_bank_transaction', {
    p_transaction_id: id, p_splits: Object.entries(shares).map(([code, amount]) => ({ category_id: account(code), amount })),
  } as never));
  const exclude = async (id: string, status: string) =>
    ok(await admin.from('bank_transactions').update({ excluded_reason: 'Personal', status } as never).eq('id', id).select('id'));
  const becomeManager = async () =>
    ok(await admin.from('user_restaurants').update({ role: 'manager' }).eq('restaurant_id', restaurantId).select('id'));
  /** The older cleanup excluded this line as a copy. */
  const addCopy = async (name: string, amount: number) => {
    const id = await addLine(name, amount, { old: true });
    ok(await admin.from('bank_transactions').update({ excluded_reason: 'Copy of a line that is already in this account' } as never).eq('id', id).select('id'));
    return id;
  };
  const balance = async (code: string) =>
    (ok(await admin.from('chart_of_accounts').select('current_balance').eq('id', account(code)).single()) as { current_balance: number }).current_balance;
  return { stripe, addLine, addCopy, bankSends, line, split, exclude, becomeManager, balance };
}

/** The menu of an excluded line. */
async function expectUndo(page: Page, name: string, visible: boolean) {
  await page.locator('[data-index]').filter({ hasText: name }).getByRole('button', { name: 'Transaction actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'View Details' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Undo Exclude' })).toHaveCount(visible ? 1 : 0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem')).toHaveCount(0);
}

test('a user accepts one change of the bank and keeps a different line', async ({ page }) => {
  const books = await setUp(page);
  const accepted = await books.addLine('Accept me', -100);
  const kept = await books.addLine('Keep me', -50);
  const normal = await books.addLine('No blocker', -20, { category: '6990' });
  await books.split(accepted, { '6990': 60, '6991': 40 });
  await books.split(kept, { '6990': 30, '6991': 20 });
  expect(await books.bankSends(
    books.stripe('Accept me', 'posted', -120, now(), 2),
    books.stripe('Keep me', 'void', -50, now(), 2),
    books.stripe('No blocker', 'posted', -23, now(), 2),
  )).toMatchObject({ review: 2, reposted: 1 });
  expect(await books.line(normal)).toMatchObject({ amount: -23, status: 'posted', is_categorized: true });

  await page.goto('/banking');
  const section = page.getByRole('region', { name: 'Changes from the bank' });
  await expect(section.getByText(/100\.00 → .*120\.00/)).toBeVisible({ timeout: 15_000 });
  await expect(section.getByText(/50\.00, canceled by the bank/)).toBeVisible();

  await section.getByRole('button', { name: /^Accept: Accept me/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete the split' }).click();
  // The open dialog hides the section, so wait for the row in the database first.
  await expect.poll(() => books.line(accepted)).toMatchObject({ amount: -120, status: 'posted', is_split: false, is_categorized: false });

  await expect(section.getByRole('button', { name: /Accept me/ })).toHaveCount(0);

  await section.getByRole('button', { name: /^Keep it: Keep me/ }).click();
  await expect(section).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Accept me').first()).toBeVisible({ timeout: 15_000 });
  await expect(section).toHaveCount(0);
  expect(await books.line(kept)).toMatchObject({ amount: -50, status: 'pending', is_split: true, excluded_reason: null });
});

test('only the owner changes the older lines, after the report', async ({ page }) => {
  const books = await setUp(page);
  const changed = await books.addLine('Old amount', -70, { old: true, category: '6990' });
  const canceled = await books.addLine('Old hold', -30, { old: true, category: '6990' });
  expect(await books.bankSends(
    books.stripe('Old amount', 'posted', -84, LONG_AGO, 2), books.stripe('Old hold', 'void', -30, LONG_AGO, 2),
  )).toMatchObject({ held: 2, reposted: 0, excluded: 0 });

  await page.goto('/banking');
  await page.getByRole('button', { name: 'Check the older transactions' }).click({ timeout: 15_000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Get a new amount: 1')).toBeVisible();
  await expect(dialog.getByText('Needs your decision: 1')).toBeVisible();
  const confirm = dialog.getByRole('button', { name: 'Continue with 2 transactions' });
  await expect(confirm).toBeDisabled();
  expect(await books.line(changed)).toMatchObject({ amount: -70, status: 'pending' });

  await dialog.getByRole('checkbox').check();
  await confirm.click();
  await expect(dialog.getByRole('status')).toHaveText('1 changed. 1 need your decision.');
  expect(await books.line(changed)).toMatchObject({ amount: -84, status: 'posted', is_categorized: true });
  // The canceled line has no copy, so it stays in the books until the owner decides.
  expect(await books.line(canceled)).toMatchObject({ status: 'pending', is_categorized: true, excluded_reason: null });
  await dialog.getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('button', { name: /^Take it out: Old hold/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Take it out' }).click();
  await expect.poll(() => books.line(canceled)).toMatchObject({ status: 'void', excluded_reason: expect.stringContaining('canceled') });

  // A canceled line cannot return to the books.
  await page.getByRole('tab', { name: /Excluded/ }).click();
  await expect(page.getByText('Old hold').first()).toBeVisible();
  await expectUndo(page, 'Old hold', false);

  // A manager does not see the report.
  await books.addLine('Old second', -11, { old: true });
  await books.bankSends(books.stripe('Old second', 'posted', -12, LONG_AGO, 2));
  await books.becomeManager();
  await page.goto('/banking');
  await expect(page.getByText('Old second').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Check the older transactions' })).toHaveCount(0);
});

test('the good copy takes the place of a canceled copy, and the totals stay', async ({ page }) => {
  const books = await setUp(page);
  const inBooks = await books.addLine('Paid copy', -80, { old: true, category: '6990' });
  const goodCopy = await books.addCopy('Good copy', -80);
  const unsure = await books.addLine('Unsure payment', -90, { old: true, category: '6991' });
  await books.addCopy('First choice', -90);
  const second = await books.addCopy('Second choice', -90);
  const before = [await books.balance('6990'), await books.balance('6991'), await books.balance('1021')];
  expect(await books.bankSends(
    books.stripe('Paid copy', 'void', -80, LONG_AGO, 2), books.stripe('Unsure payment', 'void', -90, LONG_AGO, 2),
  )).toMatchObject({ held: 2 });

  await page.goto('/banking');
  await page.getByRole('button', { name: 'Check the older transactions' }).click({ timeout: 15_000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Swap to the good copy: 1')).toBeVisible();
  await expect(dialog.getByText('Needs your decision: 1')).toBeVisible();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Continue with 2 transactions' }).click();
  await expect(dialog.getByRole('status')).toHaveText('1 changed. 1 need your decision.');
  expect(await books.line(inBooks)).toMatchObject({ is_categorized: true, excluded_reason: null, stripe_transaction_id: expect.stringContaining('Good copy') });
  expect(await books.line(goodCopy)).toMatchObject({ status: 'void', excluded_reason: expect.stringContaining('Copy of'), stripe_transaction_id: expect.stringContaining('Paid copy') });
  await dialog.getByRole('button', { name: 'Close' }).first().click();

  const copies = page.getByRole('list', { name: 'Copies of Unsure payment' });
  await expect(copies.getByRole('button', { name: /^Use this copy/ })).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Take it out/ })).toHaveCount(0);
  await copies.getByRole('button', { name: /Second choice/ }).click();
  await expect.poll(() => books.line(second)).toMatchObject({ status: 'void' });
  expect(await books.line(unsure)).toMatchObject({ excluded_reason: null, is_categorized: true, stripe_transaction_id: expect.stringContaining('Second choice') });
  expect([await books.balance('6990'), await books.balance('6991'), await books.balance('1021')]).toEqual(before);
});

test('a line that a user excluded has no undo after the bank cancels it', async ({ page }) => {
  const books = await setUp(page);
  // An old line can have the status 'reconciled'. The sync keeps that status.
  const canceled = await books.addLine('Canceled later', -40);
  await books.exclude(canceled, 'reconciled');
  await books.exclude(await books.addLine('Still pending', -41), 'reconciled');
  expect(await books.bankSends(books.stripe('Canceled later', 'void', -40, now(), 2))).toMatchObject({ updated: 1 });
  expect(await books.line(canceled)).toMatchObject({ status: 'reconciled', excluded_reason: 'Personal' });

  await page.goto('/banking');
  await page.getByRole('tab', { name: /Excluded/ }).click({ timeout: 15_000 });
  await expectUndo(page, 'Still pending', true);
  await expectUndo(page, 'Canceled later', false);
});
