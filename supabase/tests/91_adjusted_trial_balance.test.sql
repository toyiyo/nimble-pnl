-- The adjusted trial balance and the tax line report. Criteria 8 and 10 of docs/accounting/packages/11-tax-package.md.
BEGIN;
SELECT plan(21);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('91400000-0000-0000-0000-000000000001', 'adjusted-owner@example.com'),
  ('91400000-0000-0000-0000-000000000002', 'adjusted-preparer@example.com'),
  ('91400000-0000-0000-0000-000000000003', 'adjusted-staff@example.com'),
  ('91400000-0000-0000-0000-000000000004', 'adjusted-outsider@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('91400000-0000-0000-0000-0000000000a1', 'adjusted A'), ('91400000-0000-0000-0000-0000000000b1', 'adjusted B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91400000-0000-0000-0000-000000000001', '91400000-0000-0000-0000-0000000000a1', 'owner'),
  ('91400000-0000-0000-0000-000000000002', '91400000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer'),
  ('91400000-0000-0000-0000-000000000003', '91400000-0000-0000-0000-0000000000a1', 'staff'),
  ('91400000-0000-0000-0000-000000000004', '91400000-0000-0000-0000-0000000000b1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('91400000-0000-0000-0000-00000000ac01', '91400000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('91400000-0000-0000-0000-00000000ac02', '91400000-0000-0000-0000-0000000000a1', '2290', 'Sales Tax', 'liability', 'other_current_liabilities', 'credit'),
  ('91400000-0000-0000-0000-00000000ac03', '91400000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'food_sales', 'credit'),
  ('91400000-0000-0000-0000-00000000ac04', '91400000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('91400000-0000-0000-0000-00000000ac05', '91400000-0000-0000-0000-0000000000a1', '6500', 'Tax Advice', 'expense', 'professional_fees', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
CREATE FUNCTION pg_temp.act_as(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', '91400000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
-- A debit to one account and a credit to the other
CREATE FUNCTION pg_temp.post(d date, dr text, cr text, amt numeric, key text, kind text DEFAULT 'standard') RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('91400000-0000-0000-0000-0000000000a1', d, key, jsonb_build_array(
    jsonb_build_object('account_id', '91400000-0000-0000-0000-00000000' || dr, 'debit', amt, 'credit', 0),
    jsonb_build_object('account_id', '91400000-0000-0000-0000-00000000' || cr, 'debit', 0, 'credit', amt)),
    'test', NULL, key, 'user', kind) $$;
SELECT pg_temp.act_as(1);
SELECT pg_temp.post('2025-03-05', 'ac01', 'ac03', 1000, 'sales');
SELECT pg_temp.post('2025-03-05', 'ac01', 'ac02', 82.50, 'tax');
SELECT pg_temp.post('2024-12-31', 'ac04', 'ac01', 20, 'old adjustment', 'adjusting');
SELECT pg_temp.post('2025-12-31', 'ac05', 'ac01', 300, 'accountant fee', 'adjusting');
SELECT pg_temp.post('2025-12-31', 'ac04', 'ac01', 45, 'wrong adjustment', 'adjusting');
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_key = 'wrong adjustment' AND reverses_entry_id IS NULL
  AND restaurant_id = '91400000-0000-0000-0000-0000000000a1'), 'test');
CREATE FUNCTION pg_temp.tb(code text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|', round(before_debit,2), round(before_credit,2), round(adjustment_debit,2), round(adjustment_credit,2), round(after_debit,2), round(after_credit,2))
  FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE account_code = code AND line_type = 'account' $$;

SELECT is(pg_temp.tb('1000'), '1062.50|0.00|0.00|300.00|762.50|0.00', 'cash: before, adjustments and after');
SELECT is(pg_temp.tb('4000'), '0.00|1000.00|0.00|0.00|0.00|1000.00', 'an account with no adjustment has the same before and after');
SELECT is(pg_temp.tb('6500'), '0.00|0.00|300.00|0.00|300.00|0.00', 'an account that has only an adjustment');
SELECT is(pg_temp.tb('6000'), '0.00|0.00|0.00|0.00|0.00|0.00', 'an expense of an earlier year is not in this year; a reversed adjustment nets to zero');
SELECT is((SELECT after_debit - after_credit FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE line_type = 'prior_income'), 20.00, 'one line has the income of earlier years');
SELECT is((SELECT count(*) FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2024-01-01','2024-12-31') WHERE line_type = 'prior_income')::int, 0, 'the first year has no income of earlier years');
SELECT is((SELECT count(*) FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')
  WHERE (before_debit - before_credit) + (adjustment_debit - adjustment_credit) <> after_debit - after_credit)::int, 0, 'before plus adjustments equals after on each line');
SELECT is((SELECT count(*) FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')
  WHERE line_type = 'total' AND before_debit = before_credit AND adjustment_debit = adjustment_credit AND after_debit = after_credit AND after_debit = 1082.50)::int,
  1, 'one total line, and each pair of columns balances');
-- The cash of the first year stays in the balance. The expense of that year does not.
SELECT results_eq(
  $$SELECT account_id, after_debit, after_credit FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')
    WHERE line_type = 'account' AND account_type IN ('asset','liability','equity') AND (after_debit <> 0 OR after_credit <> 0) ORDER BY 1$$,
  $$SELECT account_id, debit_balance, credit_balance FROM get_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-12-31')
    WHERE account_id IS NOT NULL AND account_type IN ('asset','liability','equity') AND (debit_balance <> 0 OR credit_balance <> 0) ORDER BY 1$$, 'the balance after adjustments of a balance sheet account equals the trial balance');
SELECT is((SELECT sum(after_credit - after_debit) FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE line_type = 'account' AND account_type IN ('revenue','cogs','expense')),
  (SELECT amount FROM get_income_statement('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE line_key = 'net_income'), 'the income accounts add up to the net income of the year');

SELECT is((SELECT account_name FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE line_type = 'prior_income'),
  'Retained earnings from earlier years', 'the line of the earlier years has the contract name');

-- The tax line report
SELECT pg_temp.act_as(2);
SELECT set_tax_line('91400000-0000-0000-0000-0000000000a1','91400000-0000-0000-0000-00000000ac04','Line 26','Form 1120-S');
SELECT set_tax_line('91400000-0000-0000-0000-0000000000a1','91400000-0000-0000-0000-00000000ac05','Line 26','Form 1120-S');
SELECT is((SELECT debit_balance FROM get_tax_line_report('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE line_type = 'total' AND tax_line = 'Line 26'), 300.00, 'the total of a tax line has only the costs of this year');
SELECT is((SELECT count(*) FROM get_tax_line_report('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE line_type = 'account' AND tax_line IS NULL)::int, 3, 'an account with no tax line stays in the report with no line');
SELECT is((SELECT sum(debit_balance - credit_balance) FROM get_tax_line_report('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE line_type = 'total'), 0.00, 'the tax lines add up to zero, so no account is missing');

-- Access
SELECT lives_ok($$SELECT * FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')$$, 'a tax preparer reads the adjusted trial balance');
SELECT pg_temp.act_as(3);
SELECT throws_ok($$SELECT * FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')$$, '42501', NULL, 'a staff member is refused');
SELECT throws_ok($$SELECT * FROM get_tax_line_report('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')$$, '42501', NULL, 'a staff member is refused in the tax line report');
SELECT pg_temp.act_as(4);
SELECT throws_ok($$SELECT * FROM get_adjusted_trial_balance('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT throws_ok($$SELECT * FROM get_tax_line_report('91400000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31')$$, '42501', NULL, 'a user of a different restaurant is refused in the tax line report');
SELECT ok(NOT has_function_privilege('anon', 'get_adjusted_trial_balance(uuid,date,date)', 'EXECUTE'), 'an anonymous caller is refused');
SELECT ok(NOT has_function_privilege('anon', 'get_tax_line_report(uuid,date,date)', 'EXECUTE'), 'an anonymous caller is refused in the tax line report');
SELECT * FROM finish();
ROLLBACK;
