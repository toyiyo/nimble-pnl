-- Tests for the loan record and for money that the lender paid to vendors.
-- Criteria: docs/accounting/packages/08-loan-assets.md. Invented data only.
BEGIN;
SELECT plan(35);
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

-- the record
SELECT lives_ok($$SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000d1','lender','Test Lender',
  'liability_account_id',pg_temp.a('2500'),'interest_account_id',pg_temp.a('9000'),
  'start_date','2026-01-01','annual_rate_pct',12,'interest_method','monthly'))$$, 'the owner saves a loan');
SELECT is((SELECT lender || annual_rate_pct::int || interest_method FROM loans WHERE id='88000000-0000-0000-0000-0000000000d1'), 'Test Lender12monthly', 'the loan holds the lender, the rate and the method');
SELECT throws_ok($$SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('lender','X','liability_account_id',pg_temp.a('1530'),
  'interest_account_id',pg_temp.a('9000'),'start_date','2026-01-01','annual_rate_pct',12,'interest_method','monthly'))$$, 'LG004', NULL, 'the loan account must be a liability');
SELECT throws_ok($$SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('lender','X','liability_account_id','88000000-0000-0000-0000-0000000b2500',
  'interest_account_id',pg_temp.a('9000'),'start_date','2026-01-01','annual_rate_pct',12,'interest_method','monthly'))$$, 'LG004', NULL, 'the loan account must be in this restaurant');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES ('88000000-0000-0000-0000-0000000000a1', 'loan_interest', pg_temp.a('9000'));
SELECT lives_ok($$SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000d2','lender','Role Lender',
  'liability_account_id',pg_temp.a('2500'),'start_date','2026-01-01','annual_rate_pct',6,'interest_method','30/360'))$$, 'a loan with no interest account uses the role');
SELECT is((SELECT interest_account_id FROM loans WHERE id='88000000-0000-0000-0000-0000000000d2'), pg_temp.a('9000'), 'the role gives the interest account');

-- money from the lender to the vendors
CREATE FUNCTION pg_temp.draw() RETURNS uuid LANGUAGE sql AS $$
  SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000e1', '2026-01-01',
    jsonb_build_array(
      jsonb_build_object('account_id',pg_temp.a('1530'),'amount',40000,'description','Oven'),
      jsonb_build_object('account_id',pg_temp.a('1540'),'amount',15000),
      jsonb_build_object('account_id',pg_temp.a('1700'),'amount',5000)), 'Paid to vendors') $$;
SELECT lives_ok($$SELECT pg_temp.draw()$$, 'a draw with no bank line posts');
SELECT is(pg_temp.bal('1530'), 40000.00, 'equipment has a debit');
SELECT is(pg_temp.bal('1540'), 15000.00, 'buildout has a debit');
SELECT is(pg_temp.bal('1700'), 5000.00, 'startup cost has a debit');
SELECT is(pg_temp.bal('2500'), -60000.00, 'the loan has the full credit');
SELECT is(pg_temp.bal('1000'), 0.00, 'cash does not change');
SELECT is((SELECT principal_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1') WHERE loan_id='88000000-0000-0000-0000-0000000000d1'), 60000.00, 'the loan record shows the balance');
SELECT lives_ok($$SELECT pg_temp.draw()$$, 'a retry of the same draw is safe');
SELECT is(pg_temp.bal('2500'), -60000.00, 'the retry adds nothing');
SELECT throws_ok($$SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000e2', '2026-01-02',
  jsonb_build_array(jsonb_build_object('account_id',pg_temp.a('1531'),'amount',10)), 'x')$$, 'LG004', NULL, 'accumulated depreciation is refused');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('88000000-0000-0000-0000-0000000000a1', '2025-12-01', '2025-12-31', true, now());
SELECT throws_ok($$SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000e3', '2025-12-31',
  jsonb_build_array(jsonb_build_object('account_id',pg_temp.a('1530'),'amount',10)), 'x')$$, 'LG002', NULL, 'a closed month refuses a draw');
SELECT throws_ok($$SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000d1','lender','Test Lender',
  'liability_account_id',pg_temp.a('2650'),'interest_account_id',pg_temp.a('9000'),
  'start_date','2026-01-01','annual_rate_pct',12,'interest_method','monthly'))$$, 'LG006', NULL, 'a loan with entries keeps its liability account');

