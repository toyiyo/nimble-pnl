-- Tests for the monthly depreciation run.
-- Criteria: docs/accounting/packages/08-loan-assets.md. Invented data only.
BEGIN;
SELECT plan(21);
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

INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, purchase_cost, salvage_value, useful_life_months,
  asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id) VALUES
  ('88000000-0000-0000-0000-000000000201', '88000000-0000-0000-0000-0000000000a1', 'Oven', 'Kitchen Equipment', '2026-01-15', 110, 1, 110, 10, 3, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100')),
  ('88000000-0000-0000-0000-000000000202', '88000000-0000-0000-0000-0000000000a1', 'Table', 'Furniture', '2026-01-10', 600, 2, 1200, 0, 12, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100')),
  ('88000000-0000-0000-0000-000000000203', '88000000-0000-0000-0000-0000000000a1', 'No accounts', 'Other', '2026-01-10', 100, 1, 100, 0, 10, NULL, NULL, NULL);
CREATE FUNCTION pg_temp.run(m date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(item_name || ':' || status, ',' ORDER BY item_name) FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', m) $$;
CREATE FUNCTION pg_temp.active(asset text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(reference_key || '=' || total_debit, ' ' ORDER BY reference_key) FROM journal_entries
  WHERE reference_type='asset_depreciation' AND reference_id=asset::uuid AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;

SELECT is(pg_temp.run('2026-01-01'), 'No accounts:not_ready,Oven:posted,Table:posted', 'an asset with no accounts is listed and the others post');
SELECT is(pg_temp.run('2026-01-01'), 'No accounts:not_ready', 'a second run posts nothing');
SELECT is(pg_temp.run('2026-02-01'), 'No accounts:not_ready,Oven:posted,Table:posted', 'the same asset posts in a second month');
SELECT is(pg_temp.run('2026-03-01'), 'No accounts:not_ready,Oven:posted,Table:posted', 'the run posts month 3');
SELECT is(pg_temp.active('88000000-0000-0000-0000-000000000201'), '2026-01=33.33 2026-02=33.33 2026-03=33.34', 'the sum is the cost less the salvage value');
SELECT is((SELECT status::text FROM assets WHERE id='88000000-0000-0000-0000-000000000201'), 'fully_depreciated', 'the asset has no value left to post');
SELECT is(pg_temp.run('2026-04-01'), 'No accounts:not_ready,Table:posted', 'the life of the oven is over');
SELECT is(pg_temp.bal('1531'), -500.00, 'accumulated depreciation has the credit');
SELECT is(pg_temp.bal('6100'), 500.00, 'depreciation expense has the debit');
SELECT is((SELECT accumulated_depreciation FROM assets WHERE id='88000000-0000-0000-0000-000000000202'), 400.00, 'the equipment list shows the posted amount');

-- a reversal opens the month again
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_id='88000000-0000-0000-0000-000000000202' AND reference_key='2026-02' AND reverses_entry_id IS NULL), 'Test');
SELECT is((SELECT accumulated_depreciation FROM assets WHERE id='88000000-0000-0000-0000-000000000202'), 300.00, 'the equipment list follows the reversal');
SELECT is(pg_temp.run('2026-02-01'), 'No accounts:not_ready,Table:posted', 'the month can post again');
SELECT is(pg_temp.active('88000000-0000-0000-0000-000000000202'), '2026-01=100.00 2026-02=100.00 2026-03=100.00 2026-04=100.00', 'each month has one active entry');

-- a split does not post old months again
SELECT set_config('test.split', split_asset('88000000-0000-0000-0000-000000000202', 1, '88000000-0000-0000-0000-0000000000a1')::text, true);
SELECT is((SELECT count(*)::int FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-04-01') WHERE item_id=current_setting('test.split')::uuid), 0, 'the new part has no old months');
SELECT is((SELECT string_agg(amount::text, ',') FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-05-01') WHERE item_name LIKE 'Table%'), '50.00,50.00', 'each part gets one half');

-- an asset from before the books
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, purchase_cost, salvage_value, useful_life_months,
  asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id) VALUES
  ('88000000-0000-0000-0000-000000000204', '88000000-0000-0000-0000-0000000000a1', 'Old', 'Other', '2025-01-10', 2400, 1, 2400, 0, 24, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100'));
SELECT set_asset_depreciation_basis('88000000-0000-0000-0000-000000000204', '2026-01-01', 1200);
SELECT is((SELECT count(*) || '/' || sum(amount) FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-12-01') WHERE item_id='88000000-0000-0000-0000-000000000204'), '12/1200.00', 'only the months after the opening balance are open');

-- accounts and access
SELECT throws_ok($$UPDATE assets SET asset_account_id=pg_temp.a('1531') WHERE id='88000000-0000-0000-0000-000000000201'$$, 'LG004', NULL, 'the asset account cannot be accumulated depreciation');
SELECT throws_ok($$UPDATE assets SET accumulated_depreciation_account_id=pg_temp.a('1530') WHERE id='88000000-0000-0000-0000-000000000201'$$, 'LG004', NULL, 'the accumulated account must have the correct type');
SELECT throws_ok($$DELETE FROM assets WHERE id='88000000-0000-0000-0000-000000000201'$$, 'LG006', NULL, 'an asset with entries cannot be deleted');
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT split_asset('88000000-0000-0000-0000-000000000202', 1, '88000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot split an asset');
SELECT throws_ok($$SELECT set_asset_depreciation_basis('88000000-0000-0000-0000-000000000204', '2026-01-01', 0)$$, '42501', NULL, 'a user of a different restaurant cannot change the basis');

SELECT * FROM finish();
ROLLBACK;
