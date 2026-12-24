-- Payroll import. Criteria: docs/accounting/packages/07-payroll.md. Invented data only.
BEGIN;
SELECT plan(123);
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
  SELECT id FROM payroll_imports WHERE restaurant_id = '87000000-0000-0000-0000-0000000000a1' ORDER BY (source_payroll_id::text LIKE '%f2') IS TRUE, check_date LIMIT 1 $$;

SELECT pg_temp.login('1');
SELECT lives_ok($$SELECT setup_payroll_accounts('87000000-0000-0000-0000-0000000000a1')$$, 'the owner sets up the payroll accounts');

-- setup
SELECT is((SELECT account_id FROM ledger_account_roles WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND role='payroll_taxes_payable'), '87000000-0000-0000-0000-00000000ac02'::uuid, 'the setup uses the account that exists');
SELECT is((SELECT count(*)::int FROM ledger_account_roles WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND qualifier='' AND role IN ('wages','employer_taxes','employee_benefits','reimbursements','net_pay_payable','payroll_taxes_payable','payroll_deductions_payable','accrued_payroll')), 8, 'each payroll role has an account');
SELECT is((SELECT setup_payroll_accounts('87000000-0000-0000-0000-0000000000a1')), 0, 'a second setup adds nothing');

-- a preview writes nothing
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll(), NULL, true)->>'action', 'new', 'the preview of a new payroll says new');
SELECT is((SELECT count(*)::int FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1'), 0, 'the preview writes nothing');

-- post
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll())->>'action', 'posted', 'the payroll posts');
SELECT is((SELECT array[total_debit,total_credit] FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND reference_type='payroll'), array[2070.00,2070.00], 'the entry balances at 2070');
SELECT is((SELECT entry_date FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND reference_type='payroll'), '2026-03-20'::date, 'the entry uses the check date');
SELECT is(pg_temp.bal('wages'), 1600.00, 'wages have the gross wages only');
SELECT is((SELECT sum(debit_amount) FROM journal_entry_lines WHERE account_id='87000000-0000-0000-0000-00000000ac04'), 1100.00, 'the kitchen account has the kitchen wages');
SELECT is((SELECT count(*)::int FROM journal_entry_lines WHERE account_id='87000000-0000-0000-0000-00000000ac04'), 2, 'regular and overtime are two lines');
SELECT is(pg_temp.bal('employer_taxes'), 150.00, 'employer taxes are a cost');
SELECT is(pg_temp.bal('tips_payable'), 300.00, 'only paycheck tips reduce tips owed');
SELECT is(pg_temp.bal('reimbursements'), 20.00, 'a reimbursement is not a wage');
SELECT is(pg_temp.bal('net_pay_payable'), -1520.00, 'net pay is an amount to pay');
SELECT is(pg_temp.bal('payroll_taxes_payable'), -500.00, 'taxes to pay hold the employee and the employer parts');
SELECT is(pg_temp.bal('payroll_deductions_payable'), -50.00, 'deductions have their own liability');

-- the same file again
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll())->>'action', 'unchanged', 'a second import changes nothing');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1'), 1, 'one entry exists after the second import');

-- a corrected file
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed())->>'action', 'needs_confirm', 'a corrected file needs a confirm');
SELECT is(pg_temp.bal('wages'), 1600.00, 'nothing changes before the confirm');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed())->'changes', '[{"department":"Kitchen","field":"net_pay","old":850,"new":900},{"department":"Kitchen","field":"overtime","old":100,"new":150}]'::jsonb, 'the preview shows each difference');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 7)->>'action', 'needs_confirm', 'a stale confirm is refused');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 1, true)->>'action', 'needs_confirm', 'a preview with a revision writes nothing');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 1)->>'action', 'replaced', 'a confirm replaces the entry');
SELECT is(pg_temp.bal('wages'), 1650.00, 'the books have the corrected wages');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 1)->>'action', 'unchanged', 'a retry of the confirm changes nothing');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll(), 1)->>'action', 'needs_confirm', 'an old revision cannot bring the old file back');

