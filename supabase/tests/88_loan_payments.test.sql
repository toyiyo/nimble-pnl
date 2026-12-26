-- Tests for the split of a loan payment into interest and principal.
-- Criteria: docs/accounting/packages/08-loan-assets.md. Invented data only.
BEGIN;
SELECT plan(46);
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

SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000d1','lender','Test Lender',
  'liability_account_id',pg_temp.a('2500'),'interest_account_id',pg_temp.a('9000'),'fee_account_id',pg_temp.a('6050'),
  'escrow_account_id',pg_temp.a('1600'),'start_date','2026-01-01','annual_rate_pct',12,'interest_method','monthly'));
SELECT record_loan_disbursement('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-0000000000e1', '2026-01-01',
  jsonb_build_array(jsonb_build_object('account_id',pg_temp.a('1530'),'amount',40000),
                    jsonb_build_object('account_id',pg_temp.a('1540'),'amount',20000)), 'Paid to vendors');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000101', '2026-02-01', -1600, 'TEST LENDER PAYMENT');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000102', '2026-03-01', -1590, 'TEST LENDER PAYMENT');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000103', '2026-04-01', -1580, 'TEST LENDER PAYMENT');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000104', '2026-05-01', -1800, 'TEST LENDER PAYMENT');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000105', '2026-05-02', -40, 'SOMETHING ELSE');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000106', '2026-05-03', 500, 'TEST LENDER REFUND');

-- the suggestion
CREATE FUNCTION pg_temp.sug(m text) RETURNS numeric LANGUAGE sql AS $$
  UPDATE loans SET interest_method = m WHERE id='88000000-0000-0000-0000-0000000000d1';
  SELECT interest FROM suggest_loan_payment_split('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000101') $$;
SELECT is(pg_temp.sug('actual/365'), 611.51, '31 days on a year of 365');
SELECT is(pg_temp.sug('actual/360'), 620.00, '31 days on a year of 360');
SELECT is(pg_temp.sug('30/360'), 600.00, 'each month has 30 days');
SELECT is(pg_temp.sug('monthly'), 600.00, 'one twelfth of the rate');
SELECT is((SELECT principal FROM suggest_loan_payment_split('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000101')), 1000.00, 'the principal is the payment less the interest');
SELECT is((SELECT count(*)::int FROM get_loan_payment_candidates('88000000-0000-0000-0000-0000000000a1')), 4, 'the bank lines of the lender are candidates, not a refund or a different payee');

