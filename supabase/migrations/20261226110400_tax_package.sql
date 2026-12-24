-- The stored tax package. One statement reads all sections, so they come from
-- one ledger state. The browser then downloads the stored pages.
-- Design: docs/accounting/packages/11-tax-package.md.
-- Model: specs/tla/ledger-tax-package/TaxPackage.tla.

CREATE TABLE public.tax_packages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id   uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  package_number  bigint GENERATED ALWAYS AS IDENTITY,
  restaurant_name text NOT NULL,
  period_start    date NOT NULL,
  period_end      date NOT NULL CHECK (period_end >= period_start),
  -- [{section, status: ready | not_available, reason, page_count, row_count}]
  manifest        jsonb NOT NULL,
  -- [{month: 'YYYY-MM', is_closed}], at the time of the build
  months          jsonb NOT NULL,
  -- FALSE: the year was not over at the time of the build
  is_period_over  boolean NOT NULL,
  -- The app does not delete a locked package.
  locked_at       timestamptz,
  locked_by       uuid,
  -- The number of ledger events that the package has. Refer to tax_package_mark.
  ledger_events   bigint NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  UNIQUE (id, restaurant_id)
);
CREATE INDEX idx_tax_packages_restaurant ON public.tax_packages (restaurant_id, period_start, package_number DESC);

CREATE TABLE public.tax_package_pages (
  package_id    uuid NOT NULL,
  restaurant_id uuid NOT NULL,
  section       text NOT NULL,
  page          integer NOT NULL,
  rows          jsonb NOT NULL,
  PRIMARY KEY (package_id, section, page),
  FOREIGN KEY (package_id, restaurant_id) REFERENCES public.tax_packages (id, restaurant_id) ON DELETE CASCADE
);

ALTER TABLE public.tax_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_package_pages ENABLE ROW LEVEL SECURITY;
-- A page has the statements, so it needs both capabilities. The loans and the
-- reconciliations also need view:transactions, as on their own pages.
CREATE POLICY "Tax package users view packages" ON public.tax_packages FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:tax_package')
     AND public.user_has_capability(restaurant_id, 'view:financial_statements'));
CREATE POLICY "Tax package users view pages" ON public.tax_package_pages FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:tax_package')
     AND public.user_has_capability(restaurant_id, 'view:financial_statements')
     AND (section NOT IN ('loans', 'bank_reconciliations')
          OR public.user_has_capability(restaurant_id, 'view:transactions')));
REVOKE ALL ON public.tax_packages, public.tax_package_pages FROM anon, authenticated;
GRANT SELECT ON public.tax_packages, public.tax_package_pages TO authenticated;

-- ---------------------------------------------------------------------------
-- Section providers. Each one is STABLE: a VOLATILE function would read a
-- different snapshot.
-- ---------------------------------------------------------------------------

