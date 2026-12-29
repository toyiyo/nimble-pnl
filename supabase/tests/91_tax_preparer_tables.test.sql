-- The tax preparer reads only the tables of the books, and writes no table.
-- The test puts one row in each table, so a new table is in the test too.
-- Criterion 17 of docs/accounting/packages/11-tax-package.md. Invented data only.
BEGIN;
SELECT plan(18);
SET LOCAL role TO postgres;
SET LOCAL statement_timeout = '120s';

INSERT INTO auth.users (id, email) VALUES
  ('91700000-0000-0000-0000-000000000001', 'tables-owner@example.com'),
  ('91700000-0000-0000-0000-000000000002', 'tables-preparer@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('91700000-0000-0000-0000-0000000000a1', 'Tables A'), ('91700000-0000-0000-0000-0000000000b1', 'Tables B');
-- The preparer of restaurant A is the owner of restaurant B.
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91700000-0000-0000-0000-000000000001', '91700000-0000-0000-0000-0000000000a1', 'owner'),
  ('91700000-0000-0000-0000-000000000002', '91700000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer'),
  ('91700000-0000-0000-0000-000000000002', '91700000-0000-0000-0000-0000000000b1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

CREATE TEMP TABLE t AS
SELECT c.oid, c.relname::text AS name,
       EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'restaurant_id' AND NOT a.attisdropped) AS has_restaurant
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  AND c.relname NOT IN ('restaurants', 'user_restaurants', 'area_catalog');

-- One row for each table and restaurant. The rollback at the end gives the
-- rules of the tables back. Each id of a parent is the same value, so a child
-- row has a parent row. Each user column has the tax preparer.
SET LOCAL session_replication_role = replica;
DO $$
DECLARE r record; v_columns text; v_values text; v_rid text;
BEGIN
  FOR r IN SELECT conrelid::regclass AS tab, conname FROM pg_constraint c JOIN t ON t.oid = c.conrelid WHERE c.contype IN ('c', 'u', 'x', 'f') LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I CASCADE', r.tab, r.conname);
  END LOOP;
  FOR r IN SELECT i.indexrelid::regclass AS idx FROM pg_index i JOIN t ON t.oid = i.indrelid WHERE i.indisunique AND NOT i.indisprimary LOOP
    EXECUTE format('DROP INDEX IF EXISTS %s', r.idx);
  END LOOP;
  FOR r IN SELECT a.attrelid::regclass AS tab, a.attname FROM pg_attribute a JOIN t ON t.oid = a.attrelid
           WHERE a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND a.attidentity = ''
             AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)) LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I DROP NOT NULL', r.tab, r.attname);
  END LOOP;
  FOR r IN SELECT oid, name FROM t LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', r.name);
    FOREACH v_rid IN ARRAY ARRAY['a1', 'b1'] LOOP
      SELECT string_agg(quote_ident(a.attname), ', '), string_agg(CASE
          WHEN a.attname = 'restaurant_id' THEN quote_literal('91700000-0000-0000-0000-0000000000' || v_rid)
          WHEN a.atttypid = 'uuid'::regtype AND a.attname ~ '(user|created_by|owner|requested_by|uploaded_by)' THEN quote_literal('91700000-0000-0000-0000-000000000002')
          WHEN a.atttypid = 'uuid'::regtype THEN quote_literal('91700000-0000-0000-0000-0000000000' || CASE v_rid WHEN 'a1' THEN 'c1' ELSE 'c2' END)
          WHEN a.atttypid IN ('text'::regtype, 'varchar'::regtype) THEN quote_literal(v_rid)
          WHEN a.atttypid = 'date'::regtype THEN '''2025-01-01'''
          WHEN a.atttypid = 'boolean'::regtype THEN 'true'
          WHEN a.atttypid IN ('int4'::regtype, 'int8'::regtype, 'int2'::regtype) THEN CASE v_rid WHEN 'a1' THEN '1' ELSE '2' END
          WHEN a.atttypid = 'timestamptz'::regtype THEN 'now()'
          ELSE 'DEFAULT' END, ', ')
      INTO v_columns, v_values
      FROM pg_attribute a WHERE a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity <> 'a';
      EXECUTE format('INSERT INTO public.%I (%s) VALUES (%s) ON CONFLICT DO NOTHING', r.name, v_columns, v_values);
    END LOOP;
  END LOOP;
