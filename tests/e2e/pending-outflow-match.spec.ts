import { test, expect } from '@playwright/test';
import {
  exposeSupabaseHelpers,
  generateTestUser,
  signUpAndCreateRestaurant,
  type E2EHelperWindow,
} from '../helpers/e2e-supabase';

test.describe('Pending Outflow Match Journal Entry', () => {
  test('manual match writes a balanced journal entry and clears the outflow', async ({ page }) => {
    const user = generateTestUser('pending-outflow-match');
    await signUpAndCreateRestaurant(page, user);

    await exposeSupabaseHelpers(page);

    // Seed one connected bank, one uncategorized transaction (-100), one
    // expense chart account, and one pending outflow with that category and
    // a near-equal amount.
    const seed = await page.evaluate(async () => {
      const win = window as unknown as E2EHelperWindow;
      const authUser = await win.__getAuthUser();
      if (!authUser?.id) throw new Error('No user session');

      const restaurantId = await win.__getRestaurantId(authUser.id);
      if (!restaurantId) throw new Error('No restaurant');

      const { data: bank, error: bankError } = await win.__supabase
        .from('connected_banks')
        .insert({
          restaurant_id: restaurantId,
          stripe_financial_account_id: `test-bank-${crypto.randomUUID()}`,
          institution_name: 'Test Bank',
          status: 'connected',
        })
        .select()
        .single();
      if (bankError) throw bankError;

      const { data: transaction, error: txnError } = await win.__supabase
        .from('bank_transactions')
        .insert({
          restaurant_id: restaurantId,
          connected_bank_id: bank.id,
          stripe_transaction_id: `test-txn-${crypto.randomUUID()}`,
          description: 'Match Test Vendor Payment',
          amount: -100.0,
          transaction_date: new Date().toISOString().split('T')[0],
          is_categorized: false,
        })
        .select()
        .single();
      if (txnError) throw txnError;

      const { data: account, error: acctError } = await win.__supabase
        .from('chart_of_accounts')
        .select('id')
        .eq('restaurant_id', restaurantId)
        .eq('account_type', 'expense')
        .limit(1)
        .single();
      if (acctError) throw acctError;

      const { data: outflow, error: outflowError } = await win.__supabase
        .from('pending_outflows')
        .insert({
          restaurant_id: restaurantId,
          vendor_name: 'Match Test Vendor',
          category_id: account.id,
          payment_method: 'check',
          amount: 99.95,
          issue_date: new Date().toISOString().split('T')[0],
          status: 'pending',
        })
        .select()
        .single();
      if (outflowError) throw outflowError;

      return { restaurantId, transactionId: transaction.id, outflowId: outflow.id };
    });

    await page.goto('/expenses');
    await expect(page.getByRole('heading', { name: 'Expenses', exact: true })).toBeVisible();

    // Open the manual match dialog for the seeded outflow.
    const manualMatchButton = page.getByRole('button', { name: 'Manual match transaction' });
    await expect(manualMatchButton).toBeVisible({ timeout: 10000 });
    await manualMatchButton.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: /manual match transaction/i })).toBeVisible();

    // Select the seeded transaction and confirm the match.
    const transactionRow = dialog.getByRole('button', { name: /Match Test Vendor Payment/i });
    await expect(transactionRow).toBeVisible({ timeout: 10000 });
    await transactionRow.click();

    const confirmButton = dialog.getByRole('button', { name: /^confirm match$/i });
    await expect(confirmButton).toBeEnabled();
    await confirmButton.click();

    // The amounts differ, so the dialog shows both and asks first.
    await expect(dialog.getByText(/the expense is \$99\.95\. the bank transaction is \$100\.00\./i)).toBeVisible();
    await dialog.getByRole('button', { name: /^match anyway$/i }).click();

    // A category is set on the outflow, so confirmMatch runs the categorize
    // RPC and reports the transaction as categorized in its success toast.
    await expect(page.getByText(/expense matched and cleared/i)).toBeVisible({ timeout: 10000 });
    await expect(dialog).toBeHidden({ timeout: 10000 });

    // Verify the ledger write, the transaction metadata, and the outflow
    // status through the page's own Supabase session.
    const result = await page.evaluate(async ({ transactionId, outflowId }) => {
      const win = window as unknown as E2EHelperWindow;
      const { data: entries, error: entriesError } = await win.__supabase
        .from('journal_entries')
        .select('id, reference_type, reference_id, is_balanced')
        .eq('reference_type', 'bank_transaction')
        .eq('reference_id', transactionId);
      if (entriesError) throw entriesError;

      const entry = entries?.[0];
      let lineCount = 0;
      if (entry) {
        const { data: lines, error: linesError } = await win.__supabase
          .from('journal_entry_lines')
          .select('id')
          .eq('journal_entry_id', entry.id);
        if (linesError) throw linesError;
        lineCount = lines?.length ?? 0;
      }

      const { data: transaction, error: txnError } = await win.__supabase
        .from('bank_transactions')
        .select('is_categorized, matched_at')
        .eq('id', transactionId)
        .single();
      if (txnError) throw txnError;

      const { data: outflow, error: outflowError } = await win.__supabase
        .from('pending_outflows')
        .select('status')
        .eq('id', outflowId)
        .single();
      if (outflowError) throw outflowError;

      return {
        entryCount: entries?.length ?? 0,
        isBalanced: entry?.is_balanced ?? null,
        lineCount,
        isCategorized: transaction?.is_categorized ?? null,
        matchedAt: transaction?.matched_at ?? null,
        outflowStatus: outflow?.status ?? null,
      };
    }, { transactionId: seed.transactionId, outflowId: seed.outflowId });

    expect(result.entryCount).toBe(1);
    expect(result.isBalanced).toBe(true);
    expect(result.lineCount).toBe(2);
    expect(result.isCategorized).toBe(true);
    expect(result.matchedAt).not.toBeNull();
    expect(result.outflowStatus).toBe('cleared');
  });

  test('manual match finds an old categorized line behind more than 1,000 newer lines', async ({ page }) => {
    const user = generateTestUser('pending-outflow-old-line');
    await signUpAndCreateRestaurant(page, user);
    await exposeSupabaseHelpers(page);

    const seed = await page.evaluate(async () => {
      const win = window as unknown as E2EHelperWindow;
      const authUser = await win.__getAuthUser();
      if (!authUser?.id) throw new Error('No user session');
      const restaurantId = await win.__getRestaurantId(authUser.id);
      if (!restaurantId) throw new Error('No restaurant');

      const { data: bank, error: bankError } = await win.__supabase
        .from('connected_banks')
        .insert({
          restaurant_id: restaurantId,
          stripe_financial_account_id: `test-bank-${crypto.randomUUID()}`,
          institution_name: 'Test Bank',
          status: 'connected',
        })
        .select('id')
        .single();
      if (bankError) throw new Error(bankError.message);

      const { data: accounts, error: accountError } = await win.__supabase
        .from('chart_of_accounts')
        .select('id, account_name')
        .eq('restaurant_id', restaurantId)
        .eq('account_type', 'expense')
        .order('account_code')
        .limit(2);
      if (accountError) throw new Error(accountError.message);
      const [lineCategory, expenseCategory] = accounts;

      const day = (daysAgo: number) =>
        `${new Date(Date.now() - daysAgo * 86400000).toISOString().split('T')[0]}T12:00:00Z`;
      const line = (description: string, amount: number, date: string) => ({
        restaurant_id: restaurantId,
        connected_bank_id: bank.id,
        stripe_transaction_id: `test-txn-${crypto.randomUUID()}`,
        description,
        amount,
        transaction_date: date,
      });

      const { data: oldLine, error: oldLineError } = await win.__supabase
        .from('bank_transactions')
        .insert(line('CHECK 1204 Harbor Fixtures', -432.1, day(60)))
        .select('id')
        .single();
      if (oldLineError) throw new Error(oldLineError.message);
      const { error: categoryError } = await win.__supabase.rpc('categorize_bank_transaction', {
        p_transaction_id: oldLine.id,
        p_category_id: lineCategory.id,
        p_description: null,
        p_normalized_payee: null,
        p_supplier_id: null,
      });
      if (categoryError) throw new Error(categoryError.message);

      const newer = Array.from({ length: 1100 }, (_, i) =>
        line(`Automatic payment ${i}`, -(10 + (i % 90)), day(i % 28)));
      const { error: newerError } = await win.__supabase.from('bank_transactions').insert(newer);
      if (newerError) throw new Error(newerError.message);

      const { error: outflowError } = await win.__supabase.from('pending_outflows').insert({
        restaurant_id: restaurantId,
        vendor_name: 'Harbor Fixtures',
        category_id: expenseCategory.id,
        payment_method: 'check',
        amount: 432.1,
        issue_date: day(20).split('T')[0],
        status: 'pending',
      });
      if (outflowError) throw new Error(outflowError.message);

      return { oldLineId: oldLine.id, lineCategory, expenseCategory };
    });

    await page.goto('/expenses');
    await page.getByRole('button', { name: 'Manual match transaction' }).click();
    const dialog = page.getByRole('dialog');

    // With no search, the exact amount comes first.
    await expect(dialog.getByText('Showing 50 of 1,101 lines.')).toBeVisible({ timeout: 10000 });
    const oldLineRow = dialog.getByRole('button', { name: /CHECK 1204 Harbor Fixtures/ });
    await expect(oldLineRow).toBeVisible();
    await dialog.getByRole('button', { name: 'Show more' }).click();
    await expect(dialog.getByText('Showing 100 of 1,101 lines.')).toBeVisible();

    await dialog.getByLabel('Search transactions').fill('harbor 432.10');
    await expect(dialog.getByText('1 line', { exact: true })).toBeVisible();
    await oldLineRow.click();

    // The two categories show before the match.
    await expect(dialog.getByText(/the categories differ/i)).toContainText(
      `The bank line is in ${seed.lineCategory.account_name}. The match changes it to ${seed.expenseCategory.account_name}.`,
    );
    await dialog.getByRole('button', { name: 'Confirm Match' }).click();
    await expect(page.getByText(/expense matched and cleared/i)).toBeVisible({ timeout: 10000 });

    const categoryId = await page.evaluate(async (id) => {
      const win = window as unknown as E2EHelperWindow;
      const { data, error } = await win.__supabase.from('bank_transactions').select('category_id').eq('id', id).single();
      if (error) throw new Error(error.message);
      return data.category_id;
    }, seed.oldLineId);
    expect(categoryId).toBe(seed.expenseCategory.id);
  });
});
