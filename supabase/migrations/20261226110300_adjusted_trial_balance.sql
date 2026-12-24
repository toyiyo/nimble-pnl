-- The trial balance with the adjusting entries in their own columns, and the
-- balances for each tax line. Design: docs/accounting/packages/11-tax-package.md.

-- After = the balance at p_end from get_trial_balance. The ledger has no closing
-- entries, so for an income account that balance has all earlier years. Here an
-- income account has only the period: the balance at p_end less the balance on
-- the day before p_start. One line, 'prior_income', has the difference.
-- Adjustments = the entries of the kind 'adjusting' in the period. Before =
-- after less adjustments. A reversal copies the kind, so it nets to zero.
CREATE FUNCTION public.get_adjusted_trial_balance(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (line_order int, line_type text, account_id uuid, account_code text, account_name text,
               account_type text, account_subtype text, is_active boolean,
               before_debit numeric, before_credit numeric, adjustment_debit numeric, adjustment_credit numeric,
               after_debit numeric, after_credit numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  RETURN QUERY
  WITH opening AS MATERIALIZED (
    SELECT t.account_id AS id, t.debit_balance - t.credit_balance AS net
    FROM get_trial_balance(p_restaurant_id, p_start - 1) t
    WHERE t.account_type IN ('revenue', 'cogs', 'expense')
  ), tb AS (
    SELECT COALESCE(t.account_id, o.id) AS id,
           COALESCE(t.debit_balance - t.credit_balance, 0) - COALESCE(o.net, 0) AS net
    FROM get_trial_balance(p_restaurant_id, p_end) t FULL JOIN opening o ON o.id = t.account_id
  ), adj AS (
    SELECT l.account_id AS id, sum(l.debit_amount - l.credit_amount) AS net
    FROM journal_entries je JOIN journal_entry_lines l ON l.journal_entry_id = je.id
    WHERE je.restaurant_id = p_restaurant_id AND je.entry_kind = 'adjusting'
      AND je.entry_date BETWEEN p_start AND p_end
    GROUP BY 1
  ), n AS (
    SELECT coa.id, coa.account_code AS code, coa.account_name AS name, coa.account_type::text AS typ,
           coa.account_subtype::text AS sub, coa.is_active AS act,
           COALESCE(tb.net, 0) - COALESCE(adj.net, 0) AS b, COALESCE(adj.net, 0) AS a, COALESCE(tb.net, 0) AS f
    FROM tb FULL JOIN adj ON adj.id = tb.id
    JOIN chart_of_accounts coa ON coa.id = COALESCE(tb.id, adj.id) AND coa.restaurant_id = p_restaurant_id
    UNION ALL
    SELECT NULL, NULL, 'Income of earlier years', 'equity', NULL, NULL, sum(o.net), 0, sum(o.net)
    FROM opening o HAVING sum(o.net) <> 0
  ), c AS (
    SELECT n.*, greatest(b, 0) AS bd, greatest(-b, 0) AS bc, greatest(a, 0) AS ad, greatest(-a, 0) AS ac,
           greatest(f, 0) AS fd, greatest(-f, 0) AS fc FROM n
  )
  SELECT (row_number() OVER (ORDER BY c.code))::int, CASE WHEN c.id IS NULL THEN 'prior_income' ELSE 'account' END, c.id, c.code, c.name, c.typ, c.sub, c.act,
         c.bd, c.bc, c.ad, c.ac, c.fd, c.fc
  FROM c
  UNION ALL
  SELECT count(*)::int + 1, 'total', NULL, NULL, 'Total', NULL, NULL, NULL,
         COALESCE(sum(c.bd), 0), COALESCE(sum(c.bc), 0), COALESCE(sum(c.ad), 0), COALESCE(sum(c.ac), 0),
         COALESCE(sum(c.fd), 0), COALESCE(sum(c.fc), 0)
  FROM c
  ORDER BY 1;
END $$;

-- Each account with its tax line, and one total for each line. An account with
-- no line stays in the report with tax_line NULL.
CREATE FUNCTION public.get_tax_line_report(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (line_order int, line_type text, tax_form text, tax_line text, account_id uuid, account_code text,
               account_name text, account_type text, note text, debit_balance numeric, credit_balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  RETURN QUERY
  WITH a AS (
    SELECT t.account_id AS id, t.account_code AS code, t.account_name AS name, t.account_type AS typ,
           t.line_type AS lt, t.after_debit - t.after_credit AS net, m.tax_form::text AS form, m.tax_line::text AS line, m.note::text AS nt
    FROM get_adjusted_trial_balance(p_restaurant_id, p_start, p_end) t
    LEFT JOIN tax_line_map m ON m.restaurant_id = p_restaurant_id AND m.account_id = t.account_id
    WHERE t.line_type <> 'total'
  ), r AS (
    SELECT 0 AS k, a.* FROM a
    UNION ALL
    SELECT 1, NULL, NULL, 'Total', NULL, 'total', sum(a.net), a.form, a.line, NULL FROM a GROUP BY a.form, a.line
  )
  SELECT (row_number() OVER (ORDER BY (r.line IS NULL) DESC, r.form, r.line, r.k, r.code))::int,
         r.lt, r.form, r.line, r.id, r.code, r.name, r.typ, r.nt, greatest(r.net, 0), greatest(-r.net, 0)
  FROM r ORDER BY 1;
END $$;

REVOKE ALL ON FUNCTION public.get_adjusted_trial_balance(uuid, date, date), public.get_tax_line_report(uuid, date, date)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_adjusted_trial_balance(uuid, date, date), public.get_tax_line_report(uuid, date, date)
  TO authenticated, service_role;