END $$;
SET LOCAL session_replication_role = origin;

SELECT set_config('request.jwt.claims', json_build_object('sub', '91700000-0000-0000-0000-000000000002', 'role', 'authenticated')::text, true);
CREATE FUNCTION pg_temp.try(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text; r bigint;
BEGIN
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE q; GET DIAGNOSTICS r = ROW_COUNT;
    v := r::text;
    RAISE EXCEPTION USING ERRCODE = 'PT999';
  EXCEPTION WHEN SQLSTATE 'PT999' THEN NULL; WHEN insufficient_privilege THEN v := '0'; WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
  END;
  EXECUTE 'SET LOCAL ROLE postgres';
  RETURN v;
END $$;

-- The row of restaurant A or B. A child table has the id of its parent.
CREATE FUNCTION pg_temp.row_of(p_oid oid, p_rid text) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(
    (SELECT format('restaurant_id = %L', '91700000-0000-0000-0000-0000000000' || p_rid) FROM t WHERE t.oid = p_oid AND has_restaurant),
    (SELECT format('%I = %L', attname, '91700000-0000-0000-0000-0000000000' || CASE p_rid WHEN 'a1' THEN 'c1' ELSE 'c2' END)
     FROM pg_attribute WHERE attrelid = p_oid AND attnum > 0 AND NOT attisdropped AND atttypid = 'uuid'::regtype
       AND attname !~ '(user|created_by|owner|requested_by|uploaded_by)' ORDER BY attnum LIMIT 1)) $$;
CREATE FUNCTION pg_temp.results() RETURNS TABLE (name text, reads text, reads_own text, deletes text, updates text, inserts text)
LANGUAGE sql AS $$
  SELECT t.name,
         pg_temp.try(format('SELECT 1 FROM public.%I WHERE %s', t.name, w.a)),
         pg_temp.try(format('SELECT 1 FROM public.%I WHERE %s', t.name, w.b)),
         pg_temp.try(format('DELETE FROM public.%I WHERE %s', t.name, w.a)),
         pg_temp.try(format('UPDATE public.%I SET %s WHERE %s', t.name, w.a, w.a)),
         pg_temp.try(format('INSERT INTO public.%I (%s) VALUES (%L)', t.name, split_part(w.a, ' = ', 1), trim(both '''' FROM split_part(w.a, ' = ', 2))))
  FROM t CROSS JOIN LATERAL (SELECT pg_temp.row_of(t.oid, 'a1') AS a, pg_temp.row_of(t.oid, 'b1') AS b) w
  WHERE w.a IS NOT NULL $$;
CREATE TEMP TABLE result AS SELECT * FROM pg_temp.results();

SELECT cmp_ok((SELECT count(*) FROM result)::int, '>=', 190, 'the test tries each table');
-- A new table is not in this list. Then the preparer must not read it.
SELECT is((SELECT string_agg(name, ' ' ORDER BY name) FROM result WHERE reads <> '0' AND name NOT IN (
    'amortization_schedules','asset_depreciation_schedule','asset_photos','asset_purchases','assets','bank_account_balances',
    'bank_reconciliation_lines','bank_reconciliations','bank_statement_lines','bank_statement_uploads','bank_transaction_splits',
    'bank_transactions','categorization_rules','chart_of_accounts','connected_banks','fiscal_periods','journal_entries',
    'journal_entry_lines','ledger_account_roles','ledger_export_layouts','ledger_history','ledger_occurrences',
    'ledger_segment_choices','ledger_segment_items','ledger_segments','loan_disbursements','loan_payments','loans',
    'monthly_entry_settings','recurring_journal_entries','suppliers','tax_line_map','tax_package_pages','tax_packages',
    'transaction_reclassifications',
    -- the own profile, the own log, and a list of units with no restaurant
    'profiles','rate_limit_log','unit_conversions')),
  NULL, 'the tax preparer reads only the tables of the books');
SELECT is((SELECT count(*) FROM result WHERE name IN ('journal_entries','journal_entry_lines','chart_of_accounts','bank_transactions','assets','loans','fiscal_periods','ledger_history') AND reads = '1')::int,
  8, 'the tax preparer reads the books');
SELECT is((SELECT string_agg(c.relname || '.' || a.attname, ' ') FROM result r JOIN pg_class c ON c.oid = ('public.' || quote_ident(r.name))::regclass
           JOIN pg_attribute a ON a.attrelid = c.oid WHERE r.reads <> '0' AND a.attnum > 0 AND a.attname ~* '(encrypted|secret|token|api_key|password|pin_hash|ssn|wage|hourly)'),
  NULL, 'no table that the tax preparer reads has a secret or a wage');
SELECT is((SELECT string_agg(name || ' ' || deletes, ', ') FROM result WHERE deletes <> '0'), NULL, 'the tax preparer deletes no row');
SELECT is((SELECT string_agg(name || ' ' || updates, ', ') FROM result WHERE updates <> '0' AND name <> 'profiles'), NULL, 'the tax preparer changes no row, except the own profile');
SELECT is((SELECT string_agg(name || ' ' || inserts, ', ') FROM result WHERE inserts <> '0'), NULL, 'the tax preparer adds no row');
SELECT is(pg_temp.try($$UPDATE restaurants SET name = 'x' WHERE id = '91700000-0000-0000-0000-0000000000a1'$$), '0', 'the tax preparer cannot change the restaurant');
SELECT is(pg_temp.try($$UPDATE user_restaurants SET role = 'owner' WHERE restaurant_id = '91700000-0000-0000-0000-0000000000a1'$$), '0', 'the tax preparer cannot change a role');

-- The profiles, the view of the employees and the files
INSERT INTO profiles (user_id, email) VALUES ('91700000-0000-0000-0000-000000000001', 'tables-owner@example.com');
SELECT is(pg_temp.try($$SELECT 1 FROM profiles WHERE user_id = '91700000-0000-0000-0000-000000000001'$$), '0', 'the tax preparer does not read the profile of a team member');
SELECT is((SELECT string_agg(c.relname || ' ' || v.reads, ', ') FROM pg_class c
           CROSS JOIN LATERAL (SELECT pg_temp.try(format('SELECT 1 FROM public.%I WHERE restaurant_id = %L', c.relname, '91700000-0000-0000-0000-0000000000a1')) AS reads) v
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v' AND v.reads <> '0'
             AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'restaurant_id')),
  NULL, 'the tax preparer reads no view with the data of the restaurant');
INSERT INTO storage.objects (bucket_id, name)
SELECT b.id, '91700000-0000-0000-0000-0000000000' || r || '/test.png' FROM storage.buckets b CROSS JOIN unnest(ARRAY['a1','b1']) r;
SELECT is(pg_temp.try($$SELECT 1 FROM storage.objects WHERE name LIKE '91700000-0000-0000-0000-0000000000a1/%'$$), '0', 'the tax preparer reads no file of the restaurant');
SELECT cmp_ok(pg_temp.try($$SELECT 1 FROM storage.objects WHERE name LIKE '91700000-0000-0000-0000-0000000000b1/%'$$)::int, '>=', 4, 'the same user reads the files of the own restaurant');

-- Each function that a signed-in user can call. A function with the rights of the
-- caller uses the table rules above. A function with the rights of its owner
-- must refuse the tax preparer, or be in the list below.
CREATE FUNCTION pg_temp.call_sql(p_oid oid) RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT string_agg(x::text, '';'') FROM %s(%s) x', p.oid::regproc, string_agg(CASE WHEN a.name <> '' THEN quote_ident(a.name) || ' => ' ELSE '' END || (CASE
      WHEN a.typ = 'uuid[]'::regtype THEN '''{91700000-0000-0000-0000-0000000000c1}''::uuid[]'
      WHEN a.typ = 'uuid'::regtype THEN quote_literal('91700000-0000-0000-0000-0000000000' || CASE
        WHEN a.name ~ 'restaurant' THEN 'a1' WHEN a.name ~ '(user_id|_by)$' THEN '02' ELSE 'c1' END) || '::uuid'
      WHEN a.typ = 'date'::regtype THEN CASE WHEN a.name ~ 'end' THEN '''2025-01-31''::date' ELSE '''2025-01-01''::date' END
      WHEN a.typ = 'timestamptz'::regtype THEN CASE WHEN a.name ~ 'end' THEN '''2025-01-31''::timestamptz' ELSE '''2025-01-01''::timestamptz' END
      WHEN a.typ = 'jsonb'::regtype THEN '''[{}]''::jsonb'
      WHEN a.typ = 'boolean'::regtype THEN 'true'
      WHEN a.name = 'p_action' THEN '''approved'''
      WHEN a.name IN ('p_routing', 'p_account') THEN '''123456789'''
      WHEN a.typ = 'text'::regtype THEN '''a1'''
      WHEN a.typ IN ('numeric'::regtype, 'integer'::regtype) THEN '1'
      ELSE 'NULL::' || format_type(a.typ, NULL) END), ', ' ORDER BY a.i) FILTER (WHERE a.i IS NOT NULL))
  FROM pg_proc p
  LEFT JOIN LATERAL unnest(p.proargnames[1:p.pronargs], p.proargtypes::oid[]) WITH ORDINALITY a(name, typ, i)
    ON a.i <= p.pronargs - p.pronargdefaults OR a.name ~ 'restaurant_id$'
  WHERE p.oid = p_oid GROUP BY p.oid $$;
CREATE FUNCTION pg_temp.rows_written() RETURNS bigint LANGUAGE sql AS $$
  SELECT COALESCE(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint FROM pg_stat_xact_user_tables WHERE schemaname IN ('public', 'auth', 'storage') $$;
CREATE FUNCTION pg_temp.call(q text, OUT v text, OUT written bigint) LANGUAGE plpgsql AS $$
DECLARE v_before bigint := pg_temp.rows_written();
BEGIN
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE q INTO v;
    v := 'ok ' || COALESCE(v, '');
    written := pg_temp.rows_written() - v_before;
    RAISE EXCEPTION USING ERRCODE = 'PT999';
  EXCEPTION WHEN SQLSTATE 'PT999' THEN NULL; WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
  END;
  EXECUTE 'SET LOCAL ROLE postgres';
END $$;
-- First the list, then the calls. In one statement the planner can call a function that is not in the list.
CREATE TEMP TABLE callable AS
SELECT p.oid, p.proname::text AS name, p.oid::regprocedure::text AS f, p.prosecdef
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.prorettype <> 'trigger'::regtype
  AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e');
CREATE TEMP TABLE called AS
SELECT p.name, p.f, p.prosecdef, c.v AS result, c.written
FROM callable p CROSS JOIN LATERAL pg_temp.call(pg_temp.call_sql(p.oid)) c;
SELECT cmp_ok((SELECT count(*) FROM called WHERE prosecdef)::int, '>=', 240, 'the test calls each function');
SELECT is((SELECT string_agg(f || ' -> ' || left(result, 90), E'\n' ORDER BY f) FROM called
  WHERE prosecdef AND result !~* '(42501|unauthorized|not authorized|permission denied|access denied|^P0001.* caller lacks)'
    AND name NOT IN (
    -- the books
    'calculate_asset_depreciation', 'check_reconciliation_boundary', 'count_assets_due', 'count_bank_transactions_for_review', 'create_tax_package',
    'get_account_subtypes', 'get_accumulated_depreciation_purchases', 'get_adjusted_trial_balance', 'get_amortization_schedules',
    'get_asset_disposal_entries', 'get_asset_ledger_status', 'get_asset_register', 'get_balance_sheet', 'get_bank_reconciliation', 'get_card_deposits_to_check', 'count_deposits_in_sales_accounts', 'get_sales_posting_sources',
    'get_bank_feed_changes', 'get_old_pending_bank_lines', 'get_cash_flow_metrics', 'get_cash_flow_statement', 'get_close_checklist', 'get_close_months', 'get_deposits_categorized_as_sales', 'get_financial_statements', 'get_focus_repeated_checks', 'get_toast_refund_differences',
    'get_franchise_export', 'get_general_ledger', 'get_income_statement', 'get_income_statement_by_segment',
    'get_income_statement_by_segment_json', 'get_ledger_expense_health', 'get_ledger_history', 'get_loan_activity',
    'get_loan_payment_candidates', 'get_loans', 'get_monthly_entries', 'get_monthly_entry_summary', 'get_open_bank_transfers', 'get_pos_tender_names', 'suggest_sales_posting_accounts',
    'get_opening_balance_overlap', 'get_pass_through_totals', 'get_possible_duplicate_bank_lines', 'get_reconciliation_accounts',
    'get_reconciliation_changes', 'get_revenue_by_account', 'get_sales_tax_differences', 'get_sales_tax_report',
    'get_segment_export', 'get_segment_export_json', 'get_tax_line_report', 'get_tax_package_changes', 'get_transaction_segments',
    'get_trial_balance', 'get_uncategorized_bank_summary', 'get_uncovered_bank_patterns', 'preview_bank_ledger_repair',
    'preview_transfer_clearing_repair', 'search_bank_lines', 'set_tax_line', 'suggest_bank_transfers',
    'suggest_loan_payment_split', 'suggest_supplier_for_payee',
    -- the own account, the subscription and the checks that other rules use
    'accept_my_invitation', 'caller_is_kiosk_service_account', 'caller_may_invite', 'create_restaurant_with_owner',
    'deposit_match_link_is_same_tenant', 'get_current_employee_id', 'get_effective_subscription_tier',
    'get_my_pending_invitations', 'get_owner_restaurant_count', 'has_subscription_feature', 'hash_invitation_token',
    'is_current_user_employee', 'is_restaurant_owner', 'refuse_tax_preparer', 'shares_restaurant_beyond_tax_role',
    'tax_preparer_restaurant_ids', 'user_has_capability', 'user_has_restaurant_access', 'user_has_role', 'user_is_collaborator',
    'user_is_internal_team', 'verify_employee_can_login',
    -- no row for this role: the checks below show it
    'get_my_trade_pickup_findings', 'get_trade_pickup_refusals', 'get_users_by_ids'
    )), NULL, 'each other function with the rights of its owner refuses the tax preparer');
SELECT is((SELECT string_agg(name || result, ' ') FROM called WHERE name IN ('get_my_trade_pickup_findings', 'get_trade_pickup_refusals', 'get_users_by_ids') AND result <> 'ok '),
  NULL, 'the lists of trades and of team members are empty');
SELECT is((SELECT string_agg(f || ' ' || written, ', ' ORDER BY f) FROM called WHERE written > 0 AND name NOT IN ('set_tax_line', 'create_restaurant_with_owner')),
  NULL, 'the tax preparer writes no row with a function, except a tax line and a restaurant of their own');

-- The rules of this role change nothing in a restaurant where the user has a different role.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT polname, polrelid::regclass AS tab FROM pg_policy WHERE polname LIKE 'tax_preparer_%' AND polrelid <> 'storage.objects'::regclass LOOP
    EXECUTE format('DROP POLICY %I ON %s', r.polname, r.tab);
  END LOOP;
END $$;
SELECT is((SELECT string_agg(n.name, ', ') FROM pg_temp.results() n JOIN result o USING (name) WHERE n.reads_own IS DISTINCT FROM o.reads_own),
  NULL, 'the owner of the other restaurant reads the same rows with and without these rules');

SELECT * FROM finish();
ROLLBACK;
