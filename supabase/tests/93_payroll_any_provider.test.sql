-- Payroll from each provider. Design: docs/superpowers/specs/2026-12-31-payroll-any-provider-design.md.
-- Invented data only.
BEGIN;
SELECT plan(121);
SET LOCAL role TO postgres;

CREATE FUNCTION pg_temp.id(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('93000000-0000-0000-0000-00000000' || k)::uuid $$;
CREATE FUNCTION pg_temp.a1() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT pg_temp.id('00a1') $$;
INSERT INTO auth.users (id, email) VALUES
  (pg_temp.id('0001'), 'any-payroll-owner@example.com'), (pg_temp.id('0002'), 'any-payroll-outsider@example.com'),
  (pg_temp.id('0003'), 'any-payroll-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.id('00a1'), 'Any Payroll A', 'America/Chicago'), (pg_temp.id('00b1'), 'Any Payroll B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  (pg_temp.id('0001'), pg_temp.id('00a1'), 'owner'), (pg_temp.id('0002'), pg_temp.id('00b1'), 'owner'),
  (pg_temp.id('0003'), pg_temp.id('00a1'), 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.id('ac01'), pg_temp.a1(), '1000', 'Cash', 'asset', 'cash', 'debit'),
  (pg_temp.id('ac03'), pg_temp.a1(), '2020', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  (pg_temp.id('ac04'), pg_temp.a1(), '6002', 'Kitchen Wages', 'expense', 'labor', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  (pg_temp.a1(), 'tips_payable', '', pg_temp.id('ac03'));
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  (pg_temp.id('00c1'), pg_temp.a1(), 'fa_any_payroll', 'Test Bank');
-- An employee with an invented name.
INSERT INTO employees (restaurant_id, name, position) VALUES (pg_temp.a1(), 'Zelda Quill', 'Server');

-- Wages w, employer taxes w/10, employee taxes w/5, net pay w*4/5.
CREATE FUNCTION pg_temp.pay(p_provider text, p_wages numeric, p_from date, p_more jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('provider', p_provider, 'run_type', 'regular', 'period_start', p_from, 'period_end', p_from + 13,
    'check_date', p_from + 18, 'totals', jsonb_build_object('wages', jsonb_build_object('regular', p_wages),
      'employer_taxes', p_wages / 10, 'employee_taxes', p_wages / 5, 'net_pay', p_wages * 4 / 5)) || p_more $$;
CREATE FUNCTION pg_temp.imp(p_payroll jsonb, p_revision integer DEFAULT NULL, p_new uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT import_payroll(pg_temp.a1(), p_payroll, p_revision, false, p_new) $$;
CREATE FUNCTION pg_temp.row_on(p_check date) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM payroll_imports WHERE restaurant_id = pg_temp.a1() AND check_date = p_check AND status = 'posted' $$;
CREATE FUNCTION pg_temp.bal(p_role text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l
  WHERE l.account_id IN (SELECT account_id FROM ledger_account_roles WHERE restaurant_id = pg_temp.a1() AND role = p_role) $$;
CREATE FUNCTION pg_temp.line(k text, p_day date, p_text text, p_amount numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (pg_temp.id(k), pg_temp.a1(), pg_temp.id('00c1'), 'any_' || k, p_day + time '12:00', p_text, p_amount) $$;
CREATE FUNCTION pg_temp.part(p_import uuid, p_kind text, p_amount numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('payroll_import_id', p_import, 'kind', p_kind, 'amount', p_amount) $$;
CREATE FUNCTION pg_temp.login(p_sub text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN p_sub IS NULL THEN '{"role":"anon"}'
    ELSE json_build_object('sub', pg_temp.id('000' || p_sub), 'role', 'authenticated')::text END, true) $$;

SELECT pg_temp.login('1');
SELECT lives_ok($$SELECT setup_payroll_accounts(pg_temp.a1())$$, 'the owner sets up the payroll accounts');
SELECT is((SELECT count(*)::int FROM get_last_payroll_provider(pg_temp.a1())), 0, 'a new restaurant has no last provider');

-- ---------------------------------------------------------------------------
-- A known provider that is not Gusto, from start to end
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.imp(pg_temp.pay('adp', 1000, '2026-03-02', '{"source_payroll_id":"Week 10-1"}'))->>'action', 'posted', 'a payroll from ADP posts');
SELECT is((SELECT array[e.total_debit, e.total_credit] FROM journal_entries e JOIN payroll_imports p ON p.journal_entry_id = e.id WHERE p.id = pg_temp.row_on('2026-03-20')), array[1100.00, 1100.00], 'the entry of ADP balances');
SELECT is(pg_temp.imp(pg_temp.pay('adp', 1000, '2026-03-02', '{"source_payroll_id":"WEEK 10-1"}'))->>'action', 'unchanged', 'a second import of the same payroll changes nothing');
SELECT is(pg_temp.imp(pg_temp.pay('adp', 1000, '2026-03-02'))->>'action', 'unchanged', 'the same payroll with no id changes nothing');
SELECT is((SELECT provider FROM get_last_payroll_provider(pg_temp.a1())), 'adp', 'the database knows the last provider');
SELECT is((SELECT provider FROM get_payroll_imports(pg_temp.a1())), 'adp', 'the list gives the provider');
SELECT pg_temp.line('d001', '2026-03-19', 'ADP WAGE PAY TEST', -800), pg_temp.line('d002', '2026-03-19', 'ADP TAX TEST', -300),
       pg_temp.line('d003', '2026-03-19', 'ADPLUS SHOP', -12);
SELECT is((SELECT array_agg(right(bank_transaction_id::text, 2) || kinds::text ORDER BY bank_transaction_id) FROM suggest_payroll_withdrawals(pg_temp.row_on('2026-03-20'))), array['01{net_pay}', '02{taxes}'], 'the two ADP lines have a suggestion, and a different word has none');
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.id('d001'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-03-20'), 'net_pay', 800)))$$, 'the net pay line matches');
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.id('d002'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-03-20'), 'taxes', 300)))$$, 'the tax line matches');
SELECT is(array[pg_temp.bal('net_pay_payable'), pg_temp.bal('payroll_taxes_payable')], array[0.00, 0.00], 'the amounts to pay are zero after the match');
SELECT is(array[pg_temp.bal('wages'), pg_temp.bal('employer_taxes')], array[1000.00, 100.00], 'the cost counts one time');

-- a run number that comes again
SELECT is(pg_temp.imp(pg_temp.pay('adp', 1000, '2027-03-01', '{"source_payroll_id":"Week 10-1"}'))->>'action', 'posted', 'the same run number one year later is a new payroll');
SELECT is(pg_temp.imp(pg_temp.pay('adp', 1000, '2027-03-02', '{"source_payroll_id":"Week 10-1"}'))->>'action', 'needs_confirm', 'the same run number with a period that overlaps is a correction');
SELECT is((SELECT count(*)::int FROM payroll_imports WHERE restaurant_id = pg_temp.a1()), 2, 'two rows exist');
SELECT reverse_payroll_import(pg_temp.row_on('2027-03-19'), 'test');

-- ---------------------------------------------------------------------------
-- A provider with an invented name, from start to end
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.blue(p_wages numeric, p_from date, p_more jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.pay('other', p_wages, p_from, '{"provider_name":"Blue Harbor Paymasters"}' || p_more) $$;
SELECT is(pg_temp.imp(pg_temp.blue(2000, '2026-04-01'))->>'action', 'posted', 'a payroll from an invented provider posts');
-- One transaction has one time, so the older rows get an older time.
UPDATE payroll_imports SET updated_at = now() - interval '1 day' WHERE restaurant_id = pg_temp.a1() AND provider = 'adp';
SELECT is((SELECT array[provider, provider_name] FROM get_last_payroll_provider(pg_temp.a1())), array['other', 'Blue Harbor Paymasters'], 'the database knows the name');
SELECT is(pg_temp.imp(pg_temp.blue(2000, '2026-04-01', '{"provider_name":" blue  harbor paymasters"}'))->>'action', 'unchanged', 'the case and the spaces of the name do not make a second payroll');
SELECT pg_temp.line('d011', '2026-04-18', 'ACH BLUE HARBOR PAYM 0099', -1600), pg_temp.line('d012', '2026-04-18', 'BLUE HARBOR PAYM TAX', -600),
       pg_temp.line('d013', '2026-04-18', 'BLUE HARBOR PAYM FEE', -35), pg_temp.line('d014', '2026-04-18', 'HARBOR FISH', -77);
SELECT is((SELECT array_agg(right(bank_transaction_id::text, 2) || COALESCE(kinds::text, '') ORDER BY bank_transaction_id) FROM suggest_payroll_withdrawals(pg_temp.row_on('2026-04-19'))), array['11{net_pay}', '12{taxes}', '13'], 'the first 16 characters of the name find the lines');
SELECT match_payroll_bank_transaction(pg_temp.id('d011'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-04-19'), 'net_pay', 1600)));
SELECT match_payroll_bank_transaction(pg_temp.id('d012'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-04-19'), 'taxes', 600)));
SELECT is(array[pg_temp.bal('net_pay_payable'), pg_temp.bal('payroll_taxes_payable')], array[0.00, 0.00], 'the invented provider clears to zero');
SELECT is(pg_temp.bal('wages'), 3000.00, 'the wages of the two payrolls count one time');

-- ---------------------------------------------------------------------------
-- The wrong provider for a payroll in the books
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.imp(pg_temp.pay('paychex', 2000, '2026-04-01'))->>'action', 'needs_confirm', 'the same payroll under a different provider needs a decision');
SELECT is(pg_temp.imp(pg_temp.pay('paychex', 2000, '2026-04-01'))->'changes', '[{"department":null,"field":"provider","old":"Blue Harbor Paymasters","new":"Paychex"}]'::jsonb, 'the preview shows the two providers');
SELECT is(pg_temp.imp(pg_temp.pay('paychex', 2000, '2026-04-01'))->>'can_be_second', 'true', 'the user can say that it is a second payroll');
SELECT is(pg_temp.imp(pg_temp.pay('paychex', 1900, '2026-04-01'))->>'action', 'needs_confirm', 'different totals under a different provider also need a decision');
SELECT is(pg_temp.bal('wages'), 3000.00, 'nothing counts before the decision');
SELECT is(pg_temp.imp(pg_temp.pay('paychex', 2000, '2026-04-01'), 1)->>'action', 'replaced', 'a confirm changes the provider');
SELECT is((SELECT array[provider, provider_name] FROM payroll_imports WHERE id = pg_temp.row_on('2026-04-19')), array['paychex', NULL], 'the row has the new provider');
SELECT is(pg_temp.bal('wages'), 3000.00, 'the wages stay the same');
SELECT is((SELECT net_pay_open + taxes_open FROM get_payroll_imports(pg_temp.a1()) WHERE id = pg_temp.row_on('2026-04-19')), 0.00, 'the bank matches stay');
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 2000, '2026-04-01'), NULL, pg_temp.id('00f1'))->>'action', 'posted', 'a real second payroll with a different provider posts');
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 2000, '2026-04-01'))->>'action', 'unchanged', 'the second payroll again changes nothing');
SELECT is(pg_temp.imp(pg_temp.pay('paychex', 2000, '2026-04-01'))->>'action', 'unchanged', 'the first payroll again changes nothing');
SELECT reverse_payroll_import(pg_temp.id('00f1'), 'test');
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 2000, '2026-04-01'))->>'action', 'needs_confirm', 'an undone row does not hide the payroll of the other provider');
SELECT is(pg_temp.imp(pg_temp.pay('paychex', 2000, '2026-04-01') || '{"check_date":"2026-04-21"}')->>'action', 'posted', 'a new check date posts, as before');
SELECT reverse_payroll_import(pg_temp.row_on('2026-04-21'), 'test');
SELECT is(import_payroll(pg_temp.a1(), pg_temp.pay('adp', 2000, '2026-04-01') || '{"check_date":"2026-04-21"}', NULL, true)->>'similar_check_date', '2026-04-19', 'the preview warns about the same period under a different provider');

-- a third payroll when a different provider has two with the same dates
SELECT pg_temp.imp(pg_temp.pay('gusto', 500, '2026-09-01', '{"run_type":"off_cycle"}'));
SELECT pg_temp.imp(pg_temp.pay('gusto', 900, '2026-09-01', '{"run_type":"off_cycle"}'), NULL, pg_temp.id('00f2'));
SELECT is(pg_temp.imp(pg_temp.pay('adp', 950, '2026-09-01', '{"run_type":"off_cycle"}')) - 'changes', '{"action":"needs_choice","import_id":null,"revision":0}'::jsonb, 'nothing shows which of the two payrolls is the same, so there is no replace');
SELECT is(pg_temp.imp(pg_temp.pay('adp', 900, '2026-09-01', '{"run_type":"off_cycle"}'))->>'import_id', pg_temp.id('00f2')::text, 'equal totals show which one');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id = pg_temp.a1() AND check_date = '2026-09-19';

-- an undone id, and two other payrolls with the same dates and no id
SELECT pg_temp.imp(pg_temp.pay('gusto', 100, '2026-09-01', '{"run_type":"off_cycle"}'));
SELECT pg_temp.imp(pg_temp.pay('gusto', 200, '2026-09-01', '{"run_type":"off_cycle"}'), NULL, pg_temp.id('00f3'));
SELECT pg_temp.imp(pg_temp.pay('gusto', 500, '2026-09-01', '{"run_type":"off_cycle","source_payroll_id":"93000000-0000-0000-0000-0000000000f4"}'), NULL, pg_temp.id('00f4'));
SELECT reverse_payroll_import(pg_temp.id('00f4'), 'test');
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 500, '2026-09-01', '{"run_type":"off_cycle","source_payroll_id":"93000000-0000-0000-0000-0000000000f4"}'))->>'action', 'needs_choice', 'an undone id does not select one of two other payrolls');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id = pg_temp.a1() AND check_date = '2026-09-19' AND status = 'posted';

-- a confirm of a preview, after a different user posts the same payroll
SELECT is(pg_temp.imp(pg_temp.pay('adp', 290, '2026-09-01'))->>'action', 'posted', 'a post after an undo needs no confirm');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id = pg_temp.a1() AND check_date = '2026-09-19' AND status = 'posted';
SELECT pg_temp.imp(pg_temp.pay('adp', 300, '2026-09-01'), NULL, pg_temp.id('00fb'));
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 310, '2026-09-01'))->>'import_id', pg_temp.id('00fb')::text, 'the preview shows the ADP payroll');
SELECT pg_temp.imp(pg_temp.pay('gusto', 320, '2026-09-01'), NULL, pg_temp.id('00fc'));
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 310, '2026-09-01'), 1, pg_temp.id('00fb')) - 'changes' - 'lines' - 'totals' - 'similar_check_date' - 'can_be_second', jsonb_build_object('action', 'needs_confirm', 'import_id', pg_temp.id('00fc'), 'revision', 1), 'a confirm cannot replace a payroll that the user did not see');
SELECT is((SELECT sum(net_pay) FROM payroll_imports WHERE id IN (pg_temp.id('00fb'), pg_temp.id('00fc'))), 496.00, 'the two payrolls stay the same');
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 320, '2026-09-01'), 1, pg_temp.id('00fb')) - 'journal_entry_id', jsonb_build_object('action', 'unchanged', 'import_id', pg_temp.id('00fc'), 'revision', 1, 'changes', '[]'::jsonb), 'a confirm of a payroll that is in the books with the same data writes nothing');
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 310, '2026-09-01'), 1, pg_temp.id('00fc'))->>'action', 'replaced', 'a confirm with the payroll of the preview passes');
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 330, '2026-09-08'), 1, pg_temp.id('00fb'))->>'action', 'needs_confirm', 'a confirm of a payroll that no longer has these dates does not post');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id = pg_temp.a1() AND check_date = '2026-09-19' AND status = 'posted';

