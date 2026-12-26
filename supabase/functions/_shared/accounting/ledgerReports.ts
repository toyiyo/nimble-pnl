// The one reader of the ledger reports. The Financial Statements page, its
// exports and the connector all use this file, so they show the same numbers.
// SQL: supabase/migrations/20261226030000_ledger_reports.sql
// Do not add up lines here. Each total is a line that SQL returns.

export type StatementType = 'income_statement' | 'balance_sheet' | 'cash_flow';

export interface StatementLine {
  line_order: number;
  section: string;
  line_type: string;
  /** The key of a total, or the account id of an account line. */
  line_key: string;
  account_id: string | null;
  account_code: string | null;
  account_name: string;
  is_active: boolean | null;
  amount: number;
}

export interface TrialBalanceAccount {
  /** NULL for the computed line of the earlier years. */
  account_id: string | null;
  account_code: string | null;
  account_name: string;
  account_type: string;
  account_subtype: string | null;
  is_active: boolean | null;
  debit_balance: number;
  credit_balance: number;
}

export interface FinancialStatements {
  start_date: string;
  end_date: string;
  /** Sales and cost accounts of the trial balance start on this day. */
  fiscal_year_start: string;
  /** The accounts behind the cash totals and the computed equity lines. */
  account_ids: { cash: string[]; income: string[] };
  income_statement: StatementLine[];
  balance_sheet: StatementLine[];
  cash_flow: StatementLine[];
  trial_balance: { accounts: TrialBalanceAccount[]; total_debit: number; total_credit: number };
  uncategorized: { txn_count: number; inflow: number; outflow: number; total_amount: number };
  /** Each difference is zero when each ledger entry balances. */
  checks: { balance_sheet_difference: number; trial_balance_difference: number; cash_difference: number };
}

export interface GeneralLedgerRow {
  account_id: string;
  account_code: string;
  account_name: string;
  journal_entry_id: string;
  line_id: string;
  entry_number: string;
  entry_date: string;
  description: string;
  reference_type: string | null;
  reference_id: string | null;
  debit: number;
  credit: number;
  running_balance: number;
  segment_id: string | null;
  entry_source: string;
  entry_kind: string;
  total_count: number;
}

