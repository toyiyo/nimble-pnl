-- Tests for the depreciation step of the month-end close.
-- Criteria: docs/accounting/packages/08-loan-assets.md. Invented data only.
BEGIN;
SELECT plan(9);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('88000000-0000-0000-0000-000000000001', 'loan-owner@example.com'),
  ('88000000-0000-0000-0000-000000000002', 'loan-outsider@example.com'),
  ('88000000-0000-0000-0000-000000000003', 'loan-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('88000000-0000-0000-0000-0000000000a1', 'Loan Test A', 'UTC'),
  ('88000000-0000-0000-0000-0000000000b1', 'Loan Test B', 'UTC');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('88000000-0000-0000-0000-000000000001', '88000000-0000-0000-0000-0000000000a1', 'owner'),
  ('88000000-0000-0000-0000-000000000002', '88000000-0000-0000-0000-0000000000b1', 'owner'),
  ('88000000-0000-0000-0000-000000000003', '88000000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance, parent_account_id)
SELECT ('88000000-0000-0000-0000-00000000' || c.code)::uuid, '88000000-0000-0000-0000-0000000000a1', c.code, c.name,
       c.t::account_type_enum, c.s::account_subtype_enum, c.n,
       CASE WHEN c.p IS NOT NULL THEN ('88000000-0000-0000-0000-00000000' || c.p)::uuid END
FROM (VALUES
  ('1000', 'Cash', 'asset', 'cash', 'debit', NULL),
  ('1530', 'Test Equipment', 'asset', 'fixed_assets', 'debit', NULL),
  ('1531', 'Test Accumulated Depreciation', 'asset', 'accumulated_depreciation', 'credit', '1530'),
  ('1540', 'Test Buildout', 'asset', 'fixed_assets', 'debit', NULL),
  ('1600', 'Test Escrow', 'asset', 'other_assets', 'debit', NULL),
  ('1700', 'Test Startup Costs', 'asset', 'other_assets', 'debit', NULL),
  ('1701', 'Test Accumulated Amortization', 'asset', 'accumulated_depreciation', 'credit', '1700'),
  ('2500', 'Test Loan', 'liability', 'loan', 'credit', NULL),
  ('2650', 'Test Landlord Allowance', 'liability', 'deferred_revenue', 'credit', NULL),
  ('6020', 'Test Rent', 'expense', 'rent', 'debit', NULL),
  ('6050', 'Test Fees', 'expense', 'other_expenses', 'debit', NULL),
  ('6100', 'Test Depreciation', 'expense', 'depreciation', 'debit', NULL),
  ('6110', 'Test Amortization', 'expense', 'other_expenses', 'debit', NULL),
  ('9000', 'Test Interest', 'expense', 'other_expenses', 'debit', NULL)
) AS c(code, name, t, s, n, p);
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('88000000-0000-0000-0000-0000000b2500', '88000000-0000-0000-0000-0000000000b1', '2500', 'Other Loan', 'liability', 'loan', 'credit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('88000000-0000-0000-0000-0000000000c1', '88000000-0000-0000-0000-0000000000a1', 'fa_loan_1', 'Test Bank');

-- a(code): the account. bal(code): debits less credits. login(n): sign in.
CREATE FUNCTION pg_temp.a(code text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('88000000-0000-0000-0000-00000000' || code)::uuid $$;
CREATE FUNCTION pg_temp.bal(code text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = pg_temp.a(code) $$;
CREATE FUNCTION pg_temp.login(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN n = 0 THEN '{"role":"anon"}'
    ELSE format('{"sub":"88000000-0000-0000-0000-00000000000%s","role":"authenticated"}', n) END, true) $$;
CREATE FUNCTION pg_temp.bank(id text, d date, amt numeric, descr text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (id::uuid, '88000000-0000-0000-0000-0000000000a1', '88000000-0000-0000-0000-0000000000c1', 'tx_' || id,
          d + time '12:00', descr, amt) $$;
SELECT pg_temp.login(1);

CREATE FUNCTION pg_temp.chk(s date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(check_key || ':' || status || ':' || count, ',') FROM ledger_close_check_depreciation('88000000-0000-0000-0000-0000000000a1', s, (s + interval '1 month - 1 day')::date) $$;
SELECT is(pg_temp.chk('2026-01-01'), 'depreciation:not_applicable:0', 'a restaurant with no asset and no schedule needs no check');
SELECT save_amortization_schedule('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000f1','kind','other','name','Costs','total_amount',100,
  'months',3,'start_month','2026-01-01','debit_account_id',pg_temp.a('6110'),'credit_account_id',pg_temp.a('1701')));
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, purchase_cost, salvage_value, useful_life_months) VALUES
  ('88000000-0000-0000-0000-000000000203', '88000000-0000-0000-0000-0000000000a1', 'No accounts', 'Other', '2026-02-10', 100, 1, 100, 0, 10);
SELECT is(pg_temp.chk('2026-01-01'), 'depreciation:open:1', 'a schedule with no entry is open');
SELECT is((SELECT detail FROM ledger_close_check_depreciation('88000000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31')), '1 asset or schedule has no entry for 2026-01.', 'the detail is one plain sentence');
SELECT run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-01-01');
SELECT is(pg_temp.chk('2026-01-01'), 'depreciation:ok:0', 'the step is complete after the run');
SELECT is(pg_temp.chk('2026-02-01'), 'depreciation:open:2', 'an asset with no accounts is open too');
SELECT is((SELECT detail FROM ledger_close_check_depreciation('88000000-0000-0000-0000-0000000000a1', '2026-02-01', '2026-02-28')), '2 assets or schedules have no entry for 2026-02.', 'the detail counts the items');
SELECT is(pg_temp.chk('2025-12-01'), 'depreciation:not_applicable:0', 'a month before the first item needs no check');
SELECT pg_temp.login(3);
SELECT lives_ok($$SELECT pg_temp.chk('2026-01-01')$$, 'the caller of the check does the access check');
SELECT ok(NOT has_function_privilege('authenticated', 'ledger_close_check_depreciation(uuid,date,date)', 'execute'), 'clients cannot call the check directly');

SELECT * FROM finish();
ROLLBACK;
