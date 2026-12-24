import path from 'node:path';

/** The report can hold real data, so it must not be in the repository. */
export function resolveReportPath(out: string, repoRoot: string, cwd: string): string {
  const target = path.resolve(cwd, out);
  const relative = path.relative(repoRoot, target);
  if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    throw new Error(`Write the report outside the repository, not to ${target}.`);
  }
  return target;
}

/** The command reads only a database on this machine. */
export function assertLocalDatabase(url: string): void {
  const { hostname, search } = new URL(url);
  // A parameter such as "host" or "service" replaces the host of the URL in psql.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname) || search !== '') {
    throw new Error('Use a database on this machine. The command does not read a remote database.');
  }
}

/** PGHOSTADDR and PGSERVICE replace the host of the URL, so psql gets no PG setting but the password. */
export function localPsqlEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => !name.startsWith('PG') || name === 'PGPASSWORD');
  return { ...Object.fromEntries(kept), PGOPTIONS: '-c default_transaction_read_only=on' };
}

/**
 * One JSON document with the form of MeasureInput. It does not read fields that
 * a person changes with the approval (payee, supplier, notes): they would tell
 * the answer of the hidden month.
 */
export const EXPORT_SQL = `
BEGIN READ ONLY;
WITH line AS (
  SELECT bt AS txn, bt.id, bank_txn_entry_day(bt.transaction_date, r.timezone) AS day,
         -- A rule posted the line and no person approved it, so it has no approved answer.
         CASE WHEN EXISTS (SELECT 1 FROM bank_transaction_proposals p
                           WHERE p.transaction_id = bt.id AND p.status = 'posted' AND p.decided_by IS NULL) THEN NULL
              WHEN bt.is_transfer THEN 'transfer'
              WHEN bt.is_split THEN (
                SELECT 'split:' || string_agg(DISTINCT s.category_id::text, '+' ORDER BY s.category_id::text)
                FROM bank_transaction_splits s WHERE s.transaction_id = bt.id)
              WHEN bt.is_categorized AND coa.account_name NOT IN ('Uncategorized Expense', 'Uncategorized Income')
                THEN 'account:' || bt.category_id END AS treatment,
         cb.institution_name || COALESCE(' ' || cb.account_mask, '') AS bank_name
  FROM bank_transactions bt
  JOIN restaurants r ON r.id = bt.restaurant_id
  JOIN connected_banks cb ON cb.id = bt.connected_bank_id
  LEFT JOIN chart_of_accounts coa ON coa.id = bt.category_id
  WHERE bt.restaurant_id = :'restaurant' AND bt.excluded_reason IS NULL AND bt.amount <> 0
)
SELECT jsonb_build_object(
  'closedMonths', (
    SELECT COALESCE(jsonb_agg(DISTINCT to_char(m, 'YYYY-MM')), '[]')
    FROM fiscal_periods p, generate_series(date_trunc('month', p.period_start), p.period_end, interval '1 month') m
    WHERE p.restaurant_id = :'restaurant' AND p.is_closed
      AND p.period_start <= m::date AND p.period_end >= (m + interval '1 month - 1 day')::date),
  'accounts', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', a.id, 'code', a.account_code, 'name', a.account_name, 'type', a.account_type, 'description', a.description,
      'needsPerson', ledger_account_needs_person(a.id),
      'isBank', EXISTS (SELECT 1 FROM connected_banks cb WHERE cb.ledger_account_id = a.id))), '[]')
    FROM chart_of_accounts a WHERE a.restaurant_id = :'restaurant'),
  'lines', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', l.id, 'date', l.day, 'amount', (l.txn).amount, 'description', (l.txn).description,
      'merchantName', (l.txn).merchant_name, 'bankId', (l.txn).connected_bank_id, 'bankName', l.bank_name,
      'brand', NULL, 'transfers', '[]'::jsonb, 'openItems', '[]'::jsonb, 'approvedTreatment', l.treatment,
      'rule', (
        SELECT jsonb_build_object('id', m.rule_id, 'name', m.rule_name, 'accountId', m.category_id, 'splitLines', NULL,
                                  'changedAt', greatest(cr.created_at, cr.updated_at)::date)
        FROM find_matching_rules_for_bank_transaction(:'restaurant',
          bank_txn_rule_input(l.txn) - 'supplier_id') m
        JOIN categorization_rules cr ON cr.id = m.rule_id WHERE NOT m.is_split_rule))), '[]')
    FROM line l));
ROLLBACK;
`;