-- only the labels change: the entry gets the new labels
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(150, '2026-05-01', '2026-05-14', '2026-05-20', '{"departments":[{"department":"Bar","employees":[6,7],"wages":{"regular":100},"employer_taxes":10,"employee_taxes":20,"net_pay":80},{"department":"Host","employees":[8,9],"wages":{"regular":50},"employer_taxes":5,"employee_taxes":10,"net_pay":40}]}'));
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(150, '2026-05-01', '2026-05-14', '2026-05-20', '{"departments":[{"department":"Bar","employees":[6,7],"wages":{"regular":50},"employer_taxes":5,"employee_taxes":10,"net_pay":40},{"department":"Host","employees":[8,9],"wages":{"regular":100},"employer_taxes":10,"employee_taxes":20,"net_pay":80}]}'), 1)->>'action', 'replaced', 'a move between departments replaces the entry');
SELECT is((SELECT l.debit_amount FROM journal_entry_lines l JOIN payroll_imports p USING (journal_entry_id) WHERE p.restaurant_id='87000000-0000-0000-0000-0000000000a1' AND p.check_date='2026-05-20' AND l.description='Host: regular'), 100.00, 'the active entry has the new department amounts');

-- one payroll from two sources
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed() - 'departments' || '{"source_payroll_id":"87000000-0000-0000-0000-0000000000f1"}')->>'action', 'unchanged', 'the same payroll with a source id does not post two times');
SELECT is((SELECT source_payroll_id FROM payroll_imports WHERE id=pg_temp.imp()), '87000000-0000-0000-0000-0000000000f1'::uuid, 'the row takes the source id');
SELECT is((SELECT jsonb_array_length(departments) FROM payroll_imports WHERE id=pg_temp.imp()), 2, 'the department split stays');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed())->>'action', 'unchanged', 'the file again finds the same row');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(10,'2026-03-02','2026-03-15','2026-03-20','{"source_payroll_id":"87000000-0000-0000-0000-0000000000f2"}'))->>'action', 'posted', 'a different source id with the same dates is a different payroll');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(11,'2026-03-02','2026-03-15','2026-03-20'))$$, 'LG005', NULL, 'a file that can be one of two payrolls is refused');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed() || '{"check_date":"2026-03-23","source_payroll_id":"87000000-0000-0000-0000-0000000000f1"}')->'changes', '[{"department":null,"field":"check_date","old":"2026-03-20","new":"2026-03-23"}]'::jsonb, 'a new check date of the same source id is a correction');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed() || '{"check_date":"2026-03-23"}', NULL, true)->>'similar_check_date', '2026-03-20', 'the preview warns about the same period with a different check date');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND source_payroll_id='87000000-0000-0000-0000-0000000000f2'), 'test');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-05-20'), 'test');
SELECT is(pg_temp.bal('wages'), 1650.00, 'the undone payrolls leave no wages');

-- totals only, zero, and paper checks
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(0,'2026-06-01','2026-06-14','2026-06-19','{"run_type":"off_cycle"}'))->>'action', 'nothing_to_post', 'a payroll with all totals zero posts nothing');
SELECT is((SELECT count(*)::int FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-06-19'), 0, 'a zero payroll makes no row');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(100,'2026-06-01','2026-06-14','2026-06-19','{"check_amount":30}'))->>'action', 'posted', 'a payroll with totals only posts');
SELECT is((SELECT array[net_pay, paper_checks] FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE check_date='2026-06-19'), array[50.00,30.00], 'the paper check is not in the direct deposits');
SELECT is((SELECT sum(credit_amount) FROM journal_entry_lines l JOIN payroll_imports p USING (journal_entry_id) WHERE p.restaurant_id='87000000-0000-0000-0000-0000000000a1' AND p.check_date='2026-06-19' AND l.account_id=p.net_pay_account_id), 80.00, 'the entry has the full net pay');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(100,'2026-07-01','2026-07-14','2026-07-19','{"check_amount":81}'))$$, 'LG001', NULL, 'paper checks above the net pay are refused');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-06-19'), 'test');

