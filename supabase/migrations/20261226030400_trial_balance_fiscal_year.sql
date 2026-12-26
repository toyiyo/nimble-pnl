-- The ledger has no closing entries. The trial balance starts each sales and
-- cost account at the first day of the fiscal year. One computed line holds the
-- earlier years. It equals retained_earnings_prior of get_balance_sheet.
CREATE OR REPLACE FUNCTION public.get_trial_balance(p_restaurant_id uuid, p_as_of date)
RETURNS TABLE (account_id uuid, account_code text, account_name text,
               account_type text, account_subtype text, is_active boolean,
               debit_balance numeric, credit_balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_year_start date;
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_as_of, p_as_of);
  v_year_start := ledger_fiscal_year_start(p_restaurant_id, p_as_of);
  RETURN QUERY
  WITH mv AS (
    SELECT l.account_id AS id, sum(l.debit_amount - l.credit_amount) AS all_debit,
           COALESCE(sum(l.debit_amount - l.credit_amount) FILTER (WHERE e.entry_date < v_year_start), 0) AS prior_debit
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date <= p_as_of
    GROUP BY l.account_id
  ), acc AS (
    SELECT c.*, c.account_type IN ('revenue', 'cogs', 'expense') AS is_income, mv.all_debit, mv.prior_debit
    FROM mv JOIN chart_of_accounts c ON c.id = mv.id AND c.restaurant_id = p_restaurant_id
  ), out_rows AS (
    SELECT a.id, a.account_code AS code, a.account_name AS name, a.account_type::text AS typ,
           a.account_subtype::text AS sub, a.is_active AS active,
           a.all_debit - CASE WHEN a.is_income THEN a.prior_debit ELSE 0 END AS net_debit
    FROM acc a
    UNION ALL
    SELECT NULL, NULL, 'Retained earnings from earlier years', 'equity', NULL, NULL, sum(a.prior_debit)
    FROM acc a WHERE a.is_income
  )
  SELECT o.id, o.code, o.name, o.typ, o.sub, o.active, greatest(o.net_debit, 0), greatest(-o.net_debit, 0)
  FROM out_rows o
  WHERE o.net_debit <> 0
  ORDER BY o.code NULLS LAST;
END $$;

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
