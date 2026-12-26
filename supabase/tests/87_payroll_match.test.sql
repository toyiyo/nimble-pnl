-- Payroll bank match. Criteria: docs/accounting/packages/07-payroll.md. Invented data only.
BEGIN;
SELECT plan(63);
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

SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.payroll());
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('87000000-0000-0000-0000-0000000000c1', '87000000-0000-0000-0000-0000000000a1', 'fa_payroll_1', 'Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
SELECT ('87000000-0000-0000-0000-0000000000' || k)::uuid, '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c1', 'pay_' || k, d::timestamptz, 'GUSTO TEST', a
FROM (VALUES ('d1','2026-03-18 12:00+00',-2020.00), ('d2','2026-03-18 12:00+00',-1000.00), ('d3','2026-03-19 12:00+00',-520.00),
             ('d4','2026-03-19 12:00+00',-500.00), ('d5','2026-03-19 12:00+00',75.00), ('d6','2020-01-10 12:00+00',-50.00)) x(k,d,a);
CREATE FUNCTION pg_temp.t(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('87000000-0000-0000-0000-0000000000' || k)::uuid $$;
-- pairs: kind, amount, kind, amount
CREATE FUNCTION pg_temp.a(k1 text, a1 numeric, k2 text DEFAULT NULL, a2 numeric DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('payroll_import_id', pg_temp.imp(), 'kind', k, 'amount', a))
  FROM (VALUES (k1,a1),(k2,a2)) x(k,a) WHERE k IS NOT NULL $$;
CREATE FUNCTION pg_temp.open() RETURNS numeric[] LANGUAGE sql AS $$
  SELECT array[net_pay_open, taxes_open, deductions_open] FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id = pg_temp.imp() $$;

SELECT is(pg_temp.open(), array[1520.00,500.00,50.00], 'all amounts are open after the import');
SELECT is((SELECT array_agg(kinds::text ORDER BY kinds::text) FROM suggest_payroll_withdrawals(pg_temp.imp()) WHERE kinds IS NOT NULL), array['{net_pay,taxes}','{taxes}'], 'the lines with an exact amount have a suggestion');

-- one line for two amounts
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d1'), pg_temp.a('net_pay',1520,'taxes',500))$$, 'one withdrawal pays two amounts');
SELECT is(pg_temp.bal('net_pay_payable'), 0.00, 'net pay to pay clears to zero');
SELECT is(pg_temp.bal('payroll_taxes_payable'), 0.00, 'taxes to pay clear to zero');
SELECT is(pg_temp.open(), array[0.00,0.00,50.00], 'the list shows the same open amounts');
SELECT ok((SELECT is_categorized FROM bank_transactions WHERE id=pg_temp.t('d1')), 'the bank line has a category');
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d1'), pg_temp.a('net_pay',1520,'taxes',500))$$, 'a retry of the match passes');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_type='bank_transaction' AND reference_id=pg_temp.t('d1')), 1, 'a retry adds no entry');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d4'), pg_temp.a('taxes',500))$$, 'LG001', NULL, 'a match over the open amount is refused');
SELECT throws_ok($$SELECT reverse_payroll_import(pg_temp.imp(), 'x')$$, 'LG006', NULL, 'a payroll with a bank match cannot be reversed');
SELECT lives_ok($$SELECT unmatch_payroll_bank_transaction(pg_temp.t('d1'), 'Wrong line')$$, 'an unmatch passes');
SELECT is(pg_temp.open(), array[1520.00,500.00,50.00], 'the amounts are open again');
SELECT is(pg_temp.bal('net_pay_payable'), -1520.00, 'the books agree with the open amount');
SELECT ok(NOT (SELECT is_categorized FROM bank_transactions WHERE id=pg_temp.t('d1')), 'the bank line has no category after the unmatch');

-- two lines for one amount
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d2'), pg_temp.a('net_pay',1000))$$, 'the first of two withdrawals matches');
SELECT is(pg_temp.open(), array[520.00,500.00,50.00], 'a part of net pay is open');
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d3'), pg_temp.a('net_pay',520))$$, 'the second withdrawal matches');
SELECT is(pg_temp.bal('net_pay_payable'), 0.00, 'two withdrawals clear net pay to zero');

