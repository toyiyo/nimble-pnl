/**
 * E2E test for loans, monthly entries and the review of equipment purchases.
 * Invented data only.
 */
import { test, expect, type Page } from '@playwright/test';

import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient } from '../helpers/e2e-service-role';

const SHOTS = process.env.E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function choose(page: Page, label: string | RegExp, option: RegExp) {
  await page.getByLabel(label, { exact: typeof label === 'string' }).click();
  await page.getByRole('option', { name: option }).first().click();
}

async function seedBooks(restaurantId: string) {
  const db = getServiceRoleClient();
  const account = (code: string, name: string, type: string, subtype: string, normal: string) => ({
    restaurant_id: restaurantId, account_code: code, account_name: name, account_type: type, account_subtype: subtype, normal_balance: normal,
  });
  const { data, error } = await db.from('chart_of_accounts').upsert([
    account('1000', 'Cash', 'asset', 'cash', 'debit'),
    account('1530', 'Test Equipment', 'asset', 'fixed_assets', 'debit'),
    account('1531', 'Test Accumulated', 'asset', 'accumulated_depreciation', 'credit'),
    account('2500', 'Test Loan', 'liability', 'loan', 'credit'),
    account('2650', 'Test Allowance', 'liability', 'deferred_revenue', 'credit'),
    account('6020', 'Test Rent', 'expense', 'rent', 'debit'),
    account('9000', 'Test Interest', 'expense', 'other_expenses', 'debit'),
  ] as never, { onConflict: 'restaurant_id,account_code' }).select('id, account_code');
  if (error) throw error;
  const id = (code: string) => data.find((a) => a.account_code === code)!.id;
  const parent = await db.from('chart_of_accounts').update({ parent_account_id: id('1530') }).eq('id', id('1531'));
  if (parent.error) throw parent.error;

  const bank = await db.from('connected_banks').insert({
    restaurant_id: restaurantId, stripe_financial_account_id: `fa_${restaurantId}`, institution_name: 'Test Bank',
  }).select('id').single();
  if (bank.error) throw bank.error;
  const line = (n: number, date: string, amount: number, description: string, extra = {}) => ({
    restaurant_id: restaurantId, connected_bank_id: bank.data.id, stripe_transaction_id: `tx_${restaurantId}_${n}`,
    transaction_date: `${date}T18:00:00Z`, amount, description, category_id: null as string | null, is_categorized: false, ...extra,
  });
  const lines = await db.from('bank_transactions').insert([
    line(1, '2026-02-01', -1600, 'TEST LENDER PAYMENT'),
    line(2, '2026-01-20', -700, 'TEST OVEN SHOP', { category_id: id('1531'), is_categorized: true }),
  ]);
  if (lines.error) throw lines.error;
  const asset = await db.from('assets').insert({
    restaurant_id: restaurantId, name: 'Test Oven', category: 'Kitchen Equipment', purchase_date: '2026-01-20', unit_cost: 700,
    quantity: 1, purchase_cost: 700, salvage_value: 0, useful_life_months: 7, asset_account_id: id('1530'),
  });
  if (asset.error) throw asset.error;
}

