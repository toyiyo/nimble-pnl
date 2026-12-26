-- Tests for depreciation and the reconciliation difference, and for the access checks of other functions.
-- Design: docs/accounting/packages/01-ledger.md. Invented data only.
BEGIN;
SELECT plan(42);
SET LOCAL role TO postgres;
-- u('101') is the test id 8c000000-0000-0000-0000-000000000101.
CREATE FUNCTION pg_temp.u(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('8c000000-0000-0000-0000-' || lpad(k, 12, '0'))::uuid $$;

INSERT INTO auth.users (id, email) VALUES
  (pg_temp.u('1'), 'owner-8c@example.com'), (pg_temp.u('2'), 'outsider-8c@example.com'), (pg_temp.u('3'), 'staff-8c@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.u('a1'), 'Ledger Test A 8c', 'America/Chicago'), (pg_temp.u('b1'), 'Ledger Test B 8c', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  (pg_temp.u('1'), pg_temp.u('a1'), 'owner'), (pg_temp.u('2'), pg_temp.u('b1'), 'owner'), (pg_temp.u('3'), pg_temp.u('a1'), 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.u('ac01'), pg_temp.u('a1'), '1000', 'Cash', 'asset', 'cash', 'debit'),
  (pg_temp.u('ac02'), pg_temp.u('a1'), '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  (pg_temp.u('ac03'), pg_temp.u('a1'), '3000', 'Owner Equity', 'equity', 'owners_equity', 'credit'),
  (pg_temp.u('ac06'), pg_temp.u('a1'), '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.u('ac07'), pg_temp.u('a1'), '6010', 'Repairs', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.u('ac08'), pg_temp.u('a1'), '6020', 'Cleaning', 'expense', 'operating_expenses', 'debit');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  (pg_temp.u('a1'), '2020-01-01', '2020-01-31', true, now());
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  (pg_temp.u('c1'), pg_temp.u('a1'), 'fa_8c_1', 'Test Bank One', NULL),
  (pg_temp.u('c2'), pg_temp.u('a1'), 'fa_8c_2', 'Test Bank Two', pg_temp.u('ac02'));

-- One bank line. c1 posts to account 1000. c2 posts to its own account 1021.
CREATE FUNCTION pg_temp.txn(k text, bank text, ts timestamptz, amt numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description)
  VALUES (pg_temp.u(k), pg_temp.u('a1'), pg_temp.u(bank), 't8c_' || k, ts, amt, 'Test line ' || k) $$;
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

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.u('ac11'), pg_temp.u('a1'), '6300', 'Test Depreciation', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.u('ac12'), pg_temp.u('a1'), '1590', 'Test Accumulated', 'asset', 'fixed_assets', 'credit');
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, quantity, salvage_value, useful_life_months, depreciation_expense_account_id, accumulated_depreciation_account_id) VALUES
  (pg_temp.u('d1'), pg_temp.u('a1'), 'Test Oven', 'Equipment', '2026-01-01', 1000, 1000, 1, 0, 3, pg_temp.u('ac11'), pg_temp.u('ac12')),
  (pg_temp.u('d2'), pg_temp.u('a1'), 'Test Table', 'Equipment', '2020-01-01', 1000, 1000, 2, 0, 10, pg_temp.u('ac11'), pg_temp.u('ac12'));

-- depreciation: 1000 over 3 months. Package 8 owns the cents of the last month
SELECT lives_ok($$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-01-01', '2026-01-31')$$, 'month one posts');
SELECT lives_ok($$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-02-01', '2026-02-28')$$, 'month two posts');
SELECT lives_ok($$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-03-01', '2026-03-31')$$, 'month three posts');
SELECT results_eq($$SELECT pg_temp.bal('ac11'), pg_temp.bal('ac12')$$, $$VALUES (1000.00, -1000.00)$$, 'each month posts the calculated amount in whole cents');
SELECT results_eq($$SELECT status::text, accumulated_depreciation FROM assets WHERE id = pg_temp.u('d1')$$, $$VALUES ('fully_depreciated'::text, 1000.00)$$, 'the asset has the same total as the ledger');
SELECT results_eq($$SELECT reference_key FROM journal_entries WHERE reference_id = pg_temp.u('d1') ORDER BY 1$$, $$VALUES ('2026-01'::text), ('2026-02'), ('2026-03')$$, 'each month has its key');
SELECT throws_like($$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-02-01', '2026-02-28')$$, 'Depreciation already posted for this period%', 'a month posts one time');
SELECT throws_like($$SELECT post_asset_depreciation(pg_temp.u('d1'), '2026-02-15', '2026-03-31')$$, 'Depreciation already posted for this period%', 'an overlap is refused');
SELECT is(pg_temp.err($$SELECT post_asset_depreciation(pg_temp.u('d2'), '2020-01-01', '2020-01-31')$$), 'LG002', 'a closed month refuses depreciation');

-- a later entry date
-- A job sends the source 'system'. A signed-in user cannot.
SELECT pg_temp.login('service');
SELECT lives_ok($$SELECT post_asset_depreciation(pg_temp.u('d2'), '2020-01-01', '2020-01-31', '2026-04-02', 'system', true)$$, 'a closed month can use a later entry date');
SELECT pg_temp.login('1');
SELECT results_eq($$SELECT entry_date, reference_key, entry_kind, entry_source FROM journal_entries WHERE reference_id = pg_temp.u('d2')$$, $$VALUES ('2026-04-02'::date, '2020-01'::text, 'recurring'::text, 'system'::text)$$, 'the key stays the month of the depreciation');
SELECT is(pg_temp.err($$SELECT post_asset_depreciation(pg_temp.u('d2'), '2020-02-01', '2020-02-29', '2020-01-31')$$), 'LG002', 'an entry date in a closed month is refused');

-- the difference of the opening balance: show it, and post nothing
INSERT INTO reconciliation_boundaries (restaurant_id, balance_start_date, opening_balance) VALUES (pg_temp.u('a1'), '2026-03-01', 100);
SELECT pg_temp.txn('101', 'c1', '2026-02-20 12:00:00+00', -20);
UPDATE bank_transactions SET is_categorized = true, category_id = pg_temp.u('ac06') WHERE id = pg_temp.u('101');
SELECT results_eq($$SELECT c->>'has_violation', c->>'earliest_transaction_date', (c->>'adjustment_needed')::numeric FROM check_reconciliation_boundary(pg_temp.u('a1')) c$$, $$VALUES ('true'::text, '2026-02-20'::text, 20.00)$$, 'the check shows the difference');
SELECT isnt(pg_temp.err($$SELECT apply_reconciliation_adjustment(pg_temp.u('a1'))$$), 'none', 'the automatic adjustment is off');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id = pg_temp.u('a1') AND reference_type = 'reconciliation_adjustment'), 0, 'an older bank line posts no adjustment');
SELECT is((SELECT count(*)::int FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r WHERE has_function_privilege(r, 'apply_reconciliation_adjustment(uuid)', 'execute')), 0, 'no client and no sync can call the adjustment');

-- access
SELECT pg_temp.login('2');
SELECT is(pg_temp.err(q), '42501', 'a user of a different restaurant is refused: ' || q) FROM (VALUES
  ($q$SELECT post_asset_depreciation(pg_temp.u('d2'), '2026-01-01', '2026-01-31')$q$),
  ($q$SELECT check_reconciliation_boundary(pg_temp.u('a1'))$q$),
  ($q$SELECT split_asset(pg_temp.u('d2'), 1, pg_temp.u('a1'))$q$),
  ($q$SELECT apply_reconciliation_adjustment(pg_temp.u('a1'))$q$),
  ($q$SELECT rebuild_account_balances(pg_temp.u('a1'))$q$)) AS s(q);
SELECT pg_temp.login('3');
SELECT is(pg_temp.err(q), '42501', 'a staff member is refused: ' || q) FROM (VALUES
  ($q$SELECT post_asset_depreciation(pg_temp.u('d2'), '2026-01-01', '2026-01-31')$q$),
  ($q$SELECT check_reconciliation_boundary(pg_temp.u('a1'))$q$),
  ($q$SELECT split_asset(pg_temp.u('d2'), 1, pg_temp.u('a1'))$q$),
  ($q$SELECT apply_reconciliation_adjustment(pg_temp.u('a1'))$q$),
  ($q$SELECT rebuild_account_balances(pg_temp.u('a1'))$q$)) AS s(q);
SELECT pg_temp.login('anon');
SELECT is(pg_temp.err(q), '42501', 'an anonymous caller is refused: ' || q) FROM (VALUES
  ($q$SELECT post_asset_depreciation(pg_temp.u('d2'), '2026-01-01', '2026-01-31')$q$),
  ($q$SELECT check_reconciliation_boundary(pg_temp.u('a1'))$q$),
  ($q$SELECT split_asset(pg_temp.u('d2'), 1, pg_temp.u('a1'))$q$),
  ($q$SELECT apply_reconciliation_adjustment(pg_temp.u('a1'))$q$),
  ($q$SELECT rebuild_account_balances(pg_temp.u('a1'))$q$)) AS s(q);
SELECT pg_temp.login('1');

-- functions that write sales or daily results need the right of the sales page
SELECT pg_temp.login('2');
SELECT is(pg_temp.err(q), '42501', 'a user of a different restaurant is refused: ' || q) FROM (VALUES
  ($q$SELECT calculate_daily_pnl(pg_temp.u('a1'), '2026-03-01')$q$),
  ($q$SELECT calculate_square_daily_pnl(pg_temp.u('a1'), '2026-03-01')$q$),
  ($q$SELECT aggregate_unified_sales_to_daily(pg_temp.u('a1'), '2026-03-01')$q$),
  ($q$SELECT aggregate_inventory_usage_to_daily_food_costs(pg_temp.u('a1'), '2026-03-01')$q$),
  ($q$SELECT sync_clover_to_unified_sales(pg_temp.u('a1'))$q$),
  ($q$SELECT sync_square_to_unified_sales(pg_temp.u('a1'))$q$),
  ($q$SELECT sync_shift4_to_unified_sales(pg_temp.u('a1'))$q$),
  ($q$SELECT * FROM revel_backfill_sold_at_for_restaurant(pg_temp.u('a1'))$q$)) AS s(q);
SELECT pg_temp.login('3');
SELECT is(pg_temp.err($$SELECT calculate_daily_pnl(pg_temp.u('a1'), '2026-03-01')$$), '42501', 'a staff member with no sales right cannot start the daily calculation');
SELECT pg_temp.login('service');
SELECT is(pg_temp.err($$SELECT calculate_daily_pnl(pg_temp.u('a1'), '2026-03-01')$$), 'none', 'the service role can still start the daily calculation');
SELECT is((SELECT count(*)::int FROM unnest(ARRAY[
  'post_asset_depreciation(uuid,date,date,date,text,boolean)',
  'split_asset(uuid,integer,uuid)',
  'check_reconciliation_boundary(uuid)',
  'apply_reconciliation_adjustment(uuid)',
  'rebuild_account_balances(uuid)',
  'calculate_daily_pnl(uuid,date)',
  'calculate_square_daily_pnl(uuid,date)',
  'aggregate_unified_sales_to_daily(uuid,date)',
  'aggregate_inventory_usage_to_daily_food_costs(uuid,date)',
  'sync_clover_to_unified_sales(uuid)',
  'sync_square_to_unified_sales(uuid)',
  'sync_shift4_to_unified_sales(uuid)',
  'revel_backfill_sold_at_for_restaurant(uuid)']) f WHERE has_function_privilege('anon', f, 'execute')), 0, 'the anonymous role cannot execute these functions');

SELECT * FROM finish();
ROLLBACK;