-- a different category on the bank line opens the amount
SELECT reverse_bank_transaction_entries(pg_temp.t('d3'), 'New category');
SELECT is(pg_temp.open(), array[520.00,500.00,50.00], 'a match does not count after its bank entry is reversed');
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d3'), pg_temp.a('net_pay',520))$$, 'the line can match again');

-- a corrected payroll after the match
SELECT is(import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.fixed(), 1)->>'action', 'replaced', 'a matched payroll can be corrected');
SELECT is(pg_temp.open(), array[50.00,500.00,50.00], 'the difference is open');

-- a paper check: net pay 160, with 60 on a check
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(200,'2026-04-01','2026-04-14','2026-04-17','{"check_amount":60}'));
CREATE FUNCTION pg_temp.imp2(p_check date) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM payroll_imports WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND check_date = p_check AND restaurant_id = '87000000-0000-0000-0000-0000000000a1' $$;
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
SELECT ('87000000-0000-0000-0000-0000000000' || k)::uuid, '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c1', 'pay_' || k, d::timestamptz, n, a
FROM (VALUES ('e1','2026-04-15 12:00+00','GUSTO NET TEST',-100.00), ('e2','2026-04-15 12:00+00','GUSTO TAX TEST',-60.00),
             ('e3','2026-05-12 12:00+00','CHECK TEST',-45.00), ('e4','2026-05-12 12:00+00','CHECK TEST',-15.00),
             ('e5','2026-04-29 12:00+00','GUSTO REFUND TEST',80.00), ('e6','2026-07-01 12:00+00','GUSTO TEST',-240.00)) x(k,d,n,a);
SELECT is((SELECT array_agg(right(bank_transaction_id::text, 2) || kinds::text ORDER BY bank_transaction_id) FROM suggest_payroll_withdrawals(pg_temp.imp2('2026-04-17')) WHERE kinds IS NOT NULL AND description LIKE '%TEST'), array['e1{net_pay}','e2{taxes}'], 'the NET line pays the direct deposits only');
SELECT ok(EXISTS (SELECT 1 FROM suggest_payroll_withdrawals(pg_temp.imp2('2026-04-17')) WHERE bank_transaction_id = pg_temp.t('e3')), 'a check that clears later is in the list');
CREATE FUNCTION pg_temp.b(p uuid, k text, a numeric) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_array(jsonb_build_object('payroll_import_id', p, 'kind', k, 'amount', a)) $$;
SELECT match_payroll_bank_transaction(pg_temp.t('e1'), pg_temp.b(pg_temp.imp2('2026-04-17'), 'net_pay', 100));
SELECT is((SELECT paper_checks_open FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id=pg_temp.imp2('2026-04-17')), 60.00, 'the check stays open after the NET line');
SELECT match_payroll_bank_transaction(pg_temp.t('e3'), pg_temp.b(pg_temp.imp2('2026-04-17'), 'paper_checks', 45));
SELECT match_payroll_bank_transaction(pg_temp.t('e4'), pg_temp.b(pg_temp.imp2('2026-04-17'), 'paper_checks', 15));
SELECT is((SELECT array[net_pay_open, paper_checks_open] FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id=pg_temp.imp2('2026-04-17')), array[0.00,0.00], 'the check lines clear the paper checks');

-- a negative payroll gets a deposit
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(-100,'2026-04-15','2026-04-28','2026-05-01','{"run_type":"correction"}'));
SELECT is((SELECT kinds FROM suggest_payroll_withdrawals(pg_temp.imp2('2026-05-01')) WHERE bank_transaction_id=pg_temp.t('e5')), array['net_pay'], 'a refund has a suggestion');
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('e5'), pg_temp.b(pg_temp.imp2('2026-05-01'), 'net_pay', 80))$$, 'a deposit clears a negative payroll');
SELECT is((SELECT net_pay_open FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id=pg_temp.imp2('2026-05-01')), 0.00, 'the refund clears to zero');

-- the source corrects a paid payroll down: the bank gets a deposit
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1000,'2026-08-01','2026-08-14','2026-08-20'));
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount) VALUES
  (pg_temp.t('f1'), '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c1', 'pay_f1', '2026-08-18 12:00+00', 'GUSTO NET TEST', -800),
  (pg_temp.t('f2'), '87000000-0000-0000-0000-0000000000a1', '87000000-0000-0000-0000-0000000000c1', 'pay_f2', '2026-08-25 12:00+00', 'GUSTO REFUND TEST', 80);
