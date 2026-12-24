-- A different feature can post a bank line again with a new entry: a brand
-- change, an exclude and its undo, the bank ledger repair, and an upload move.
-- The loan and the equipment links must stay. Invented data only.
BEGIN;
SELECT plan(24);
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
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.a('1021'), '88000000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  (pg_temp.a('1022'), '88000000-0000-0000-0000-0000000000a1', '1022', 'Test Savings', 'asset', 'cash', 'debit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('88000000-0000-0000-0000-0000000000c2', '88000000-0000-0000-0000-0000000000a1', 'fa_loan_2', 'Second Bank', '0002', pg_temp.a('1022'));
INSERT INTO ledger_segments (id, restaurant_id, kind, name) VALUES ('88000000-0000-0000-0000-0000000000b7', '88000000-0000-0000-0000-0000000000a1', 'brand', 'Test Brand');
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, purchase_cost, salvage_value, useful_life_months, asset_account_id)
VALUES ('88000000-0000-0000-0000-000000000201', '88000000-0000-0000-0000-0000000000a1', 'Oven', 'Kitchen Equipment', '2026-02-15', 1200, 1, 1200, 0, 12, pg_temp.a('1530'));
SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000d1','lender','Test Lender','liability_account_id',pg_temp.a('2500'),
  'interest_account_id',pg_temp.a('9000'),'start_date','2026-01-01','annual_rate_pct',12,'interest_method','monthly'));
SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000e1', '2026-01-01',
  jsonb_build_array(jsonb_build_object('account_id',pg_temp.a('1540'),'amount',60000)));
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000101', '2026-02-01', -1600, 'TEST LENDER');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000102', '2026-02-10', 950, 'TEST LENDER DEPOSIT');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000103', '2026-02-15', -1200, 'OVEN');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000104', '2026-03-01', -300, 'TEST LENDER INTEREST ONLY');
SELECT record_loan_payment('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000101', 600, 1000);
SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000e2', NULL,
  jsonb_build_array(jsonb_build_object('account_id',pg_temp.a('6050'),'amount',50)), 'Net draw', '88000000-0000-0000-0000-000000000102');
SELECT record_asset_purchase('88000000-0000-0000-0000-000000000103', jsonb_build_array(jsonb_build_object('asset_id','88000000-0000-0000-0000-000000000201','amount',1200)));
SELECT record_loan_payment('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000104', 300, 0);

CREATE FUNCTION pg_temp.state() RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT round(principal_balance,2) || '/' || round(drawn,2) || '/' || round(interest_paid,2) || '/' || round(ledger_balance,2) FROM get_loans('88000000-0000-0000-0000-0000000000a1'))
    || '/' || (SELECT round(linked_amount,2) FROM get_asset_ledger_status('88000000-0000-0000-0000-0000000000a1')) $$;
CREATE FUNCTION pg_temp.entries() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(e.id::text, ',' ORDER BY e.reference_id) FROM journal_entries e
  WHERE e.restaurant_id='88000000-0000-0000-0000-0000000000a1' AND e.reference_type='bank_transaction' AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL $$;
SELECT is(pg_temp.state(), '60000.00/61000.00/900.00/60000.00/1200.00', 'the start: the record and the ledger agree');

-- 1. the brand
SELECT set_config('test.e', pg_temp.entries(), true);
SELECT set_transaction_segment(t, NULL, '88000000-0000-0000-0000-0000000000b7') FROM unnest(ARRAY['88000000-0000-0000-0000-000000000101','88000000-0000-0000-0000-000000000102','88000000-0000-0000-0000-000000000103','88000000-0000-0000-0000-000000000104']::uuid[]) t;
SELECT isnt(pg_temp.entries(), current_setting('test.e'), 'a brand change posts new entries');
SELECT is(pg_temp.state(), '60000.00/61000.00/900.00/60000.00/1200.00', 'a brand change keeps the payment, the draw and the purchase');

-- 2. an exclude and its undo
SELECT exclude_bank_transaction(t, 'Test') FROM unnest(ARRAY['88000000-0000-0000-0000-000000000101','88000000-0000-0000-0000-000000000102','88000000-0000-0000-0000-000000000103','88000000-0000-0000-0000-000000000104']::uuid[]) t;
SELECT is(pg_temp.state(), '60000.00/60000.00/0.00/60000.00/0.00', 'an excluded line does not count');
SELECT undo_exclude_bank_transaction(t) FROM unnest(ARRAY['88000000-0000-0000-0000-000000000101','88000000-0000-0000-0000-000000000102','88000000-0000-0000-0000-000000000103','88000000-0000-0000-0000-000000000104']::uuid[]) t;
SELECT is(pg_temp.state(), '60000.00/61000.00/900.00/60000.00/1200.00', 'the undo of the exclude gives all three back');

-- 3. the bank ledger repair
SELECT set_config('test.e', pg_temp.entries(), true);
UPDATE connected_banks SET ledger_account_id=pg_temp.a('1021') WHERE id='88000000-0000-0000-0000-0000000000c1';
SELECT apply_bank_ledger_repair('88000000-0000-0000-0000-0000000000a1', preview_bank_ledger_repair('88000000-0000-0000-0000-0000000000a1')->>'token', true);
SELECT isnt(pg_temp.entries(), current_setting('test.e'), 'the repair posts new entries');
SELECT is(pg_temp.state(), '60000.00/61000.00/900.00/60000.00/1200.00', 'the repair keeps all three');

