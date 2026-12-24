import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';

import { exposeSupabaseHelpers, generateTestUser, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient, readEnv } from '../helpers/e2e-service-role';

// The connector, the page and the exports must show the same number for each
// line. The month has more than 1,000 ledger lines, because PostgREST stops
// there. All names and amounts are invented.

const COST_ENTRIES = 11;
const LINES_PER_ENTRY = 100;

interface ToolLine { key: string; name: string; account_code: string | null; amount: number }
interface BrandLine { line: string; account_code: string | null; is_total: boolean; amounts: Record<string, number> }
interface TrialAccount { account_code: string | null; account_name: string; debit: number; credit: number }

const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
/** The brand report shows a negative amount in parentheses. */
const accounting = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', currencySign: 'accounting' }).format(n);
const cents = (n: number) => n.toFixed(2);

/** The current month of the restaurant. New restaurants use Central time. */
function currentMonth() {
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit' })
    .format(new Date()).split('-').map(Number);
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = (d: number) => `${year}-${pad(month)}-${pad(d)}`;
  return { year, day, start: day(1), end: day(new Date(Date.UTC(year, month, 0)).getUTCDate()) };
}

async function seedLedger(restaurantId: string) {
  const admin = getServiceRoleClient();
  const { year, day, end } = currentMonth();
  const accounts = [
    ['1000', 'Cash', 'asset', 'cash', 'debit'],
    ['1500', 'Equipment', 'asset', 'fixed_assets', 'debit'],
    ['1510', 'Accumulated Depreciation', 'asset', 'accumulated_depreciation', 'credit'],
    ['2500', 'Test Loan', 'liability', 'loan', 'credit'],
    ['3003', 'Owner Draws', 'equity', 'distributions', 'debit'],
    ['4000', 'Food Sales', 'revenue', 'food_sales', 'credit'],
    ['4100', 'Discounts Given', 'revenue', 'other_income', 'debit'],
    ['4300', 'Interest Income', 'revenue', 'other_income', 'credit'],
    ['5100', 'Food Cost', 'cogs', 'food_cost', 'debit'],
    ['6000', 'Wages', 'expense', 'labor', 'debit'],
    ['6012', 'Health Insurance', 'expense', 'insurance', 'debit'],
    ['6020', 'Rent', 'expense', 'rent', 'debit'],
    ['6070', 'Advertising', 'expense', 'marketing', 'debit'],
    ['6100', 'Depreciation Expense', 'expense', 'depreciation', 'debit'],
    ['6120', 'Franchise Royalties', 'expense', 'other_expenses', 'debit'],
    ['9000', 'Interest Expense', 'expense', 'other_expenses', 'debit'],
  ].map(([account_code, account_name, account_type, account_subtype, normal_balance]) => ({
    restaurant_id: restaurantId, account_code, account_name, account_type, account_subtype, normal_balance,
  }));
  const { data: saved, error } = await admin.from('chart_of_accounts')
    .upsert(accounts as never, { onConflict: 'restaurant_id,account_code' }).select('id, account_code');
  if (error) throw new Error(error.message);
  const id = new Map(saved!.map((a) => [a.account_code, a.id]));

  const { data: brands, error: brandError } = await admin.from('ledger_segments')
    .insert([{ restaurant_id: restaurantId, name: 'Test Grill', sort_order: 0 }, { restaurant_id: restaurantId, name: 'Test Pizza', sort_order: 1 }])
    .select('id, name');
  if (brandError) throw new Error(brandError.message);
  const brand = (name: string) => brands!.find((b) => b.name === name)!.id;
  const grill = brand('Test Grill');
  const pizza = brand('Test Pizza');

  /** A positive amount is a debit. A negative amount is a credit. */
  const post = async (date: string, lines: [code: string, amount: number, segment?: string][]) => {
    const { error: postError } = await admin.rpc('post_journal_entry', {
      p_restaurant_id: restaurantId, p_entry_date: date, p_description: 'Parity test', p_reference_type: 'test',
      p_lines: lines.map(([code, amount, segment_id]) => ({
        account_id: id.get(code), segment_id, debit: amount > 0 ? cents(amount) : '0', credit: amount < 0 ? cents(-amount) : '0',
      })),
    });
    if (postError) throw new Error(postError.message);
  };

  await post(`${year - 1}-06-15`, [['1000', 2000.1], ['4000', -2000.1]]);
  await post(`${year - 1}-06-16`, [['6000', 3100.45], ['1000', -3100.45]]); // a loss in the earlier year
  await post(day(1), [['1000', 65000.77], ['4100', 321.09], ['4000', -41000.33, grill], ['4000', -24321.53, pizza]]);
  await post(day(2), [['6000', 15000.01], ['6012', 777.77], ['6020', 4000], ['6120', 1111.11, grill], ['6070', 95.49, pizza], ['1000', -20984.38]]);
  await post(day(3), [['1500', 6000], ['1000', 4000], ['2500', -10000]]);
  await post(day(4), [['2500', 500], ['9000', 61.33], ['1000', -561.33]]);
  await post(day(5), [['6100', 100.05], ['1510', -100.05]]);
  await post(day(6), [['3003', 2500], ['1000', -2500]]);
  await post(end, [['1000', 3.21], ['4300', -3.21]]); // the last day of the month
  await Promise.all(Array.from({ length: COST_ENTRIES }, (_, e) => {
    const inCents = Array.from({ length: LINES_PER_ENTRY }, (_, i) => 100 + ((e * LINES_PER_ENTRY + i) * 37) % 2900);
    return post(day(7 + e), [
      ...inCents.map((c, i): [string, number, string | undefined] => ['5100', c / 100, i % 3 === 0 ? grill : i % 3 === 1 ? pizza : undefined]),
      ['1000', -inCents.reduce((sum, c) => sum + c, 0) / 100],
    ]);
  }));
}