-- one payroll with a different run type name in each source
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1000,'2026-09-01','2026-09-14','2026-09-18','{"run_type":"bonus"}'));
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1000,'2026-09-01','2026-09-14','2026-09-18','{"run_type":"off_cycle","source_payroll_id":"87000000-0000-0000-0000-0000000000f3"}'))->>'action', 'needs_confirm', 'a bonus file and an off-cycle id with the same totals are one payroll');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1000,'2026-09-01','2026-09-14','2026-09-18'), NULL, true)->>'similar_check_date', '2026-09-18', 'the preview warns about equal totals with a different run type');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1000,'2026-09-01','2026-09-14','2026-09-18','{"run_type":"off_cycle","source_payroll_id":"87000000-0000-0000-0000-0000000000f3"}'), 1);
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1000,'2026-08-31','2026-09-13','2026-09-18','{"run_type":"off_cycle","source_payroll_id":"87000000-0000-0000-0000-0000000000f3"}'), 2)->>'action', 'replaced', 'a new pay period of the same source id is a correction');
SELECT is((SELECT e.description FROM journal_entries e JOIN payroll_imports p ON p.journal_entry_id=e.id WHERE p.restaurant_id='87000000-0000-0000-0000-0000000000a1' AND p.check_date='2026-09-18'), 'Payroll 2026-08-31 to 2026-09-13', 'the entry text has the new period');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-09-18'), 'test');

-- two off-cycle payrolls with the same dates and equal totals
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(300,'2026-10-01','2026-10-14','2026-10-16','{"run_type":"off_cycle"}'));
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(300,'2026-10-01','2026-10-14','2026-10-16','{"run_type":"off_cycle"}'))->>'action', 'needs_choice', 'equal off-cycle payrolls with no id need a decision');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(300,'2026-10-01','2026-10-14','2026-10-16','{"run_type":"off_cycle"}'), NULL, false, '87000000-0000-0000-0000-0000000000f7')->>'action', 'posted', 'the user can say that it is a second payroll');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(300,'2026-10-01','2026-10-14','2026-10-16','{"run_type":"off_cycle"}'), NULL, false, '87000000-0000-0000-0000-0000000000f7')->>'action', 'unchanged', 'a retry of the second payroll changes nothing');
SELECT is((SELECT count(*)::int FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-10-16'), 2, 'two rows exist');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(300,'2026-10-01','2026-10-14','2026-10-16','{"run_type":"off_cycle"}'), NULL, true)->>'action', 'needs_choice', 'a third time needs a decision again');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000b1', pg_temp.plain(300,'2026-10-01','2026-10-14','2026-10-16'), NULL, false, '87000000-0000-0000-0000-0000000000f7')$$, '42501', NULL, 'the new id does not open a different restaurant');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-10-16';

-- a second off-cycle payroll that has an id
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(100,'2026-12-01','2026-12-14','2026-12-18','{"run_type":"off_cycle"}'));
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(500,'2026-12-01','2026-12-14','2026-12-18','{"run_type":"off_cycle","source_payroll_id":"87000000-0000-0000-0000-0000000000f8"}'))->>'can_be_second', 'true', 'a payroll with an id can be a second payroll when the first has no id');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(100,'2026-12-01','2026-12-14','2026-12-18','{"run_type":"off_cycle","source_payroll_id":"87000000-0000-0000-0000-0000000000f8"}'))->>'action', 'needs_choice', 'equal totals with an id also need a decision');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(500,'2026-12-01','2026-12-14','2026-12-18','{"run_type":"off_cycle","source_payroll_id":"87000000-0000-0000-0000-0000000000f8"}'), NULL, false, '87000000-0000-0000-0000-0000000000f9')->>'action', 'posted', 'the second payroll posts');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(500,'2026-12-01','2026-12-14','2026-12-18','{"run_type":"off_cycle","source_payroll_id":"87000000-0000-0000-0000-0000000000f8"}'), NULL, false, '87000000-0000-0000-0000-0000000000fa')->>'action', 'unchanged', 'an id that is in the books is not a second payroll');
SELECT is((SELECT count(*)::int FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-12-18' AND status='posted'), 2, 'the first payroll stays');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(500,'2026-12-01','2026-12-14','2026-12-18','{"run_type":"off_cycle","source_payroll_id":"87000000-0000-0000-0000-0000000000f8"}'))->>'action', 'unchanged', 'the id finds the second payroll again');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-12-18';

-- a run type that changes to the type of a different row
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(100,'2026-12-01','2026-12-14','2026-12-22','{"run_type":"off_cycle"}'));
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(500,'2026-12-01','2026-12-14','2026-12-22','{"run_type":"bonus"}'));
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(500,'2026-12-01','2026-12-14','2026-12-22','{"run_type":"off_cycle"}'), 1)->>'action', 'replaced', 'a new run type does not collide with a different payroll');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-12-22';

