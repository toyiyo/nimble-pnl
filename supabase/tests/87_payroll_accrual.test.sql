-- Month end payroll entry. Criteria: docs/accounting/packages/07-payroll.md. Invented data only.
BEGIN;
SELECT plan(57);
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

SELECT is(get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')->>'basis', 'none', 'with no payroll there is no estimate');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll());
-- 16 days after 2026-03-15, at the daily cost of a 14 day period.
SELECT is(get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')->'departments', '[{"department":"Front","wages":571.43,"employer_taxes":68.57},{"department":"Kitchen","wages":1257.14,"employer_taxes":102.86}]'::jsonb, 'the estimate uses the last regular payroll');
SELECT is((get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')->>'total')::numeric, 2000.00, 'the estimate has a total');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND reference_type LIKE 'payroll_accrual%'), 0, 'an estimate posts nothing');

SELECT is(post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')->>'action', 'posted', 'the month end entry posts');
SELECT is((SELECT array_agg(entry_date ORDER BY entry_date) FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND reference_type LIKE 'payroll_accrual%'), array['2026-03-31','2026-04-01']::date[], 'the dates are the last day and the first day');
SELECT is((SELECT sum(l.credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.journal_entry_id WHERE e.reference_type='payroll_accrual' AND e.restaurant_id='87000000-0000-0000-0000-0000000000a1'), 2000.00, 'the liability has the full estimate');
SELECT is(pg_temp.bal('accrued_payroll'), 0.00, 'the two entries net to zero');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND reference_type LIKE 'payroll_accrual%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 2, 'both entries stay active');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND reference_type LIKE 'payroll_accrual%' AND entry_kind='adjusting' AND reference_key='2026-03'), 2, 'both entries are adjusting entries for the month');
SELECT is(post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-31')->>'action', 'unchanged', 'a second post changes nothing');
SELECT is(post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-01', '[{"department":"Kitchen","wages":800,"employer_taxes":80}]')->>'action', 'replaced', 'the user can change the amounts');
SELECT is((SELECT sum(l.credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.journal_entry_id WHERE e.reference_type='payroll_accrual' AND e.restaurant_id='87000000-0000-0000-0000-0000000000a1' AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL), 880.00, 'the active entry has the new amounts');

SELECT is(get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')->'posted_departments', '[{"department":"Kitchen","wages":800,"employer_taxes":80}]'::jsonb, 'the estimate shows the amounts that are in the books');

-- a payroll that crosses the month end: 16 of its 17 days are in March.
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1700,'2026-03-16','2026-04-01','2026-04-10','{"departments":[{"department":"Kitchen","employees":[1,2],"wages":{"regular":1700},"employer_taxes":170,"employee_taxes":340,"net_pay":1360}]}'));
SELECT is(get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')->'departments', '[{"department":"Kitchen","wages":1600,"employer_taxes":160}]'::jsonb, 'a payroll that crosses the month end gives the estimate');
SELECT ok((get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')->>'posted')::boolean, 'the estimate says that an entry exists');

SELECT lives_ok($$SELECT reverse_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10', 'Not necessary')$$, 'the month end entry can be undone');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND reference_type LIKE 'payroll_accrual%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 0, 'the undo reverses both entries');

-- the real payroll arrives after the month end entry
CREATE FUNCTION pg_temp.old(p_month date) RETURNS boolean LANGUAGE sql AS $$ SELECT (get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', p_month)->>'is_outdated')::boolean $$;
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1400,'2028-03-02','2028-03-15','2028-03-20'));
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2028-03-01', '[{"department":"Kitchen","wages":2000}]');
SELECT is(pg_temp.old('2028-03-01'), false, 'an amount that the user changed is current');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1600,'2028-03-16','2028-03-31','2028-03-31'))->'outdated_months', '["2028-03"]'::jsonb, 'the import names the month with an old estimate');
SELECT is(pg_temp.old('2028-03-01'), true, 'the entry is out of date after the real payroll');
SELECT is(get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2028-07-01')->'outdated_months', '["2028-03"]'::jsonb, 'each month shows the list of old months');
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2028-03-01', '[]');
SELECT is(pg_temp.old('2028-03-01'), false, 'a new decision makes the month current');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1700,'2028-03-17','2028-04-02','2028-04-07'));
SELECT is(pg_temp.old('2028-03-01'), true, 'a "nothing is owed" record is out of date after a later check date');
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2028-03-01', NULL, '[]');
SELECT is(pg_temp.old('2028-03-01'), true, 'the database keeps the estimate that the user saw');
SELECT reverse_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2028-03-01', 'test');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date > '2028-01-01';

-- the balances refresh one time for each account
CREATE TABLE pg_temp.touched (id uuid);
CREATE FUNCTION pg_temp.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO touched VALUES (NEW.id); RETURN NEW; END $$;
CREATE TRIGGER zz_touch AFTER UPDATE ON chart_of_accounts FOR EACH ROW EXECUTE FUNCTION pg_temp.touch();
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1400,'2028-05-02','2028-05-15','2028-05-20'));
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2028-05-01', '[{"department":"Bar","wages":100},{"department":"Host","wages":200}]');
TRUNCATE touched;
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1500,'2028-05-02','2028-05-15','2028-05-20'), 1);
SELECT is((SELECT max(n)::int FROM (SELECT count(*) n FROM touched GROUP BY id) x), 1, 'a correction refreshes each balance one time');
TRUNCATE touched;
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2028-05-01', '[{"department":"Bar","wages":200},{"department":"Host","wages":100}]');
SELECT is((SELECT max(n)::int FROM (SELECT count(*) n FROM touched GROUP BY id) x), 1, 'a changed month end entry refreshes each balance one time');
TRUNCATE touched;
SELECT reverse_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2028-05-01', 'test');
SELECT is((SELECT max(n)::int FROM (SELECT count(*) n FROM touched GROUP BY id) x), 1, 'an undone month end entry refreshes each balance one time');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND current_balance <> compute_account_balance(id)), 0, 'each balance is correct');
DROP TRIGGER zz_touch ON chart_of_accounts;
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date = '2028-05-20';

