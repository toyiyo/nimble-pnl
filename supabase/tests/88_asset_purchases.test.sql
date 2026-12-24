-- Tests for equipment purchases and for the review of accumulated depreciation.
-- Criteria: docs/accounting/packages/08-loan-assets.md. Invented data only.
BEGIN;
SELECT plan(20);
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
  ('88000000-0000-0000-0000-000000000201', '88000000-0000-0000-0000-0000000000a1', 'Oven', 'Kitchen Equipment', '2026-01-15', 3000, 1, 3000, 0, 60, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100')),
  ('88000000-0000-0000-0000-000000000202', '88000000-0000-0000-0000-0000000000a1', 'Sign', 'Signage', '2026-01-15', 1000, 1, 1000, 0, 60, pg_temp.a('1540'), pg_temp.a('1531'), pg_temp.a('6100')),
  ('88000000-0000-0000-0000-000000000203', '88000000-0000-0000-0000-0000000000a1', 'No account', 'Other', '2026-01-15', 1000, 1, 1000, 0, 60, NULL, NULL, NULL);
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000101', '2026-01-15', -4000, 'TEST VENDOR');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000102', '2026-01-16', -700, 'WRONG CATEGORY');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000103', '2026-01-17', -900, 'WRONG SPLIT');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000104', '2026-01-18', -50, 'NORMAL');
UPDATE bank_transactions SET category_id=pg_temp.a('1531'), is_categorized=true WHERE id='88000000-0000-0000-0000-000000000102';
UPDATE bank_transactions SET category_id=pg_temp.a('6050'), is_categorized=true WHERE id='88000000-0000-0000-0000-000000000104';
UPDATE bank_transactions SET is_split=true, is_categorized=true WHERE id='88000000-0000-0000-0000-000000000103';
INSERT INTO bank_transaction_splits (transaction_id, category_id, amount) VALUES
  ('88000000-0000-0000-0000-000000000103', pg_temp.a('1531'), 300), ('88000000-0000-0000-0000-000000000103', pg_temp.a('6050'), 600);

-- the review list
SELECT is((SELECT count(*)::int FROM get_accumulated_depreciation_purchases('88000000-0000-0000-0000-0000000000a1')), 2, 'the list has the bank line and the split line');
SELECT is((SELECT string_agg(amount::text, ',' ORDER BY transaction_date) FROM get_accumulated_depreciation_purchases('88000000-0000-0000-0000-0000000000a1')), '700.00,300.00', 'the list has the amount of each part');
SELECT is((SELECT DISTINCT suggested_account_id FROM get_accumulated_depreciation_purchases('88000000-0000-0000-0000-0000000000a1')), pg_temp.a('1530'), 'the proposal is the asset account above it');
SELECT is((SELECT string_agg(is_split::text, ',' ORDER BY transaction_date) FROM get_accumulated_depreciation_purchases('88000000-0000-0000-0000-0000000000a1')), 'false,true', 'the list says which line is a split');

-- an accumulated account with a different subtype
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
VALUES (pg_temp.a('1590'), '88000000-0000-0000-0000-0000000000a1', '1590', 'Old Accumulated', 'asset', 'fixed_assets', 'credit');
SELECT throws_ok($$UPDATE assets SET asset_account_id=pg_temp.a('1590') WHERE id='88000000-0000-0000-0000-000000000201'$$, 'LG004', NULL, 'the credit balance also marks an accumulated account');

-- a purchase through the loan
SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000d1','lender','Test Lender','liability_account_id',pg_temp.a('2500'),
  'interest_account_id',pg_temp.a('9000'),'start_date','2026-01-01','annual_rate_pct',12,'interest_method','monthly'));
SELECT lives_ok($$SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000e1', '2026-01-15',
  jsonb_build_array(jsonb_build_object('asset_id','88000000-0000-0000-0000-000000000202','amount',1000)), 'Sign')$$, 'a draw can name an asset');
SELECT is(pg_temp.bal('1540'), 1000.00, 'the draw debits the account of the asset');
SELECT is((SELECT linked_amount FROM get_asset_ledger_status('88000000-0000-0000-0000-0000000000a1') WHERE asset_id='88000000-0000-0000-0000-000000000202'), 1000.00, 'the equipment list shows the link');
SELECT throws_ok($$SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000e2', '2026-01-15',
  jsonb_build_array(jsonb_build_object('asset_id','88000000-0000-0000-0000-000000000203','amount',1000)), 'x')$$, 'LG007', NULL, 'an asset with no account is refused');
SELECT void_loan_disbursement('88000000-0000-0000-0000-0000000000e1', 'Test');
SELECT is((SELECT linked_amount FROM get_asset_ledger_status('88000000-0000-0000-0000-0000000000a1') WHERE asset_id='88000000-0000-0000-0000-000000000202'), 0.00, 'the link follows the reversal');

-- a purchase through the bank
CREATE FUNCTION pg_temp.buy(oven numeric, sign numeric) RETURNS uuid LANGUAGE sql AS $$
  SELECT record_asset_purchase('88000000-0000-0000-0000-000000000101', jsonb_build_array(
    jsonb_build_object('asset_id','88000000-0000-0000-0000-000000000201','amount',oven), jsonb_build_object('asset_id','88000000-0000-0000-0000-000000000202','amount',sign))) $$;
SELECT throws_ok($$SELECT pg_temp.buy(3000, 900)$$, 'LG001', NULL, 'the parts must equal the bank line');
SELECT lives_ok($$SELECT pg_temp.buy(3000, 1000)$$, 'one bank line can pay for two assets');
SELECT is(pg_temp.bal('1530') || '/' || pg_temp.bal('1540') || '/' || pg_temp.bal('1000'), '3000.00/1000.00/-4000.00', 'the purchase debits the asset accounts and credits cash');
SELECT is(pg_temp.bal('1531'), 0.00, 'accumulated depreciation does not change');
SELECT lives_ok($$SELECT pg_temp.buy(3000, 1000)$$, 'a retry is safe');
SELECT is((SELECT linked_amount FROM get_asset_ledger_status('88000000-0000-0000-0000-0000000000a1') WHERE asset_id='88000000-0000-0000-0000-000000000201'), 3000.00, 'the retry adds nothing');

-- access
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT pg_temp.buy(3000, 1000)$$, '42501', NULL, 'a user of a different restaurant cannot link a purchase');
SELECT throws_ok($$SELECT * FROM get_accumulated_depreciation_purchases('88000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot read the list');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT pg_temp.buy(3000, 1000)$$, '42501', NULL, 'a staff member cannot link a purchase');
SELECT pg_temp.login(0);
SELECT throws_ok($$SELECT pg_temp.buy(3000, 1000)$$, '42501', NULL, 'an anonymous caller cannot link a purchase');

SELECT * FROM finish();
ROLLBACK;