-- one employee in a department
-- Each department has one wage type. The taxes and the net pay follow from it.
CREATE FUNCTION pg_temp.small(p_departments jsonb) RETURNS jsonb LANGUAGE sql AS $$
  WITH d AS (SELECT x.value AS v, w.key AS t, w.value::numeric AS amount
             FROM jsonb_array_elements(p_departments) x, jsonb_each_text(x.value->'wages') w)
  SELECT pg_temp.plain((SELECT sum(amount) FROM d), '2026-11-02','2026-11-15','2026-11-20', '{}')
    || jsonb_build_object('departments', (SELECT jsonb_agg(v || jsonb_build_object(
         'employer_taxes', amount / 10, 'employee_taxes', amount / 5, 'net_pay', amount * 4 / 5)) FROM d))
    || jsonb_build_object('totals', pg_temp.plain((SELECT sum(amount) FROM d), '2026-11-02','2026-11-15','2026-11-20')->'totals'
         || jsonb_build_object('wages', (SELECT jsonb_object_agg(t, a) FROM (SELECT t, sum(amount) AS a FROM d GROUP BY t) x))) $$;
CREATE FUNCTION pg_temp.dept(p text, w numeric, e jsonb, t text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('department', p, 'employees', e, 'wages', jsonb_build_object(t, w)) $$;
CREATE FUNCTION pg_temp.split() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(l.description || ' ' || l.debit_amount, ', ' ORDER BY l.description)
  FROM payroll_imports p JOIN journal_entry_lines l USING (journal_entry_id) JOIN chart_of_accounts a ON a.id = l.account_id
  WHERE p.restaurant_id='87000000-0000-0000-0000-0000000000a1' AND p.check_date='2026-11-20' AND p.status='posted' AND l.debit_amount > 0 AND l.description NOT LIKE '%taxes' $$;
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.small(jsonb_build_array(pg_temp.dept('Kitchen',600,'[1]','regular'), pg_temp.dept('Bar',500,'[2]','regular'), pg_temp.dept('Front',900,'[3,4]','regular'))));
SELECT is(pg_temp.split(), 'Front: regular 900.00, Other departments: wages 1100.00', 'two departments with one employee use one shared line');
SELECT is((SELECT count(*)::int FROM ledger_history h JOIN journal_entries e ON e.id = h.entity_id WHERE e.restaurant_id='87000000-0000-0000-0000-0000000000a1' AND e.entry_date = '2026-11-20' AND h.new_values::text ~ '"debit": (600|500)\M'), 0, 'the history has no pay of one person');
SELECT ok(NOT ((SELECT departments::text FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-11-20') LIKE '%employees%'), 'the books do not keep the employee numbers');
SELECT is((SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.small(jsonb_build_array(pg_temp.dept('Kitchen',600,'[1]','regular'), pg_temp.dept('Bar',500,'[2]','regular'), pg_temp.dept('Front',900,'[3,4]','regular')))))->>'action', 'unchanged', 'the same payroll is still the same');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-11-20'), 'test');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.small(jsonb_build_array(pg_temp.dept('Host',600,'[1]','salary'), pg_temp.dept('Bar',500,'[2,3]','regular'), pg_temp.dept('Kitchen',900,'[4,5]','regular'))));
SELECT is(pg_temp.split(), 'Kitchen: regular 900.00, Other departments: wages 1100.00', 'the smallest department joins one person, and the shared line has no wage type');
SELECT ok(NOT EXISTS (SELECT 1 FROM ledger_history h JOIN journal_entries e ON e.id = h.entity_id WHERE e.restaurant_id='87000000-0000-0000-0000-0000000000a1' AND e.entry_date = '2026-11-20' AND h.new_values::text LIKE '%salary%'), 'the history has no salary of one person');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-11-20'), 'test');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.small(jsonb_build_array(pg_temp.dept('Host',300,'[1]','regular'), pg_temp.dept('Bar',477,'[1]','regular'), pg_temp.dept('Kitchen',900,'[4,5]','regular'))));
SELECT is(pg_temp.split(), 'Other departments: wages 1677.00', 'one person in two departments is one person');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-11-20'), 'test');
SELECT lives_ok($$SELECT save_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Kitchen', '87000000-0000-0000-0000-00000000ac04', true)$$, 'the owner marks a department as private');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.small(jsonb_build_array(pg_temp.dept('Kitchen',600,'[1,2,3]','regular'), pg_temp.dept('Bar',500,'[4,5]','regular'), pg_temp.dept('Front',900,'[6,7]','regular'))));
SELECT is(pg_temp.split(), 'Bar: regular 500.00, Front: regular 900.00, Other departments: wages 600.00', 'a private department uses the shared line');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-11-20'), 'test');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.small(jsonb_build_array(pg_temp.dept('Bar',500,'null','regular'), pg_temp.dept('Host',400,'[4,5]','regular'), pg_temp.dept('Front',900,'[6,7]','regular'))));
SELECT is(pg_temp.split(), 'Front: regular 900.00, Other departments: wages 900.00', 'a department with no employee numbers counts as one person');
SELECT reverse_payroll_import((SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date='2026-11-20'), 'test');

-- the list of departments
SELECT is((SELECT array_agg(name || ' ' || is_private || ' ' || COALESCE(wages_account_id::text, '-') ORDER BY name) FROM get_payroll_departments('87000000-0000-0000-0000-0000000000a1') WHERE name IN ('Bar', 'Kitchen')), array['Bar false -', 'Kitchen true 87000000-0000-0000-0000-00000000ac04'], 'the list has the account and the private mark');
SELECT save_payroll_department('87000000-0000-0000-0000-0000000000a1', 'kitchen', NULL, false);
SELECT is((SELECT array_agg(name || ' ' || COALESCE(wages_account_id::text, '-')) FROM get_payroll_departments('87000000-0000-0000-0000-0000000000a1') WHERE lower(name) = 'kitchen'), array['Kitchen -'], 'a second save changes the same department');
SELECT save_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Kitchen', '87000000-0000-0000-0000-00000000ac04', false);
SELECT throws_ok($$SELECT save_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Office', '87000000-0000-0000-0000-00000000ac03', false)$$, 'LG004', NULL, 'wages need a cost account');
SELECT lives_ok($$SELECT delete_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Host')$$, 'the owner deletes a department');
SELECT is((SELECT count(*)::int FROM get_payroll_departments('87000000-0000-0000-0000-0000000000a1') WHERE name = 'Host'), 0, 'the list is shorter');

-- bad files
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17') #- '{departments}' || '{"totals":{"wages":{"regular":100},"net_pay":99}}')$$, 'LG001', 'The net pay does not agree with the other amounts. The difference is -1.00', 'a net pay that does not agree is refused with the difference');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,employer_taxes}', '95'))$$, 'LG001', 'The departments do not add up to the payroll. The difference in employer_taxes is 5.00', 'a split that does not add up is refused with the difference');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17') - 'totals')$$, 'LG001', NULL, 'a payroll with no totals is refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll('2019-12-29','2020-01-11','2020-01-17'))$$, 'LG002', NULL, 'a closed month refuses a payroll');

