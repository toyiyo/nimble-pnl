-- Report functions: each statement reads the full ledger in SQL.
-- Contract: docs/accounting/CONTRACTS.md, section 2.
-- Design: docs/accounting/packages/03-reports.md.
-- Model: specs/tla/ledger-reports/LedgerReports.tla.
--
-- All functions here are STABLE. All queries of a STABLE function use the
-- snapshot of the calling statement. Do not make them VOLATILE.

-- ---------------------------------------------------------------------------
-- 1. Section placement
-- ---------------------------------------------------------------------------

ALTER TABLE public.chart_of_accounts
  ADD COLUMN report_section text,
  ADD CONSTRAINT chart_of_accounts_report_section_check CHECK (
    report_section IS NULL
    OR CASE WHEN account_type IN ('revenue', 'cogs', 'expense')
         THEN report_section IN ('sales', 'cogs', 'labor', 'controllable', 'non_controllable', 'other')
         ELSE report_section IN ('operating', 'investing', 'financing') END);
COMMENT ON COLUMN public.chart_of_accounts.report_section IS
  'Owner override of the statement section. NULL: account_type and account_subtype decide.';

CREATE INDEX idx_journal_entries_restaurant_date
  ON public.journal_entries (restaurant_id, entry_date);

CREATE FUNCTION public.ledger_income_section(p_type text, p_subtype text, p_override text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT COALESCE(p_override, CASE
    WHEN p_type = 'revenue' THEN 'sales'
    WHEN p_type = 'cogs' THEN 'cogs'
    WHEN p_subtype IN ('labor', 'payroll') THEN 'labor'
    WHEN p_subtype IN ('rent', 'insurance', 'depreciation') THEN 'non_controllable'
    WHEN p_subtype = 'tax_expense' THEN 'other'
    ELSE 'controllable' END);
$$;

CREATE FUNCTION public.ledger_cash_flow_section(p_type text, p_subtype text, p_override text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT CASE
    WHEN p_type IN ('revenue', 'cogs', 'expense') THEN 'operating'
    WHEN p_override IS NOT NULL THEN p_override
    WHEN p_type = 'equity' THEN 'financing'
    WHEN p_subtype IN ('loan', 'long_term_liabilities') THEN 'financing'
    WHEN p_subtype IN ('fixed_assets', 'accumulated_depreciation') THEN 'investing'
    ELSE 'operating' END;
$$;

-- A suggestion from the account name, for accounts that no subtype places.
-- It runs one time for each account. The reports never read a name.
CREATE FUNCTION public.suggest_report_section(p_type text, p_subtype text, p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT CASE
    WHEN p_type IN ('revenue', 'expense') AND p_name ~* '\minterest\M' THEN 'other'
    WHEN p_type = 'expense' AND p_name ~* 'non-operating|extraordinary|income tax' THEN 'other'
    WHEN p_type = 'expense' AND p_name ~* 'royalt|amortization'
      AND COALESCE(p_subtype, '') NOT IN ('labor', 'payroll', 'rent', 'insurance', 'depreciation') THEN 'non_controllable'
  END;
$$;

CREATE FUNCTION public.set_suggested_report_section()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  NEW.report_section := COALESCE(NEW.report_section,
    suggest_report_section(NEW.account_type::text, NEW.account_subtype::text, NEW.account_name));
  RETURN NEW;
END $$;
CREATE TRIGGER suggest_report_section_on_insert
  BEFORE INSERT ON public.chart_of_accounts
  FOR EACH ROW EXECUTE FUNCTION public.set_suggested_report_section();

UPDATE public.chart_of_accounts
SET report_section = suggest_report_section(account_type::text, account_subtype::text, account_name)
WHERE suggest_report_section(account_type::text, account_subtype::text, account_name) IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------

-- No restaurant has a fiscal year setting. The fiscal year starts on January 1.
CREATE FUNCTION public.ledger_fiscal_year_start(p_restaurant_id uuid, p_date date)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT date_trunc('year', p_date::timestamp)::date;
$$;

-- The accounts that count as cash. A credit card is a liability, not cash.
CREATE FUNCTION public.ledger_cash_accounts(p_restaurant_id uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT c.id FROM chart_of_accounts c
  WHERE c.restaurant_id = p_restaurant_id AND c.account_type = 'asset'
    AND (c.account_subtype IN ('cash', 'bank')
      OR c.account_code = '1000'  -- the fallback of ledger_account_for_bank
      OR EXISTS (SELECT 1 FROM connected_banks b
                 WHERE b.restaurant_id = p_restaurant_id AND b.ledger_account_id = c.id));
$$;

CREATE FUNCTION public.ledger_assert_report(p_restaurant_id uuid, p_start date, p_end date)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN
    RAISE EXCEPTION 'The report needs a start date and an end date in the correct order'
      USING ERRCODE = '22023';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. The statements
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_income_statement(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (line_order int, section text, line_type text, line_key text,
               account_id uuid, account_code text, account_name text,
               is_active boolean, amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  RETURN QUERY
  WITH mv AS (
    SELECT l.account_id AS id, sum(l.debit_amount - l.credit_amount) AS net_debit
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date BETWEEN p_start AND p_end
    GROUP BY l.account_id
  ), acc AS (
    SELECT c.id, c.account_code AS code, c.account_name AS name, c.is_active AS active, s.sec,
           CASE WHEN s.sec = 'sales' THEN -mv.net_debit ELSE mv.net_debit END AS amt
    FROM mv JOIN chart_of_accounts c ON c.id = mv.id
    CROSS JOIN LATERAL (SELECT ledger_income_section(
      c.account_type::text, c.account_subtype::text, c.report_section) AS sec) s
    WHERE c.account_type IN ('revenue', 'cogs', 'expense') AND mv.net_debit <> 0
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
           a.sec, 'account' AS kind, a.id::text AS key, a.id, a.code, a.name, a.active, a.amt
    FROM acc a
    UNION ALL
    SELECT v.pos, v.sec, 'total', v.key, NULL, NULL, v.name, NULL, v.amt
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
  SELECT (row_number() OVER (ORDER BY o.pos, o.code))::int,
         o.sec, o.kind, o.key, o.id, o.code, o.name, o.active, o.amt
  FROM out_rows o ORDER BY 1;
END $$;

CREATE FUNCTION public.get_balance_sheet(p_restaurant_id uuid, p_as_of date)
RETURNS TABLE (line_order int, section text, line_type text, line_key text,
               account_id uuid, account_code text, account_name text,
               is_active boolean, amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_year_start date;
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_as_of, p_as_of);
  v_year_start := ledger_fiscal_year_start(p_restaurant_id, p_as_of);
  RETURN QUERY
  WITH mv AS (
    SELECT l.account_id AS id, sum(l.debit_amount - l.credit_amount) AS net_debit,
           COALESCE(sum(l.debit_amount - l.credit_amount) FILTER (WHERE e.entry_date < v_year_start), 0) AS prior_debit
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date <= p_as_of
    GROUP BY l.account_id
  ), acc AS (
    SELECT c.id, c.account_code AS code, c.account_name AS name, c.is_active AS active,
           c.account_type::text AS typ, mv.net_debit, mv.prior_debit
    FROM mv JOIN chart_of_accounts c ON c.id = mv.id
  ), t AS (
    SELECT COALESCE(sum(net_debit) FILTER (WHERE typ = 'asset'), 0) AS assets,
           -COALESCE(sum(net_debit) FILTER (WHERE typ = 'liability'), 0) AS liab,
           -COALESCE(sum(net_debit) FILTER (WHERE typ = 'equity'), 0) AS eq,
           -COALESCE(sum(prior_debit) FILTER (WHERE typ IN ('revenue', 'cogs', 'expense')), 0) AS prior_income,
           -COALESCE(sum(net_debit - prior_debit) FILTER (WHERE typ IN ('revenue', 'cogs', 'expense')), 0) AS this_year
    FROM acc
  ), out_rows AS (
    SELECT CASE a.typ WHEN 'asset' THEN 10 WHEN 'liability' THEN 20 ELSE 30 END AS pos,
           CASE a.typ WHEN 'asset' THEN 'assets' WHEN 'liability' THEN 'liabilities' ELSE 'equity' END AS sec,
           'account' AS kind, a.id::text AS key, a.id, a.code, a.name, a.active,
           CASE a.typ WHEN 'asset' THEN a.net_debit ELSE -a.net_debit END AS amt
    FROM acc a WHERE a.typ IN ('asset', 'liability', 'equity') AND a.net_debit <> 0
    UNION ALL
    SELECT v.pos, v.sec, v.kind, v.key, NULL, NULL, v.name, NULL, v.amt
    FROM t CROSS JOIN LATERAL (VALUES
      (11, 'assets', 'total', 'total_assets', 'Total assets', t.assets),
      (21, 'liabilities', 'total', 'total_liabilities', 'Total liabilities', t.liab),
      (31, 'equity', 'account', 'retained_earnings_prior', 'Retained earnings from earlier years', t.prior_income),
      (32, 'equity', 'account', 'current_year_net_income', 'Net income this year', t.this_year),
      (33, 'equity', 'total', 'total_equity', 'Total equity', t.eq + t.prior_income + t.this_year),
      (34, 'equity', 'total', 'total_liabilities_and_equity', 'Total liabilities and equity',
       t.liab + t.eq + t.prior_income + t.this_year)
    ) AS v(pos, sec, kind, key, name, amt)
  )
  SELECT (row_number() OVER (ORDER BY o.pos, o.code))::int,
         o.sec, o.kind, o.key, o.id, o.code, o.name, o.active, o.amt
  FROM out_rows o ORDER BY 1;
END $$;

-- The lines that are not cash, in the entries that have a cash line, show where
-- the cash went. A positive amount is cash in.
CREATE FUNCTION public.get_cash_flow_statement(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (line_order int, section text, line_type text, line_key text,
               account_id uuid, account_code text, account_name text,
               is_active boolean, amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_cash uuid[];
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  v_cash := ARRAY(SELECT ledger_cash_accounts(p_restaurant_id));
  RETURN QUERY
  WITH cash AS (
    SELECT COALESCE(sum(l.debit_amount - l.credit_amount) FILTER (WHERE e.entry_date < p_start), 0) AS opening,
           COALESCE(sum(l.debit_amount - l.credit_amount), 0) AS closing
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date <= p_end AND l.account_id = ANY (v_cash)
  ), cash_entries AS (
    SELECT DISTINCT e.id
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date BETWEEN p_start AND p_end
      AND l.account_id = ANY (v_cash)
  ), mv AS (
    SELECT l.account_id AS id, sum(l.credit_amount - l.debit_amount) AS amt
    FROM cash_entries ce JOIN journal_entry_lines l ON l.journal_entry_id = ce.id
    WHERE l.account_id <> ALL (v_cash)
    GROUP BY l.account_id
  ), acc AS (
    SELECT c.id, c.account_code AS code, c.account_name AS name, c.is_active AS active, mv.amt,
           ledger_cash_flow_section(c.account_type::text, c.account_subtype::text, c.report_section) AS sec
    FROM mv JOIN chart_of_accounts c ON c.id = mv.id
    WHERE mv.amt <> 0
  ), t AS (
    SELECT COALESCE(sum(amt) FILTER (WHERE sec = 'operating'), 0) AS op,
           COALESCE(sum(amt) FILTER (WHERE sec = 'investing'), 0) AS inv,
           COALESCE(sum(amt) FILTER (WHERE sec = 'financing'), 0) AS fin
    FROM acc
  ), out_rows AS (
    SELECT array_position(ARRAY['operating', 'investing', 'financing'], a.sec) * 10 AS pos,
           a.sec, 'account' AS kind, a.id::text AS key, a.id, a.code, a.name, a.active, a.amt
    FROM acc a
    UNION ALL
    SELECT v.pos, v.sec, 'total', v.key, NULL, NULL, v.name, NULL, v.amt
    FROM t CROSS JOIN cash CROSS JOIN LATERAL (VALUES
      (11, 'operating', 'net_operating', 'Net cash from operating activities', t.op),
      (21, 'investing', 'net_investing', 'Net cash from investing activities', t.inv),
      (31, 'financing', 'net_financing', 'Net cash from financing activities', t.fin),
      (41, 'cash', 'net_change', 'Net change in cash', t.op + t.inv + t.fin),
      (42, 'cash', 'opening_cash', 'Cash at the start', cash.opening),
      (43, 'cash', 'closing_cash', 'Cash at the end', cash.closing)
    ) AS v(pos, sec, key, name, amt)
  )
  SELECT (row_number() OVER (ORDER BY o.pos, o.code))::int,
         o.sec, o.kind, o.key, o.id, o.code, o.name, o.active, o.amt
  FROM out_rows o ORDER BY 1;
END $$;

CREATE FUNCTION public.get_trial_balance(p_restaurant_id uuid, p_as_of date)
RETURNS TABLE (account_id uuid, account_code text, account_name text,
               account_type text, account_subtype text, is_active boolean,
               debit_balance numeric, credit_balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_as_of, p_as_of);
  RETURN QUERY
  WITH mv AS (
    SELECT l.account_id AS id, sum(l.debit_amount - l.credit_amount) AS net_debit
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date <= p_as_of
    GROUP BY l.account_id
  )
  SELECT c.id, c.account_code, c.account_name, c.account_type::text, c.account_subtype::text, c.is_active,
         greatest(mv.net_debit, 0), greatest(-mv.net_debit, 0)
  FROM mv JOIN chart_of_accounts c ON c.id = mv.id
  WHERE mv.net_debit <> 0
  ORDER BY c.account_code;
END $$;

-- The balance of a sales or cost account starts at zero on p_start, so the last
-- balance equals the statement line. Other accounts include the earlier lines.
CREATE FUNCTION public.get_general_ledger(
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
  JOIN chart_of_accounts c ON c.id = l.account_id
  LEFT JOIN opening o ON o.id = c.id
  WHERE e.restaurant_id = p_restaurant_id AND e.entry_date BETWEEN p_start AND p_end
    AND (p_account_id IS NULL OR l.account_id = p_account_id)
  ORDER BY c.account_code, e.entry_date, e.created_at, e.id, l.id
  LIMIT least(greatest(COALESCE(p_limit, 500), 1), 1000)  -- PostgREST stops at 1,000 rows
  OFFSET greatest(COALESCE(p_offset, 0), 0);
END $$;

-- ---------------------------------------------------------------------------
-- 4. The notice and the snapshot
-- ---------------------------------------------------------------------------

-- Bank lines that wait for a category. They are not in the books.
CREATE FUNCTION public.get_uncategorized_bank_summary(
  p_restaurant_id uuid, p_start date, p_end date, p_connected_bank_id uuid DEFAULT NULL)
RETURNS TABLE (txn_count bigint, inflow numeric, outflow numeric, total_amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_tz text;
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  SELECT r.timezone INTO v_tz FROM restaurants r WHERE r.id = p_restaurant_id;
  RETURN QUERY
  SELECT count(*), COALESCE(sum(greatest(b.amount, 0)), 0), COALESCE(sum(greatest(-b.amount, 0)), 0),
         COALESCE(sum(abs(b.amount)), 0)
  FROM bank_transactions b
  WHERE b.restaurant_id = p_restaurant_id
    AND b.category_id IS NULL AND NOT b.is_split AND NOT b.is_transfer
    AND b.excluded_reason IS NULL AND b.status <> 'void'
    AND (p_connected_bank_id IS NULL OR b.connected_bank_id = p_connected_bank_id)
    -- The wide range uses the index. The local day decides.
    AND b.transaction_date >= (p_start - 1)::timestamp AT TIME ZONE 'UTC'
    AND b.transaction_date <  (p_end + 2)::timestamp AT TIME ZONE 'UTC'
    AND bank_txn_entry_day(b.transaction_date, v_tz) BETWEEN p_start AND p_end;
END $$;

-- All statements from one snapshot. The page and the connector call this.
CREATE FUNCTION public.get_financial_statements(p_restaurant_id uuid, p_start date, p_end date)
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

-- ---------------------------------------------------------------------------
-- 5. Grants
-- ---------------------------------------------------------------------------

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('get_income_statement', 'get_balance_sheet', 'get_cash_flow_statement',
               'get_trial_balance', 'get_general_ledger', 'get_uncategorized_bank_summary', 'get_financial_statements')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('ledger_fiscal_year_start', 'ledger_cash_accounts', 'ledger_assert_report')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