-- an employee gets the name of a department
INSERT INTO employees (restaurant_id, name, position) VALUES ('87000000-0000-0000-0000-0000000000a1', 'Kitchen', 'Cook');
SELECT lives_ok($$SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-06-01', '[{"department":"Kitchen","wages":8}]')$$, 'a new employee does not block a department of the list');
SELECT reverse_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-06-01', 'test');
DELETE FROM employees WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1';

-- two pay schedules: 14 days to 2026-08-16 (15 days open) and 16 days to 2026-08-16.
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1400,'2026-08-03','2026-08-16','2026-08-21'));
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(3200,'2026-08-01','2026-08-16','2026-08-22'));
SELECT is((get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-08-10')->>'total')::numeric, 4950.00, 'the estimate uses the last payroll of each pay schedule');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1400,'2026-08-17','2026-08-30','2026-08-31'));
SELECT is((get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-08-10')->>'total')::numeric, 110.00, 'a later payroll of about the same length replaces the older ones');

-- a change of the pay schedule is not a second schedule
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(600,'2027-03-10','2027-03-15','2027-03-19'));
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1600,'2027-03-16','2027-03-31','2027-03-31'));
SELECT is((get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-03-10')->>'total')::numeric, 0::numeric, 'a short first period does not count paid days again');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1400,'2027-05-02','2027-05-15','2027-05-20'));
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(700,'2027-05-16','2027-05-22','2027-05-27'));
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(700,'2027-05-23','2027-05-29','2027-05-31'));
SELECT is((get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10')->>'total')::numeric, 220.00, 'a change from two weeks to one week uses the new schedule');
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(350,'2027-05-09','2027-05-15','2027-05-21'));
SELECT is((get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10')->>'total')::numeric, 1980.00, 'a schedule that ran at the same time is a second schedule');

-- a move between departments, and a month with nothing owed
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10', '[{"department":"Bar","wages":100},{"department":"Host","wages":200}]');
SELECT is(post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10', '[{"department":"Bar","wages":200},{"department":"Host","wages":100}]')->>'action', 'replaced', 'a move between departments replaces the entry');
SELECT is(get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10')->'posted_departments'->0->'wages', '200'::jsonb, 'the books have the new department amounts');
SELECT is(post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10', '[]')->>'action', 'nothing_owed', 'the user can record that nothing is owed');
SELECT is((SELECT (x->>'posted') || (x->>'nothing_owed') FROM get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10') x), 'falsetrue', 'that record undoes the entry');
SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10');
SELECT is(get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2027-05-10')->>'nothing_owed', 'false', 'a new entry deletes that record');

SELECT is(get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-12-10')->>'basis', 'stale', 'an old payroll gives no estimate');
UPDATE fiscal_periods SET period_start='2026-03-01', period_end='2026-03-31' WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1';
SELECT throws_ok($$SELECT reverse_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10', 'x')$$, 'LG002', NULL, 'a closed month refuses the undo');
UPDATE fiscal_periods SET period_start='2020-01-01', period_end='2020-01-31' WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1';

SELECT throws_ok($$SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2020-01-10', '[{"department":"Kitchen","wages":8,"employer_taxes":1}]')$$, 'LG002', NULL, 'a closed month refuses the entry');
SELECT throws_ok($$SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2019-12-10', '[{"department":"Kitchen","wages":8,"employer_taxes":1}]')$$, 'LG002', NULL, 'a closed next month refuses the entry');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND entry_date='2019-12-31'), 0, 'the refused entry leaves no half');
SELECT throws_ok($$SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-05-10', '[{"department":"Kitchen","wages":8,"employer_taxes":1,"name":"x"}]')$$, 'LG001', 'The payroll has a field that is not permitted', 'a field that is not known is refused');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT post_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT get_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT reverse_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10', 'x')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT reverse_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10', 'x')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT reverse_payroll_accrual('87000000-0000-0000-0000-0000000000a1', '2026-03-10', 'x')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');

SELECT lives_ok('SET CONSTRAINTS ALL IMMEDIATE', 'each entry balances at commit');
SELECT * FROM finish();
ROLLBACK;
