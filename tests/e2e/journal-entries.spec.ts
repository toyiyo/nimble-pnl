import { expect, test, type Page } from '@playwright/test';

import { generateTestUser, setUserRole, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';

// The mutations of this page write real rows, so each test has its own restaurant.
async function pickAccount(page: Page, scope: ReturnType<Page['getByRole']>, line: number, code: string) {
  await scope.getByRole('combobox', { name: `Line ${line} account` }).click();
  await page.getByPlaceholder('Search accounts...').fill(code);
  await page.getByRole('option', { name: new RegExp(`^${code} `) }).first().click();
}

async function open(page: Page, tab = '') {
  await page.goto(`/journal-entries${tab}`);
  await expect(page.getByRole('heading', { name: 'Journal Entries' })).toBeVisible();
}

test.describe('Journal entries', () => {
  test('a self-reversing entry must balance, posts a pair, and reverses as a pair', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('journal-pair'));
    await open(page);

    await page.getByRole('button', { name: 'New entry' }).click();
    const dialog = page.getByRole('dialog', { name: 'New journal entry' });
    const save = dialog.getByRole('button', { name: 'Save entry' });
    await dialog.getByLabel('Date').fill(`${new Date().getFullYear()}-01-31`);
    await dialog.getByLabel('Memo').fill('Unpaid repair bill');
    await pickAccount(page, dialog, 1, '6000');
    await pickAccount(page, dialog, 2, '2000');
    await dialog.getByLabel('Line 1 debit').fill('1,250.10');
    await dialog.getByLabel('Line 2 credit').fill('1250');
    await expect(dialog.getByText('Difference $0.10')).toBeVisible();
    await expect(save).toBeDisabled();

    await dialog.getByLabel('Line 2 credit').fill('1250.10');
    await dialog.getByRole('switch', { name: 'Reverse next month' }).click();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole('button', { name: /^Unpaid repair bill/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Automatic reversal: Unpaid repair bill/ })).toBeVisible();

    await page.getByRole('button', { name: /^Unpaid repair bill/ }).click();
    const detail = page.getByRole('dialog', { name: 'Unpaid repair bill' });
    await expect(detail.getByText('Posted', { exact: true })).toBeVisible();
    await detail.getByRole('button', { name: 'Reverse this entry' }).click();
    await detail.getByLabel('Reason').fill('Wrong vendor');
    await detail.getByRole('button', { name: 'Reverse', exact: true }).click();
    await expect(detail).toBeHidden();
    await expect(page.getByText('Reversed', { exact: true })).toHaveCount(2);

    await page.getByRole('tab', { name: 'History' }).click();
    await expect(page.getByText(/Wrong vendor/)).toHaveCount(2);
  });

  test('a recurring entry waits for approval and then posts', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('journal-recurring'));
    await open(page, '?tab=recurring');

    await page.getByRole('button', { name: 'New recurring entry' }).click();
    const dialog = page.getByRole('dialog', { name: 'New recurring entry' });
    await dialog.getByLabel('Memo').fill('Prepaid insurance');
    await pickAccount(page, dialog, 1, '6000');
    await pickAccount(page, dialog, 2, '1000');
    await dialog.getByLabel('Line 1 debit').fill('200');
    await dialog.getByLabel('Line 2 credit').fill('200');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole('heading', { name: 'Waiting for approval (1)' })).toBeVisible();
    await page.getByRole('button', { name: /^Check Prepaid insurance/ }).click();
    await page.getByRole('button', { name: 'Approve and post' }).click();
    await expect(page.getByRole('heading', { name: /Waiting for approval/ })).toBeHidden();
    await page.getByRole('tab', { name: 'Entries', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Prepaid insurance/ })).toBeVisible();
  });

  test('an imported trial balance maps the accounts and posts the opening balances', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('journal-opening'));
    await open(page, '?tab=opening');

    await page.getByLabel('Trial balance CSV file').setInputFiles({
      name: 'trial-balance.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Trial Balance\n"As of December 31, 2025"\n,Debit,Credit\nAccounts Payable,,200.00\nOld Bank,"1,200.00",\nOpening Balance Equity,,"1,000.00"\nTOTAL,"1,200.00","1,200.00"\n'),
    });
    await expect(page.getByText('3 accounts read. Choose an account for 1 of them.')).toBeVisible();
    await expect(page.getByLabel('Balances at the end of')).toHaveValue('2025-12-31');
    const post = page.getByRole('button', { name: 'Post opening balances' });
    await expect(post).toBeDisabled();
    await pickAccount(page, page.getByRole('tabpanel'), 2, '1000');
    await post.click();
    await expect(page.getByText('Your books start from the balances of 2025-12-31.')).toBeVisible();
  });

  test('a staff member cannot open the page', async ({ page }) => {
    await signUpAndCreateRestaurant(page, generateTestUser('journal-staff'));
    await setUserRole(page, 'staff');
    await page.goto('/journal-entries');
    await expect(page).not.toHaveURL(/journal-entries/);
  });
});
