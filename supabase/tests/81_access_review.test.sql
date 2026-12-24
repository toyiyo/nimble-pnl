-- Tests for the access review of package 1.
-- Design: docs/accounting/packages/01-ledger.md. Invented data only.
BEGIN;
SELECT plan(52);
SET LOCAL role TO postgres;
-- u('101') is the test id 8f000000-0000-0000-0000-000000000101.
CREATE FUNCTION pg_temp.u(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('8f000000-0000-0000-0000-' || lpad(k, 12, '0'))::uuid $$;

INSERT INTO auth.users (id, email) VALUES
  (pg_temp.u('1'), 'owner-8f@example.com'), (pg_temp.u('2'), 'outsider-8f@example.com'), (pg_temp.u('3'), 'staff-8f@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.u('a1'), 'Ledger Test A 8f', 'America/Chicago'), (pg_temp.u('b1'), 'Ledger Test B 8f', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  (pg_temp.u('1'), pg_temp.u('a1'), 'owner'), (pg_temp.u('2'), pg_temp.u('b1'), 'owner'), (pg_temp.u('3'), pg_temp.u('a1'), 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.u('ac01'), pg_temp.u('a1'), '1000', 'Cash', 'asset', 'cash', 'debit'),
  (pg_temp.u('ac02'), pg_temp.u('a1'), '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  (pg_temp.u('ac03'), pg_temp.u('a1'), '3000', 'Owner Equity', 'equity', 'owners_equity', 'credit'),
  (pg_temp.u('ac06'), pg_temp.u('a1'), '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.u('ac07'), pg_temp.u('a1'), '6010', 'Repairs', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.u('ac08'), pg_temp.u('a1'), '6020', 'Cleaning', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.u('ac09'), pg_temp.u('a1'), '1590', 'Accumulated Depreciation', 'asset', 'accumulated_depreciation', 'credit');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  (pg_temp.u('a1'), '2020-01-01', '2020-01-31', true, now());
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  (pg_temp.u('c1'), pg_temp.u('a1'), 'fa_8f_1', 'Test Bank One', NULL),
  (pg_temp.u('c2'), pg_temp.u('a1'), 'fa_8f_2', 'Test Bank Two', pg_temp.u('ac02'));

-- One bank line. c1 posts to account 1000. c2 posts to its own account 1021.
CREATE FUNCTION pg_temp.txn(k text, bank text, ts timestamptz, amt numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description)
  VALUES (pg_temp.u(k), pg_temp.u('a1'), pg_temp.u(bank), 't8f_' || k, ts, amt, 'Test line ' || k) $$;
-- Debits minus credits of one account, over ALL entries.
CREATE FUNCTION pg_temp.bal(acct text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = pg_temp.u(acct) $$;
CREATE FUNCTION pg_temp.active(k text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries WHERE reference_id = pg_temp.u(k)
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.login(k text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    CASE WHEN k = 'anon' THEN '{"role":"anon"}' WHEN k = 'service' THEN '{"role":"service_role"}'
         ELSE json_build_object('sub', pg_temp.u(k), 'role', 'authenticated')::text END, true) $$;
CREATE FUNCTION pg_temp.month(p_closed boolean) RETURNS void LANGUAGE sql AS $$
  UPDATE fiscal_periods SET is_closed = p_closed WHERE restaurant_id = pg_temp.u('a1') $$;
-- The error code of a statement, or 'none'.
CREATE FUNCTION pg_temp.err(q text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE q;
  RETURN 'none';
EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
END $$;
SELECT pg_temp.login('1');

INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES (pg_temp.u('3'), pg_temp.u('a1'), 'kiosk')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = 'kiosk';
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, quantity, salvage_value, useful_life_months, depreciation_expense_account_id, accumulated_depreciation_account_id) VALUES
  (pg_temp.u('d1'), pg_temp.u('a1'), 'Test Oven', 'Equipment', '2026-01-01', 1000, 1000, 1, 0, 10, pg_temp.u('ac06'), pg_temp.u('ac09'));
CREATE FUNCTION pg_temp.can(r text, f text) RETURNS boolean LANGUAGE sql AS $$ SELECT has_function_privilege(r, f, 'execute') $$;

-- views of sales and bank patterns
SELECT is(pg_temp.err(q), 'none', 'the owner can read: ' || q) FROM (VALUES
  ($q$SELECT * FROM get_uncovered_bank_patterns(pg_temp.u('a1'), 10)$q$),
  ($q$SELECT * FROM get_uncovered_pos_patterns(pg_temp.u('a1'), 10)$q$),
  ($q$SELECT * FROM get_revenue_by_account(pg_temp.u('a1'), '2026-03-01', '2026-03-31')$q$),
  ($q$SELECT * FROM get_pass_through_totals(pg_temp.u('a1'), '2026-03-01', '2026-03-31')$q$),
  ($q$SELECT sync_square_to_unified_sales(pg_temp.u('a1'))$q$)) AS s(q);
SELECT pg_temp.login('2');
SELECT is(pg_temp.err(q), '42501', 'a user of a different restaurant is refused: ' || q) FROM (VALUES
  ($q$SELECT * FROM get_uncovered_bank_patterns(pg_temp.u('a1'), 10)$q$),
  ($q$SELECT * FROM get_uncovered_pos_patterns(pg_temp.u('a1'), 10)$q$),
  ($q$SELECT * FROM get_revenue_by_account(pg_temp.u('a1'), '2026-03-01', '2026-03-31')$q$),
  ($q$SELECT * FROM get_pass_through_totals(pg_temp.u('a1'), '2026-03-01', '2026-03-31')$q$),
  ($q$SELECT sync_square_to_unified_sales(pg_temp.u('a1'))$q$),
  ($q$SELECT sync_clover_to_unified_sales(pg_temp.u('a1'))$q$),
  ($q$SELECT aggregate_unified_sales_to_daily(pg_temp.u('a1'), '2026-03-01')$q$)) AS s(q);
SELECT pg_temp.login('3');
SELECT is(pg_temp.err(q), '42501', 'a kiosk user is refused: ' || q) FROM (VALUES
  ($q$SELECT * FROM get_uncovered_bank_patterns(pg_temp.u('a1'), 10)$q$),
  ($q$SELECT * FROM get_uncovered_pos_patterns(pg_temp.u('a1'), 10)$q$),
  ($q$SELECT * FROM get_revenue_by_account(pg_temp.u('a1'), '2026-03-01', '2026-03-31')$q$),
  ($q$SELECT * FROM get_pass_through_totals(pg_temp.u('a1'), '2026-03-01', '2026-03-31')$q$),
  ($q$SELECT sync_square_to_unified_sales(pg_temp.u('a1'))$q$),
  ($q$SELECT sync_clover_to_unified_sales(pg_temp.u('a1'))$q$),
  ($q$SELECT aggregate_unified_sales_to_daily(pg_temp.u('a1'), '2026-03-01')$q$)) AS s(q);
SELECT pg_temp.login('3');
SELECT is(pg_temp.err($$SELECT permanently_delete_tombstone(gen_random_uuid(), pg_temp.u('a1'))$$), '42501', 'a member with no edit right cannot delete a tombstone');
UPDATE user_restaurants SET role = 'collaborator_accountant' WHERE user_id = pg_temp.u('3');
SELECT is(pg_temp.err($$SELECT * FROM get_revenue_by_account(pg_temp.u('a1'), '2026-03-01', '2026-03-31')$$), 'none', 'an accountant reads the revenue');

-- a trigger still updates the daily totals for a user with no sales right
UPDATE user_restaurants SET role = 'kiosk' WHERE user_id = pg_temp.u('3');
SELECT is(pg_temp.err($$INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date) VALUES (pg_temp.u('a1'), 'manual', 'x1', 'Test item', 1, 5, '2026-03-01')$$), 'none', 'the sales trigger does not need the sales right');

-- depreciation
SELECT pg_temp.login('1');
SELECT is(pg_temp.err(format($q$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-01-01', '2026-01-31', NULL, %L)$q$, src)), '22023', 'a client cannot send the source ' || COALESCE(src, 'NULL'))
FROM (VALUES ('system'), ('rule'), ('ai'), ('import'), (NULL)) AS s(src);
SELECT is(pg_temp.err($$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-01-01', '2026-01-31', NULL, 'connector')$$), 'none', 'a client can send the source connector');
SELECT pg_temp.login('service');
SELECT is(pg_temp.err($$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-02-01', '2026-02-28', NULL, 'system')$$), 'none', 'a job can send the source system');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-03-01', '2026-03-31')$$, '42501', 'Asset not found', 'an asset of a different restaurant gives the message of a missing asset');
SELECT throws_ok($$SELECT post_asset_depreciation(gen_random_uuid(), '2026-03-01', '2026-03-31')$$, '42501', 'Asset not found', 'a missing asset gives the same message');

-- rights
SELECT ok(NOT pg_temp.can(r, f), r || ' cannot execute ' || f) FROM (VALUES
  ('authenticated', 'compute_account_balance(uuid,date)'), ('anon', 'compute_account_balance(uuid,date)'),
  ('authenticated', 'calculate_daily_pnl(uuid,date)'), ('authenticated', 'calculate_square_daily_pnl(uuid,date)'),
  ('authenticated', 'aggregate_inventory_usage_to_daily_food_costs(uuid,date)'), ('authenticated', 'revel_backfill_sold_at_for_restaurant(uuid)'),
  ('authenticated', 'toast_sync_financial_breakdown(text,uuid)'), ('anon', 'toast_sync_financial_breakdown(text,uuid)'),
  ('anon', 'get_uncovered_bank_patterns(uuid,integer)'), ('anon', 'get_uncovered_pos_patterns(uuid,integer)'),
  ('anon', 'get_revenue_by_account(uuid,date,date)'), ('anon', 'get_pass_through_totals(uuid,date,date)'),
  ('anon', 'calculate_asset_depreciation(uuid,date,date)'),
  ('anon', 'ledger_income_section(text,text,text)'), ('anon', 'ledger_cash_flow_section(text,text,text)'), ('anon', 'suggest_report_section(text,text,text)'),
  ('anon', 'set_suggested_report_section()'), ('anon', 'reset_report_section_on_type_change()')) AS s(r, f);
SELECT ok(pg_temp.can('authenticated', 'suggest_report_section(text,text,text)'), 'the account trigger still runs for a signed-in user');
SELECT is((SELECT count(*)::int FROM pg_class c, unnest(ARRAY['anon', 'authenticated']) r
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname ~ '^(ledger_|journal_entr)' AND has_table_privilege(r, c.oid, 'TRUNCATE')), 0, 'no client can truncate a ledger table');
SELECT is((SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace
  AND proname IN ('delete_bank_transaction', 'bulk_delete_bank_transactions', 'restore_deleted_transaction', 'permanently_delete_tombstone')
  AND proconfig @> ARRAY['search_path=public, pg_temp']), 4, 'pg_temp is last in the search path of the delete functions');

SELECT * FROM finish();
ROLLBACK;
