import type { FinancialStatements, StatementLine } from '../../supabase/functions/_shared/accounting/ledgerReports';

// Invented data. Each amount is different, so a wrong line fails a test.
type Row = [section: string, key: string, name: string, amount: number, code?: string, active?: boolean];
const lines = (rows: Row[], accountKeys: string[] = []): StatementLine[] =>
  rows.map(([section, key, name, amount, code, active], i) => ({
    line_order: i + 1, section, line_type: code || accountKeys.includes(key) ? 'account' : 'total', line_key: key,
    account_id: code ? key : null, account_code: code ?? null, account_name: name, is_active: code ? active ?? true : null, amount,
  }));

export const statements: FinancialStatements = {
  start_date: '2026-03-01',
  end_date: '2026-03-31',
  fiscal_year_start: '2026-01-01',
  account_ids: { cash: ['id-1000'], income: ['id-4000', 'id-9000', 'id-old'] },
  income_statement: lines([
    ['sales', 'id-4000', 'Food Sales', 1000, '4000'],
    ['sales', 'id-4100', 'Discounts Given', -10, '4100'],
    ['sales', 'net_sales', 'Net sales', 990],
    ['cogs', 'id-5000', 'Food Cost', 301, '5000'],
    ['cogs', 'total_cogs', 'Total cost of goods sold', 302],
    ['cogs', 'gross_profit', 'Gross profit', 688],
    ['labor', 'id-6000', 'Wages', 401, '6000'],
    ['labor', 'total_labor', 'Total labor', 402],
    ['labor', 'prime_cost', 'Prime cost', 704],
    ['controllable', 'id-6010', 'Supplies', 51, '6010', false],
    ['controllable', 'total_controllable', 'Total costs you control', 52],
    ['non_controllable', 'id-6020', 'Rent', 201, '6020'],
    ['non_controllable', 'total_non_controllable', 'Total costs you do not control', 295],
    ['non_controllable', 'operating_income', 'Operating income', -61],
    ['other', 'id-9000', 'Interest Expense', 21, '9000'],
    ['other', 'total_other', 'Total interest and other items', 14],
    ['other', 'net_income', 'Net income', -75],
  ]),
  balance_sheet: lines([
    ['assets', 'id-1000', 'Cash', 5015, '1000'],
    ['assets', 'id-1510', 'Accumulated Depreciation', -40, '1510'],
    ['assets', 'total_assets', 'Total assets', 5575],
    ['liabilities', 'id-2500', 'Test Loan', 900, '2500'],
    ['liabilities', 'total_liabilities', 'Total liabilities', 1200],
    ['equity', 'id-3003', 'Owner Draws', -150, '3003'],
    ['equity', 'retained_earnings_prior', 'Retained earnings from earlier years', -400],
    ['equity', 'current_year_net_income', 'Net income this year', -76],
    ['equity', 'total_equity', 'Total equity', 4375],
    ['equity', 'total_liabilities_and_equity', 'Total liabilities and equity', 5575.5],
  ], ['retained_earnings_prior', 'current_year_net_income']),
  cash_flow: lines([
    ['operating', 'id-4000', 'Food Sales', 999, '4000'],
    ['operating', 'net_operating', 'Net cash from operating activities', 265],
    ['investing', 'id-1500', 'Equipment', -601, '1500'],
    ['investing', 'net_investing', 'Net cash from investing activities', -600],
    ['financing', 'id-2500', 'Test Loan', 901, '2500'],
    ['financing', 'net_financing', 'Net cash from financing activities', 750],
    ['cash', 'net_change', 'Net change in cash', 415],
    ['cash', 'opening_cash', 'Cash at the start', 4600],
    ['cash', 'closing_cash', 'Cash at the end', 5014],
  ]),
  trial_balance: {
    accounts: [
      { account_id: 'id-1000', account_code: '1000', account_name: 'Cash', account_type: 'asset', account_subtype: 'cash', is_active: true, debit_balance: 5013, credit_balance: 0 },
      { account_id: 'id-2500', account_code: '2500', account_name: 'Test Loan', account_type: 'liability', account_subtype: 'loan', is_active: true, debit_balance: 0, credit_balance: 902 },
      { account_id: 'id-6000', account_code: '6000', account_name: 'Wages', account_type: 'expense', account_subtype: 'labor', is_active: true, debit_balance: 403, credit_balance: 0 },
      { account_id: null, account_code: null, account_name: 'Retained earnings from earlier years', account_type: 'equity', account_subtype: null, is_active: null, debit_balance: 404, credit_balance: 0 },
    ],
    total_debit: 8001,
    total_credit: 8002,
  },
  uncategorized: { txn_count: 2, inflow: 200, outflow: 45, total_amount: 245 },
  checks: { balance_sheet_difference: 0, trial_balance_difference: 0, cash_difference: 0 },
};