-- undo
SELECT lives_ok($$SELECT void_loan_disbursement('88000000-0000-0000-0000-0000000000e1', 'Wrong loan')$$, 'the user can undo a draw');
SELECT is((SELECT principal_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1') WHERE loan_id='88000000-0000-0000-0000-0000000000d1'), 0.00, 'the loan record follows the reversal');
SELECT is(pg_temp.bal('2500'), 0.00, 'the ledger follows the reversal');

-- access
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT pg_temp.draw()$$, '42501', NULL, 'a user of a different restaurant cannot post a draw');
SELECT throws_ok($$SELECT * FROM get_loans('88000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot read the loans');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT pg_temp.draw()$$, '42501', NULL, 'a staff member cannot post a draw');
SELECT pg_temp.login(0);
SELECT throws_ok($$SELECT pg_temp.draw()$$, '42501', NULL, 'an anonymous caller cannot post a draw');
SELECT is((SELECT count(*)::int FROM pg_proc p WHERE pronamespace='public'::regnamespace
   AND proname IN ('save_loan','record_loan_disbursement','void_loan_disbursement','get_loans','get_loan_activity','get_loan_payment_candidates',
     'suggest_loan_payment_split','record_loan_payment','void_loan_payment','record_asset_purchase','get_asset_ledger_status',
     'get_accumulated_depreciation_purchases','save_amortization_schedule','stop_amortization_schedule','get_amortization_schedules',
     'get_monthly_entries','get_monthly_entry_summary','count_assets_due','undo_monthly_entry','search_bank_lines','get_asset_register','get_asset_disposal_entries','resolve_asset_disposal','run_monthly_entries','set_monthly_entries_auto','set_asset_depreciation_basis')
   AND has_function_privilege('authenticated', p.oid, 'execute') AND NOT has_function_privilege('anon', p.oid, 'execute')), 26, 'each client function is open to signed-in users only');

SELECT pg_temp.login(1);
-- a draw into the bank: undo, then record it again with a new id
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000301', '2026-02-10', 950, 'TEST LENDER DEPOSIT');
CREATE FUNCTION pg_temp.bankdraw(id text, loan text) RETURNS uuid LANGUAGE sql AS $$
  SELECT record_loan_disbursement(loan::uuid, id::uuid, NULL, jsonb_build_array(jsonb_build_object('account_id',pg_temp.a('1700'),'amount',50)), 'Net draw', '88000000-0000-0000-0000-000000000301') $$;
SELECT lives_ok($$SELECT pg_temp.bankdraw('88000000-0000-0000-0000-0000000000e5', '88000000-0000-0000-0000-0000000000d1')$$, 'a deposit with a kept fee posts');
SELECT is((SELECT principal_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1') WHERE loan_id='88000000-0000-0000-0000-0000000000d1'), 1000.00, 'the draw is the deposit plus the fee');
SELECT throws_ok($$SELECT pg_temp.bankdraw('88000000-0000-0000-0000-0000000000e6', '88000000-0000-0000-0000-0000000000d2')$$, 'LG006', NULL, 'one deposit cannot be two draws');
SELECT throws_ok($$SELECT void_loan_disbursement('88000000-0000-0000-0000-0000000000e5', 'x', '2026-03-01')$$, 'LG001', NULL, 'a bank draw takes no different date');
SELECT void_loan_disbursement('88000000-0000-0000-0000-0000000000e5', 'Wrong loan');
SELECT lives_ok($$SELECT pg_temp.bankdraw('88000000-0000-0000-0000-0000000000e6', '88000000-0000-0000-0000-0000000000d2')$$, 'after an undo, the deposit can post to the correct loan');
SELECT is((SELECT principal_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1') WHERE loan_id='88000000-0000-0000-0000-0000000000d2'), 1000.00, 'the correct loan has the draw');
SELECT is((SELECT principal_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1') WHERE loan_id='88000000-0000-0000-0000-0000000000d1'), 0.00, 'the wrong loan does not');

SELECT pg_temp.login(1);
-- a void with a later date: the balance on a date follows the ledger
SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000f1', '2026-01-05', jsonb_build_array(jsonb_build_object('account_id',pg_temp.a('1530'),'amount',60000)));
SELECT void_loan_disbursement('88000000-0000-0000-0000-0000000000f1', 'x', '2026-03-15');
SELECT is((SELECT principal_balance || '/' || ledger_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1', '2026-01-31') WHERE loan_id='88000000-0000-0000-0000-0000000000d1'), '60000.00/60000.00', 'before the void date, the record has the draw');
SELECT is((SELECT principal_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1', '2026-03-31') WHERE loan_id='88000000-0000-0000-0000-0000000000d1'), 0.00, 'from the void date, the draw is gone');

SELECT * FROM finish();
ROLLBACK;