SELECT match_payroll_bank_transaction(pg_temp.t('f1'), pg_temp.b(pg_temp.imp2('2026-08-20'), 'net_pay', 800));
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(900,'2026-08-01','2026-08-14','2026-08-20'), 1);
SELECT is((SELECT kinds::text || is_deposit FROM suggest_payroll_withdrawals(pg_temp.imp2('2026-08-20')) WHERE bank_transaction_id=pg_temp.t('f2')), '{net_pay}true', 'the refund of a corrected payroll has a suggestion');
SELECT match_payroll_bank_transaction(pg_temp.t('f2'), pg_temp.b(pg_temp.imp2('2026-08-20'), 'net_pay', 80));
SELECT is((SELECT net_pay_open FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id=pg_temp.imp2('2026-08-20')), 0.00, 'the refund clears the difference');

-- one line for two payrolls
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(100,'2026-06-01','2026-06-14','2026-07-01'));
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(200,'2026-06-01','2026-06-14','2026-07-02','{"run_type":"bonus"}'));
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('e6'), pg_temp.b(pg_temp.imp2('2026-07-01'), 'net_pay', 80) || pg_temp.b(pg_temp.imp2('2026-07-02'), 'net_pay', 160))$$, 'one line pays two payrolls');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d4'), '[{"payroll_import_id":"Zelda Quill","kind":"taxes","amount":500}]')$$, 'LG001', 'A match needs a payroll, a kind and an amount for each part', 'a bad id is refused, and the message has no value');
UPDATE fiscal_periods SET period_start='2026-03-01', period_end='2026-03-31' WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1';
SELECT throws_ok($$SELECT unmatch_payroll_bank_transaction(pg_temp.t('d2'), 'x')$$, 'LG002', NULL, 'a closed month refuses an unmatch');
UPDATE fiscal_periods SET period_start='2020-01-01', period_end='2020-01-31' WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1';

-- package 4 posts the bank line again with a new entry
SELECT import_payroll('87000000-0000-0000-0000-0000000000a1', pg_temp.plain(1000,'2026-10-01','2026-10-14','2026-10-20'));
INSERT INTO bank_statement_uploads (id, restaurant_id, file_name) VALUES (pg_temp.t('a9'), '87000000-0000-0000-0000-0000000000a1', 'test.pdf');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, statement_upload_id) VALUES
  (pg_temp.t('a7'), '87000000-0000-0000-0000-0000000000a1', pg_temp.t('c1'), 'pay_a7', '2026-10-19 12:00+00', 'GUSTO TEST', -1100, pg_temp.t('a9')),
  (pg_temp.t('a8'), '87000000-0000-0000-0000-0000000000a1', pg_temp.t('c1'), 'pay_a8', '2026-10-19 12:00+00', 'GUSTO TEST', -800, NULL);
SELECT match_payroll_bank_transaction(pg_temp.t('a7'), pg_temp.b(pg_temp.imp2('2026-10-20'), 'net_pay', 800) || pg_temp.b(pg_temp.imp2('2026-10-20'), 'taxes', 300));
CREATE FUNCTION pg_temp.entry() RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM journal_entries
  WHERE reference_type='bank_transaction' AND reference_id=pg_temp.t('a7') AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE TEMP TABLE seen AS SELECT pg_temp.entry() AS id;