-- 4. an upload move
SELECT set_config('test.e', pg_temp.entries(), true);
INSERT INTO bank_statement_uploads (id, restaurant_id, connected_bank_id, file_name, raw_file_url) VALUES ('88000000-0000-0000-0000-0000000000f7', '88000000-0000-0000-0000-0000000000a1', '88000000-0000-0000-0000-0000000000c1', 'test.pdf', 'test/test.pdf');
UPDATE bank_transactions SET statement_upload_id='88000000-0000-0000-0000-0000000000f7' WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1';
SELECT is(move_statement_upload('88000000-0000-0000-0000-0000000000f7', '88000000-0000-0000-0000-0000000000c2', true,
  move_statement_upload('88000000-0000-0000-0000-0000000000f7', '88000000-0000-0000-0000-0000000000c2')->>'token')->>'action', 'moved', 'the upload moves');
SELECT isnt(pg_temp.entries(), current_setting('test.e'), 'the move posts new entries');
SELECT is(pg_temp.state(), '60000.00/61000.00/900.00/60000.00/1200.00', 'the move keeps all three');
SELECT is((SELECT count(*)::int FROM get_loan_payment_candidates('88000000-0000-0000-0000-0000000000a1')), 0, 'a payment with a new entry is not a candidate again');
SELECT is((SELECT count(*)::int FROM search_bank_lines('88000000-0000-0000-0000-0000000000a1', 'out', 'oven', NULL, pg_temp.a('1530'))), 0, 'a linked purchase with a new entry does not show again');

-- a reconciled line and a transfer
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000105', '2026-04-01', -500, 'TEST LENDER');
UPDATE bank_transactions SET is_reconciled=true WHERE id IN ('88000000-0000-0000-0000-000000000101', '88000000-0000-0000-0000-000000000102', '88000000-0000-0000-0000-000000000105');
SELECT throws_ok($$SELECT void_loan_payment((SELECT id FROM loan_payments WHERE bank_transaction_id='88000000-0000-0000-0000-000000000101'), 'x')$$, 'LG006', NULL, 'a reconciled payment has no undo');
SELECT throws_ok($$SELECT void_loan_disbursement('88000000-0000-0000-0000-0000000000e2', 'x')$$, 'LG006', NULL, 'a reconciled draw has no undo');
SELECT throws_ok($$SELECT record_loan_payment('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000105', 0, 500)$$, 'LG006', NULL, 'a reconciled line cannot become a payment');
SELECT is((SELECT count(*)::int FROM get_loan_payment_candidates('88000000-0000-0000-0000-0000000000a1')), 0, 'a reconciled line is not a candidate');
UPDATE bank_transactions SET is_reconciled=false WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1';
UPDATE bank_transactions SET is_transfer=true WHERE id='88000000-0000-0000-0000-000000000105';
SELECT throws_ok($$SELECT record_loan_payment('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000105', 0, 500)$$, 'LG042', NULL, 'a transfer cannot become a payment');
SELECT throws_ok($$SELECT record_asset_purchase('88000000-0000-0000-0000-000000000105', jsonb_build_array(jsonb_build_object('asset_id','88000000-0000-0000-0000-000000000201','amount',500)))$$, 'LG042', NULL, 'a transfer cannot become a purchase');

-- a person ends the link, and the undo functions still work
SELECT void_loan_payment((SELECT id FROM loan_payments WHERE bank_transaction_id='88000000-0000-0000-0000-000000000101'), 'x');
SELECT is(pg_temp.state(), '61000.00/61000.00/300.00/61000.00/1200.00', 'the undo of a payment works after a new entry');
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, priority, is_active, auto_apply)
VALUES ('88000000-0000-0000-0000-0000000000a1', 'Lender rule', 'bank_transactions', 'TEST LENDER', 'contains', pg_temp.a('6050'), 9, true, true);
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000106', '2026-04-02', -20, 'TEST LENDER');
SELECT * FROM apply_rules_to_bank_transactions_internal('88000000-0000-0000-0000-0000000000a1');
SELECT is((SELECT string_agg(is_categorized::text, ',' ORDER BY id) FROM bank_transactions WHERE id IN ('88000000-0000-0000-0000-000000000101', '88000000-0000-0000-0000-000000000106')), 'false,true', 'a rule takes a new line, but not a line that the user opened again');
SELECT categorize_bank_transaction('88000000-0000-0000-0000-000000000104'::uuid, pg_temp.a('6020'), NULL::text, NULL::text, NULL::uuid);
SELECT is(pg_temp.state(), '61000.00/61000.00/0.00/61000.00/1200.00', 'a new category ends an interest payment');
SELECT categorize_bank_transaction('88000000-0000-0000-0000-000000000103'::uuid, pg_temp.a('6050'), NULL::text, NULL::text, NULL::uuid);
SELECT is(pg_temp.state(), '61000.00/61000.00/0.00/61000.00/0.00', 'a new category ends the purchase link');
SELECT categorize_bank_transaction('88000000-0000-0000-0000-000000000102'::uuid, pg_temp.a('6020'), NULL::text, NULL::text, NULL::uuid);
SELECT is(pg_temp.state(), '60000.00/60000.00/0.00/60000.00/0.00', 'a new category ends a bank draw');
SELECT lives_ok($$SELECT void_loan_disbursement('88000000-0000-0000-0000-0000000000e2', 'x')$$, 'an undo of an ended draw changes nothing');

SELECT * FROM finish();
ROLLBACK;