test('the owner records a loan, splits a payment and posts an allowance month', async ({ page }) => {
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('loan'));
  await seedBooks(restaurantId);
  await page.goto('/assets');

  // the loan
  await page.getByRole('tab', { name: 'Loans' }).click();
  await expect(page.getByText('No loan yet')).toBeVisible();
  await page.getByRole('button', { name: 'Add loan' }).click();
  await page.getByLabel('Lender').fill('Test Lender');
  await page.getByLabel('Start date').fill('2026-01-01');
  await choose(page, 'Loan balance account', /2500 Test Loan/);
  await choose(page, 'Interest account', /9000 Test Interest/);
  await page.getByLabel('Annual rate (%)').fill('12');
  await shot(page, '1-loan-dialog');
  await page.getByRole('button', { name: 'Save loan' }).click();

  // money from the lender to a vendor
  await page.getByRole('button', { name: 'Record a draw of Test Lender' }).click();
  await choose(page, 'Line 1: equipment or account', /1530 Test Equipment/);
  await page.getByLabel('Amount', { exact: true }).fill('60,000');
  await expect(page.getByText('The loan balance goes up by $60,000.00.')).toBeVisible();
  await shot(page, '2-draw-dialog');
  await page.getByRole('button', { name: 'Post draw' }).click();

  // the payment: the amounts of the statement
  await page.getByRole('button', { name: /^Split the payment of/ }).click();
  await expect(page.getByLabel('Interest', { exact: true })).toHaveValue('600.00');
  await page.getByLabel('Interest', { exact: true }).fill('601.25');
  await expect(page.getByLabel('Principal')).toHaveValue('998.75');
  await page.getByLabel('Balance on the statement').fill('59001.25');
  await shot(page, '3-payment-dialog');
  await page.getByRole('button', { name: 'Post payment' }).click();
  await expect(page.getByText('$59,001.25').first()).toBeVisible();
  await expect(page.getByText('Payments to split')).toBeHidden();
  await page.getByRole('button', { name: /^Test Lender 12% since/ }).click();
  await expect(page.getByText('From the statement')).toBeVisible();
  await shot(page, '4-loans');

  // the landlord allowance
  await page.getByRole('tab', { name: 'Monthly entries' }).click();
  await page.getByRole('button', { name: 'Add schedule: Landlord allowance' }).click();
  await expect(page.getByText(/Your tax preparer decides/)).toBeVisible();
  await page.getByLabel('Name').fill('Allowance');
  await page.getByLabel('Total amount').fill('1200');
  await page.getByLabel('Number of months').fill('12');
  await page.getByLabel('First month', { exact: true }).last().fill('2026-01');
  await choose(page, 'Deferred balance account', /2650 Test Allowance/);
  await choose(page, 'Account for the monthly amount', /6020 Test Rent/);
  await shot(page, '5-allowance-dialog');
  await page.getByRole('button', { name: 'Save schedule' }).click();
  await page.getByRole('button', { name: 'Post Jan 2026' }).click();
  await expect(page.getByText('1 of 12 months from Jan 2026')).toBeVisible();
  await shot(page, '6-monthly');

  // undo opens the month again
  await page.getByRole('button', { name: 'Undo the last month of Allowance' }).click();
  await page.getByRole('button', { name: 'Undo entry' }).click();
  await expect(page.getByText('0 of 12 months from Jan 2026')).toBeVisible();

  // the wrong category
  await page.getByRole('tab', { name: 'Review' }).click();
  await expect(page.getByText('TEST OVEN SHOP')).toBeVisible();
  await shot(page, '7-review');
  await page.getByRole('button', { name: 'Move to Test Equipment' }).click();
  await expect(page.getByText('No purchase has this category.')).toBeVisible();

  // the line has the correct category now, and it can still link to the asset
  await page.getByRole('button', { name: 'Find the purchase of Test Oven' }).click();
  await page.getByLabel('Search: bank line').fill('oven shop');
  await choose(page, 'Bank line', /\$700\.00 TEST OVEN SHOP/);
  await shot(page, '7b-purchase');
  await page.getByRole('button', { name: 'Post purchase' }).click();
  await expect(page.getByText('Each asset has a purchase entry.')).toBeVisible();

  // a disposal shows a warning until the owner links an entry
  const service = getServiceRoleClient();
  const { data: oven } = await service.from('assets').select('id, asset_account_id').eq('restaurant_id', restaurantId).single();
  await service.from('assets').update({ status: 'disposed', disposal_date: '2026-03-10' }).eq('id', oven!.id);
  const { data: rent } = await service.from('chart_of_accounts').select('id').eq('restaurant_id', restaurantId).eq('account_code', '6020').single();
  const entry = await service.rpc('post_journal_entry', {
    p_restaurant_id: restaurantId, p_entry_date: '2026-03-10', p_description: 'Oven scrapped', p_reference_type: 'manual_entry',
    p_lines: [{ account_id: rent!.id, debit: 700 }, { account_id: oven!.asset_account_id, credit: 700 }],
  });
  if (entry.error) throw entry.error;
  await page.reload();
  // The URL keeps the tab, so the page opens on Review again.
  await page.getByRole('tab', { name: 'Equipment' }).click();
  await expect(page.getByText('Disposals with no journal entry (1)')).toBeVisible();
  await shot(page, '7c-disposal');
  await page.getByRole('button', { name: 'Link the entry of Test Oven' }).click();
  await choose(page, 'Journal entry', /Oven scrapped/);
  await page.getByRole('button', { name: 'Link entry', exact: true }).click();
  await expect(page.getByText(/Disposals with no journal entry/)).toBeHidden();

  // a phone screen has no sideways scroll
  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of ['Loans', 'Monthly entries', 'Review']) {
    await page.getByRole('tab', { name: tab }).click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, tab).toBeLessThanOrEqual(0);
    await shot(page, `8-mobile-${tab.replace(' ', '-').toLowerCase()}`);
  }

  const db = getServiceRoleClient();
  const { data: loanAccount } = await db.from('chart_of_accounts').select('current_balance')
    .eq('restaurant_id', restaurantId).eq('account_code', '2500').single();
  expect(loanAccount?.current_balance).toBe(59001.25);
});
