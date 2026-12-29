import { randomUUID } from 'node:crypto';

import { getServiceRoleClient } from './e2e-service-role';

// The books of a co-brand store with no brand setup: two registers, two bank accounts
// and a delivery partner that pays both brands under one name. All data is invented.

const NO_NAME = '{"guid":"00000000-0000-4000-8000-000000000001","entityType":"MenuGroup"}';

/** A day of the last month. New restaurants use Central time. */
function lastMonth() {
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit' })
    .format(new Date()).split('-').map(Number);
  const day = (d: number) => new Date(Date.UTC(year, month - 2, d)).toISOString().slice(0, 10);
  return { day, end: new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10) };
}

export async function seedCoBrandBooks(restaurantId: string) {
  const db = getServiceRoleClient();
  const { day, end } = lastMonth();
  const must = async <T>(request: PromiseLike<{ data: T; error: { message: string } | null }>) => {
    const { data, error } = await request;
    if (error) throw new Error(error.message);
    return data;
  };
  const accounts = [
    ['1000', 'Cash', 'asset', 'cash', 'debit'], ['1190', 'Test Undeposited', 'asset', 'cash', 'debit'],
    ['4000', 'Food Sales', 'revenue', 'food_sales', 'credit'], ['6020', 'Rent', 'expense', 'rent', 'debit'],
    ['6120', 'Franchise Royalties', 'expense', 'other_expenses', 'debit'],
  ].map(([account_code, account_name, account_type, account_subtype, normal_balance]) => ({
    restaurant_id: restaurantId, account_code, account_name, account_type, account_subtype, normal_balance,
  }));
  const saved = await must(db.from('chart_of_accounts')
    .upsert(accounts as never, { onConflict: 'restaurant_id,account_code' }).select('id, account_code'));
  const account = (code: string) => saved!.find((row) => row.account_code === code)!.id;

  // The register sales
  await must(db.from('ledger_account_roles').upsert([
    { restaurant_id: restaurantId, role: 'sales', qualifier: '', account_id: account('4000') },
    { restaurant_id: restaurantId, role: 'cash_receivable', qualifier: '', account_id: account('1190') },
  ], { onConflict: 'restaurant_id,role,qualifier' }).select('role'));
  await must(db.from('pos_tender_kinds').insert(['toast', 'square'].map((pos_source) => ({ restaurant_id: restaurantId, pos_source, tender_name: '', kind: 'cash' }))).select('pos_source'));
  const sale = (pos_system: string, item_name: string, pos_category: string, total_price: number, d: number) => ({
    restaurant_id: restaurantId, pos_system, external_order_id: randomUUID(), external_item_id: randomUUID(), item_name, pos_category,
    quantity: 1, unit_price: total_price, total_price, sale_date: day(d), item_type: 'sale',
  });
  await must(db.from('unified_sales').insert([
    sale('toast', 'Ramen', NO_NAME, 300.1, 4), sale('toast', 'Gyoza', NO_NAME, 99.9, 5), sale('toast', 'Pretzel Bites', 'Snacks', 50, 5),
    sale('square', 'Soft Pretzel', 'Bakery', 200.05, 4),
  ]).select('id'));
  await must(db.rpc('save_sales_posting_settings', { p_restaurant_id: restaurantId, p_start_date: day(1), p_difference_limit: 0 }));
  await must(db.from('sales_posting_settings').update({ sources: { toast: true, square: true } }).eq('restaurant_id', restaurantId).select('restaurant_id'));
  const days = await must(db.rpc('post_pos_sales_days', { p_restaurant_id: restaurantId, p_start: day(1), p_end: end }));
  if (days!.length !== 3 || days!.some((row) => row.status !== 'posted')) throw new Error(`The days did not post: ${JSON.stringify(days)}`);

  // The bank lines
  const banks = await must(db.from('connected_banks').insert(['0001', '0002'].map((account_mask) => ({
    restaurant_id: restaurantId, stripe_financial_account_id: `test-bank-${randomUUID()}`, institution_name: 'Invented Bank', account_mask,
  }))).select('id, account_mask'));
  const bank = (mask: string) => banks!.find((row) => row.account_mask === mask)!.id;
  const lines: [mask: string, description: string, amount: number, code: string][] = [
    ['0001', 'MEAL COURIER PAYOUT', 80.4, '4000'], ['0002', 'MEAL COURIER PAYOUT', 40.3, '4000'],
    ['0001', 'INVENTED LANDLORD', -100.01, '6020'], ['0001', 'PRETZEL EXAMPLE ROYALTY', -12.34, '6120'],
  ];
  for (const [mask, description, amount, code] of lines) {
    const [line] = (await must(db.from('bank_transactions').insert({
      restaurant_id: restaurantId, connected_bank_id: bank(mask), stripe_transaction_id: `test-txn-${randomUUID()}`,
      transaction_date: `${day(9)}T18:00:00Z`, description, amount, category_id: account(code), is_categorized: true, status: 'posted',
    }).select('id')))!;
    const [debit, credit] = amount > 0 ? ['1000', code] : [code, '1000'];
    await must(db.rpc('post_journal_entry', {
      p_restaurant_id: restaurantId, p_entry_date: day(9), p_description: description, p_reference_type: 'bank_transaction', p_reference_id: line.id,
      p_lines: [{ account_id: account(debit), debit: Math.abs(amount) }, { account_id: account(credit), credit: Math.abs(amount) }],
    }));
  }
}