-- a regular payroll and a bonus with one run number
SELECT pg_temp.imp(pg_temp.pay('adp', 1000, '2026-10-01', '{"source_payroll_id":"1"}'));
SELECT is(pg_temp.imp(pg_temp.pay('adp', 200, '2026-10-01', '{"source_payroll_id":"1","run_type":"bonus"}'))->>'action', 'posted', 'a bonus with the run number of a regular payroll is a new payroll');
SELECT is(pg_temp.imp(pg_temp.pay('adp', 200, '2026-10-01', '{"source_payroll_id":"1","run_type":"bonus"}'))->>'action', 'unchanged', 'the bonus again changes nothing');
SELECT is(pg_temp.imp(pg_temp.pay('adp', 1000, '2026-10-01', '{"source_payroll_id":"1"}'))->>'action', 'unchanged', 'the regular payroll again changes nothing');
SELECT reverse_payroll_import(id, 'test') FROM payroll_imports WHERE restaurant_id = pg_temp.a1() AND check_date = '2026-10-19';

-- an undone id, the wrong provider, the id again, and then a correction
SELECT pg_temp.imp(pg_temp.pay('gusto', 700, '2026-11-01', '{"source_payroll_id":"93000000-0000-0000-0000-0000000000f7"}'));
SELECT reverse_payroll_import(pg_temp.row_on('2026-11-19'), 'test');
SELECT pg_temp.imp(pg_temp.pay('adp', 700, '2026-11-01'), NULL, pg_temp.id('00fa'));
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 700, '2026-11-01', '{"source_payroll_id":"93000000-0000-0000-0000-0000000000f7"}'), 1)->>'action', 'replaced', 'the user corrects the provider');
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 750, '2026-11-01', '{"source_payroll_id":"93000000-0000-0000-0000-0000000000f7"}'))->>'action', 'needs_confirm', 'a correction with the id finds the posted row');
SELECT reverse_payroll_import(pg_temp.id('00fa'), 'test');

