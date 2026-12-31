/**
 * The brand of the ledger lines, for the connector (Claude and ChatGPT).
 * SQL makes every amount: this file only gives the rows a shape.
 */

interface RpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

interface SegmentStatementRow {
  line_order: number;
  section: string;
  line_type: 'account' | 'total' | 'share';
  line_key: string;
  account_code: string | null;
  account_name: string | null;
  column_type: 'segment' | 'shared' | 'total';
  segment_name: string;
  amount: number | string;
}

interface TransactionSegmentRow {
  transaction_id: string;
  account_name: string;
  segment_name: string | null;
  amount: number | string;
}

interface StatementLine {
  section: string;
  line: string;
  account_code: string | null;
  is_total: boolean;
  amounts: Record<string, number>;
}

export interface SegmentIncomeStatement {
  statement_type: string;
  period: { start_date: string; end_date: string };
  lines: StatementLine[];
  share_of_net_sales: Record<string, Record<string, number>>;
  months_not_divided: string[];
  note: string;
}

export interface TransactionBrand {
  category: string;
  brand: string;
  amount: number;
}

async function callRpc<T>(supabase: RpcClient, name: string, args: Record<string, unknown>): Promise<T[]> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(`${name} failed: ${error.message}`);
  return (data ?? []) as T[];
}

export async function buildSegmentIncomeStatement(
  supabase: RpcClient, restaurantId: string, startDate: string, endDate: string,
): Promise<SegmentIncomeStatement> {
  const rows = await callRpc<SegmentStatementRow>(supabase, 'get_income_statement_by_segment_json', {
    p_restaurant_id: restaurantId, p_start: startDate, p_end: endDate,
  });

  const lines = new Map<string, StatementLine>();
  const shares: Record<string, Record<string, number>> = {};
  const notDivided: string[] = [];
  for (const row of rows) {
    const amount = Number(row.amount);
    if (row.line_type === 'share') {
      const month = row.line_key.replace('share:', '');
      if (row.column_type === 'shared' && amount === 1) notDivided.push(month);
      if (row.column_type === 'segment' || (row.column_type === 'shared' && amount > 0)) {
        shares[month] = { ...shares[month], [row.segment_name]: amount };
      }
      continue;
    }
    const key = `${row.line_order}|${row.line_type}|${row.line_key}`;
    const line = lines.get(key) ?? {
      section: row.section, line: row.account_name ?? row.line_key, account_code: row.account_code,
      is_total: row.line_type === 'total', amounts: {},
    };
    line.amounts[row.segment_name] = amount;
    lines.set(key, line);
  }

  return {
    statement_type: 'Income Statement by brand',
    period: { start_date: startDate, end_date: endDate },
    lines: [...lines.values()],
    share_of_net_sales: shares,
    months_not_divided: notDivided,
    note: 'The amounts come from the ledger. Shared amounts are divided by the share of each brand in the net sales of the month. '
      + 'In the months of months_not_divided, net sales are not positive, so the amounts stay in Shared.',
  };
}

/** get_financial_statement with by_brand: true. */
export async function runSegmentIncomeStatementTool(
  supabase: RpcClient, restaurantId: string, args: { start_date: string; end_date: string },
) {
  return {
    ok: true as const,
    data: await buildSegmentIncomeStatement(supabase, restaurantId, args.start_date, args.end_date),
    evidence: [{ table: 'journal_entry_lines', summary: `Income statement by brand ${args.start_date} to ${args.end_date}` }],
  };
}

/** Add the brand of each P&L category to bank transactions. An empty list means that nothing is posted. */
export async function addTransactionSegments<T extends { id: string }>(
  supabase: RpcClient, restaurantId: string, transactions: T[],
): Promise<(T & { brands: TransactionBrand[] })[]> {
  if (transactions.length === 0) return [];
  const rows = await callRpc<TransactionSegmentRow>(supabase, 'get_transaction_segments', {
    p_restaurant_id: restaurantId, p_transaction_ids: transactions.map((transaction) => transaction.id),
  });
  const brands = new Map<string, TransactionBrand[]>();
  for (const row of rows) {
    const list = brands.get(row.transaction_id) ?? [];
    list.push({ category: row.account_name, brand: row.segment_name ?? 'Shared', amount: Number(row.amount) });
    brands.set(row.transaction_id, list);
  }
  return transactions.map((transaction) => ({ ...transaction, brands: brands.get(transaction.id) ?? [] }));
}