export interface LedgerRpcClient {
  rpc: (fn: string, args: Record<string, unknown>) =>
    PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/** All statements from one snapshot of the ledger. Dates are restaurant days. */
export async function fetchFinancialStatements(
  client: LedgerRpcClient, restaurantId: string, start: string, end: string,
): Promise<FinancialStatements> {
  const { data, error } = await client.rpc('get_financial_statements', {
    p_restaurant_id: restaurantId, p_start: start, p_end: end,
  });
  if (error) throw new Error(`get_financial_statements failed: ${error.message}`);
  return data as FinancialStatements;
}

export interface GeneralLedgerQuery {
  restaurantId: string;
  start: string;
  end: string;
  accountId?: string | null;
  /** The accounts of a total. An empty list gives no lines. */
  accountIds?: string[];
}

/** PostgREST and get_general_ledger both stop at 1,000 rows. */
export const GENERAL_LEDGER_PAGE_SIZE = 1000;
const MAX_EXPORT_STARTS = 4;

export async function fetchGeneralLedgerPage(
  client: LedgerRpcClient, query: GeneralLedgerQuery, offset: number, limit: number,
): Promise<GeneralLedgerRow[]> {
  const { data, error } = await client.rpc('get_general_ledger', {
    p_restaurant_id: query.restaurantId, p_start: query.start, p_end: query.end,
    p_account_id: query.accountId ?? null, p_limit: limit, p_offset: offset,
    ...(query.accountIds && { p_account_ids: query.accountIds }),
  });
  if (error) throw new Error(`get_general_ledger failed: ${error.message}`);
  return (data ?? []) as GeneralLedgerRow[];
}

/**
 * All lines, page by page. The ledger only gets more rows. If total_count
 * changes, the rows moved between two pages, so the read starts again.
 * Model: ExportPage in specs/tla/ledger-reports/LedgerReports.tla.
 */
export async function fetchGeneralLedger(client: LedgerRpcClient, query: GeneralLedgerQuery): Promise<GeneralLedgerRow[]> {
  for (let start = 0; start < MAX_EXPORT_STARTS; start++) {
    const rows: GeneralLedgerRow[] = [];
    let total: number | null = null;
    for (;;) {
      const page = await fetchGeneralLedgerPage(client, query, rows.length, GENERAL_LEDGER_PAGE_SIZE);
      if (page.length === 0) {
        if (total === null || rows.length === total) return rows;
        break;
      }
      if (total !== null && page[0].total_count !== total) break;
      total = page[0].total_count;
      rows.push(...page);
      if (rows.length === total) return rows;
    }
  }
  throw new Error('The ledger changed during the export. Try again.');
}

// ---------------------------------------------------------------------------
// Connector answers
// ---------------------------------------------------------------------------

const TITLES: Record<StatementType | 'trial_balance', string> = {
  income_statement: 'Income Statement',
  balance_sheet: 'Balance Sheet',
  cash_flow: 'Cash Flow Statement',
  trial_balance: 'Trial Balance',
};

export const LEDGER_BASIS = {
  source: 'The general ledger (journal entries), by the restaurant local date',
  closest_ui_view: 'Financial Statements',
  notes:
    'These figures equal the Financial Statements page. They do not include uncategorized bank transactions: ' +
    'see uncategorized. Register sales, inventory usage and time punch labor are estimates, and other tools show them. ' +
    'In interest and other items, a negative amount is income.',
};

/** The amount of a line that SQL always returns. A missing line is an error, not a zero. */
export function lineAmount(lines: StatementLine[], key: string): number {
  const line = lines.find((l) => l.line_key === key);
  if (!line) throw new Error(`The statement has no line ${key}`);
  return Number(line.amount);
}

const percentOf = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

const toolLines = (lines: StatementLine[]) => lines.map((l) => ({
  key: l.line_key,
  section: l.section,
  type: l.line_type,
  account_code: l.account_code,
  name: l.account_name,
  is_active: l.is_active,
  amount: Number(l.amount),
}));

const evidence = (summary: string) => [{ table: 'journal_entry_lines', summary }];

export async function runFinancialStatementTool(
  client: LedgerRpcClient, restaurantId: string,
  args: { statement_type: string; start_date: string; end_date: string },
): Promise<{ ok: true; data: Record<string, unknown>; evidence: { table: string; summary: string }[] }> {
  const { statement_type: type, start_date, end_date } = args;
  if (!Object.keys(TITLES).includes(type)) throw new Error(`Unknown statement type: ${type}`);
  const title = TITLES[type as keyof typeof TITLES];
  const statements = await fetchFinancialStatements(client, restaurantId, start_date, end_date);
  const period = { start_date, end_date };
  const common = { statement_type: title, basis: LEDGER_BASIS, uncategorized: statements.uncategorized };

  if (type === 'trial_balance') {
    const { accounts, total_debit, total_credit } = statements.trial_balance;
    return {
      ok: true,
      data: {
        ...common,
        as_of_date: end_date,
        accounts: accounts.map((a) => ({
          account_id: a.account_id, account_code: a.account_code, account_name: a.account_name, account_type: a.account_type,
          is_active: a.is_active, debit: Number(a.debit_balance), credit: Number(a.credit_balance),
        })),
        total_debits: total_debit,
        total_credits: total_credit,
        difference: statements.checks.trial_balance_difference,
        in_balance: Number(statements.checks.trial_balance_difference) === 0,
      },
      evidence: evidence(`Trial balance as of ${end_date}`),
    };
  }

  if (type === 'balance_sheet') {
    const lines = statements.balance_sheet;
    return {
      ok: true,
      data: {
        ...common,
        as_of_date: end_date,
        total_assets: lineAmount(lines, 'total_assets'),
        total_liabilities: lineAmount(lines, 'total_liabilities'),
        retained_earnings_prior: lineAmount(lines, 'retained_earnings_prior'),
        current_year_net_income: lineAmount(lines, 'current_year_net_income'),
        total_equity: lineAmount(lines, 'total_equity'),
        total_liabilities_and_equity: lineAmount(lines, 'total_liabilities_and_equity'),
        difference: statements.checks.balance_sheet_difference,
        lines: toolLines(lines),
      },
      evidence: evidence(`Balance sheet as of ${end_date}`),
    };
  }

  if (type === 'cash_flow') {
    const lines = statements.cash_flow;
    return {
      ok: true,
      data: {
        ...common,
        period,
        net_operating: lineAmount(lines, 'net_operating'),
        net_investing: lineAmount(lines, 'net_investing'),
        net_financing: lineAmount(lines, 'net_financing'),
        net_change_in_cash: lineAmount(lines, 'net_change'),
        opening_cash: lineAmount(lines, 'opening_cash'),
        closing_cash: lineAmount(lines, 'closing_cash'),
        difference: statements.checks.cash_difference,
        lines: toolLines(lines),
      },
      evidence: evidence(`Cash flow from ${start_date} to ${end_date}`),
    };
  }

  const lines = statements.income_statement;
  const revenue = lineAmount(lines, 'net_sales');
  const grossProfit = lineAmount(lines, 'gross_profit');
  const netIncome = lineAmount(lines, 'net_income');
  return {
    ok: true,
    data: {
      ...common,
      period,
      revenue,
      cost_of_goods_sold: lineAmount(lines, 'total_cogs'),
      gross_profit: grossProfit,
      gross_margin: percentOf(grossProfit, revenue),
      labor: lineAmount(lines, 'total_labor'),
      prime_cost: lineAmount(lines, 'prime_cost'),
      controllable_costs: lineAmount(lines, 'total_controllable'),
      non_controllable_costs: lineAmount(lines, 'total_non_controllable'),
      operating_income: lineAmount(lines, 'operating_income'),
      interest_and_other: lineAmount(lines, 'total_other'),
      net_income: netIncome,
      net_margin: percentOf(netIncome, revenue),
      lines: toolLines(lines),
    },
    evidence: evidence(`Income statement from ${start_date} to ${end_date}`),
  };
}

/** generate_report monthly_pnl: the income statement with the names of that report. */
export async function monthlyPnlReport(client: LedgerRpcClient, restaurantId: string, start_date: string, end_date: string) {
  const { data } = await runFinancialStatementTool(client, restaurantId, { statement_type: 'income_statement', start_date, end_date });
  const { statement_type: _title, cost_of_goods_sold: cogs, net_income: net_profit, ...rest } = data;
  return { ...rest, cogs, net_profit };
}
