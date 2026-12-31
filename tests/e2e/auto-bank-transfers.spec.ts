import { expect, test, type Page } from '@playwright/test';

import { exposeSupabaseHelpers, generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient, readEnv } from '../helpers/e2e-service-role';

// The app records a clear transfer, and the person undoes it or stops the job.
// The spec calls the function of the cron job for one restaurant. The cron job of the
// database can also run at any time, so each check reads the result and not the count
// of one run. All data is invented.

async function setUp(page: Page, mode: 'record' | 'on') {
  await signUpAndCreateRestaurant(page, generateTestUser());
  await exposeSupabaseHelpers(page);
  const restaurantId = await page.evaluate(() =>
    (window as unknown as { __getRestaurantId: () => Promise<string> }).__getRestaurantId());
  const admin = getServiceRoleClient();
  const ok = <T>({ data, error }: { data: T; error: { message: string } | null }) => {
    if (error) throw new Error(error.message);
    return data as NonNullable<T>;
  };
  const account = (account_code: string, account_name: string) => ({
    restaurant_id: restaurantId, account_code, account_name, account_type: 'asset', account_subtype: 'cash', normal_balance: 'debit',
  });
  const accounts = ok(await admin.from('chart_of_accounts')
    .upsert([account('1021', 'Test Checking'), account('1022', 'Test Savings')] as never, { onConflict: 'restaurant_id,account_code' })
    .select('id, account_code'));
  const syncedAt = new Date(Date.now() + 60_000).toISOString();
  const banks = ok(await admin.from('connected_banks').insert(['1021', '1022'].map((code) => ({
    restaurant_id: restaurantId, stripe_financial_account_id: `fa_${code}_${restaurantId}`, institution_name: `Test Bank ${code}`,
    status: 'connected', ledger_account_id: accounts.find((a) => a.account_code === code)!.id,
    transactions_synced_at: syncedAt, transactions_stored_at: syncedAt,
  })) as never).select('id, institution_name')) as { id: string; institution_name: string }[];
  const bank = (code: string) => banks.find((b) => b.institution_name.endsWith(code))!.id;
  ok(await admin.from('feature_releases').insert({ feature_key: 'auto_bank_transfers', restaurant_id: restaurantId, mode }).select('mode'));

  /** Two lines of one transfer. */
  const addPair = async (name: string, amount: number) => ok(await admin.from('bank_transactions').insert(
    [['1021', -amount, 'to'], ['1022', amount, 'from']].map(([code, value, way]) => ({
      restaurant_id: restaurantId, connected_bank_id: bank(code as string), stripe_transaction_id: `txn_${restaurantId}_${name}_${way}`,
      transaction_date: new Date().toISOString(), description: `Online transfer ${way} ${name}`, amount: value, status: 'posted',
    })) as never).select('id')) as { id: string }[];
  /** One full run. The action is "busy" while the cron job has the lock. */
  const runJob = async (action: string) => {
    await expect.poll(async () =>
      (ok(await admin.rpc('record_clear_bank_transfers', { p_restaurant_id: restaurantId })) as { action: string }).action).toBe(action);
  };
  const transfers = async () => ok(await admin.from('bank_transactions').select('id').eq('restaurant_id', restaurantId).eq('is_transfer', true)).length;
  const activeEntries = async () => ok(await admin.from('journal_entries').select('id').eq('restaurant_id', restaurantId)
    .eq('reference_type', 'bank_transfer').is('reversed_by_entry_id', null).is('reverses_entry_id', null)).length;
  const recordRows = async () => ok(await admin.from('auto_bank_transfers').select('id').eq('restaurant_id', restaurantId).eq('mode', 'record')).length;
  return { addPair, runJob, transfers, activeEntries, recordRows };
}

const row = (page: Page, text: string) => page.getByTestId('bank-transaction-row').filter({ hasText: text });

test('the app records a clear transfer, and the person undoes it', async ({ page }) => {
  const books = await setUp(page, 'on');
  await books.addPair('alpha', 250);
  await books.addPair('beta', 90);
  await books.runJob('on');
  expect(await books.activeEntries()).toBe(2);

  await page.goto('/banking');
  await page.getByRole('tab', { name: /Categorized/ }).click({ timeout: 15_000 });
  for (const text of ['to alpha', 'from alpha', 'to beta', 'from beta']) {
    await expect(row(page, text).getByText('Recorded automatically')).toBeVisible();
  }

  await page.getByRole('button', { name: 'Undo the automatic transfer: Online transfer to alpha' }).click();
  await expect(row(page, 'to alpha')).toHaveCount(0);
  await expect(row(page, 'from alpha')).toHaveCount(0);
  await expect(row(page, 'to beta').getByText('Recorded automatically')).toBeVisible();
  await expect.poll(books.activeEntries).toBe(1);

  // The job leaves the pair alone, and the person finds it in the review list.
  await books.runJob('on');
  expect(await books.activeEntries()).toBe(1);
  await page.getByRole('tab', { name: /For Review/ }).click();
  await expect(row(page, 'to alpha')).toBeVisible();
  await expect(row(page, 'to alpha').getByText('Recorded automatically')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Possible transfers' }).getByRole('button', { name: /Accept the transfer of \$250/ })).toBeVisible();
});

test('the owner stops the job in Banks, Rules', async ({ page }) => {
  const books = await setUp(page, 'on');
  await page.goto('/banking?open=rules');
  const control = page.getByRole('switch', { name: 'Record clear transfers automatically' });
  await expect(control).toBeChecked({ timeout: 15_000 });
  await control.click();
  await expect(control).not.toBeChecked();
  await books.addPair('gamma', 75);
  await books.runJob('on');
  expect(await books.transfers()).toBe(0);

  await page.reload();
  await expect(control).not.toBeChecked({ timeout: 15_000 });
  await control.click();
  await expect(control).toBeChecked();
  await books.runJob('on');
  expect(await books.transfers()).toBe(2);
});

test('in the mode record, the job changes nothing that a person sees', async ({ page }) => {
  const books = await setUp(page, 'record');
  await books.addPair('delta', 60);
  await books.runJob('record');
  expect(await books.recordRows()).toBe(1);
  expect(await books.transfers()).toBe(0);
  expect(await books.activeEntries()).toBe(0);
  await page.goto('/banking?open=rules');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'POS Sales' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('dialog').getByText(/No rules yet|Create your first/i).first()).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Record clear transfers automatically' })).toHaveCount(0);
  await page.goto('/banking');
  await expect(row(page, 'to delta')).toBeVisible({ timeout: 15_000 });
});

test('the public health endpoint gives one boolean only', async ({ request }) => {
  const reply = await request.get(`${readEnv('SUPABASE_URL')}/functions/v1/auto-bank-transfers-health`);
  // Another spec can have a restaurant in the release, so the value can be true or false.
  expect([200, 503]).toContain(reply.status());
  expect(await reply.json()).toEqual({ ok: reply.status() === 200 });
});