SELECT exclude_bank_transaction(pg_temp.t('a7'), 'duplicate');
SELECT is((SELECT net_pay_open FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id=pg_temp.imp2('2026-10-20')), 800.00, 'an excluded line pays nothing');
SELECT undo_exclude_bank_transaction(pg_temp.t('a7'));
SELECT isnt(pg_temp.entry(), (SELECT id FROM seen), 'the undo of the exclude posts a new entry');
SELECT is((SELECT net_pay_open FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id=pg_temp.imp2('2026-10-20')), 0.00, 'undo of the exclude: the amount stays matched');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('a8'), pg_temp.b(pg_temp.imp2('2026-10-20'), 'net_pay', 800))$$, 'LG001', NULL, 'undo of the exclude: a second withdrawal cannot pay it again');
SELECT throws_ok($$SELECT reverse_payroll_import(pg_temp.imp2('2026-10-20'), 'x')$$, 'LG006', NULL, 'undo of the exclude: the paid payroll cannot be undone');
UPDATE seen SET id = pg_temp.entry();

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.t('ab'), '87000000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'), (pg_temp.t('ad'), '87000000-0000-0000-0000-0000000000a1', '1022', 'Test Savings', 'asset', 'cash', 'debit');
UPDATE connected_banks SET ledger_account_id = pg_temp.t('ab') WHERE id = pg_temp.t('c1');
SELECT apply_bank_ledger_repair('87000000-0000-0000-0000-0000000000a1', preview_bank_ledger_repair('87000000-0000-0000-0000-0000000000a1')->>'token', true);
SELECT isnt(pg_temp.entry(), (SELECT id FROM seen), 'the bank repair posts a new entry');
SELECT is((SELECT net_pay_open FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id=pg_temp.imp2('2026-10-20')), 0.00, 'bank repair: the amount stays matched');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('a8'), pg_temp.b(pg_temp.imp2('2026-10-20'), 'net_pay', 800))$$, 'LG001', NULL, 'bank repair: a second withdrawal cannot pay it again');
SELECT throws_ok($$SELECT reverse_payroll_import(pg_temp.imp2('2026-10-20'), 'x')$$, 'LG006', NULL, 'bank repair: the paid payroll cannot be undone');
UPDATE seen SET id = pg_temp.entry();

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  (pg_temp.t('c2'), '87000000-0000-0000-0000-0000000000a1', 'fa_payroll_2', 'Test Bank', '0002', pg_temp.t('ad'));
SELECT move_statement_upload(pg_temp.t('a9'), pg_temp.t('c2'), true, move_statement_upload(pg_temp.t('a9'), pg_temp.t('c2'))->>'token');
SELECT isnt(pg_temp.entry(), (SELECT id FROM seen), 'the move of the upload posts a new entry');
SELECT is((SELECT net_pay_open FROM get_payroll_imports('87000000-0000-0000-0000-0000000000a1') WHERE id=pg_temp.imp2('2026-10-20')), 0.00, 'move of the upload: the amount stays matched');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('a8'), pg_temp.b(pg_temp.imp2('2026-10-20'), 'net_pay', 800))$$, 'LG001', NULL, 'move of the upload: a second withdrawal cannot pay it again');
SELECT throws_ok($$SELECT reverse_payroll_import(pg_temp.imp2('2026-10-20'), 'x')$$, 'LG006', NULL, 'move of the upload: the paid payroll cannot be undone');

-- bad matches
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d4'), pg_temp.a('taxes',499))$$, 'LG001', NULL, 'the amounts must add up to the bank line');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d5'), pg_temp.a('taxes',75))$$, 'LG001', NULL, 'a deposit cannot pay a payroll');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d6'), pg_temp.a('deductions',50))$$, 'LG002', NULL, 'a closed month refuses a match');
UPDATE bank_transactions SET is_reconciled = true WHERE id = pg_temp.t('d4');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d4'), pg_temp.a('taxes',500))$$, 'LG006', NULL, 'a reconciled line is refused');
UPDATE bank_transactions SET is_reconciled = false WHERE id = pg_temp.t('d4');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d4'), pg_temp.a('taxes',500))$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d4'), pg_temp.a('taxes',500))$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.t('d4'), pg_temp.a('taxes',500))$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT unmatch_payroll_bank_transaction(pg_temp.t('d2'), 'x')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT unmatch_payroll_bank_transaction(pg_temp.t('d2'), 'x')$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT unmatch_payroll_bank_transaction(pg_temp.t('d2'), 'x')$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT * FROM suggest_payroll_withdrawals(pg_temp.imp())$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT * FROM suggest_payroll_withdrawals(pg_temp.imp())$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT * FROM suggest_payroll_withdrawals(pg_temp.imp())$$, '42501', NULL, 'an anonymous caller is refused');
SELECT pg_temp.login('1');

SELECT lives_ok('SET CONSTRAINTS ALL IMMEDIATE', 'each entry balances at commit');
SELECT * FROM finish();
ROLLBACK;