-- privacy
INSERT INTO employees (restaurant_id, name, position) VALUES ('87000000-0000-0000-0000-0000000000a1', 'Zelda Quill', 'Cook');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17') || '{"employee_name":"Zelda Quill"}')$$, 'LG001', 'The payroll has a field that is not permitted', 'a field that is not known is refused, and the message has no value');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,ssn}', '"000-00-0000"'))$$, 'LG001', 'The payroll has a field that is not permitted', 'a department field that is not known is refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,wages,Zelda Quill}', '5'))$$, 'LG001', 'The payroll has a field that is not permitted', 'a wage type that is not known is refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,department}', '"zelda quill"'))$$, 'LG001', 'A department has the name of an employee', 'a department with the name of an employee is refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,department}', '"Jane Example"'))$$, 'LG001', 'A department is not in the list of this restaurant', 'a person who is not an employee row is refused, and the message has no value');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,department}', '"Zelda Quill (Manager)"'))$$, 'LG001', 'A department has the name of an employee', 'a department that contains all the words of a name is refused');
SELECT throws_ok($$SELECT save_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Manager Quill Zelda', NULL, false)$$, 'LG001', 'A department has the name of an employee', 'the list refuses the name of an employee');
SELECT is((SELECT count(*)::int FROM (SELECT to_jsonb(p)::text t FROM payroll_imports p UNION ALL SELECT to_jsonb(j)::text FROM journal_entries j UNION ALL SELECT to_jsonb(l)::text FROM journal_entry_lines l UNION ALL SELECT to_jsonb(h)::text FROM ledger_history h) x WHERE t ILIKE '%quill%' OR t LIKE '%000-00-0000%'), 0, 'no name and no tax number is in the books');

SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,department}', '"Quill, Zelda"'))$$, 'LG001', 'A department has the name of an employee', 'the words of a name in a different order are refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,department}', '"000-00-0000"'))$$, 'LG001', NULL, 'a department with a long number is refused');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE entity_type='payroll_import' AND new_values::text ~ 'employee_taxes|cash_tips|Kitchen'), 0, 'the history has no pay detail');
UPDATE fiscal_periods SET period_start='2026-03-01', period_end='2026-03-31' WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1';
SELECT throws_ok($$SELECT reverse_payroll_import(pg_temp.imp(), 'x')$$, 'LG002', NULL, 'a closed month refuses an undo on the original date');
UPDATE fiscal_periods SET period_start='2020-01-01', period_end='2020-01-31' WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1';

