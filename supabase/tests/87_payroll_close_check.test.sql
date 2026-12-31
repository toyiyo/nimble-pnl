-- Payroll close check and the report of old lines. Criteria: docs/accounting/packages/07-payroll.md. Invented data only.
BEGIN;
SELECT plan(27);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('87000000-0000-0000-0000-000000000001', 'payroll-owner@example.com'),
  ('87000000-0000-0000-0000-000000000002', 'payroll-outsider@example.com'),
  ('87000000-0000-0000-0000-000000000003', 'payroll-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('87000000-0000-0000-0000-0000000000a1', 'Payroll Test A', 'America/Chicago'),
  ('87000000-0000-0000-0000-0000000000b1', 'Payroll Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('87000000-0000-0000-0000-000000000001', '87000000-0000-0000-0000-0000000000a1', 'owner'),
  ('87000000-0000-0000-0000-000000000002', '87000000-0000-0000-0000-0000000000b1', 'owner'),
  ('87000000-0000-0000-0000-000000000003', '87000000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('87000000-0000-0000-0000-00000000ac01', '87000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('87000000-0000-0000-0000-00000000ac02', '87000000-0000-0000-0000-0000000000a1', '2005', 'Payroll Taxes Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('87000000-0000-0000-0000-00000000ac03', '87000000-0000-0000-0000-0000000000a1', '2020', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('87000000-0000-0000-0000-00000000ac04', '87000000-0000-0000-0000-0000000000a1', '6002', 'Kitchen Wages', 'expense', 'labor', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('87000000-0000-0000-0000-0000000000a1', 'tips_payable', '', '87000000-0000-0000-0000-00000000ac03'),
  ('87000000-0000-0000-0000-0000000000a1', 'wages', 'Kitchen', '87000000-0000-0000-0000-00000000ac04');
INSERT INTO payroll_departments (restaurant_id, name) SELECT '87000000-0000-0000-0000-0000000000a1', unnest(ARRAY['Kitchen', 'Front', 'Bar', 'Host']);
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('87000000-0000-0000-0000-0000000000a1', '2020-01-01', '2020-01-31', true, now());

-- Net pay 1520, taxes 500, deductions 50. Wages 1600, employer taxes 150,
-- paycheck tips 300, cash tips 40, reimbursements 20.
CREATE FUNCTION pg_temp.payroll(p_from date DEFAULT '2026-03-02', p_to date DEFAULT '2026-03-15',
                                p_check date DEFAULT '2026-03-20') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('provider','gusto','run_type','regular',
    'period_start',p_from,'period_end',p_to,'check_date',p_check,
    'totals', '{"wages":{"regular":1500,"overtime":100},"paycheck_tips":300,"cash_tips":40,"employer_taxes":150,"employee_taxes":350,"deductions":50,"reimbursements":20,"net_pay":1520}'::jsonb,
    'departments',
    '[{"department":"Kitchen","employees":[1,2],"wages":{"regular":1000,"overtime":100},"employer_taxes":90,"employee_taxes":200,"deductions":50,"net_pay":850},
      {"department":"Front","employees":[3,4,5],"wages":{"regular":500},"paycheck_tips":300,"cash_tips":40,"employer_taxes":60,"employee_taxes":150,"reimbursements":20,"net_pay":670}]'::jsonb) $$;
-- The same payroll with Kitchen overtime 150 and net pay 900.
CREATE FUNCTION pg_temp.fixed() RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.payroll() || jsonb_build_object(
    'totals', pg_temp.payroll()->'totals' || '{"wages":{"regular":1500,"overtime":150},"net_pay":1570}',
    'departments', jsonb_set(jsonb_set(pg_temp.payroll()->'departments', '{0,wages,overtime}', '150'), '{0,net_pay}', '900')) $$;
-- A payroll with totals only.
CREATE FUNCTION pg_temp.plain(p_wages numeric, p_from date, p_to date, p_check date, p_more jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('provider','gusto','run_type','regular','period_start',p_from,'period_end',p_to,'check_date',p_check,
    'totals', jsonb_build_object('wages', jsonb_build_object('regular', p_wages), 'employer_taxes', p_wages / 10,
                                 'employee_taxes', p_wages / 5, 'net_pay', p_wages * 4 / 5)) || p_more $$;
-- Debits less credits for one role.
CREATE FUNCTION pg_temp.bal(p_role text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l
  WHERE l.account_id IN (SELECT account_id FROM ledger_account_roles
                         WHERE restaurant_id = '87000000-0000-0000-0000-0000000000a1' AND role = p_role) $$;
CREATE FUNCTION pg_temp.login(p_sub text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN p_sub IS NULL THEN '{"role":"anon"}'
    ELSE json_build_object('sub', '87000000-0000-0000-0000-00000000000' || p_sub, 'role', 'authenticated')::text END, true) $$;
CREATE FUNCTION pg_temp.imp() RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM payroll_imports WHERE restaurant_id = '87000000-0000-0000-0000-0000000000a1' ORDER BY check_date LIMIT 1 $$;

SELECT pg_temp.login('1');
SELECT lives_ok($$SELECT setup_payroll_accounts('87000000-0000-0000-0000-0000000000a1')$$, 'the owner sets up the payroll accounts');

CREATE FUNCTION pg_temp.chk(p_start date) RETURNS text LANGUAGE sql AS $$
  SELECT check_key || ' ' || status || ' ' || count FROM ledger_close_check_payroll('87000000-0000-0000-0000-0000000000a1', p_start, (p_start + interval '1 month - 1 day')::date) $$;
SELECT is(pg_temp.chk('2026-03-01'), 'payroll not_applicable 0', 'a restaurant with no payroll has no check');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('87000000-0000-0000-0000-0000000000c9', '87000000-0000-0000-0000-0000000000a1', 'fa_payroll_9', 'Old Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized) VALUES
  ('87000000-0000-0000-0000-0000000000d9', '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c9', 'pay_d9', '2026-03-18 12:00+00', 'GUSTO NET OLD', -70, true);
SELECT post_bank_transaction_entry('87000000-0000-0000-0000-0000000000d9', '[{"account_id":"87000000-0000-0000-0000-00000000ac04","debit":70}]');
SELECT is(pg_temp.chk('2026-03-01'), 'payroll not_applicable 0', 'an old line with no payroll in the books does not stop a close');
SELECT reverse_bank_transaction_entries('87000000-0000-0000-0000-0000000000d9', 'test');
DELETE FROM bank_transactions WHERE id = '87000000-0000-0000-0000-0000000000d9';
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll());
SELECT is(pg_temp.chk('2026-03-01'), 'payroll open 1', 'a missing month end entry is open');
SELECT is(pg_temp.chk('2026-01-01'), 'payroll not_applicable 0', 'a month before the first payroll has no check');
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-01', '[]');
SELECT is(pg_temp.chk('2026-03-01'), 'payroll ok 0', 'a month with nothing owed is complete');
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-01');
SELECT is(pg_temp.chk('2026-03-01'), 'payroll ok 0', 'the month end entry closes the check');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('87000000-0000-0000-0000-0000000000c1', '87000000-0000-0000-0000-0000000000a1', 'fa_payroll_1', 'Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount) VALUES
  ('87000000-0000-0000-0000-0000000000d1', '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c1', 'pay_d1', '2026-03-18 12:00+00', 'GUSTO NET TEST', -1520),
  ('87000000-0000-0000-0000-0000000000d2', '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c1', 'pay_d2', '2026-03-18 12:00+00', 'GUSTO TAX TEST', -500),
  ('87000000-0000-0000-0000-0000000000d3', '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c1', 'pay_d3', '2026-03-18 12:00+00', 'OTHER TEST', -5);
SELECT is(pg_temp.chk('2026-03-01'), 'payroll open 3', 'each Gusto line with no category is open, and the bank did not pay the payroll');

-- the old way: NET is a wage cost
SELECT post_bank_transaction_entry('87000000-0000-0000-0000-0000000000d1', '[{"account_id":"87000000-0000-0000-0000-00000000ac04","debit":1520}]');
SELECT post_bank_transaction_entry('87000000-0000-0000-0000-0000000000d3', '[{"account_id":"87000000-0000-0000-0000-00000000ac04","debit":5}]');
UPDATE bank_transactions SET is_categorized = true WHERE id IN ('87000000-0000-0000-0000-0000000000d1','87000000-0000-0000-0000-0000000000d3');
SELECT is((SELECT array_agg(description || ' ' || amount || ' ' || account_name || ' ' || line_kind) FROM report_old_payroll_lines('87000000-0000-0000-0000-0000000000a1')), array['GUSTO NET TEST 1520.00 Kitchen Wages net_pay'], 'the report lists the old line in a cost account');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND reference_type='bank_transaction' AND entry_source='user' AND description NOT LIKE '%OLD'), 2, 'the report changes nothing');

-- the older model moved a line with a second entry. The report uses the net amount.
SELECT post_journal_entry('87000000-0000-0000-0000-0000000000a1', '2026-03-18', 'Old move', jsonb_build_array(
  jsonb_build_object('account_id', get_ledger_account('87000000-0000-0000-0000-0000000000a1','net_pay_payable'), 'debit', 1520),
  jsonb_build_object('account_id', '87000000-0000-0000-0000-00000000ac04', 'credit', 1520)),
  'reclassification', '87000000-0000-0000-0000-0000000000e9');
INSERT INTO transaction_reclassifications (restaurant_id, bank_transaction_id, original_category_id, new_category_id, reclass_journal_entry_id)
SELECT '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000d1', '87000000-0000-0000-0000-00000000ac04', get_ledger_account('87000000-0000-0000-0000-0000000000a1','net_pay_payable'), id FROM journal_entries WHERE description = 'Old move';
SELECT is((SELECT count(*)::int FROM report_old_payroll_lines('87000000-0000-0000-0000-0000000000a1')), 0, 'a line that an older entry moved out of the cost account is not in the report');
SELECT match_payroll_bank_transaction('87000000-0000-0000-0000-0000000000d1', jsonb_build_array(jsonb_build_object('payroll_import_id', pg_temp.imp(), 'kind', 'net_pay', 'amount', 1520)));
SELECT match_payroll_bank_transaction('87000000-0000-0000-0000-0000000000d2', jsonb_build_array(jsonb_build_object('payroll_import_id', pg_temp.imp(), 'kind', 'taxes', 'amount', 500)));
SELECT is((SELECT count(*)::int FROM report_old_payroll_lines('87000000-0000-0000-0000-0000000000a1')), 0, 'a match takes the line out of the report');
SELECT is(pg_temp.chk('2026-03-01'), 'payroll ok 0', 'all lines have a match');

-- the month end entry is out of date
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1600,'2026-03-16','2026-03-31','2026-03-31'));
SELECT is(pg_temp.chk('2026-03-01'), 'payroll open 1', 'an entry with an old estimate is open');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-03-31'), 'test');

-- a tax line in a cost account. The amount to pay is open, so the cost counts two times.
SELECT unmatch_payroll_bank_transaction('87000000-0000-0000-0000-0000000000d2', 'test');
SELECT post_bank_transaction_entry('87000000-0000-0000-0000-0000000000d2', '[{"account_id":"87000000-0000-0000-0000-00000000ac04","debit":500}]');
UPDATE bank_transactions SET is_categorized = true WHERE id = '87000000-0000-0000-0000-0000000000d2';
SELECT is(pg_temp.chk('2026-03-01'), 'payroll open 2', 'a tax line in a cost account and an open tax amount are open');
SELECT ok((SELECT detail LIKE '%1 payroll bank lines in a cost account%' AND detail LIKE '%1 payrolls with an amount that the bank did not pay%' FROM ledger_close_check_payroll('87000000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31')), 'the text names both items');
SELECT match_payroll_bank_transaction('87000000-0000-0000-0000-0000000000d2', jsonb_build_array(jsonb_build_object('payroll_import_id', pg_temp.imp(), 'kind', 'taxes', 'amount', 500)));
SELECT is(pg_temp.chk('2026-03-01'), 'payroll ok 0', 'the match closes both items');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized) VALUES
  ('87000000-0000-0000-0000-0000000000d8', '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c1', 'pay_d8', '2026-03-05 12:00+00', 'GUSTO FEE TEST', -40, true);
SELECT post_bank_transaction_entry('87000000-0000-0000-0000-0000000000d8', '[{"account_id":"87000000-0000-0000-0000-00000000ac04","debit":40}]');
SELECT is(pg_temp.chk('2026-03-01'), 'payroll ok 0', 'a Gusto fee is a correct cost');
SELECT is(pg_temp.chk('2026-04-01'), 'payroll open 2', 'in April the deductions are late, and the newer payrolls are missing');
SELECT post_journal_entry('87000000-0000-0000-0000-0000000000a1', '2026-04-10', 'The company keeps the deduction', jsonb_build_array(
  jsonb_build_object('account_id', get_ledger_account('87000000-0000-0000-0000-0000000000a1','payroll_deductions_payable'), 'debit', 50),
  jsonb_build_object('account_id', '87000000-0000-0000-0000-00000000ac04', 'credit', 50)), 'test');
SELECT is(pg_temp.chk('2026-04-01'), 'payroll open 1', 'a payable account with a zero balance is paid');

-- an entry that somebody reversed on a different screen
SELECT reverse_journal_entry((SELECT journal_entry_id FROM payroll_imports WHERE id=pg_temp.imp()), 'test');
SELECT is(pg_temp.chk('2026-03-01'), 'payroll open 1', 'a payroll with no active entry is open');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll())->>'action', 'posted', 'that payroll can post again');
SELECT ok(NOT has_function_privilege('authenticated','ledger_close_check_payroll(uuid,date,date)','execute'), 'clients cannot call the close check');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT * FROM report_old_payroll_lines('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT * FROM report_old_payroll_lines('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT * FROM report_old_payroll_lines('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');

SELECT lives_ok('SET CONSTRAINTS ALL IMMEDIATE', 'each entry balances at commit');
SELECT * FROM finish();
ROLLBACK;
