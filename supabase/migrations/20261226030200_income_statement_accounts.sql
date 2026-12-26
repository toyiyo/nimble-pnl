-- 1. One classification for each income statement: get_income_statement and
--    the income statement by brand.
-- 2. get_general_ledger has no cap. A SQL caller reads a full year in one call.
--    PostgREST still stops at 1,000 rows, so a client reads pages.
-- 3. Cash in transit counts as cash. Money that a processor owes does not.
-- 4. A report shows only the accounts of its restaurant. No constraint on
--    journal_entry_lines checks that. The checks then show the difference.
-- Contract: docs/accounting/CONTRACTS.md, section 2.

-- amount = amount_sign * sum(credit - debit)
CREATE OR REPLACE FUNCTION public.get_income_statement_accounts(p_restaurant_id uuid)
RETURNS TABLE (account_id uuid, account_code text, account_name text, is_active boolean,
               section text, line_order int, amount_sign int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT c.id, c.account_code, c.account_name, c.is_active, s.sec,
         (row_number() OVER (ORDER BY
           array_position(ARRAY['sales', 'cogs', 'labor', 'controllable', 'non_controllable', 'other'], s.sec),
           c.account_code))::int,
         CASE WHEN s.sec = 'sales' THEN 1 ELSE -1 END
  FROM chart_of_accounts c
  CROSS JOIN LATERAL (SELECT ledger_income_section(
    c.account_type::text, c.account_subtype::text, c.report_section) AS sec) s
  WHERE c.restaurant_id = p_restaurant_id AND c.account_type IN ('revenue', 'cogs', 'expense');
$$;
REVOKE ALL ON FUNCTION public.get_income_statement_accounts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_income_statement_accounts(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.get_income_statement(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (line_order int, section text, line_type text, line_key text,
               account_id uuid, account_code text, account_name text,
               is_active boolean, amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  RETURN QUERY
  WITH mv AS (
    SELECT l.account_id AS id, sum(l.credit_amount - l.debit_amount) AS net_credit
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date BETWEEN p_start AND p_end
    GROUP BY l.account_id
  ), acc AS (
    SELECT c.account_id AS id, c.account_code AS code, c.account_name AS name, c.is_active AS active,
           c.section AS sec, c.line_order AS ord, c.amount_sign * mv.net_credit AS amt
    FROM mv JOIN get_income_statement_accounts(p_restaurant_id) c ON c.account_id = mv.id
    WHERE mv.net_credit <> 0
  ), t AS (
    SELECT COALESCE(sum(amt) FILTER (WHERE sec = 'sales'), 0) AS sales,
           COALESCE(sum(amt) FILTER (WHERE sec = 'cogs'), 0) AS cogs,
           COALESCE(sum(amt) FILTER (WHERE sec = 'labor'), 0) AS labor,
           COALESCE(sum(amt) FILTER (WHERE sec = 'controllable'), 0) AS ctl,
           COALESCE(sum(amt) FILTER (WHERE sec = 'non_controllable'), 0) AS nctl,
           COALESCE(sum(amt) FILTER (WHERE sec = 'other'), 0) AS oth
    FROM acc
  ), out_rows AS (
    SELECT array_position(ARRAY['sales', 'cogs', 'labor', 'controllable', 'non_controllable', 'other'], a.sec) * 10 AS pos,
           a.sec, 'account' AS kind, a.id::text AS key, a.id, a.code, a.name, a.active, a.amt, a.ord
    FROM acc a
    UNION ALL
    SELECT v.pos, v.sec, 'total', v.key, NULL, NULL, v.name, NULL, v.amt, 0
    FROM t CROSS JOIN LATERAL (VALUES
      (11, 'sales', 'net_sales', 'Net sales', t.sales),
      (21, 'cogs', 'total_cogs', 'Total cost of goods sold', t.cogs),
      (22, 'cogs', 'gross_profit', 'Gross profit', t.sales - t.cogs),
      (31, 'labor', 'total_labor', 'Total labor', t.labor),
      (32, 'labor', 'prime_cost', 'Prime cost', t.cogs + t.labor),
      (41, 'controllable', 'total_controllable', 'Total costs you control', t.ctl),
      (51, 'non_controllable', 'total_non_controllable', 'Total costs you do not control', t.nctl),
      (52, 'non_controllable', 'operating_income', 'Operating income', t.sales - t.cogs - t.labor - t.ctl - t.nctl),
      (61, 'other', 'total_other', 'Total interest and other items', t.oth),
      (62, 'other', 'net_income', 'Net income', t.sales - t.cogs - t.labor - t.ctl - t.nctl - t.oth)
    ) AS v(pos, sec, key, name, amt)
  )
  SELECT (row_number() OVER (ORDER BY o.pos, o.ord))::int,
         o.sec, o.kind, o.key, o.id, o.code, o.name, o.active, o.amt
  FROM out_rows o ORDER BY 1;
END $$;

CREATE OR REPLACE FUNCTION public.get_general_ledger(
  p_restaurant_id uuid, p_start date, p_end date,
  p_account_id uuid DEFAULT NULL, p_limit int DEFAULT 500, p_offset int DEFAULT 0)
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
      AND c.account_type IN ('asset', 'liability', 'equity')
    GROUP BY l.account_id
  )
  SELECT c.id, c.account_code, c.account_name, e.id, l.id, e.entry_number, e.entry_date,
         COALESCE(NULLIF(l.description, ''), e.description), e.reference_type, e.reference_id,
         l.debit_amount, l.credit_amount,
         CASE WHEN c.account_type IN ('asset', 'cogs', 'expense') THEN 1 ELSE -1 END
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
  ORDER BY c.account_code, e.entry_date, e.created_at, e.id, l.id
  LIMIT p_limit  -- NULL reads all lines
  OFFSET p_offset;
END $$;

-- A role is more exact than a subtype, because the default chart gives the
-- subtype cash to clearing accounts too. A linked bank is always cash.
CREATE OR REPLACE FUNCTION public.ledger_cash_accounts(p_restaurant_id uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT c.id
  FROM chart_of_accounts c
  LEFT JOIN LATERAL (
    SELECT bool_or(r.role = 'transfer_clearing') AS in_transit,
           bool_or(r.role IN ('card_receivable', 'delivery_receivable')) AS owed
    FROM ledger_account_roles r
    WHERE r.restaurant_id = p_restaurant_id AND r.account_id = c.id) r ON true
  WHERE c.restaurant_id = p_restaurant_id AND c.account_type = 'asset'
    AND (EXISTS (SELECT 1 FROM connected_banks b
                 WHERE b.restaurant_id = p_restaurant_id AND b.ledger_account_id = c.id)
      OR c.account_code = '1000'  -- the fallback of ledger_account_for_bank
      OR r.in_transit
      OR (c.account_subtype IN ('cash', 'bank') AND r.owed IS NOT TRUE));
$$;

DO $$
DECLARE
  f     regprocedure;
  v_old text;
  v_new text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.get_balance_sheet(uuid,date)', 'public.get_trial_balance(uuid,date)',
                           'public.get_cash_flow_statement(uuid,date,date)']::regprocedure[] LOOP
    v_old := pg_get_functiondef(f);
    v_new := replace(v_old, 'JOIN chart_of_accounts c ON c.id = mv.id',
                            'JOIN chart_of_accounts c ON c.id = mv.id AND c.restaurant_id = p_restaurant_id');
    IF v_new = v_old THEN
      RAISE EXCEPTION '% does not have the expected account join', f;
    END IF;
    EXECUTE v_new;
  END LOOP;
END $$;