-- Equipment at p_end. assets.accumulated_depreciation is the value of the
-- current day, so the depreciation comes from the schedule.
CREATE FUNCTION public.tax_package_equipment(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (line_order int, line_type text, asset_id uuid, asset_name text, category text, serial_number text,
               purchase_date date, useful_life_months int, salvage_value numeric, disposal_date date,
               purchase_cost numeric, depreciation_in_period numeric, accumulated_depreciation numeric, net_book_value numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH s0 AS (
    SELECT s.id, s.name, s.category, s.serial_number, s.purchase_date, s.useful_life_months, s.salvage_value,
           CASE WHEN s.disposal_date <= p_end THEN s.disposal_date END AS disposal_date, s.purchase_cost AS cost,
           COALESCE(sum(d.depreciation_amount) FILTER (WHERE d.period_end_date >= p_start), 0) AS in_period,
           COALESCE(sum(d.depreciation_amount), 0) AS accumulated
    FROM assets s
    LEFT JOIN asset_depreciation_schedule d ON d.asset_id = s.id AND d.period_end_date <= p_end
    WHERE s.restaurant_id = p_restaurant_id AND s.purchase_date <= p_end
      AND (s.disposal_date IS NULL OR s.disposal_date >= p_start)
    GROUP BY s.id
  ), a AS (
    -- Equipment that the restaurant disposed of has no book value at p_end.
    SELECT s0.*, CASE WHEN s0.disposal_date IS NULL THEN s0.cost - s0.accumulated ELSE 0 END AS book FROM s0
  )
  SELECT (row_number() OVER (ORDER BY a.purchase_date, a.name, a.id))::int, 'asset'::text, a.id, a.name, a.category,
         a.serial_number, a.purchase_date, a.useful_life_months, a.salvage_value, a.disposal_date,
         a.cost, a.in_period, a.accumulated, a.book
  FROM a
  UNION ALL
  SELECT count(*)::int + 1, 'total', NULL, 'Total', NULL, NULL, NULL, NULL, NULL, NULL,
         sum(a.cost), sum(a.in_period), sum(a.accumulated), sum(a.book)
  FROM a HAVING count(*) > 0
  ORDER BY 1;
$$;

-- The loans at p_end: one row for each loan, then one row for each loan account
-- with the difference to the ledger. The functions come from package 8. The
-- balances come from get_loan_activity, because get_loans has the balance of
-- the current day.
CREATE FUNCTION public.tax_package_loans(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (is_available boolean, reason text, rows jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_rows jsonb;
BEGIN
  IF (SELECT count(DISTINCT proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('get_loans', 'get_loan_activity')) < 2 THEN
    RETURN QUERY SELECT false, 'The app has no loan register yet'::text, '[]'::jsonb;
    RETURN;
  END IF;
  -- A custom role can have the tax package and not the transactions.
  IF auth.uid() IS NOT NULL AND NOT user_has_capability(p_restaurant_id, 'view:transactions') THEN
    RETURN QUERY SELECT false, 'The user who made the package cannot view the transactions'::text, '[]'::jsonb;
    RETURN;
  END IF;

  WITH l AS MATERIALIZED (
    SELECT g.loan_id, g.lender, g.liability_account_id, g.start_date, g.annual_rate_pct, x.*
    FROM get_loans(p_restaurant_id) g
    CROSS JOIN LATERAL (
      SELECT count(*) AS n,
             (array_agg(a.balance ORDER BY a.o DESC) FILTER (WHERE a.activity_date < p_start))[1] AS start_balance,
             (array_agg(a.balance ORDER BY a.o DESC))[1] AS end_balance,
             sum(a.principal) FILTER (WHERE a.activity_date >= p_start AND a.kind <> 'payment') AS borrowed,
             sum(a.principal) FILTER (WHERE a.activity_date >= p_start AND a.kind = 'payment') AS principal_paid,
             sum(a.interest) FILTER (WHERE a.activity_date >= p_start) AS interest_paid
      FROM get_loan_activity(g.loan_id) WITH ORDINALITY
        AS a(activity_id, kind, activity_date, description, amount, interest, principal, fees, escrow, split_source,
             has_bank_line, journal_entry_id, balance, o)
      WHERE a.activity_date <= p_end) x
    WHERE x.n > 0 OR g.start_date <= p_end
  ), accounts AS (
    SELECT c.account_code, c.account_name, s.balance AS register, COALESCE(t.credit_balance - t.debit_balance, 0) AS ledger
    FROM (SELECT liability_account_id AS id, COALESCE(sum(end_balance), 0) AS balance FROM l GROUP BY 1) s
    JOIN chart_of_accounts c ON c.id = s.id
    LEFT JOIN get_trial_balance(p_restaurant_id, p_end) t ON t.account_id = s.id
  ), lines AS (
    SELECT 0 AS k, l.start_date::text || l.lender || l.loan_id AS o, jsonb_build_object(
      'line_type', 'loan', 'lender', l.lender, 'account_name', c.account_name, 'start_date', l.start_date,
      'annual_rate_pct', l.annual_rate_pct, 'start_balance', COALESCE(l.start_balance, 0), 'borrowed', COALESCE(l.borrowed, 0),
      'principal_paid', COALESCE(l.principal_paid, 0), 'interest_paid', COALESCE(l.interest_paid, 0),
      'end_balance', COALESCE(l.end_balance, 0)) AS v
    FROM l JOIN chart_of_accounts c ON c.id = l.liability_account_id
    UNION ALL
    SELECT 1, a.account_code, jsonb_build_object('line_type', 'account', 'account_name', a.account_name,
      'end_balance', a.register, 'ledger_balance', a.ledger, 'difference', a.register - a.ledger)
    FROM accounts a
  )
  SELECT jsonb_agg(x.v ORDER BY x.k, x.o) INTO v_rows FROM lines x;

  RETURN QUERY SELECT v_rows IS NOT NULL,
    CASE WHEN v_rows IS NULL THEN 'The app has no loan for this restaurant' ELSE '' END, COALESCE(v_rows, '[]'::jsonb);
END $$;

-- The completed bank reconciliation reports of the period: one row for each
-- report, then its open items. The cleared lines are in the general ledger. An
-- account with no report has its own row. The functions come from package 6.
CREATE FUNCTION public.tax_package_reconciliations(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (is_available boolean, reason text, rows jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_rows jsonb;
BEGIN
  IF to_regclass('public.bank_reconciliations') IS NULL THEN
    RETURN QUERY SELECT false, 'The app has no bank reconciliation reports yet'::text, '[]'::jsonb;
    RETURN;
  END IF;
  -- A custom role can have the tax package and not the transactions.
  IF auth.uid() IS NOT NULL AND NOT user_has_capability(p_restaurant_id, 'view:transactions') THEN
    RETURN QUERY SELECT false, 'The user who made the package cannot view the transactions'::text, '[]'::jsonb;
    RETURN;
  END IF;

  WITH accounts AS MATERIALIZED (
    SELECT a.account_id, COALESCE(a.account_name, a.institution_name) AS name,
           concat_ws(' ', a.institution_name, a.account_mask) AS bank, a.problem
    FROM get_reconciliation_accounts(p_restaurant_id) a
  ), reports AS MATERIALIZED (
    SELECT r.id, r.account_id, r.statement_date, get_bank_reconciliation(r.id) AS doc
    FROM bank_reconciliations r
    WHERE r.restaurant_id = p_restaurant_id AND r.status = 'completed' AND r.statement_date BETWEEN p_start AND p_end
  ), changes AS (
    SELECT c.reconciliation_id, count(*) AS n FROM get_reconciliation_changes(p_restaurant_id) c GROUP BY 1
  ), lines AS (
    SELECT r.doc->>'account_name' AS name, r.statement_date AS d, r.id, 0 AS k, NULL::text AS entry_date, jsonb_build_object(
      'line_type', 'report', 'account_name', r.doc->>'account_name', 'statement_date', r.statement_date,
      'bank', (SELECT concat_ws(' ', cb.institution_name, cb.account_mask) FROM connected_banks cb WHERE cb.id = (r.doc->>'connected_bank_id')::uuid),
      'start_balance', r.doc->'start_balance', 'cleared_total', r.doc->'cleared_total', 'end_balance', r.doc->'end_balance',
      'uncleared_total', r.doc->'uncleared_total', 'ledger_balance', r.doc->'ledger_balance',
      'changes_after', COALESCE((SELECT c.n FROM changes c WHERE c.reconciliation_id = r.id), 0),
      'completed_at', r.doc->'completed_at') AS v
    FROM reports r
    UNION ALL
    SELECT r.doc->>'account_name', r.statement_date, r.id, 1, l->>'entry_date', jsonb_build_object(
      'line_type', 'open_item', 'account_name', r.doc->>'account_name', 'statement_date', r.statement_date,
      'entry_date', l->>'entry_date', 'note', l->>'description', 'uncleared_total', l->'amount')
    FROM reports r CROSS JOIN LATERAL jsonb_array_elements(r.doc->'lines') l
    WHERE l->>'state' = 'uncleared'
    UNION ALL
    SELECT a.name, NULL, NULL, 2, NULL, jsonb_build_object(
      'line_type', 'missing', 'account_name', a.name, 'bank', a.bank,
      'note', 'No completed reconciliation in this period')
    FROM accounts a WHERE a.problem IS NOT NULL OR NOT EXISTS (SELECT 1 FROM reports r WHERE r.account_id = a.account_id)
  )
  SELECT jsonb_agg(l.v ORDER BY l.name, l.d, l.id, l.k, l.entry_date, l.v->>'note') INTO v_rows FROM lines l;

  RETURN QUERY SELECT v_rows IS NOT NULL,
    CASE WHEN v_rows IS NULL THEN 'No bank account is connected' ELSE '' END, COALESCE(v_rows, '[]'::jsonb);
END $$;

-- All sections, in pages of 1,000 rows. A section with no rows has one empty page.
CREATE FUNCTION public.tax_package_build(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (section_order int, section text, is_available boolean, reason text, page int, rows jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  -- get_general_ledger can have a row limit. Ask for all rows, then use the
  -- number of rows that came back as the step for the other calls. With no limit
  -- there is one call. All calls are in this statement and use one snapshot.
  WITH gl_first AS MATERIALIZED (
    SELECT * FROM get_general_ledger(p_restaurant_id, p_start, p_end, NULL, 2147483647, 0) WITH ORDINALITY
  ), gl_step AS (
    SELECT count(*) AS step, max(f.total_count) AS total FROM gl_first f
  ), raw(o, n, v) AS (
    SELECT 1, r.ordinality, to_jsonb(r) - 'ordinality' FROM get_adjusted_trial_balance(p_restaurant_id, p_start, p_end) WITH ORDINALITY r
    UNION ALL
    SELECT 2, r.ordinality, to_jsonb(r) - 'ordinality' FROM get_trial_balance(p_restaurant_id, p_end) WITH ORDINALITY r
    UNION ALL
    SELECT 3, r.ordinality, to_jsonb(r) - 'ordinality' FROM get_income_statement(p_restaurant_id, p_start, p_end) WITH ORDINALITY r
    UNION ALL
    SELECT 4, r.ordinality, to_jsonb(r) - 'ordinality' FROM get_balance_sheet(p_restaurant_id, p_end) WITH ORDINALITY r
    UNION ALL
    SELECT 5, r.ordinality, to_jsonb(r) - 'ordinality' FROM get_cash_flow_statement(p_restaurant_id, p_start, p_end) WITH ORDINALITY r
    UNION ALL
    SELECT 6, r.ordinality, to_jsonb(r) - 'ordinality' FROM gl_first r
    UNION ALL
    SELECT 6, k.page_start + r.ordinality, to_jsonb(r) - 'ordinality'
    FROM (SELECT * FROM gl_step WHERE step > 0) c
    CROSS JOIN LATERAL generate_series(c.step, c.total - 1, c.step) k(page_start)
    CROSS JOIN LATERAL get_general_ledger(p_restaurant_id, p_start, p_end, NULL, 2147483647, k.page_start::int) WITH ORDINALITY r
    UNION ALL
    SELECT 7, r.ordinality, to_jsonb(r) - 'ordinality' FROM get_sales_tax_report(p_restaurant_id, p_start, p_end) WITH ORDINALITY r
    UNION ALL
    SELECT 8, r.ordinality, to_jsonb(r) - 'ordinality' FROM get_tax_line_report(p_restaurant_id, p_start, p_end) WITH ORDINALITY r
    UNION ALL
    SELECT 9, r.ordinality, to_jsonb(r) - 'ordinality' FROM tax_package_equipment(p_restaurant_id, p_start, p_end) WITH ORDINALITY r
  ), paged AS (
    SELECT o, ((n - 1) / 1000)::int AS page, jsonb_agg(v ORDER BY n) AS rows FROM raw GROUP BY 1, 2
  )
  SELECT s.o, s.section, true, ''::text, COALESCE(p.page, 0), COALESCE(p.rows, '[]'::jsonb)
  FROM (VALUES (1, 'adjusted_trial_balance'), (2, 'trial_balance'), (3, 'income_statement'), (4, 'balance_sheet'),
               (5, 'cash_flow'), (6, 'general_ledger'), (7, 'sales_tax'), (8, 'tax_lines'), (9, 'equipment')) s(o, section)
  LEFT JOIN paged p ON p.o = s.o
  UNION ALL
  SELECT 10, 'loans', l.is_available, l.reason, 0, l.rows FROM tax_package_loans(p_restaurant_id, p_start, p_end) l
  UNION ALL
  SELECT 11, 'bank_reconciliations', b.is_available, b.reason, 0, b.rows FROM tax_package_reconciliations(p_restaurant_id, p_start, p_end) b;
END $$;

-- The count of the events that can change a package of this period. The table
-- only grows, so the same count means the same events. The maximum id does not
-- work: an entry can commit after an entry with a higher id.
CREATE FUNCTION public.tax_package_mark(p_restaurant_id uuid, p_end date)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT count(*) FROM ledger_history
  WHERE restaurant_id = p_restaurant_id
    AND (event_type IN ('tax_line_changed', 'account_changed')
         OR (entity_type = 'journal_entry' AND event_type IN ('posted', 'reversed')
             AND (new_values->>'entry_date')::date <= p_end));
$$;

-- A month is closed when a closed period covers each of its days.
CREATE FUNCTION public.tax_package_months(p_restaurant_id uuid, p_start date, p_end date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'is_closed', NOT EXISTS (
    SELECT 1 FROM generate_series(m, m + interval '1 month - 1 day', interval '1 day') d
    WHERE NOT EXISTS (SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = p_restaurant_id AND f.is_closed
                        AND d::date BETWEEN f.period_start AND f.period_end))) ORDER BY m)
  FROM generate_series(p_start::timestamp, p_end::timestamp, interval '1 month') m;
$$;

-- PostgREST applies the statement_timeout of the function to the call.
CREATE FUNCTION public.create_tax_package(p_restaurant_id uuid, p_start date, p_end date)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp' SET statement_timeout TO '60s' AS $$
DECLARE
  v_id uuid := gen_random_uuid();
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:tax_package');
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  IF p_start IS NULL OR p_end IS NULL OR p_start <> date_trunc('year', p_start)::date
     OR p_end <> (p_start + interval '1 year - 1 day')::date THEN
    RAISE EXCEPTION 'A tax package is for one calendar year, January 1 to December 31' USING ERRCODE = '22023';
  END IF;

  -- WARNING: keep the read, the mark and both inserts in ONE statement. Two
  -- statements read two ledger states. Refer to TaxPackage_PerStatement.cfg.
  WITH built AS MATERIALIZED (
    SELECT * FROM tax_package_build(p_restaurant_id, p_start, p_end)
  ), sections AS (
    SELECT b.section_order AS o, jsonb_build_object(
      'section', b.section, 'status', CASE WHEN b.is_available THEN 'ready' ELSE 'not_available' END,
      'reason', b.reason, 'page_count', count(*), 'row_count', sum(jsonb_array_length(b.rows))) AS entry
    FROM built b GROUP BY b.section_order, b.section, b.is_available, b.reason
  ), package AS (
    INSERT INTO tax_packages (id, restaurant_id, restaurant_name, period_start, period_end, manifest, months,
                              is_period_over, ledger_events, created_by)
    SELECT v_id, r.id, r.name, p_start, p_end, (SELECT jsonb_agg(s.entry ORDER BY s.o) FROM sections s),
           tax_package_months(p_restaurant_id, p_start, p_end),
           p_end < (now() AT TIME ZONE COALESCE(r.timezone, 'America/Chicago'))::date,
           tax_package_mark(p_restaurant_id, p_end), auth.uid()
    FROM restaurants r WHERE r.id = p_restaurant_id
    RETURNING id
  )
  INSERT INTO tax_package_pages (package_id, restaurant_id, section, page, rows)
  SELECT package.id, p_restaurant_id, b.section, b.page, b.rows FROM built b CROSS JOIN package;

  -- Each ledger row has the count of all rows. Stop if the build lost a row.
  IF EXISTS (
    SELECT 1 FROM tax_package_pages g
    WHERE g.package_id = v_id AND g.section = 'general_ledger' AND g.page = 0 AND jsonb_array_length(g.rows) > 0
      AND (g.rows->0->>'total_count')::bigint <> (
        SELECT sum(jsonb_array_length(a.rows)) FROM tax_package_pages a
        WHERE a.package_id = v_id AND a.section = 'general_ledger')
  ) THEN
    RAISE EXCEPTION 'The package does not have each ledger line';
  END IF;

  -- Keep the 5 newest of this year, and each locked package. A download in
  -- progress then shows an error, not a short file.
  DELETE FROM tax_packages WHERE locked_at IS NULL AND id IN (
    SELECT id FROM tax_packages
    WHERE restaurant_id = p_restaurant_id AND period_start = p_start AND locked_at IS NULL
    ORDER BY package_number DESC OFFSET 5);
  RETURN v_id;
END $$;

-- The owner locks the package that the tax return uses.
CREATE FUNCTION public.set_tax_package_lock(p_package_id uuid, p_locked boolean)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_package tax_packages%ROWTYPE;
BEGIN
  SELECT * INTO v_package FROM tax_packages WHERE id = p_package_id FOR UPDATE;
  IF auth.uid() IS NULL OR v_package.id IS NULL OR NOT is_restaurant_owner(v_package.restaurant_id, auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized: only an owner can lock a tax package' USING ERRCODE = '42501';
  END IF;
  IF p_locked IS NOT DISTINCT FROM (v_package.locked_at IS NOT NULL) THEN
    RETURN;
  END IF;
  UPDATE tax_packages SET locked_at = CASE WHEN p_locked THEN now() END, locked_by = CASE WHEN p_locked THEN auth.uid() END
  WHERE id = p_package_id;
  PERFORM log_ledger_event(v_package.restaurant_id, CASE WHEN p_locked THEN 'tax_package_locked' ELSE 'tax_package_unlocked' END,
    'tax_package', p_package_id, NULL, jsonb_build_object('period_start', v_package.period_start, 'period_end', v_package.period_end));
END $$;

-- The number of ledger, account and tax line changes after the build.
CREATE FUNCTION public.get_tax_package_changes(p_package_id uuid)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_package tax_packages%ROWTYPE;
BEGIN
  SELECT * INTO v_package FROM tax_packages WHERE id = p_package_id;
  -- The same error for a package that does not exist and for no access.
  PERFORM ledger_assert_access(v_package.restaurant_id, 'view:tax_package');
  RETURN (tax_package_mark(v_package.restaurant_id, v_package.period_end) - v_package.ledger_events)::int;
END $$;

REVOKE ALL ON FUNCTION public.tax_package_equipment(uuid, date, date), public.tax_package_loans(uuid, date, date),
  public.tax_package_reconciliations(uuid, date, date), public.tax_package_build(uuid, date, date),
  public.tax_package_mark(uuid, date), public.tax_package_months(uuid, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_tax_package(uuid, date, date), public.get_tax_package_changes(uuid),
  public.set_tax_package_lock(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tax_package(uuid, date, date), public.get_tax_package_changes(uuid),
  public.set_tax_package_lock(uuid, boolean) TO authenticated, service_role;
