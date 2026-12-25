import { test, expect, type Page } from '@playwright/test';

import { generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient } from '../helpers/e2e-service-role';

/**
 * Suggestions for bank lines: accept, label, undo, and a rule after two equal
 * corrections. The test saves the suggestions with the function that the edge
 * function calls. It calls no AI model. Invented data only.
 */
async function seed(restaurantId: string) {
  const db = getServiceRoleClient();
  const { data: accounts, error } = await db.from('chart_of_accounts')
    .select('id, account_name').eq('restaurant_id', restaurantId).in('account_name', ['Food Cost', 'Kitchen Supplies']);
  if (error) throw error;
  const account = (name: string) => accounts.find((row) => row.account_name === name)?.id as string;

  const { data: bank, error: bankError } = await db.from('connected_banks').insert({
    restaurant_id: restaurantId, stripe_financial_account_id: `test-${crypto.randomUUID()}`,
    institution_name: 'Test Bank', account_mask: '0001', status: 'connected',
  }).select('id').single();
  if (bankError) throw bankError;

  const names = ['SAMPLE PRODUCE 1', 'DEMO LINEN 1', 'DEMO LINEN 2', 'UNKNOWN DEPOSIT', 'DEMO LENDER'];
  const { error: txnError } = await db.from('bank_transactions').insert(names.map((description, i) => ({
    restaurant_id: restaurantId, connected_bank_id: bank.id, stripe_transaction_id: `test-${crypto.randomUUID()}`,
    description, amount: description === 'UNKNOWN DEPOSIT' ? 500 : -(50 + i), transaction_date: new Date().toISOString(),
  })));
  if (txnError) throw txnError;

  const { data: context, error: contextError } = await db.rpc('get_ai_categorization_context', { p_restaurant_id: restaurantId });
  if (contextError) throw contextError;
  const { lines } = context as unknown as { lines: Array<{ id: string; description: string; fingerprint: string }> };
  const proposals = lines.map((line) => ({
    transaction_id: line.id, source: 'ai', fingerprint: line.fingerprint, confidence: 'low', similar_ids: [],
    ...(line.description === 'UNKNOWN DEPOSIT'
      ? { action: 'ask', reason: 'Is this deposit a loan or a transfer?' }
      : line.description === 'DEMO LENDER'
      ? { action: 'ask', candidate_kind: 'loan', reason: 'A loan payment also has interest.' }
      : { action: 'categorize', account_id: account('Food Cost'), reason: 'A vendor of food.' }),
  }));
  const { data: saved, error: saveError } = await db.rpc('save_bank_proposals', { p_restaurant_id: restaurantId, p_proposals: proposals });
  if (saveError) throw saveError;
  expect(saved).toBe(5);
  return { linen: lines.filter((line) => line.description.startsWith('DEMO LINEN')).map((line) => line.id), supplies: account('Kitchen Supplies') };
}

const row = (page: Page, text: string) => page.getByTestId('bank-transaction-row').filter({ hasText: text });
const openMenu = (page: Page, text: string) => row(page, text).getByRole('button', { name: 'Transaction actions' }).click();

test('accept, undo and create a rule from suggestions', async ({ page }) => {
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('ai-proposals'));
  const { linen, supplies } = await seed(restaurantId);
  await page.goto('/banking');

  // A question has nothing to accept.
  await expect(row(page, 'UNKNOWN DEPOSIT')).toContainText('Needs your choice');
  await openMenu(page, 'UNKNOWN DEPOSIT');
  await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Accept Suggestion' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem')).toHaveCount(0);

  // A loan payment has a link to the loan screen.
  await openMenu(page, 'DEMO LENDER');
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByRole('link', { name: 'Open Assets, then Loans' })).toHaveAttribute('href', '/assets');
  await page.keyboard.press('Escape');

  // Accept.
  await expect(row(page, 'SAMPLE PRODUCE 1')).toContainText('Food Cost');
  await openMenu(page, 'SAMPLE PRODUCE 1');
  await page.getByRole('menuitem', { name: 'Accept Suggestion' }).click();
  await expect(page.getByText('Suggestion accepted')).toBeVisible();
  await expect(row(page, 'SAMPLE PRODUCE 1')).toHaveCount(0);

  // The label and the undo.
  await page.getByRole('tab', { name: /categorized/i }).click();
  await expect(row(page, 'SAMPLE PRODUCE 1')).toContainText('AI');
  await openMenu(page, 'SAMPLE PRODUCE 1');
  await page.getByRole('menuitem', { name: 'Undo AI posting' }).click();
  await expect(page.getByText('Posting undone')).toBeVisible();
  await expect(row(page, 'SAMPLE PRODUCE 1')).toHaveCount(0);
  await page.getByRole('tab', { name: /for review/i }).click();
  await expect(row(page, 'SAMPLE PRODUCE 1')).toContainText('Uncategorized');

  // Two equal corrections propose a rule. The rule starts with auto-apply off.
  await page.evaluate(async ({ ids, category }) => {
    const { supabase } = await import('/src/integrations/supabase/client.ts' as string);
    for (const id of ids) {
      const { error } = await supabase.rpc('categorize_bank_transaction', { p_transaction_id: id, p_category_id: category, p_description: "Linen" });
      if (error) throw new Error(error.message);
    }
  }, { ids: linen, category: supplies });
  await page.reload();
  const rules = page.getByRole('region', { name: 'Suggested rules' });
  await expect(rules).toContainText(/demo linen/i);
  await expect(rules).toContainText('Kitchen Supplies');
  await expect(rules.getByRole('switch')).not.toBeChecked();
  await rules.getByRole('button', { name: /create rule/i }).click();
  await expect(page.getByText('Rule created')).toBeVisible();
  await expect(rules).toHaveCount(0);

  const { data } = await getServiceRoleClient().from('categorization_rules')
    .select('vendor_key, auto_apply').eq('restaurant_id', restaurantId);
  expect(data).toEqual([{ vendor_key: 'demo linen', auto_apply: false }]);
});