const amountsIn = (text: string | null) => (text ?? '').match(/-?\$[\d,]+\.\d{2}/g) ?? [];

/** The key and the amounts of each line on the page. */
const pageLines = (region: Locator) => region.locator('[data-testid^="line-"]').evaluateAll((rows) =>
  rows.map((row) => ({ key: row.getAttribute('data-testid')!.replace('line-', ''), text: row.textContent })));

async function savedFile(page: Page, action: () => Promise<void>): Promise<Buffer> {
  const [download] = await Promise.all([page.waitForEvent('download'), action()]);
  return readFileSync(await download.path());
}
const csvRows = (file: Buffer) => Papa.parse<string[]>(file.toString('utf8').replace(/^\uFEFF/, ''), { skipEmptyLines: true }).data;

test('the connector, the page and the exports show the same number for each line', async ({ page, request }) => {
  test.setTimeout(120_000);
  await signUpAndCreateRestaurant(page, generateTestUser());
  await exposeSupabaseHelpers(page);
  const { restaurantId, token } = await page.evaluate(async () => {
    const w = window as unknown as {
      __getRestaurantId: () => Promise<string>;
      __supabase: { auth: { getSession: () => Promise<{ data: { session: { access_token: string } } }> } };
    };
    return { restaurantId: await w.__getRestaurantId(), token: (await w.__supabase.auth.getSession()).data.session.access_token };
  });
  await seedLedger(restaurantId);

  const { start, end } = currentMonth();
  const callTool = async (tool_name: string, args: Record<string, unknown>) => {
    const response = await request.post(`${readEnv('SUPABASE_URL')}/functions/v1/ai-execute-tool`, {
      headers: { Authorization: `Bearer ${token}`, apikey: readEnv('SUPABASE_ANON_KEY')! },
      data: { tool_name, restaurant_id: restaurantId, arguments: { start_date: start, end_date: end, ...args } },
    });
    const body = await response.json();
    expect(body.ok, JSON.stringify(body).slice(0, 500)).toBe(true);
    return body.data;
  };

  await page.goto('/financial-statements');
  await expect(page.getByTestId('line-net_income')).toBeVisible({ timeout: 15_000 });

  const statements = [
    { type: 'income_statement', tab: 'Income Statement', title: 'Income Statement', report: 'monthly_pnl' },
    { type: 'balance_sheet', tab: 'Balance Sheet', title: 'Balance Sheet', report: 'balance_sheet' },
    { type: 'cash_flow', tab: 'Cash Flow', title: 'Cash Flow Statement', report: 'cash_flow' },
  ];
  for (const { type, tab, title, report } of statements) {
    await test.step(title, async () => {
      const answer = await callTool('get_financial_statement', { statement_type: type });
      const lines: ToolLine[] = answer.lines;
      expect((await callTool('generate_report', { type: report })).lines).toEqual(lines);

      await page.getByRole('tab', { name: tab, exact: true }).click();
      const region = page.getByRole('region', { name: title, exact: true });
      await expect(region.locator('[data-testid^="line-"]').first()).toBeVisible();
      const shown = (await pageLines(region)).map((l) => ({ key: l.key, amounts: amountsIn(l.text) }));
      expect(shown).toEqual(lines.map((l) => ({ key: l.key, amounts: [usd(l.amount)] })));

      const file = await savedFile(page, async () => {
        await region.getByRole('button', { name: 'Export' }).click();
        await page.getByRole('menuitem', { name: /CSV/ }).click();
      });
      expect(csvRows(file).slice(3)).toEqual(lines.map((l) => [l.account_code ?? '', l.name, cents(l.amount)]));
    });
  }

  await test.step('Expense health', async () => {
    const { lines }: { lines: ToolLine[] } = await callTool('get_financial_statement', { statement_type: 'income_statement' });
    const amount = (key: string) => lines.find((l) => l.key === key)!.amount;
    const health = await callTool('get_expense_health', { period: 'custom' });
    expect([health.revenue, health.metrics.food_cost.amount, health.metrics.labor_cost.amount, health.metrics.prime_cost.amount])
      .toEqual([amount('net_sales'), amount('total_cogs'), amount('total_labor'), amount('prime_cost')]);
  });

  await test.step('Trial Balance', async () => {
    const answer = await callTool('get_financial_statement', { statement_type: 'trial_balance' });
    const accounts: TrialAccount[] = answer.accounts;
    expect(answer.in_balance).toBe(true);
    await page.getByRole('tab', { name: 'Trial Balance' }).click();
    const region = page.getByRole('region', { name: 'Trial Balance', exact: true });
    await expect(region.getByTestId('line-total')).toBeVisible();
    expect((await pageLines(region)).map((l) => amountsIn(l.text))).toEqual([
      ...accounts.map((a) => [usd(a.debit || a.credit)]), [usd(answer.total_debits), usd(answer.total_credits)],
    ]);
    const file = await savedFile(page, async () => {
      await region.getByRole('button', { name: 'Export' }).click();
      await page.getByRole('menuitem', { name: /CSV/ }).click();
    });
    expect(csvRows(file).slice(3)).toEqual([
      ...accounts.map((a) => [a.account_code ?? '', a.account_name, cents(a.debit), cents(a.credit)]),
      ['', 'Total', cents(answer.total_debits), cents(answer.total_credits)],
    ]);
  });

  await test.step('The ledger export of an account with more than 1,000 lines', async () => {
    const income: ToolLine[] = (await callTool('get_financial_statement', { statement_type: 'income_statement' })).lines;
    const foodCost = income.find((l) => l.account_code === '5100')!;
    await page.getByRole('tab', { name: 'Income Statement', exact: true }).click();
    await page.getByRole('button', { name: /^5100 Food Cost/ }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByText(`Lines 1 to 50 of ${COST_ENTRIES * LINES_PER_ENTRY}`)).toBeVisible();
    const rows = csvRows(await savedFile(page, () => sheet.getByRole('button', { name: 'Export CSV' }).click())).slice(1);
    expect(rows).toHaveLength(COST_ENTRIES * LINES_PER_ENTRY);
    const sum = rows.reduce((total, r) => total + Math.round(Number(r[6]) * 100) - Math.round(Number(r[7]) * 100), 0);
    expect(cents(sum / 100)).toBe(cents(foodCost.amount));
    expect(rows.at(-1)![8]).toBe(cents(foodCost.amount));
    await page.keyboard.press('Escape');
  });

  await test.step('Income statement by brand', async () => {
    const answer = await callTool('get_financial_statement', { statement_type: 'income_statement', by_brand: true });
    const lines: BrandLine[] = answer.lines;
    await page.getByRole('tab', { name: 'By Brand' }).click();
    const table = page.getByRole('region', { name: 'Income statement by column' });
    await expect(table).toBeVisible();
    const columns = (await table.locator('thead tr').first().locator('th').allTextContents()).slice(1);
    expect(columns).toEqual(expect.arrayContaining(['Test Grill', 'Test Pizza']));

    // Match an account by its code. The totals have the same order in both.
    const rows = (await table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => ({
      head: tr.querySelector('th')?.textContent ?? '',
      cells: [...tr.querySelectorAll('td')].map((td) => td.textContent ?? ''),
    })))).filter((r) => r.cells.length === columns.length);
    expect(rows.map((r) => r.cells)).toEqual(lines.map((l) => columns.map((c) => accounting(l.amounts[c] ?? 0))));
    rows.forEach((r, i) => { if (lines[i].account_code) expect(r.head).toBe(`${lines[i].account_code}${lines[i].line}`); });

    const file = await savedFile(page, () => page.getByRole('button', { name: 'Export to Excel' }).click());
    const book = XLSX.read(file);
    const sheet = XLSX.utils.sheet_to_json<(string | number)[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' });
    const heading = sheet.findIndex((r) => r[0] === 'Code');
    expect(sheet[heading].slice(2)).toEqual(columns);
    const amounts = sheet.slice(heading + 1).filter((r) => typeof r[2] === 'number').slice(0, lines.length);
    expect(amounts.map((r) => r.slice(2).map((n) => accounting(Number(n))))).toEqual(rows.map((r) => r.cells));

    // The brands and the statement of the restaurant have the same total.
    const whole: ToolLine[] = (await callTool('get_financial_statement', { statement_type: 'income_statement' })).lines;
    const totalColumn = columns.at(-1)!;
    expect(lines.map((l) => usd(l.amounts[totalColumn]))).toEqual(whole.map((l) => usd(l.amount)));
  });
});
