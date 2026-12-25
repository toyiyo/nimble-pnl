-- Tests for the report functions: docs/accounting/CONTRACTS.md, section 2.
-- Criteria: docs/accounting/packages/03-reports.md. Invented data only.
BEGIN;
SELECT plan(115);
SET LOCAL role TO postgres;

-- ids: a = restaurant A, b = restaurant B, 1.. = users
INSERT INTO auth.users (id, email) VALUES
  ('83000000-0000-0000-0000-000000000001', 'reports-owner@example.com'),
  ('83000000-0000-0000-0000-000000000002', 'reports-outsider@example.com'),
  ('83000000-0000-0000-0000-000000000003', 'reports-staff@example.com'),
  ('83000000-0000-0000-0000-000000000004', 'reports-accountant@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('83000000-0000-0000-0000-0000000000a1', 'Reports Test A', 'America/Chicago'),
  ('83000000-0000-0000-0000-0000000000b1', 'Reports Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('83000000-0000-0000-0000-000000000001', '83000000-0000-0000-0000-0000000000a1', 'owner'),
  ('83000000-0000-0000-0000-000000000002', '83000000-0000-0000-0000-0000000000b1', 'owner'),
  ('83000000-0000-0000-0000-000000000003', '83000000-0000-0000-0000-0000000000a1', 'staff'),
  ('83000000-0000-0000-0000-000000000004', '83000000-0000-0000-0000-0000000000a1', 'collaborator_accountant')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO chart_of_accounts (restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
SELECT '83000000-0000-0000-0000-0000000000a1', v.code, v.name, v.t::account_type_enum, v.st::account_subtype_enum, v.nb
FROM (VALUES
  ('1000', 'Cash',                     'asset',     'cash',                     'debit'),
  ('1021', 'Test Checking',            'asset',     'cash',                     'debit'),
  ('1025', 'Test Linked Bank',         'asset',     'other_current_assets',     'debit'),
  ('1500', 'Equipment',                'asset',     'fixed_assets',             'debit'),
  ('1510', 'Accumulated Depreciation', 'asset',     'accumulated_depreciation', 'credit'),
  ('2002', 'Test Card',                'liability', 'credit_card',              'credit'),
  ('2100', 'Sales Tax Payable',        'liability', 'other_liabilities',        'credit'),
  ('2500', 'Test Loan',                'liability', 'loan',                     'credit'),
  ('3000', 'Owner Equity',             'equity',    'owners_equity',            'credit'),
  ('3003', 'Owner Draws',              'equity',    'distributions',            'debit'),
  ('4000', 'Food Sales',               'revenue',   'food_sales',               'credit'),
  ('4100', 'Discounts Given',          'revenue',   'other_income',             'debit'),
  ('4300', 'Interest Income',          'revenue',   'other_income',             'credit'),
  ('5000', 'Food Cost',                'cogs',      'food_cost',                'debit'),
  ('6000', 'Wages',                    'expense',   'labor',                    'debit'),
  ('6010', 'Supplies',                 'expense',   'operating_expenses',       'debit'),
  ('6020', 'Rent',                     'expense',   'rent',                     'debit'),
  ('6100', 'Depreciation Expense',     'expense',   'depreciation',             'debit'),
  ('6110', 'Amortization Expense',     'expense',   'other_expenses',           'debit'),
  ('6120', 'Franchise Royalties',      'expense',   'other_expenses',           'debit'),
  ('6998', 'Split Part',               'expense',   'other_expenses',           'debit'),
  ('6999', 'Never Used',               'expense',   'other_expenses',           'debit'),
  ('9000', 'Interest Expense',         'expense',   'other_expenses',           'debit')
) AS v(code, name, t, st, nb)
ON CONFLICT (restaurant_id, account_code) DO UPDATE
  SET account_name = EXCLUDED.account_name, account_subtype = EXCLUDED.account_subtype;

CREATE FUNCTION pg_temp.a(p_code text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM chart_of_accounts WHERE restaurant_id = '83000000-0000-0000-0000-0000000000a1' AND account_code = p_code $$;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  ('83000000-0000-0000-0000-0000000000c1', '83000000-0000-0000-0000-0000000000a1', 'fa_reports_1', 'Test Bank', pg_temp.a('1025'));

-- p: "1000 +1090, 4000 -1000": plus is a debit, minus is a credit.
CREATE FUNCTION pg_temp.post(p_day date, p_text text) RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('83000000-0000-0000-0000-0000000000a1', p_day, p_text,
    (SELECT jsonb_agg(jsonb_build_object('account_id', pg_temp.a(split_part(btrim(x), ' ', 1)),
       'debit',  greatest(split_part(btrim(x), ' ', 2)::numeric, 0),
       'credit', greatest(-split_part(btrim(x), ' ', 2)::numeric, 0)))
     FROM unnest(string_to_array(p_text, ',')) x),
    'test', NULL, '', 'user', 'standard', true) $$;

SELECT set_config('request.jwt.claims', '{"sub":"83000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT count(pg_temp.post(d, t)) AS entries FROM (VALUES
  ('2025-06-10'::date, '1000 +1000, 4000 -1000'),
  ('2025-06-11', '6000 +1400, 1000 -1400'),
  ('2026-01-05', '1000 +5000, 3000 -5000'),
  ('2026-03-02', '1000 +1090, 4100 +10, 4000 -1000, 2100 -100'),
  ('2026-03-03', '5000 +300, 2002 -300'),
  ('2026-03-04', '6000 +400, 1000 -400'),
  ('2026-03-05', '6020 +200, 6010 +50, 1000 -250'),
  ('2026-03-06', '6120 +60, 1000 -60'),
  ('2026-03-07', '1500 +600, 1000 +400, 2500 -1000'),
  ('2026-03-08', '2500 +100, 9000 +20, 1000 -120'),
  ('2026-03-09', '6100 +25, 6110 +15, 1510 -40'),
  ('2026-03-10', '3003 +150, 1000 -150'),
  ('2026-03-11', '1021 +500, 1000 -500'),
  ('2026-03-12', '2002 +100, 1000 -100'),
  ('2026-03-31', '1025 +5, 4300 -5')
) AS v(d, t);
SELECT reverse_journal_entry(pg_temp.post('2026-03-20', '5000 +77, 1000 -77'), 'test', NULL, 'user', true);
UPDATE chart_of_accounts SET is_active = false WHERE id = pg_temp.a('6010');

CREATE FUNCTION pg_temp.inc(k text, s date DEFAULT '2026-03-01', e date DEFAULT '2026-03-31') RETURNS numeric LANGUAGE sql AS $$
  SELECT amount FROM get_income_statement('83000000-0000-0000-0000-0000000000a1', s, e)
  WHERE line_type = 'total' AND line_key = k OR line_type = 'account' AND account_code = k $$;
CREATE FUNCTION pg_temp.bs(k text, d date DEFAULT '2026-03-31') RETURNS numeric LANGUAGE sql AS $$
  SELECT amount FROM get_balance_sheet('83000000-0000-0000-0000-0000000000a1', d)
  WHERE line_key = k OR account_code = k $$;
CREATE FUNCTION pg_temp.cf(k text, s date DEFAULT '2026-03-01', e date DEFAULT '2026-03-31') RETURNS numeric LANGUAGE sql AS $$
  SELECT amount FROM get_cash_flow_statement('83000000-0000-0000-0000-0000000000a1', s, e)
  WHERE line_type = 'total' AND line_key = k OR line_type = 'account' AND account_code = k $$;

-- income statement
SELECT is(pg_temp.inc('net_sales'), 990.00, 'sales less discounts');
SELECT is(pg_temp.inc('4100'), -10.00, 'a discount is a negative line in sales');
SELECT is(pg_temp.inc('total_cogs'), 300.00, 'cost of goods sold, and a reversed pair adds zero');
SELECT is(pg_temp.inc('gross_profit'), 690.00, 'gross profit');
SELECT is(pg_temp.inc('total_labor'), 400.00, 'labor');
SELECT is(pg_temp.inc('prime_cost'), 700.00, 'prime cost is cost of goods plus labor');
SELECT is(pg_temp.inc('total_controllable'), 50.00, 'costs you control');
SELECT is(pg_temp.inc('total_non_controllable'), 300.00, 'rent, royalties, depreciation and amortization');
SELECT is(pg_temp.inc('operating_income'), -60.00, 'operating income');
SELECT is(pg_temp.inc('total_other'), 15.00, 'interest cost less interest income');
SELECT is(pg_temp.inc('4300'), -5.00, 'other income reduces the other costs');
SELECT is(pg_temp.inc('net_income'), -75.00, 'net income is a loss');
SELECT is((SELECT array_agg(line_key ORDER BY line_order) FROM get_income_statement('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31') WHERE line_type='total'),
  ARRAY['net_sales','total_cogs','gross_profit','total_labor','prime_cost','total_controllable','total_non_controllable','operating_income','total_other','net_income'],
  'the totals are in the contract order');
SELECT is((SELECT array_agg(DISTINCT section) FROM get_income_statement('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31')),
  ARRAY['cogs','controllable','labor','non_controllable','other','sales'], 'the sections are the contract sections');
SELECT is((SELECT is_active FROM get_income_statement('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31') WHERE account_code='6010'), false, 'an inactive account with a balance shows');
SELECT is(pg_temp.inc('6999'), NULL, 'an account with a zero balance is hidden');
SELECT is((SELECT count(*)::int FROM get_income_statement('83000000-0000-0000-0000-0000000000a1','2019-01-01','2019-01-31')), 10, 'a month with no entries returns the 10 totals');
SELECT is(pg_temp.inc('net_income','2019-01-01','2019-01-31'), 0::numeric, 'a month with no entries has a total of zero, not NULL');
SELECT throws_ok($$SELECT * FROM get_income_statement('83000000-0000-0000-0000-0000000000a1','2026-03-31','2026-03-01')$$, '22023', NULL, 'an end before the start is refused');

-- section placement
SELECT is((SELECT report_section FROM chart_of_accounts WHERE id=pg_temp.a('6120')), 'non_controllable', 'a new royalty account gets the suggested section once');
SELECT is((SELECT report_section FROM chart_of_accounts WHERE id=pg_temp.a('6000')), NULL, 'an account that its subtype places has no override');
UPDATE chart_of_accounts SET report_section='non_controllable' WHERE id=pg_temp.a('6010');
SELECT is(pg_temp.inc('total_controllable'), 0::numeric, 'the owner override moves an account out of a section');
SELECT is(pg_temp.inc('total_non_controllable'), 350.00, 'the owner override moves the account to the new section');
SELECT is(pg_temp.inc('net_income'), -75.00, 'an override does not change net income');
UPDATE chart_of_accounts SET report_section=NULL WHERE id=pg_temp.a('6010');
SELECT is(pg_temp.inc('total_controllable'), 50.00, 'no override means the subtype decides');
SELECT throws_ok($$UPDATE chart_of_accounts SET report_section='investing' WHERE id=pg_temp.a('6010')$$, '23514', NULL, 'an expense account cannot use a cash flow section');
SELECT throws_ok($$UPDATE chart_of_accounts SET report_section='labor' WHERE id=pg_temp.a('2500')$$, '23514', NULL, 'a loan account cannot use an income statement section');

-- health insurance is an employee benefit
INSERT INTO chart_of_accounts (restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('83000000-0000-0000-0000-0000000000a1', '6012', 'Health Insurance', 'expense', 'insurance', 'debit'),
  ('83000000-0000-0000-0000-0000000000a1', '6041', 'Property Insurance', 'expense', 'insurance', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
SELECT pg_temp.post('2024-05-05', '6012 +30, 6041 +20, 1000 -50');
SELECT is(pg_temp.inc('total_labor','2024-05-01','2024-05-31'), 30.00, 'health insurance is in labor');
SELECT is(pg_temp.inc('prime_cost','2024-05-01','2024-05-31'), 30.00, 'health insurance is in prime cost');
SELECT is(pg_temp.inc('total_non_controllable','2024-05-01','2024-05-31'), 20.00, 'other insurance stays in the costs you do not control');
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE restaurant_id = '83000000-0000-0000-0000-0000000000a1' AND entry_date = '2024-05-05'), 'test');

-- balance sheet
SELECT is(pg_temp.bs('total_assets'), 5575.00, 'total assets');
SELECT is(pg_temp.bs('1510'), -40.00, 'accumulated depreciation is negative');
SELECT is(pg_temp.bs('3003'), -150.00, 'owner draws are negative equity');
SELECT is(pg_temp.bs('total_liabilities'), 1200.00, 'total liabilities');
SELECT is(pg_temp.bs('retained_earnings_prior'), -400.00, 'retained earnings come from earlier years');
SELECT is(pg_temp.bs('current_year_net_income'), -75.00, 'this year has its own line');
SELECT is(pg_temp.bs('current_year_net_income'), pg_temp.inc('net_income','2026-01-01'), 'this year equals the income statement of the year');
SELECT is(pg_temp.bs('total_equity'), 4375.00, 'total equity');
SELECT is(pg_temp.bs('total_liabilities_and_equity'), pg_temp.bs('total_assets'), 'assets equal liabilities plus equity with a loss');
SELECT is(pg_temp.bs('retained_earnings_prior','2025-12-31'), 0::numeric, 'on December 31 the loss is still this year');
SELECT is(pg_temp.bs('current_year_net_income','2025-12-31'), -400.00, 'on December 31 this year holds the loss');
SELECT is(pg_temp.bs('retained_earnings_prior','2026-01-01'), -400.00, 'on January 1 the loss moves to earlier years');
SELECT is((SELECT array_agg(line_key ORDER BY line_order) FROM get_balance_sheet('83000000-0000-0000-0000-0000000000a1','2026-03-31') WHERE line_type='total'),
  ARRAY['total_assets','total_liabilities','total_equity','total_liabilities_and_equity'], 'the balance sheet totals are in the contract order');

-- cash flow
SELECT is(pg_temp.cf('net_operating'), 265.00, 'operating cash');
SELECT is(pg_temp.cf('net_investing'), -600.00, 'investing cash');
SELECT is(pg_temp.cf('net_financing'), 750.00, 'financing cash');
SELECT is(pg_temp.cf('net_change'), 415.00, 'net change in cash');
SELECT is(pg_temp.cf('opening_cash'), 4600.00, 'opening cash');
SELECT is(pg_temp.cf('closing_cash'), 5015.00, 'closing cash');
SELECT is(pg_temp.cf('net_change'), pg_temp.cf('closing_cash') - pg_temp.cf('opening_cash'), 'the total equals the change in the cash accounts');
SELECT is(pg_temp.cf('closing_cash'), pg_temp.bs('1000') + pg_temp.bs('1021') + pg_temp.bs('1025'), 'closing cash equals the cash accounts on the balance sheet');
SELECT is(pg_temp.cf('6100'), NULL, 'depreciation is not a cash flow');
SELECT is(pg_temp.cf('5000'), NULL, 'a card purchase is not a cash flow');
SELECT is(pg_temp.cf('2002'), -100.00, 'a card payment is a cash flow');
SELECT is(pg_temp.cf('1021'), NULL, 'a transfer between bank accounts is not a cash flow');

-- trial balance
SELECT is((SELECT sum(debit_balance) FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2026-03-31')),
          (SELECT sum(credit_balance) FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2026-03-31')), 'debits equal credits');
SELECT is((SELECT credit_balance FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2026-03-31') WHERE account_code='1510'), 40.00, 'a contra asset has a credit balance');
SELECT is((SELECT count(*)::int FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2026-03-31') WHERE account_code IN ('6999','6010')), 1, 'the inactive account shows and the zero account does not');

-- the trial balance has one fiscal year of income, and a line for the earlier years
SELECT is((SELECT debit_balance FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2026-03-31') WHERE account_code='6000'), 400.00, 'a cost account starts at the first day of the fiscal year');
SELECT is((SELECT debit_balance FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2025-12-31') WHERE account_code='6000'), 1400.00, 'the earlier year has its own cost');
SELECT is((SELECT debit_balance - credit_balance FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2026-03-31') WHERE account_id IS NULL), 400.00, 'the loss of the earlier year is one debit line');
SELECT is((SELECT credit_balance - debit_balance FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2026-03-31') WHERE account_id IS NULL), pg_temp.bs('retained_earnings_prior'), 'the line equals the balance sheet');
SELECT is((SELECT count(*)::int FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2025-12-31') WHERE account_id IS NULL), 0, 'the first year has no line for earlier years');
SELECT is((SELECT sum(debit_balance - credit_balance) FROM get_trial_balance('83000000-0000-0000-0000-0000000000a1','2025-12-31')), 0::numeric, 'debits equal credits in the first year');
SELECT is(get_financial_statements('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31')->>'fiscal_year_start', '2026-01-01', 'the snapshot has the start of the fiscal year');

-- general ledger
SELECT is((SELECT sum(debit - credit) FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31',pg_temp.a('5000'))), pg_temp.inc('5000'), 'the lines of a cost add up to its statement line');
SELECT is((SELECT running_balance FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31',pg_temp.a('6000'))), 400.00, 'the balance of a cost account starts at zero in each period');
SELECT is((SELECT running_balance FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-03-08','2026-03-31',pg_temp.a('2500'))), 900.00, 'the balance of a loan account includes the earlier lines');
SELECT is((SELECT count(*)::int FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31',(SELECT id FROM chart_of_accounts WHERE restaurant_id='83000000-0000-0000-0000-0000000000b1' LIMIT 1))
           WHERE account_id NOT IN (SELECT id FROM chart_of_accounts WHERE restaurant_id='83000000-0000-0000-0000-0000000000a1')), 0, 'no line comes from a different restaurant');

-- a total opens the lines of its accounts
SELECT is((SELECT sum(credit - debit) FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31', p_account_ids => ARRAY[pg_temp.a('4000'), pg_temp.a('4100')])), pg_temp.inc('net_sales'), 'a list of accounts gives the lines of a total');
SELECT is((SELECT count(*)::int FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31', p_account_ids => '{}')), 0, 'an empty list gives no lines');
SELECT is((SELECT sum(l.credit - l.debit) FROM get_financial_statements('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31') s,
    get_general_ledger('83000000-0000-0000-0000-0000000000a1','1900-01-01','2025-12-31', NULL, NULL, 0, ARRAY(SELECT jsonb_array_elements_text(s->'account_ids'->'income')::uuid)) l),
  pg_temp.bs('retained_earnings_prior'), 'the income accounts of earlier years give the retained earnings');
SELECT is((SELECT sum(l.debit - l.credit) FROM get_financial_statements('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31') s,
    get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31', NULL, NULL, 0, ARRAY(SELECT jsonb_array_elements_text(s->'account_ids'->'cash')::uuid)) l),
  pg_temp.cf('net_change'), 'the cash accounts give the net change in cash');
SELECT ok(has_function_privilege('authenticated','get_general_ledger(uuid,date,date,uuid,int,int,uuid[])','execute')
  AND NOT has_function_privilege('anon','get_general_ledger(uuid,date,date,uuid,int,int,uuid[])','execute'), 'only signed-in users can call the ledger');

-- more than 1,000 lines in a month
SELECT count(pg_temp.post('2026-04-15', '5000 +1, 1000 -1')) AS many FROM generate_series(1, 1200);
ANALYZE journal_entries, journal_entry_lines, chart_of_accounts;
SELECT is(pg_temp.inc('total_cogs','2026-04-01','2026-04-30'), 1200.00, 'a month with more than 1,000 lines gives the full total');
SELECT is((SELECT count(DISTINCT line_id)::int FROM (
    SELECT * FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-04-01','2026-04-30',pg_temp.a('5000'),1000,0)
    UNION ALL SELECT * FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-04-01','2026-04-30',pg_temp.a('5000'),1000,1000)) p), 1200, 'the pages hold each line once');
SELECT is((SELECT max(total_count)::int FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-04-01','2026-04-30',pg_temp.a('5000'),10,0)), 1200, 'total_count counts all lines, not the page');

SELECT is((SELECT count(*)::int FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-04-01','2026-04-30',pg_temp.a('5000'),100000,0)), 1200, 'one SQL call reads more than 1,000 lines');
SELECT is((SELECT count(*)::int FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-04-01','2026-04-30',pg_temp.a('5000'),NULL,0)), 1200, 'a NULL limit reads all lines');
SELECT is((SELECT count(*)::int FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-04-01','2026-04-30',pg_temp.a('5000'))), 500, 'the default page has 500 lines');

-- one classification for package 9
SELECT is((SELECT count(*)::int FROM get_income_statement('83000000-0000-0000-0000-0000000000a1','2025-01-01','2026-12-31') i
    LEFT JOIN get_income_statement_accounts('83000000-0000-0000-0000-0000000000a1') a USING (account_id)
    WHERE i.line_type = 'account' AND (a.section IS DISTINCT FROM i.section OR i.amount IS DISTINCT FROM a.amount_sign * (
      SELECT sum(l.credit_amount - l.debit_amount) FROM journal_entry_lines l WHERE l.account_id = i.account_id))), 0,
  'each income statement line has the section and the sign of the classification');
SELECT is((SELECT array_agg(i.account_code ORDER BY i.line_order) FROM get_income_statement('83000000-0000-0000-0000-0000000000a1','2025-01-01','2026-12-31') i WHERE i.line_type = 'account'),
  (SELECT array_agg(a.account_code ORDER BY a.line_order) FROM get_income_statement_accounts('83000000-0000-0000-0000-0000000000a1') a
   WHERE a.account_id IN (SELECT l.account_id FROM journal_entry_lines l GROUP BY 1 HAVING sum(l.debit_amount - l.credit_amount) <> 0)), 'the lines have the order of the classification');
SELECT is((SELECT a.is_active FROM get_income_statement_accounts('83000000-0000-0000-0000-0000000000a1') a WHERE a.account_code = '6010'), false, 'the classification includes an inactive account');
SELECT ok(NOT has_function_privilege('authenticated','get_income_statement_accounts(uuid)','execute')
      AND NOT has_function_privilege('anon','get_income_statement_accounts(uuid)','execute'), 'clients cannot call the classification');

-- a transfer in clearing, and money that a card processor owes
INSERT INTO chart_of_accounts (restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('83000000-0000-0000-0000-0000000000a1', '1050', 'Test Clearing', 'asset', 'other_current_assets', 'debit'),
  ('83000000-0000-0000-0000-0000000000a1', '1060', 'Test Card Receivable', 'asset', 'cash', 'debit')
ON CONFLICT (restaurant_id, account_code) DO UPDATE SET account_subtype = EXCLUDED.account_subtype;
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('83000000-0000-0000-0000-0000000000a1', 'transfer_clearing', pg_temp.a('1050')),
  ('83000000-0000-0000-0000-0000000000a1', 'card_receivable', pg_temp.a('1060'))
ON CONFLICT (restaurant_id, role, qualifier) DO UPDATE SET account_id = EXCLUDED.account_id;
SELECT pg_temp.post('2026-07-30', '1050 +500, 1000 -500');
SELECT is(pg_temp.cf('net_change','2026-07-01','2026-07-31'), 0::numeric, 'a transfer that waits in clearing is not a cash flow');
SELECT is(pg_temp.cf('closing_cash','2026-07-01','2026-07-31'), pg_temp.bs('1000','2026-07-31') + pg_temp.bs('1021','2026-07-31') + pg_temp.bs('1025','2026-07-31') + 500, 'cash in transit stays in closing cash');
SELECT pg_temp.post('2026-08-05', '1060 +300, 4000 -300');
SELECT is(pg_temp.cf('net_change','2026-08-01','2026-08-31'), 0::numeric, 'a card sale is not cash before the deposit');
SELECT pg_temp.post('2026-09-02', '1021 +300, 1060 -300');
SELECT is(pg_temp.cf('1060','2026-09-01','2026-09-30'), 300.00, 'the deposit of the processor is an operating cash flow');
SELECT is(pg_temp.cf('closing_cash','2026-09-01','2026-09-30') - pg_temp.cf('opening_cash','2026-09-01','2026-09-30'), 300.00, 'the cash accounts change by the deposit');

-- an opening balance is not a cash flow
INSERT INTO journal_entries (id, restaurant_id, entry_number, entry_date, description, reference_type, total_debit, total_credit) VALUES
  ('83000000-0000-0000-0000-0000000000f0', '83000000-0000-0000-0000-0000000000a1', 'OPEN-1', '2024-02-01', 'Test opening', 'opening_balance', 10000, 10000);
INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount) VALUES
  ('83000000-0000-0000-0000-0000000000f0', pg_temp.a('1000'), 10000, 0),
  ('83000000-0000-0000-0000-0000000000f0', pg_temp.a('3000'), 0, 10000);
SELECT is(pg_temp.cf('net_change','2024-02-01','2024-02-29'), 0::numeric, 'an opening balance is not a cash flow');
SELECT is(pg_temp.cf('opening_cash','2024-02-01','2024-02-29'), 10000.00, 'an opening balance is cash at the start');
SELECT is(pg_temp.cf('closing_cash','2024-02-01','2024-02-29'), 10000.00, 'an opening balance is in the closing cash');
SELECT is((SELECT running_balance FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31',pg_temp.a('4300'))), pg_temp.inc('4300'), 'the last ledger balance has the sign of the statement line');
SELECT lives_ok($$UPDATE chart_of_accounts SET account_type = 'liability' WHERE id = pg_temp.a('9000')$$, 'an account type can change when a section is set');
UPDATE chart_of_accounts SET account_type = 'expense' WHERE id = pg_temp.a('9000');

-- bank lines: split, last evening of the month, uncategorized notice
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, is_transfer, excluded_reason)
SELECT ('83000000-0000-0000-0000-0000000000' || k)::uuid, '83000000-0000-0000-0000-0000000000a1', '83000000-0000-0000-0000-0000000000c1',
       'txn_reports_' || k, ts::timestamptz, 'Test line ' || k, amt, st::transaction_status_enum, tr, ex
FROM (VALUES
  ('d1', '2026-05-10 17:00:00+00', -100, 'posted', false, NULL),
  ('d2', '2026-06-01 02:30:00+00',  -30, 'posted', false, NULL),
  ('d3', '2026-06-01 02:40:00+00',  -45, 'posted', false, NULL),
  ('d4', '2026-05-12 17:00:00+00',  200, 'pending', false, NULL),
  ('d5', '2026-05-13 17:00:00+00', -500, 'posted', false, 'duplicate'),
  ('d6', '2026-05-14 17:00:00+00', -600, 'posted', true, NULL),
  ('d7', '2026-05-15 17:00:00+00', -700, 'void', false, NULL)
) AS v(k, ts, amt, st, tr, ex);
SELECT lives_ok($$SELECT split_bank_transaction('83000000-0000-0000-0000-0000000000d1', jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.a('6998'), 'amount', 60, 'description', 'x'),
  jsonb_build_object('category_id', pg_temp.a('5000'), 'amount', 40, 'description', 'y')))$$, 'a bank line splits');
SELECT is(pg_temp.inc('net_income','2026-05-01','2026-05-31'), -100.00, 'a split transaction counts once');
SELECT lives_ok($$SELECT categorize_bank_transaction('83000000-0000-0000-0000-0000000000d2', pg_temp.a('6998'))$$, 'a bank line of the last evening posts');
SELECT is(pg_temp.inc('6998','2026-05-01','2026-05-31'), 90.00, 'the last evening of the month stays in that month');
SELECT is(pg_temp.inc('6998','2026-06-01','2026-06-30'), NULL, 'the last evening does not move to the next month');
SELECT results_eq($$SELECT txn_count, inflow, outflow, total_amount FROM get_uncategorized_bank_summary('83000000-0000-0000-0000-0000000000a1','2026-05-01','2026-05-31')$$,
  $$VALUES (2::bigint, 200.00::numeric, 45.00::numeric, 245.00::numeric)$$, 'the notice leaves out split, excluded, transfer and void lines');

-- one snapshot for the page and the connector
SELECT is((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.line_order) FROM get_income_statement('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31') r),
  get_financial_statements('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31')->'income_statement', 'the snapshot holds the same income statement');
SELECT is((SELECT get_financial_statements('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31')->'checks'),
  '{"balance_sheet_difference": 0.00, "trial_balance_difference": 0.00, "cash_difference": 0.00}'::jsonb, 'the three checks are zero');
SELECT is((SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace AND provolatile='s' AND prosecdef AND proname IN
  ('get_income_statement','get_balance_sheet','get_cash_flow_statement','get_trial_balance','get_general_ledger','get_uncategorized_bank_summary','get_financial_statements')), 7,
  'each report function is STABLE SECURITY DEFINER');

-- expense health: costs from the ledger, bank facts from the bank lines
SELECT is(j->>'prime_cost', '700.00', 'expense health has the prime cost of the income statement') FROM
  get_ledger_expense_health('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31',ARRAY['%fee%']) j;
SELECT is(j->>'net_sales', '990.00', 'expense health has the net sales of the income statement') FROM
  get_ledger_expense_health('83000000-0000-0000-0000-0000000000a1','2026-03-01','2026-03-31',ARRAY['%fee%']) j;
UPDATE bank_transactions SET description = 'Test FEE' WHERE id = '83000000-0000-0000-0000-0000000000d3';
SELECT is(j->>'processing_fees', '45.00', 'a fee of the last evening is in the month') FROM
  get_ledger_expense_health('83000000-0000-0000-0000-0000000000a1','2026-05-01','2026-05-31',ARRAY['%fee%']) j;
SELECT is(j->>'total_outflows', '175.00', 'outflows leave out transfer, excluded and void lines') FROM
  get_ledger_expense_health('83000000-0000-0000-0000-0000000000a1','2026-05-01','2026-05-31',ARRAY['%fee%']) j;
SELECT is(j->>'uncategorized_spend', '45.00', 'uncategorized spend equals the outflow of the notice') FROM
  get_ledger_expense_health('83000000-0000-0000-0000-0000000000a1','2026-05-01','2026-05-31',ARRAY['%fee%']) j;

-- an account of a different restaurant never shows
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('83000000-0000-0000-0000-00000000bc01', '83000000-0000-0000-0000-0000000000b1', '7777', 'Account of B', 'expense', 'rent', 'debit');
INSERT INTO journal_entries (id, restaurant_id, entry_number, entry_date, description, total_debit, total_credit) VALUES
  ('83000000-0000-0000-0000-0000000000f1', '83000000-0000-0000-0000-0000000000a1', 'BAD-1', '2026-10-01', 'Test bad entry', 9, 9);
INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount) VALUES
  ('83000000-0000-0000-0000-0000000000f1', '83000000-0000-0000-0000-00000000bc01', 9, 0),
  ('83000000-0000-0000-0000-0000000000f1', pg_temp.a('1000'), 0, 9);
SELECT ok(get_financial_statements('83000000-0000-0000-0000-0000000000a1','2026-10-01','2026-10-31')::text NOT LIKE '%Account of B%'
  AND NOT EXISTS (SELECT 1 FROM get_general_ledger('83000000-0000-0000-0000-0000000000a1','2026-10-01','2026-10-31') WHERE account_code = '7777'),
  'no report shows an account of a different restaurant');
SELECT is(get_financial_statements('83000000-0000-0000-0000-0000000000a1','2026-10-01','2026-10-31')->'checks',
  '{"balance_sheet_difference": -9.00, "trial_balance_difference": -9.00, "cash_difference": -9.00}'::jsonb, 'the checks show the bad line');

-- access
CREATE FUNCTION pg_temp.refused() RETURNS int LANGUAGE plpgsql AS $$
DECLARE q text; n int := 0;
BEGIN
  FOREACH q IN ARRAY ARRAY['get_income_statement(%L,''2026-03-01'',''2026-03-31'')','get_balance_sheet(%L,''2026-03-31'')',
    'get_cash_flow_statement(%L,''2026-03-01'',''2026-03-31'')','get_trial_balance(%L,''2026-03-31'')',
    'get_general_ledger(%L,''2026-03-01'',''2026-03-31'')','get_uncategorized_bank_summary(%L,''2026-03-01'',''2026-03-31'')',
    'get_financial_statements(%L,''2026-03-01'',''2026-03-31'')',
    'get_ledger_expense_health(%L,''2026-03-01'',''2026-03-31'',''{}'')'] LOOP
    BEGIN
      EXECUTE 'SELECT count(*) FROM ' || format(q, '83000000-0000-0000-0000-0000000000a1');
    EXCEPTION WHEN insufficient_privilege THEN n := n + 1;
    END;
  END LOOP;
  RETURN n;
END $$;
SELECT set_config('request.jwt.claims', '{"sub":"83000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT is(pg_temp.refused(), 8, 'a user of a different restaurant reads no report');
SELECT set_config('request.jwt.claims', '{"sub":"83000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT is(pg_temp.refused(), 8, 'a staff member reads no report');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT is(pg_temp.refused(), 8, 'an anonymous caller reads no report');
SELECT set_config('request.jwt.claims', '{"sub":"83000000-0000-0000-0000-000000000004","role":"authenticated"}', true);
SELECT is(pg_temp.refused(), 0, 'an accountant reads each report');
SELECT ok(NOT has_function_privilege('anon','get_financial_statements(uuid,date,date)','execute'), 'anon has no EXECUTE');

SELECT * FROM finish();
ROLLBACK;
