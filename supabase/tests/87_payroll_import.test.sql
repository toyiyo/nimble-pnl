-- Payroll import. Criteria: docs/accounting/packages/07-payroll.md. Invented data only.
BEGIN;
SELECT plan(54);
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
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('87000000-0000-0000-0000-0000000000a1', '2020-01-01', '2020-01-31', true, now());

-- Net pay 1520, taxes 500, deductions 50. Wages 1600, employer taxes 150,
-- paycheck tips 300, cash tips 40, reimbursements 20.
CREATE FUNCTION pg_temp.payroll(p_from date DEFAULT '2026-03-02', p_to date DEFAULT '2026-03-15',
                                p_check date DEFAULT '2026-03-20') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('provider','gusto','run_type','regular',
    'period_start',p_from,'period_end',p_to,'check_date',p_check,'departments',
    '[{"department":"Kitchen","wages":{"regular":1000,"overtime":100},"employer_taxes":90,"employee_taxes":200,"deductions":50,"net_pay":850},
      {"department":"Front","wages":{"regular":500},"paycheck_tips":300,"cash_tips":40,"employer_taxes":60,"employee_taxes":150,"reimbursements":20,"net_pay":670}]'::jsonb) $$;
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
CREATE FUNCTION pg_temp.fixed() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_set(jsonb_set(pg_temp.payroll(), '{departments,0,wages,overtime}', '150'), '{departments,0,net_pay}', '900') $$;
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed())->>'action', 'needs_confirm', 'a corrected file needs a confirm');
SELECT is(pg_temp.bal('wages'), 1600.00, 'nothing changes before the confirm');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed())->'changes', '[{"department":"Kitchen","field":"net_pay","old":850,"new":900},{"department":"Kitchen","field":"overtime","old":100,"new":150}]'::jsonb, 'the preview shows each difference');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 7)->>'action', 'needs_confirm', 'a stale confirm is refused');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 1, true)->>'action', 'needs_confirm', 'a preview with a revision writes nothing');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 1)->>'action', 'replaced', 'a confirm replaces the entry');
SELECT is(pg_temp.bal('wages'), 1650.00, 'the books have the corrected wages');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 1)->>'action', 'unchanged', 'a retry of the confirm changes nothing');
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll(), 1)->>'action', 'needs_confirm', 'an old revision cannot bring the old file back');

-- bad files
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,net_pay}', '851'))$$, 'LG001', NULL, 'a net pay that does not agree is refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17') || '{"departments":[]}')$$, 'LG001', NULL, 'an empty payroll is refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll('2019-12-29','2020-01-11','2020-01-17'))$$, 'LG002', NULL, 'a closed month refuses a payroll');

-- privacy
INSERT INTO employees (restaurant_id, name, position) VALUES ('87000000-0000-0000-0000-0000000000a1', 'Zelda Quill', 'Cook');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17') || '{"employee_name":"Zelda Quill"}')$$, 'LG001', 'The payroll has a field that is not permitted', 'a field that is not known is refused, and the message has no value');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,ssn}', '"000-00-0000"'))$$, 'LG001', 'The payroll has a field that is not permitted', 'a department field that is not known is refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,wages,Zelda Quill}', '5'))$$, 'LG001', 'The payroll has a field that is not permitted', 'a wage type that is not known is refused');
SELECT throws_ok($$SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', jsonb_set(pg_temp.payroll('2026-04-01','2026-04-14','2026-04-17'), '{departments,0,department}', '"zelda quill"'))$$, 'LG001', 'A department has the name of an employee', 'a department with the name of an employee is refused');
SELECT is((SELECT count(*)::int FROM (SELECT to_jsonb(p)::text t FROM payroll_imports p UNION ALL SELECT to_jsonb(j)::text FROM journal_entries j UNION ALL SELECT to_jsonb(l)::text FROM journal_entry_lines l UNION ALL SELECT to_jsonb(h)::text FROM ledger_history h) x WHERE t ILIKE '%quill%' OR t LIKE '%000-00-0000%'), 0, 'no name and no tax number is in the books');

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
SELECT ok(NOT has_function_privilege('anon','import_payroll(uuid,jsonb,integer,boolean)','execute'), 'anon cannot call the import');
SELECT ok(NOT has_table_privilege('authenticated','payroll_imports','INSERT,UPDATE,DELETE') AND NOT has_table_privilege('authenticated','payroll_bank_matches','INSERT,UPDATE,DELETE'), 'clients cannot write to the payroll tables');
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM payroll_imports), 1, 'the owner reads the payroll rows');
SELECT pg_temp.login('2');
SELECT is((SELECT count(*)::int FROM payroll_imports), 0, 'a user of a different restaurant reads no payroll row');
SET LOCAL role TO postgres;
SELECT pg_temp.login('1');

SELECT lives_ok('SET CONSTRAINTS ALL IMMEDIATE', 'each entry balances at commit');
SELECT * FROM finish();
ROLLBACK;
