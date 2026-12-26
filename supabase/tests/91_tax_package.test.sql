-- The stored tax package. Criteria 1, 2, 4, 5 and 7 of docs/accounting/packages/11-tax-package.md.
BEGIN;
SELECT plan(58);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('91500000-0000-0000-0000-000000000001', 'package-owner@example.com'),
  ('91500000-0000-0000-0000-000000000002', 'package-preparer@example.com'),
  ('91500000-0000-0000-0000-000000000003', 'package-staff@example.com'),
  ('91500000-0000-0000-0000-000000000004', 'package-outsider@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('91500000-0000-0000-0000-0000000000a1', 'package A'), ('91500000-0000-0000-0000-0000000000b1', 'package B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91500000-0000-0000-0000-000000000001', '91500000-0000-0000-0000-0000000000a1', 'owner'),
  ('91500000-0000-0000-0000-000000000002', '91500000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer'),
  ('91500000-0000-0000-0000-000000000003', '91500000-0000-0000-0000-0000000000a1', 'staff'),
  ('91500000-0000-0000-0000-000000000004', '91500000-0000-0000-0000-0000000000b1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('91500000-0000-0000-0000-00000000ac01', '91500000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('91500000-0000-0000-0000-00000000ac02', '91500000-0000-0000-0000-0000000000a1', '2290', 'Sales Tax', 'liability', 'other_current_liabilities', 'credit'),
  ('91500000-0000-0000-0000-00000000ac03', '91500000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'food_sales', 'credit'),
  ('91500000-0000-0000-0000-00000000ac04', '91500000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('91500000-0000-0000-0000-00000000ac05', '91500000-0000-0000-0000-0000000000a1', '6500', 'Tax Advice', 'expense', 'professional_fees', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
CREATE FUNCTION pg_temp.act_as(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', '91500000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
-- A debit to one account and a credit to the other
CREATE FUNCTION pg_temp.post(d date, dr text, cr text, amt numeric, key text, kind text DEFAULT 'standard') RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('91500000-0000-0000-0000-0000000000a1', d, key, jsonb_build_array(
    jsonb_build_object('account_id', '91500000-0000-0000-0000-00000000' || dr, 'debit', amt, 'credit', 0),
    jsonb_build_object('account_id', '91500000-0000-0000-0000-00000000' || cr, 'debit', 0, 'credit', amt)),
    'test', NULL, key, 'user', kind) $$;
SELECT pg_temp.act_as(1);
SELECT pg_temp.post('2025-03-05', 'ac01', 'ac03', 1000, 'sales');
SELECT pg_temp.post('2025-03-05', 'ac01', 'ac02', 82.50, 'tax');
SELECT pg_temp.post('2024-12-31', 'ac04', 'ac01', 20, 'old adjustment', 'adjusting');
SELECT pg_temp.post('2025-12-31', 'ac05', 'ac01', 300, 'accountant fee', 'adjusting');
SELECT pg_temp.post('2025-12-31', 'ac04', 'ac01', 45, 'wrong adjustment', 'adjusting');
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_key = 'wrong adjustment' AND reverses_entry_id IS NULL
  AND restaurant_id = '91500000-0000-0000-0000-0000000000a1'), 'test');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('91500000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '91500000-0000-0000-0000-00000000ac02');
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, quantity, salvage_value, useful_life_months, accumulated_depreciation) VALUES
  ('91500000-0000-0000-0000-0000000000f1', '91500000-0000-0000-0000-0000000000a1', 'Test Oven', 'Kitchen Equipment', '2024-07-01', 1200, 1200, 1, 0, 12, 1200),
  ('91500000-0000-0000-0000-0000000000f2', '91500000-0000-0000-0000-0000000000a1', 'Next Year Mixer', 'Kitchen Equipment', '2026-02-01', 500, 500, 1, 0, 12, 0);
INSERT INTO asset_depreciation_schedule (asset_id, restaurant_id, period_start_date, period_end_date, depreciation_amount, accumulated_after, net_book_value) VALUES
  ('91500000-0000-0000-0000-0000000000f1', '91500000-0000-0000-0000-0000000000a1', '2024-07-01', '2024-12-31', 600, 600, 600),
  ('91500000-0000-0000-0000-0000000000f1', '91500000-0000-0000-0000-0000000000a1', '2025-01-01', '2025-05-31', 500, 1100, 100),
  ('91500000-0000-0000-0000-0000000000f1', '91500000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31', 100, 1200, 0);

INSERT INTO assets (restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, quantity, salvage_value, useful_life_months, status, disposal_date) VALUES
  ('91500000-0000-0000-0000-0000000000a1', 'Sold Fryer', 'Kitchen Equipment', '2024-01-01', 800, 800, 1, 0, 60, 'disposed', '2025-06-30');
-- Depreciation from before the first month in the app. The schedule does not have it.
INSERT INTO assets (restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, quantity, salvage_value, useful_life_months, accumulated_depreciation) VALUES
  ('91500000-0000-0000-0000-0000000000a1', 'Old Walk-in', 'Kitchen Equipment', '2022-01-01', 6000, 6000, 1, 0, 60, 2400);

SELECT pg_temp.act_as(2);
CREATE TEMP TABLE p AS SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') AS id;
GRANT SELECT ON p TO authenticated;
CREATE FUNCTION pg_temp.rows(s text) RETURNS SETOF jsonb LANGUAGE sql AS $$
  SELECT r.v FROM tax_package_pages g CROSS JOIN LATERAL jsonb_array_elements(g.rows) WITH ORDINALITY r(v, n)
  WHERE g.package_id = (SELECT id FROM p) AND g.section = s ORDER BY g.page, r.n $$;

SELECT is((SELECT string_agg(m->>'section', ' ' ORDER BY n) FROM tax_packages t, jsonb_array_elements(t.manifest) WITH ORDINALITY x(m, n) WHERE t.id = (SELECT id FROM p)),
  'adjusted_trial_balance trial_balance income_statement balance_sheet cash_flow general_ledger sales_tax tax_lines equipment loans bank_reconciliations',
  'the manifest names each section in order');
SELECT is((SELECT count(*) FROM tax_packages t, jsonb_array_elements(t.manifest) m WHERE t.id = (SELECT id FROM p)
    AND ((m->>'page_count')::int <> (SELECT count(*) FROM tax_package_pages g WHERE g.package_id = t.id AND g.section = m->>'section')
      OR (m->>'row_count')::int <> (SELECT count(*) FROM pg_temp.rows(m->>'section'))))::int, 0, 'the manifest has the correct page and row counts');

-- Each stored section equals the report that the page calls
SELECT results_eq($$SELECT * FROM pg_temp.rows('adjusted_trial_balance')$$, $$SELECT to_jsonb(r) FROM get_adjusted_trial_balance('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') r$$, 'section adjusted_trial_balance equals the report');
SELECT results_eq($$SELECT * FROM pg_temp.rows('trial_balance')$$, $$SELECT to_jsonb(r) FROM get_trial_balance('91500000-0000-0000-0000-0000000000a1','2025-12-31') r$$, 'section trial_balance equals the report');
SELECT results_eq($$SELECT * FROM pg_temp.rows('income_statement')$$, $$SELECT to_jsonb(r) FROM get_income_statement('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') r$$, 'section income_statement equals the report');
SELECT results_eq($$SELECT * FROM pg_temp.rows('balance_sheet')$$, $$SELECT to_jsonb(r) FROM get_balance_sheet('91500000-0000-0000-0000-0000000000a1','2025-12-31') r$$, 'section balance_sheet equals the report');
SELECT results_eq($$SELECT * FROM pg_temp.rows('cash_flow')$$, $$SELECT to_jsonb(r) FROM get_cash_flow_statement('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') r$$, 'section cash_flow equals the report');
SELECT results_eq($$SELECT * FROM pg_temp.rows('general_ledger')$$, $$SELECT to_jsonb(r) FROM get_general_ledger('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31', NULL, 1000, 0) r$$, 'section general_ledger equals the report');
SELECT results_eq($$SELECT * FROM pg_temp.rows('sales_tax')$$, $$SELECT to_jsonb(r) FROM get_sales_tax_report('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') r$$, 'section sales_tax equals the report');
SELECT results_eq($$SELECT * FROM pg_temp.rows('tax_lines')$$, $$SELECT to_jsonb(r) FROM get_tax_line_report('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') r$$, 'section tax_lines equals the report');

-- The statements page reads get_financial_statements
SELECT is((SELECT jsonb_build_object('i', (SELECT jsonb_agg(r) FROM pg_temp.rows('income_statement') r), 'b', (SELECT jsonb_agg(r) FROM pg_temp.rows('balance_sheet') r),
    'c', (SELECT jsonb_agg(r) FROM pg_temp.rows('cash_flow') r), 't', (SELECT jsonb_object_agg(r->>'account_name', r) FROM pg_temp.rows('trial_balance') r))),
  (SELECT jsonb_build_object('i', f->'income_statement', 'b', f->'balance_sheet', 'c', f->'cash_flow', 't', (SELECT jsonb_object_agg(r->>'account_name', r) FROM jsonb_array_elements(f->'trial_balance'->'accounts') r))
   FROM get_financial_statements('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') f), 'the four statements equal the statements page');

-- Equipment at the end of the year, not at the current day
SELECT is((SELECT count(*) FROM pg_temp.rows('equipment') r WHERE r->>'line_type' = 'asset')::int, 3, 'equipment from the next year is not in the list');
SELECT is((SELECT concat_ws('|', round((r->>'purchase_cost')::numeric, 2), round((r->>'depreciation_in_period')::numeric, 2), round((r->>'accumulated_depreciation')::numeric, 2), round((r->>'net_book_value')::numeric, 2))
  FROM pg_temp.rows('equipment') r WHERE r->>'asset_name' = 'Test Oven'), '1200.00|500.00|1100.00|100.00', 'the depreciation is the sum of the schedule up to the end of the year');

SELECT is((SELECT concat_ws('|', r->>'disposal_date', round((r->>'depreciation_in_period')::numeric, 2), round((r->>'net_book_value')::numeric, 2)) FROM pg_temp.rows('equipment') r WHERE r->>'asset_name' = 'Sold Fryer'),
  '2025-06-30|0.00|0.00', 'equipment that the restaurant disposed of has no book value');
SELECT is((SELECT concat_ws('|', round((r->>'depreciation_in_period')::numeric, 2), round((r->>'accumulated_depreciation')::numeric, 2), round((r->>'net_book_value')::numeric, 2)) FROM pg_temp.rows('equipment') r WHERE r->>'asset_name' = 'Old Walk-in'),
  '0.00|2400.00|3600.00', 'the depreciation from before the app is in the total to date, and not in the period');
SELECT is((SELECT string_agg(g.asset_name, ', ') FROM get_asset_register('91500000-0000-0000-0000-0000000000a1', '2025-12-31') g
  FULL JOIN (SELECT r FROM pg_temp.rows('equipment') r WHERE r->>'line_type' = 'asset') p ON (p.r->>'asset_id')::uuid = g.asset_id
  WHERE (g.cost, g.accumulated_depreciation, CASE WHEN g.is_disposed THEN 0 ELSE g.net_value END)
    IS DISTINCT FROM ((p.r->>'purchase_cost')::numeric, (p.r->>'accumulated_depreciation')::numeric, (p.r->>'net_book_value')::numeric)),
  NULL, 'the equipment section and the asset register agree');

-- Not available
SELECT is((SELECT count(*) FROM tax_packages t, jsonb_array_elements(t.manifest) m WHERE t.id = (SELECT id FROM p) AND m->>'section' IN ('loans','bank_reconciliations'))::int, 2, 'loans and bank reconciliations are in the manifest');
SELECT is((SELECT count(*) FROM tax_packages t, jsonb_array_elements(t.manifest) m WHERE t.id = (SELECT id FROM p) AND m->>'status' = 'not_available' AND COALESCE(m->>'reason','') = '')::int, 0, 'each section that is not available has a reason');

-- One snapshot: the build is one statement, and each function that it reads is STABLE
SELECT is((WITH RECURSIVE f AS (
    SELECT oid, proname, prosrc, provolatile FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prokind = 'f'
  ), t AS (
    SELECT * FROM f WHERE proname = 'tax_package_build'
    UNION SELECT f.* FROM t JOIN f ON t.prosrc ~ ('\m' || f.proname || '\s*\(')
  ) SELECT string_agg(proname, ' ' ORDER BY proname) FROM t WHERE provolatile = 'v'), NULL, 'each function that the build reads is STABLE, at each level');
SELECT is((SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('tax_package_build','tax_package_loans','tax_package_reconciliations','tax_package_equipment'))::int, 4, 'the build has these functions');

-- The change mark
SELECT is(get_tax_package_changes((SELECT id FROM p)), 0, 'a new package has no later changes');
SELECT pg_temp.act_as(1);
SELECT pg_temp.post('2025-06-01', 'ac04', 'ac01', 10, 'late');
SELECT is(get_tax_package_changes((SELECT id FROM p)), 1, 'a new entry makes the package old');
SELECT pg_temp.post('2026-02-01', 'ac04', 'ac01', 10, 'next year');
SELECT is(get_tax_package_changes((SELECT id FROM p)), 1, 'an entry after the period does not count');
SELECT set_tax_line('91500000-0000-0000-0000-0000000000a1','91500000-0000-0000-0000-00000000ac04','Line 26');
SELECT is(get_tax_package_changes((SELECT id FROM p)), 2, 'a new tax line counts');
SELECT is((SELECT count(*) FROM pg_temp.rows('general_ledger') r WHERE r->>'description' = 'late')::int, 0, 'a new entry does not change the stored package');

-- The app keeps the 5 newest packages. In a test, all packages have the same now().
SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') FROM generate_series(1, 6);
SELECT is((SELECT count(*) FROM tax_packages WHERE restaurant_id = '91500000-0000-0000-0000-0000000000a1')::int, 5, 'the app keeps the 5 newest packages');
SELECT is((SELECT count(*) FROM tax_package_pages WHERE package_id = (SELECT id FROM p))::int, 0, 'the pages go with the oldest package');

-- A ledger of more than one page: the report function gives 1,000 rows at most
INSERT INTO journal_entries (restaurant_id, entry_number, entry_date, description, reference_type, total_debit, total_credit)
  SELECT '91500000-0000-0000-0000-0000000000a1', 'BIG-' || g, '2025-07-01', 'Big', 'test', 1, 1 FROM generate_series(1, 1200) g;
INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount)
  SELECT e.id, a.id, a.d, a.c FROM journal_entries e CROSS JOIN (VALUES ('91500000-0000-0000-0000-00000000ac01'::uuid, 1, 0), ('91500000-0000-0000-0000-00000000ac03'::uuid, 0, 1)) a(id, d, c)
  WHERE e.restaurant_id = '91500000-0000-0000-0000-0000000000a1' AND e.description = 'Big';
-- A new database has no statistics, so the plan of the ledger report is very slow.
-- Autovacuum does this in production.
ANALYZE journal_entries;
ANALYZE journal_entry_lines;
CREATE TEMP TABLE big AS SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') AS id;
SELECT is((SELECT count(DISTINCT r->>'line_id') FROM tax_package_pages g, jsonb_array_elements(g.rows) r WHERE g.package_id = (SELECT id FROM big) AND g.section = 'general_ledger'),
  (SELECT count(*) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.restaurant_id = '91500000-0000-0000-0000-0000000000a1' AND e.entry_date BETWEEN '2025-01-01' AND '2025-12-31'),
  'the package has each line of a ledger with more than 1,000 lines');
SELECT is((SELECT (r->>'running_balance')::numeric FROM tax_package_pages g, jsonb_array_elements(g.rows) WITH ORDINALITY x(r, n) WHERE g.package_id = (SELECT id FROM big) AND g.section = 'general_ledger' AND r->>'account_code' = '1000' ORDER BY g.page DESC, n DESC LIMIT 1),
  (SELECT debit_balance - credit_balance FROM get_trial_balance('91500000-0000-0000-0000-0000000000a1','2025-12-31') WHERE account_code = '1000'), 'the last balance of an account in the ledger equals the trial balance');

-- Packages of a different year, and the lock
SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2024-01-01','2024-12-31');
SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') FROM generate_series(1, 6);
SELECT is((SELECT count(*) FROM tax_packages WHERE restaurant_id = '91500000-0000-0000-0000-0000000000a1' AND period_start = '2024-01-01')::int, 1, 'packages of 2025 do not delete the package of 2024');
SELECT is((SELECT count(*) FROM tax_packages WHERE restaurant_id = '91500000-0000-0000-0000-0000000000a1' AND period_start = '2025-01-01')::int, 5, 'the app keeps 5 for each year');
CREATE TEMP TABLE locked AS SELECT id FROM tax_packages WHERE restaurant_id = '91500000-0000-0000-0000-0000000000a1' AND period_start = '2025-01-01' ORDER BY package_number LIMIT 1;
SELECT lives_ok($$SELECT set_tax_package_lock((SELECT id FROM locked), true)$$, 'an owner locks a package');
SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') FROM generate_series(1, 6);
SELECT is((SELECT count(*) FROM tax_packages WHERE id = (SELECT id FROM locked))::int, 1, 'a locked package stays');
SELECT is((SELECT count(*) FROM tax_packages WHERE restaurant_id = '91500000-0000-0000-0000-0000000000a1' AND period_start = '2025-01-01' AND locked_at IS NULL)::int, 5, 'and the app keeps 5 other packages');
SELECT is((SELECT count(*) FROM ledger_history WHERE event_type = 'tax_package_locked' AND entity_id = (SELECT id FROM locked))::int, 1, 'the lock is in the history');
SELECT pg_temp.act_as(2);
SELECT throws_ok($$SELECT set_tax_package_lock((SELECT id FROM locked), false)$$, '42501', NULL, 'a tax preparer cannot unlock a package');
SELECT pg_temp.act_as(1);

-- The closed months
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('91500000-0000-0000-0000-0000000000a1', '2024-01-01', '2024-01-31', true, now()), ('91500000-0000-0000-0000-0000000000a1', '2024-02-01', '2024-02-29', false, NULL),
  ('91500000-0000-0000-0000-0000000000a1', '2024-03-01', '2024-03-15', true, now()), ('91500000-0000-0000-0000-0000000000a1', '2024-04-01', '2024-04-15', true, now()), ('91500000-0000-0000-0000-0000000000a1', '2024-04-16', '2024-04-30', true, now());
CREATE TEMP TABLE y24 AS SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2024-01-01','2024-12-31') AS id;
SELECT is((SELECT jsonb_array_length(months) FROM tax_packages WHERE id = (SELECT id FROM y24)), 12, 'the package has the state of each month');
SELECT is((SELECT string_agg(m->>'month', ',' ORDER BY m->>'month') FROM tax_packages, jsonb_array_elements(months) m WHERE id = (SELECT id FROM y24) AND (m->>'is_closed')::boolean), '2024-01,2024-04', 'a month is closed when each day is closed');
SELECT ok((SELECT is_period_over FROM tax_packages WHERE id = (SELECT id FROM y24)), 'the year 2024 is over');
CREATE TEMP TABLE next_year AS SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1', make_date(extract(year FROM now())::int + 1, 1, 1), make_date(extract(year FROM now())::int + 1, 12, 31)) AS id;
SELECT ok(NOT (SELECT is_period_over FROM tax_packages WHERE id = (SELECT id FROM next_year)), 'the next year is not over');

-- A change of an account changes the package
CREATE TEMP TABLE acc AS SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') AS id;
UPDATE chart_of_accounts SET current_balance = current_balance + 1 WHERE id = '91500000-0000-0000-0000-00000000ac04';
SELECT is(get_tax_package_changes((SELECT id FROM acc)), 0, 'a new cached balance is not a change');
UPDATE chart_of_accounts SET account_name = 'Kitchen Supplies' WHERE id = '91500000-0000-0000-0000-00000000ac04';
SELECT is(get_tax_package_changes((SELECT id FROM acc)), 1, 'a new account name is a change');
UPDATE chart_of_accounts SET account_type = 'cogs', account_subtype = 'cost_of_goods_sold' WHERE id = '91500000-0000-0000-0000-00000000ac05';
SELECT is(get_tax_package_changes((SELECT id FROM acc)), 2, 'a new account type is a change');

-- A user with the package and no view:transactions
INSERT INTO roles (id, restaurant_id, name, flavor, builtin) VALUES ('91500000-0000-0000-0000-0000000000e1', '91500000-0000-0000-0000-0000000000a1', 'Package Reader', 'collaborator', false);
INSERT INTO role_areas (role_id, area_key, level) VALUES ('91500000-0000-0000-0000-0000000000e1', 'tax_package', 'view'), ('91500000-0000-0000-0000-0000000000e1', 'financial_statements', 'view');
INSERT INTO auth.users (id, email) VALUES ('91500000-0000-0000-0000-000000000005', 'package-reader@example.com');
INSERT INTO user_restaurants (user_id, restaurant_id, role, role_id) VALUES ('91500000-0000-0000-0000-000000000005', '91500000-0000-0000-0000-0000000000a1', 'collaborator_custom', '91500000-0000-0000-0000-0000000000e1')
  ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role, role_id = EXCLUDED.role_id;
GRANT SELECT ON acc TO authenticated;
SELECT pg_temp.act_as(5);
SET LOCAL ROLE authenticated;
SELECT is((SELECT string_agg(section, ' ' ORDER BY section) FROM tax_package_pages WHERE package_id = (SELECT id FROM acc) AND section IN ('equipment','loans','bank_reconciliations','trial_balance')), 'trial_balance', 'a user with no view:transactions and no view:assets does not read the loans and the reconciliations');
SET LOCAL ROLE postgres;
SELECT pg_temp.act_as(1);

-- Arguments and access
SELECT throws_ok($$SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-12-31','2025-01-01')$$, '22023', NULL, 'the end cannot be before the start');
SELECT throws_ok($$SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2023-01-01','2025-12-31')$$, '22023', NULL, 'a period of more than one year is refused');
SELECT throws_ok($$SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-04-01','2026-03-31')$$, '22023', 'A tax package is for one calendar year, January 1 to December 31', 'a year that does not start in January is refused');
SELECT throws_ok($$SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-06-30')$$, '22023', NULL, 'a part of a year is refused');
SELECT pg_temp.act_as(3);
SELECT throws_ok($$SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')$$, '42501', NULL, 'a staff member cannot make a package');
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*) FROM tax_packages) + (SELECT count(*) FROM tax_package_pages), 0::bigint, 'a staff member reads no package');
SELECT pg_temp.act_as(4);
SELECT throws_ok($$SELECT create_tax_package('91500000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')$$, '42501', NULL, 'a user of a different restaurant cannot make a package');
SELECT is((SELECT count(*) FROM tax_packages) + (SELECT count(*) FROM tax_package_pages), 0::bigint, 'a user of a different restaurant reads no package');
SELECT pg_temp.act_as(2);
SELECT cmp_ok((SELECT count(*) FROM tax_packages), '>=', 5::bigint, 'the tax preparer reads the packages');
SELECT cmp_ok((SELECT count(*) FROM tax_package_pages), '>=', 55::bigint, 'the tax preparer reads the pages');
SELECT throws_ok($$DELETE FROM tax_packages$$, '42501', NULL, 'a client cannot delete a package');
SELECT throws_ok($$UPDATE tax_package_pages SET rows = '[]'$$, '42501', NULL, 'a client cannot change a stored page');
SET LOCAL ROLE postgres;
SELECT ok(NOT has_function_privilege('anon', 'create_tax_package(uuid,date,date)', 'EXECUTE') AND NOT has_function_privilege('anon', 'get_tax_package_changes(uuid)', 'EXECUTE')
  AND NOT has_table_privilege('anon', 'tax_packages', 'SELECT') AND NOT has_table_privilege('anon', 'tax_package_pages', 'SELECT'), 'an anonymous caller is refused');
SELECT ok(NOT has_function_privilege('authenticated', 'tax_package_build(uuid,date,date)', 'EXECUTE'), 'a client cannot call the build directly');
SELECT * FROM finish();
ROLLBACK;