-- three payments
CREATE FUNCTION pg_temp.pay(t int, i numeric, p numeric, f numeric DEFAULT 0, e numeric DEFAULT 0, s numeric DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  SELECT record_loan_payment('88000000-0000-0000-0000-0000000000d1', ('88000000-0000-0000-0000-000000000' || t)::uuid, i, p, f, e, s) $$;
SELECT lives_ok($$SELECT pg_temp.pay(101, 600, 1000)$$, 'payment 1 uses the suggestion');
SELECT is((SELECT interest FROM suggest_loan_payment_split('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000102')), 590.00, 'the next suggestion uses the new balance');
SELECT lives_ok($$SELECT pg_temp.pay(102, 590, 1000)$$, 'payment 2 uses the suggestion');
SELECT is((SELECT interest FROM suggest_loan_payment_split('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000103')), 580.00, 'the suggestion for payment 3 is 580.00');
SELECT lives_ok($$SELECT pg_temp.pay(103, 581.13, 998.87, 0, 0, 57001.13)$$, 'payment 3 uses the amounts of the statement');
SELECT is(pg_temp.bal('2500'), -57001.13, 'the loan account equals the statement');
SELECT is((SELECT principal_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1')), 57001.13, 'the loan record equals the statement');
SELECT is((SELECT statement_difference FROM get_loans('88000000-0000-0000-0000-0000000000a1')), 0.00, 'the screen shows no difference to the statement');
SELECT is((SELECT split_source FROM loan_payments WHERE bank_transaction_id='88000000-0000-0000-0000-000000000103'), 'statement', 'the record says that the statement gave the split');
SELECT is((SELECT sum(l.debit_amount - l.credit_amount) FROM journal_entry_lines l JOIN chart_of_accounts c ON c.id=l.account_id
           WHERE c.restaurant_id='88000000-0000-0000-0000-0000000000a1' AND c.account_type IN ('revenue','expense','cogs')), 1771.13, 'only the interest is on the P&L');
SELECT is(pg_temp.bal('1000'), -4770.00, 'cash has the three full payments');

-- a balance on an earlier date
SELECT is((SELECT principal_balance || '/' || interest_paid || '/' || ledger_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1', '2026-02-28')), '59000.00/600.00/59000.00', 'the loan has its balance on a date');
SELECT is((SELECT count(*)::int FROM get_loans('88000000-0000-0000-0000-0000000000a1', '2025-12-31')), 0, 'a loan is not in the list before its start');

-- fees and escrow
SELECT lives_ok($$SELECT pg_temp.pay(104, 570.01, 1000, 29.99, 200)$$, 'a payment can have a fee and an escrow part');
SELECT is(pg_temp.bal('6050') || '/' || pg_temp.bal('1600'), '29.99/200.00', 'the fee and the escrow go to their accounts');
SELECT is((SELECT is_categorized AND is_split FROM bank_transactions WHERE id='88000000-0000-0000-0000-000000000104'), true, 'the bank line is not open work');

-- retry, change, undo
SELECT lives_ok($$SELECT pg_temp.pay(103, 581.13, 998.87, 0, 0, 57001.13)$$, 'a retry is safe');
SELECT is(pg_temp.bal('2500'), -56001.13, 'the retry adds nothing');
SELECT throws_ok($$SELECT pg_temp.pay(101, 600, 999)$$, 'LG001', NULL, 'the parts must equal the payment');
SELECT throws_ok($$SELECT pg_temp.pay(105, 0, 60000)$$, 'LG001', NULL, 'the parts cannot be more than the payment');
SELECT throws_ok($$SELECT pg_temp.pay(106, 0, 500)$$, 'LG001', NULL, 'money that comes in is not a payment');
SELECT lives_ok($$SELECT void_loan_payment((SELECT id FROM loan_payments WHERE bank_transaction_id='88000000-0000-0000-0000-000000000104'), 'Wrong split')$$, 'the user can undo a payment');
SELECT is((SELECT principal_balance FROM get_loans('88000000-0000-0000-0000-0000000000a1')), 57001.13, 'the balance goes back');

-- closed month and access
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('88000000-0000-0000-0000-0000000000a1', '2026-05-01', '2026-05-31', true, now());
SELECT throws_ok($$SELECT pg_temp.pay(104, 570.01, 1000, 29.99, 200)$$, 'LG002', NULL, 'a closed month refuses a payment');
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT pg_temp.pay(103, 580, 1000)$$, '42501', NULL, 'a user of a different restaurant cannot split a payment');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT * FROM suggest_loan_payment_split('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000103')$$, '42501', NULL, 'a staff member cannot read a suggestion');

SELECT pg_temp.login(1);
UPDATE fiscal_periods SET is_closed=false WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1';
UPDATE loans SET interest_method='monthly' WHERE id='88000000-0000-0000-0000-0000000000d1';
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000107', '2026-04-10', -500, 'TEST LENDER EXTRA');
SELECT is((SELECT interest || '/' || principal FROM suggest_loan_payment_split('88000000-0000-0000-0000-0000000000d1', '88000000-0000-0000-0000-000000000107')), '0.00/500.00', 'an extra payment in the same month has no interest');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000108', '2026-06-01', -57001.13, 'TEST LENDER PAYOFF');
SELECT lives_ok($$SELECT pg_temp.pay(108, 0, 57001.13)$$, 'the payoff posts');
SELECT throws_ok($$SELECT pg_temp.pay(107, 0, 500)$$, 'LG001', NULL, 'an earlier payment cannot make the balance negative');
-- lines from before the opening balance are not payments to split
SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000d3','lender','Old Lender','liability_account_id',pg_temp.a('2500'),
  'interest_account_id',pg_temp.a('9000'),'start_date','2020-01-01','annual_rate_pct',12,'interest_method','monthly','opening_principal',10000,'opening_date','2026-03-01'));
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000109', '2025-05-01', -300, 'OLD LENDER');
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000110', '2026-03-20', -300, 'OLD LENDER');
SELECT is((SELECT string_agg(payment_date::text, ',') FROM get_loan_payment_candidates('88000000-0000-0000-0000-0000000000a1') WHERE loan_id='88000000-0000-0000-0000-0000000000d3'), '2026-03-20', 'the list starts at the opening balance');
-- the bank line search
SELECT is((SELECT string_agg(line_date::text, ',') FROM search_bank_lines('88000000-0000-0000-0000-0000000000a1', 'out', 'old 300 2025')), '2025-05-01', 'the search finds words in the text, the amount and the date');
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT * FROM search_bank_lines('88000000-0000-0000-0000-0000000000a1', 'out')$$, '42501', NULL, 'a user of a different restaurant cannot search the bank lines');

SELECT pg_temp.login(1);
-- the months of interest: due on day 28, balance 12000, rate 12
SELECT save_loan('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id','88000000-0000-0000-0000-0000000000d8','lender','Late Lender','liability_account_id',pg_temp.a('2500'),
  'interest_account_id',pg_temp.a('9000'),'start_date','2026-01-28','annual_rate_pct',12,'interest_method','monthly','opening_principal',12000,'opening_date','2026-01-28'));
CREATE FUNCTION pg_temp.late(id text, d date) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  PERFORM pg_temp.bank(id, d, -1000, 'LATE');
  SELECT * INTO r FROM suggest_loan_payment_split('88000000-0000-0000-0000-0000000000d8', id::uuid);
  PERFORM record_loan_payment('88000000-0000-0000-0000-0000000000d8', id::uuid, r.interest, r.principal);
  RETURN r.interest_months || '/' || r.interest;
END $$;
SELECT is(pg_temp.late('88000000-0000-0000-0000-000000000501', '2026-02-27'), '1/120.00', 'one day early is one month');
SELECT is(pg_temp.late('88000000-0000-0000-0000-000000000502', '2026-04-01'), '1/111.20', 'some days late is one month');
SELECT is(pg_temp.late('88000000-0000-0000-0000-000000000503', '2026-04-28'), '1/102.31', 'the second payment of a calendar month has its own month');
SELECT is(pg_temp.late('88000000-0000-0000-0000-000000000504', '2026-05-10'), '0/0.00', 'an extra payment has no month');
SELECT is(pg_temp.late('88000000-0000-0000-0000-000000000505', '2026-07-20'), '2/166.67', 'a missed month gives two months');
SELECT is(pg_temp.late('88000000-0000-0000-0000-000000000506', '2026-08-01'), '1/75.00', 'the next payment counts from the last month that has interest');
SELECT is((SELECT string_agg(interest_months::text, '' ORDER BY payment_date) FROM loan_payments WHERE loan_id='88000000-0000-0000-0000-0000000000d8'), '111021', 'the record has the months');
SELECT is((SELECT count(interest_months)::int FROM get_loan_payment_candidates('88000000-0000-0000-0000-0000000000a1') WHERE lender='Late Lender'), 0, 'the list has the number of months');

SELECT * FROM finish();
ROLLBACK;