-- an undone id, then a file, then the id again
SELECT pg_temp.imp(pg_temp.pay('gusto', 500, '2026-08-01', '{"source_payroll_id":"93000000-0000-0000-0000-0000000000f8"}'));
SELECT reverse_payroll_import(pg_temp.row_on('2026-08-19'), 'test');
SELECT pg_temp.imp(pg_temp.pay('gusto', 500, '2026-08-01'), NULL, pg_temp.id('00f9'));
SELECT is(pg_temp.imp(pg_temp.pay('gusto', 500, '2026-08-01', '{"source_payroll_id":"93000000-0000-0000-0000-0000000000f8"}'))->>'action', 'unchanged', 'an id of an undone row does not post the payroll two times');
SELECT is((SELECT count(*)::int FROM payroll_imports WHERE restaurant_id = pg_temp.a1() AND check_date = '2026-08-19' AND status = 'posted'), 1, 'one posted row exists');
SELECT reverse_payroll_import(pg_temp.id('00f9'), 'test');

-- ---------------------------------------------------------------------------
-- Names and ids
-- ---------------------------------------------------------------------------
SELECT is(import_payroll(pg_temp.a1(), pg_temp.pay('other', 1000, '2026-03-02', '{"provider_name":"Adp"}'), NULL, true)->>'action', 'unchanged', 'a known name under "other" is the known provider');
SELECT is((SELECT array_agg((SELECT x.provider FROM payroll_find_provider(pg_temp.a1(), jsonb_build_object('provider', 'other', 'provider_name', n)) x) ORDER BY o) FROM unnest(array['Gusto Payroll', 'quickbooks', 'Square', 'Toast payroll', 'Sure Payroll', 'Blue Harbor']) WITH ORDINALITY u(n, o)), array['gusto', 'quickbooks', 'square', 'toast', 'other', 'other'], 'each known name gives the known provider');
SELECT throws_ok(format('SELECT pg_temp.imp(pg_temp.pay(%L, 10, %L, %L))', p, '2026-09-01', m), 'LG001', NULL, t)
FROM (VALUES
  ('acme', '{}', 'an unknown provider key is refused'),
  ('other', '{}', 'other needs a name'),
  ('other', '{"provider_name":"  "}', 'an empty name is refused'),
  ('other', '{"provider_name":"!"}', 'a name with no letter is refused'),
  ('other', '{"provider_name":["x"]}', 'a name that is not text is refused'),
  ('other', '{"provider_name":"Quill, Zelda"}', 'the name of an employee is refused'),
  ('other', '{"provider_name":"Blue 12345"}', 'a name with a long number is refused'),
  ('other', '{"provider_name":"AB"}', 'a name that is too short for a safe search is refused'),
  ('adp', '{"source_payroll_id":"000-00-0000"}', 'a social security number is not an id'),
  ('adp', '{"source_payroll_id":"000/00.0000"}', 'different marks do not hide a social security number'),
  ('adp', '{"source_payroll_id":"000000000"}', 'nine digits are not an id'),
  ('adp', '{"source_payroll_id":"zelda quill 2"}', 'an id with the name of an employee is refused'),
  ('adp', '{"source_payroll_id":"Zelda Quill"}', 'an id with no number is refused'),
  ('adp', '{"source_payroll_id":7}', 'an id that is not text is refused'),
  ('gusto', '{"source_payroll_id":"Week 10"}', 'a Gusto id must be a UUID')) x(p, m, t);
