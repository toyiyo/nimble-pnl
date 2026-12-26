-- 1. Health insurance is an employee benefit: it goes in labor.
-- 2. A total opens the lines of its accounts: get_general_ledger takes a list.
--    get_financial_statements returns the cash accounts and the income accounts.

CREATE OR REPLACE FUNCTION public.suggest_report_section(p_type text, p_subtype text, p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT CASE
    WHEN p_type IN ('revenue', 'expense') AND p_name ~* '\minterest\M' THEN 'other'
    WHEN p_type = 'expense' AND p_name ~* 'non-operating|extraordinary|income tax' THEN 'other'
    WHEN p_type = 'expense' AND p_subtype = 'insurance' AND p_name ~* '\m(health|medical|dental)\M' THEN 'labor'
    WHEN p_type = 'expense' AND p_name ~* 'royalt|amortization'
      AND COALESCE(p_subtype, '') NOT IN ('labor', 'payroll', 'rent', 'insurance', 'depreciation') THEN 'non_controllable'
  END;
$$;

-- One time. An account that has a section keeps it.
UPDATE public.chart_of_accounts SET report_section = 'labor'
WHERE report_section IS NULL AND account_type = 'expense' AND account_subtype = 'insurance'
  AND suggest_report_section(account_type::text, account_subtype::text, account_name) = 'labor';

-- A new argument makes a new function. Delete the old one, so that a call with
-- six arguments is not ambiguous.
DROP FUNCTION public.get_general_ledger(uuid, date, date, uuid, int, int);
CREATE FUNCTION public.get_general_ledger(
  p_restaurant_id uuid, p_start date, p_end date,
  p_account_id uuid DEFAULT NULL, p_limit int DEFAULT 500, p_offset int DEFAULT 0,
  p_account_ids uuid[] DEFAULT NULL)
RETURNS TABLE (account_id uuid, account_code text, account_name text,
               journal_entry_id uuid, line_id uuid, entry_number text,
               entry_date date, description text, reference_type text,
               reference_id uuid, debit numeric, credit numeric,
               running_balance numeric, segment_id uuid, entry_source text,
               entry_kind text, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  RETURN QUERY
  WITH opening AS (
    SELECT l.account_id AS id, sum(l.debit_amount - l.credit_amount) AS net_debit
    FROM journal_entries e
    JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    JOIN chart_of_accounts c ON c.id = l.account_id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date < p_start
      AND (p_account_id IS NULL OR l.account_id = p_account_id)
      AND (p_account_ids IS NULL OR l.account_id = ANY (p_account_ids))
      AND c.account_type IN ('asset', 'liability', 'equity')
    GROUP BY l.account_id
  )
  SELECT c.id, c.account_code, c.account_name, e.id, l.id, e.entry_number, e.entry_date,
         COALESCE(NULLIF(l.description, ''), e.description), e.reference_type, e.reference_id,
         l.debit_amount, l.credit_amount,
         CASE WHEN c.account_type = 'asset' THEN 1
              WHEN c.account_type IN ('liability', 'equity') THEN -1
              WHEN ledger_income_section(c.account_type::text, c.account_subtype::text, c.report_section) = 'sales' THEN -1
              ELSE 1 END
           * (COALESCE(o.net_debit, 0) + sum(l.debit_amount - l.credit_amount) OVER (
               PARTITION BY c.id ORDER BY e.entry_date, e.created_at, e.id, l.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)),
         l.segment_id, e.entry_source, e.entry_kind, count(*) OVER ()
  FROM journal_entries e
  JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  JOIN chart_of_accounts c ON c.id = l.account_id AND c.restaurant_id = p_restaurant_id
  LEFT JOIN opening o ON o.id = c.id
  WHERE e.restaurant_id = p_restaurant_id AND e.entry_date BETWEEN p_start AND p_end
    AND (p_account_id IS NULL OR l.account_id = p_account_id)
      AND (p_account_ids IS NULL OR l.account_id = ANY (p_account_ids))
  ORDER BY c.account_code, e.entry_date, e.created_at, e.id, l.id
  LIMIT p_limit  -- NULL reads all lines
  OFFSET p_offset;
END $$;
REVOKE ALL ON FUNCTION public.get_general_ledger(uuid, date, date, uuid, int, int, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_general_ledger(uuid, date, date, uuid, int, int, uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_financial_statements(p_restaurant_id uuid, p_start date, p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_income  jsonb;
  v_sheet   jsonb;
  v_cash    jsonb;
  v_trial   jsonb;
  v_debit   numeric;
  v_credit  numeric;
  v_notice  jsonb;
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  SELECT jsonb_agg(to_jsonb(r) ORDER BY r.line_order) INTO v_income
    FROM get_income_statement(p_restaurant_id, p_start, p_end) r;
  SELECT jsonb_agg(to_jsonb(r) ORDER BY r.line_order) INTO v_sheet
    FROM get_balance_sheet(p_restaurant_id, p_end) r;
  SELECT jsonb_agg(to_jsonb(r) ORDER BY r.line_order) INTO v_cash
    FROM get_cash_flow_statement(p_restaurant_id, p_start, p_end) r;
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.account_code), '[]'),
         COALESCE(sum(r.debit_balance), 0), COALESCE(sum(r.credit_balance), 0)
    INTO v_trial, v_debit, v_credit
    FROM get_trial_balance(p_restaurant_id, p_end) r;
  SELECT to_jsonb(u) INTO v_notice FROM get_uncategorized_bank_summary(p_restaurant_id, p_start, p_end) u;

  RETURN jsonb_build_object(
    'start_date', p_start, 'end_date', p_end,
    'fiscal_year_start', ledger_fiscal_year_start(p_restaurant_id, p_end),
    'account_ids', jsonb_build_object(
      'cash', (SELECT COALESCE(jsonb_agg(c), '[]') FROM ledger_cash_accounts(p_restaurant_id) c),
      'income', (SELECT COALESCE(jsonb_agg(c.account_id), '[]') FROM get_income_statement_accounts(p_restaurant_id) c)),
    'income_statement', v_income, 'balance_sheet', v_sheet, 'cash_flow', v_cash,
    'trial_balance', jsonb_build_object('accounts', v_trial, 'total_debit', v_debit, 'total_credit', v_credit),
    'uncategorized', v_notice,
    'checks', (
      SELECT jsonb_build_object(
        'balance_sheet_difference',
          sum((l->>'amount')::numeric) FILTER (WHERE l->>'line_key' = 'total_assets')
          - sum((l->>'amount')::numeric) FILTER (WHERE l->>'line_key' = 'total_liabilities_and_equity'),
        'trial_balance_difference', v_debit - v_credit,
        'cash_difference',
          sum((l->>'amount')::numeric) FILTER (WHERE l->>'line_key' = 'closing_cash')
          - sum((l->>'amount')::numeric) FILTER (WHERE l->>'line_key' IN ('opening_cash', 'net_change')))
      FROM jsonb_array_elements(v_sheet || v_cash) l));
END $$;