-- undo
SELECT lives_ok($$SELECT reverse_payroll_import(pg_temp.imp(), 'Wrong company')$$, 'an import can be reversed');
SELECT is(pg_temp.bal('wages') + pg_temp.bal('tips_payable') + pg_temp.bal('net_pay_payable'), 0.00, 'the reversal nets to zero');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll())->>'action', 'posted', 'the payroll can post again after a reversal');

-- access
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll())$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll())$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll())$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT reverse_payroll_import(pg_temp.imp(), 'x')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT reverse_payroll_import(pg_temp.imp(), 'x')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT reverse_payroll_import(pg_temp.imp(), 'x')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT * FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT * FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT * FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT setup_payroll_accounts('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT setup_payroll_accounts('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT setup_payroll_accounts('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT save_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Office', NULL, false)$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT save_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Office', NULL, false)$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT save_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Office', NULL, false)$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT delete_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Bar')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT delete_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Bar')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT delete_payroll_department('87000000-0000-0000-0000-0000000000a1', 'Bar')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT * FROM get_payroll_departments('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT * FROM get_payroll_departments('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT * FROM get_payroll_departments('87000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT ok(NOT has_function_privilege('anon','import_payroll(uuid,jsonb,integer,boolean,uuid)','execute'), 'anon cannot call the import');
SELECT ok(NOT has_table_privilege('authenticated','payroll_imports','INSERT,UPDATE,DELETE') AND NOT has_table_privilege('authenticated','payroll_bank_matches','INSERT,UPDATE,DELETE'), 'clients cannot write to the payroll tables');
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM payroll_imports WHERE status='posted'), 1, 'the owner reads the payroll rows');
SELECT pg_temp.login('2');
SELECT is((SELECT count(*)::int FROM payroll_imports), 0, 'a user of a different restaurant reads no payroll row');
SET LOCAL role TO postgres;
SELECT pg_temp.login('1');

SELECT lives_ok('SET CONSTRAINTS ALL IMMEDIATE', 'each entry balances at commit');
SELECT * FROM finish();
ROLLBACK;