SELECT is(payroll_bank_pattern('other', 'Payroll Service'), NULL, 'a name with only common words has no bank pattern');
SELECT is(payroll_bank_pattern('other', 'A.B. Pay (West)'), '\ma[^[:alnum:]]*b[^[:alnum:]]*pay[^[:alnum:]]*west\M', 'a name cannot put a pattern into the search');
SELECT is(payroll_bank_pattern('other', 'Payroll Services Harbor'), NULL, 'common words in the first 16 characters give no pattern');
SELECT is(payroll_bank_pattern('other', '---------------- Harbor'), NULL, 'a name with no word in the first 16 characters gives no pattern');
SELECT ok('JOES PAYMASTERS TAX' ~* payroll_bank_pattern('other', 'Joe''s Paymasters') AND 'JOE''S PAYMASTERS TAX' ~* payroll_bank_pattern('other', 'Joe''s Paymasters'), 'an apostrophe does not hide a bank line');
SELECT ok('AB CO 100' !~* payroll_bank_pattern('other', '100%_Pay'), 'the marks of a LIKE pattern have no effect');
SELECT is((SELECT array_agg(k.provider ORDER BY k.provider) FROM payroll_known_providers() k WHERE t ~* k.bank_pattern), w, t)
FROM (VALUES ('ADP TAX', array['adp']), ('ADP WAGE PAY', array['adp']), ('Toast Payroll TOAST PAYR', array['toast']),
             ('Toast Payroll Tax Collect', array['toast']), ('Patriot Software PAYROLLTAX', array['patriot']),
             ('Paychex Tps Taxes', array['paychex']), ('TOAST DEP 0412', NULL), ('SQUARE INC 0412', NULL),
             ('INTUIT PYMT SOLN', NULL), ('ACH TOAST, INC', NULL)) x(t, w);

-- ---------------------------------------------------------------------------
-- A line with net pay and a fee, and a line that the person must find
-- ---------------------------------------------------------------------------
SELECT pg_temp.imp(pg_temp.pay('toast', 1000, '2026-06-01'));
SELECT pg_temp.line('d021', '2026-06-18', 'Toast Payroll TOAST PAYR', -849), pg_temp.line('d022', '2026-06-18', 'Toast Payroll Tax Collect', -300),
       pg_temp.line('d023', '2026-06-18', 'UNKNOWN CO 77', -800.5), pg_temp.line('d024', '2026-08-15', 'UNKNOWN CO 78', -90);
SELECT ok(NOT EXISTS (SELECT 1 FROM suggest_payroll_withdrawals(pg_temp.row_on('2026-06-19')) WHERE bank_transaction_id = pg_temp.id('d023')), 'the short list has no unknown line');
SELECT is((SELECT array_agg(right(bank_transaction_id::text, 2) ORDER BY bank_transaction_id) FROM suggest_payroll_withdrawals(pg_temp.row_on('2026-06-19'), true)), array['21', '22', '23'], 'the full list has each free line near the check date');
INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
SELECT pg_temp.a1(), pg_temp.id('00c1'), 'crowd_' || g, '2026-06-19 12:00+00', 'SHOP ' || g, -7 FROM generate_series(1, 100) g;
SELECT pg_temp.line('d025', '2026-06-27', 'Toast Payroll TOAST PAYR', -11);
SELECT ok(EXISTS (SELECT 1 FROM suggest_payroll_withdrawals(pg_temp.row_on('2026-06-19'), true) WHERE bank_transaction_id = pg_temp.id('d025')), 'a line of the provider comes before 100 nearer lines');
SELECT is((SELECT count(*)::int FROM suggest_payroll_withdrawals(pg_temp.row_on('2026-06-19'), true)), 90, 'the full list stops at 90 lines');
DELETE FROM bank_transactions WHERE restaurant_id = pg_temp.a1() AND (stripe_transaction_id LIKE 'crowd%' OR id = pg_temp.id('d025'));
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.id('d021'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-06-19'), 'fees', 849)))$$, 'LG001', NULL, 'a line with only a fee is not a match');
SELECT throws_ok($$SELECT match_payroll_bank_transaction(pg_temp.id('d021'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-06-19'), 'net_pay', 849)))$$, 'LG001', NULL, 'the net pay cannot take the fee');
SELECT lives_ok($$SELECT match_payroll_bank_transaction(pg_temp.id('d021'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-06-19'), 'net_pay', 800), pg_temp.part(pg_temp.row_on('2026-06-19'), 'fees', 49)))$$, 'one line pays the net pay and a fee');
SELECT is(pg_temp.bal('payroll_fees'), 49.00, 'the fee is a cost');
SELECT is((SELECT net_pay_open FROM get_payroll_imports(pg_temp.a1()) WHERE id = pg_temp.row_on('2026-06-19')), 0.00, 'the net pay is cleared');
SELECT is((SELECT jsonb_agg(m->>'kind' ORDER BY m->>'kind') FROM get_payroll_imports(pg_temp.a1()) p, jsonb_array_elements(p.matches) m WHERE p.id = pg_temp.row_on('2026-06-19')), '["fees","net_pay"]'::jsonb, 'the list shows the fee');
SELECT is((SELECT count(*)::int FROM report_old_payroll_lines(pg_temp.a1())), 0, 'the fee part is not an old payroll line');
SELECT match_payroll_bank_transaction(pg_temp.id('d022'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-06-19'), 'taxes', 300)));
SELECT is((SELECT count(*)::int FROM suggest_payroll_withdrawals(pg_temp.row_on('2026-06-19'), true)), 0, 'a paid payroll needs no line');
SELECT lives_ok($$SELECT unmatch_payroll_bank_transaction(pg_temp.id('d021'), 'test')$$, 'the match with a fee can be undone');
SELECT is(pg_temp.bal('payroll_fees'), 0.00, 'the undo takes the fee out');
SELECT match_payroll_bank_transaction(pg_temp.id('d021'), jsonb_build_array(pg_temp.part(pg_temp.row_on('2026-06-19'), 'net_pay', 800), pg_temp.part(pg_temp.row_on('2026-06-19'), 'fees', 49)));

-- ---------------------------------------------------------------------------
-- The close check and the report of old lines
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.detail(p_month date) RETURNS text LANGUAGE sql AS $$
  SELECT detail FROM ledger_close_check_payroll(pg_temp.a1(), p_month, (p_month + interval '1 month - 1 day')::date) $$;
-- The payroll of April is paid. A different payroll makes the name of the provider known.
SELECT pg_temp.imp(pg_temp.blue(100, '2026-11-01'));
SELECT ok(pg_temp.detail('2026-04-01') LIKE '%1 payroll bank lines with no match%', 'the fee line of the invented provider has no category');
SELECT post_bank_transaction_entry(pg_temp.id('d013'), jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac04'), 'debit', 35)));
UPDATE bank_transactions SET is_categorized = true WHERE id = pg_temp.id('d013');
SELECT ok(pg_temp.detail('2026-04-01') NOT LIKE '%payroll bank lines%', 'a payroll fee in a cost account is correct');
SELECT pg_temp.line('d031', '2026-04-20', 'PAYCHEX TPS TAXES', -60), pg_temp.line('d032', '2026-04-20', 'PAYCHEX EIB INVOICE', -60);
SELECT post_bank_transaction_entry(pg_temp.id(k), jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac04'), 'debit', 60))) FROM unnest(array['d031', 'd032']) k;
UPDATE bank_transactions SET is_categorized = true WHERE id IN (pg_temp.id('d031'), pg_temp.id('d032'));
SELECT ok(pg_temp.detail('2026-04-01') LIKE '%1 payroll bank lines in a cost account%', 'a tax line in a cost account counts two times, and the invoice does not');
SELECT is((SELECT array_agg(description ORDER BY description) FROM report_old_payroll_lines(pg_temp.a1())), array['PAYCHEX TPS TAXES'], 'the report finds the payment and not the two fee lines');
SELECT pg_temp.line('d041', '2026-12-10', 'BLUE HARBOR PAYM CARD DEP', 500), pg_temp.line('d042', '2026-12-10', 'BLUE HARBOR PAYM DD', -500);
SELECT ok(pg_temp.detail('2026-12-01') LIKE '%1 payroll bank lines with no match%', 'a deposit with a typed name is not a payroll line');
SELECT pg_temp.imp(pg_temp.pay('other', 100, '2026-05-01', '{"provider_name":"Coastal Billing"}'));
SELECT pg_temp.line('d051', '2026-05-19', 'ACH PAYMENT', -20), pg_temp.line('d052', '2026-05-19', 'COASTAL BILLING TAX', -30), pg_temp.line('d053', '2026-05-19', 'COASTAL BILLING FEE', -9);
UPDATE bank_transactions SET merchant_name = 'ADP FEES' WHERE id = pg_temp.id('d051');
SELECT post_bank_transaction_entry(pg_temp.id(k), jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac04'), 'debit', a))) FROM (VALUES ('d051', 20), ('d052', 30), ('d053', 9)) x(k, a);
SELECT is((SELECT array_agg(description ORDER BY description) FROM report_old_payroll_lines(pg_temp.a1())), array['COASTAL BILLING TAX', 'PAYCHEX TPS TAXES'], 'a fee word counts in the merchant text, and not in the name of the provider');
SELECT pg_temp.imp(pg_temp.pay('other', 100, '2026-05-04', '{"provider_name":"Coastal Services Billing Co"}'));
SELECT pg_temp.line('d054', '2026-05-22', 'COASTAL SERVICES BILLING TAX', -30), pg_temp.line('d055', '2026-05-22', 'COASTAL SERVICES BILLING CO FEE', -9), pg_temp.line('d056', '2026-05-22', 'COASTAL SERVICES TAX', -30);
SELECT post_bank_transaction_entry(pg_temp.id(k), jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac04'), 'debit', a))) FROM (VALUES ('d054', 30), ('d055', 9), ('d056', 30)) x(k, a);
SELECT is((SELECT array_agg(description ORDER BY description) FROM report_old_payroll_lines(pg_temp.a1()) WHERE description LIKE 'COASTAL SERVICES%'), array['COASTAL SERVICES BILLING TAX', 'COASTAL SERVICES TAX'], 'a fee word after the first 16 characters of the name is also a part of the name');
SELECT ok(NOT EXISTS (SELECT 1 FROM payroll_bank_words(pg_temp.a1()) WHERE bank_pattern LIKE '%homebase%'), 'a name that sells other products is not in the search');
SELECT pg_temp.imp(pg_temp.pay('homebase', 100, '2026-10-01'));
SELECT ok(EXISTS (SELECT 1 FROM payroll_bank_words(pg_temp.a1()) WHERE bank_pattern LIKE '%homebase%'), 'it is in the search after the restaurant uses it');

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------
SELECT pg_temp.login('2');
SELECT throws_ok($$SELECT * FROM get_last_payroll_provider(pg_temp.a1())$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT throws_ok($$SELECT * FROM suggest_payroll_withdrawals(pg_temp.row_on('2026-03-20'), true)$$, '42501', NULL, 'a user of a different restaurant gets no bank line');
SELECT pg_temp.login('3');
SELECT throws_ok($$SELECT * FROM get_last_payroll_provider(pg_temp.a1())$$, '42501', NULL, 'a staff member is refused');
SELECT pg_temp.login(NULL);
SELECT throws_ok($$SELECT * FROM get_last_payroll_provider(pg_temp.a1())$$, '42501', NULL, 'an anonymous caller is refused');
SELECT ok(NOT has_function_privilege('anon', f, 'execute') AND has_function_privilege('authenticated', f, 'execute'), f || ' is open to users only')
FROM unnest(array['get_last_payroll_provider(uuid)', 'get_payroll_imports(uuid,integer)', 'suggest_payroll_withdrawals(uuid,boolean)']) f;
SELECT ok(NOT has_function_privilege('authenticated', f, 'execute'), f || ' is internal')
FROM unnest(array['payroll_find_provider(uuid,jsonb)', 'payroll_row_of_source(uuid,jsonb)', 'payroll_bank_words(uuid)']) f;
SELECT pg_temp.login('1');
SELECT lives_ok('SET CONSTRAINTS ALL IMMEDIATE', 'each entry balances at commit');
SELECT * FROM finish();
ROLLBACK;
