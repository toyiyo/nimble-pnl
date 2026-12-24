-- The loan balances in the tax package (functions of package 8).
BEGIN;
SELECT plan(11);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES ('91700000-0000-0000-0000-000000000001', 'loan-owner@example.com'), ('91700000-0000-0000-0000-000000000002', 'loan-preparer@example.com');
INSERT INTO restaurants (id, name) VALUES ('91700000-0000-0000-0000-0000000000a1', 'Loan A');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91700000-0000-0000-0000-000000000001', '91700000-0000-0000-0000-0000000000a1', 'owner'),
  ('91700000-0000-0000-0000-000000000002', '91700000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('91700000-0000-0000-0000-00000000ac01', '91700000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('91700000-0000-0000-0000-00000000ac02', '91700000-0000-0000-0000-0000000000a1', '2700', 'Test Loan', 'liability', 'loan', 'credit'),
  ('91700000-0000-0000-0000-00000000ac03', '91700000-0000-0000-0000-0000000000a1', '7100', 'Loan Interest', 'expense', 'other_expenses', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
CREATE FUNCTION pg_temp.act_as(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', '91700000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.section() RETURNS TABLE (r jsonb, m jsonb) LANGUAGE sql AS $$
  WITH p AS (SELECT * FROM tax_packages WHERE restaurant_id = '91700000-0000-0000-0000-0000000000a1' ORDER BY package_number DESC LIMIT 1)
  SELECT x.r, (SELECT m FROM jsonb_array_elements(p.manifest) m WHERE m->>'section' = 'loans')
  FROM p JOIN tax_package_pages g ON g.package_id = p.id AND g.section = 'loans'
  LEFT JOIN LATERAL jsonb_array_elements(g.rows) x(r) ON true $$;

SELECT pg_temp.act_as(2);
SELECT create_tax_package('91700000-0000-0000-0000-0000000000a1', '2025-01-01', '2025-12-31');
SELECT is((SELECT (m->>'status') || ': ' || (m->>'reason') FROM pg_temp.section()), 'not_available: The app has no loan for this restaurant', 'with no loan the section is not available');

SELECT pg_temp.act_as(1);
INSERT INTO loans (id, restaurant_id, lender, liability_account_id, interest_account_id, start_date, annual_rate_pct, opening_principal, opening_date) VALUES
  ('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000a1', 'Test Lender', '91700000-0000-0000-0000-00000000ac02', '91700000-0000-0000-0000-00000000ac03', '2024-06-01', 6, 0, NULL),
  ('91700000-0000-0000-0000-0000000000f2', '91700000-0000-0000-0000-0000000000a1', 'Later Lender', '91700000-0000-0000-0000-00000000ac02', '91700000-0000-0000-0000-00000000ac03', '2026-02-01', 6, 700, '2026-02-01');
-- The posting functions make the draws and the payments. A loan record counts
-- only with an entry of its own type.
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('91700000-0000-0000-0000-0000000000c1', '91700000-0000-0000-0000-0000000000a1', 'fa_917_1', 'Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount) VALUES
  ('91700000-0000-0000-0000-0000000000e1', '91700000-0000-0000-0000-0000000000a1', '91700000-0000-0000-0000-0000000000c1', 'tx_917_1', '2025-03-01 18:00+00', 'Test payment', -550),
  ('91700000-0000-0000-0000-0000000000e2', '91700000-0000-0000-0000-0000000000a1', '91700000-0000-0000-0000-0000000000c1', 'tx_917_2', '2026-01-01 18:00+00', 'Test payment', -540);
SELECT record_loan_disbursement('91700000-0000-0000-0000-0000000000f1', gen_random_uuid(), d::date, jsonb_build_array(jsonb_build_object('account_id', '91700000-0000-0000-0000-00000000ac01', 'amount', a)))
FROM (VALUES ('2024-06-01', 10000), ('2025-02-01', 2000)) v(d, a);
SELECT record_loan_payment('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000e1', 50, 500);
SELECT record_loan_payment('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000e2', 40, 500);
SELECT pg_temp.act_as(2);
SELECT lives_ok($$SELECT create_tax_package('91700000-0000-0000-0000-0000000000a1', '2025-01-01', '2025-12-31')$$, 'a tax preparer makes a package with loans');
SELECT is((SELECT DISTINCT m->>'status' FROM pg_temp.section()), 'ready', 'the section is available');
SELECT is((SELECT string_agg(r->>'lender', ',') FROM pg_temp.section() WHERE r->>'line_type' = 'loan'), 'Test Lender', 'a loan of the next year is not in the section');
SELECT is((SELECT concat_ws('|', round((r->>'start_balance')::numeric), round((r->>'borrowed')::numeric), round((r->>'principal_paid')::numeric), round((r->>'interest_paid')::numeric), round((r->>'end_balance')::numeric))
  FROM pg_temp.section() WHERE r->>'line_type' = 'loan'), '10000|2000|500|50|11500', 'the balances are at the start and the end of the year, not of the current day');
SELECT is((SELECT (r->>'ledger_balance')::numeric FROM pg_temp.section() WHERE r->>'line_type' = 'account'),
  (SELECT credit_balance - debit_balance FROM get_trial_balance('91700000-0000-0000-0000-0000000000a1', '2025-12-31') WHERE account_code = '2700'), 'the ledger balance equals the trial balance');
SELECT is((SELECT (r->>'end_balance')::numeric || '|' || (r->>'difference')::numeric FROM pg_temp.section() WHERE r->>'line_type' = 'account'), '11500.00|0.00', 'each loan account shows the difference to the ledger');
SELECT is((SELECT (m->>'row_count')::int FROM pg_temp.section() LIMIT 1), 2, 'the manifest has the row count');

-- A draw of this year that the user undoes with a date in the next year. The
-- ledger has the debt at the end of this year, and the reversal in the next year.
SELECT pg_temp.act_as(1);
SELECT record_loan_disbursement('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000d3', '2025-06-01', '[{"account_id":"91700000-0000-0000-0000-00000000ac01","amount":3000}]');
SELECT void_loan_disbursement('91700000-0000-0000-0000-0000000000d3', 'test', '2026-01-15');
SELECT pg_temp.act_as(2);
SELECT create_tax_package('91700000-0000-0000-0000-0000000000a1', '2025-01-01', '2025-12-31');
CREATE FUNCTION pg_temp.loan_row() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|', round((r->>'start_balance')::numeric), round((r->>'borrowed')::numeric), round((r->>'principal_paid')::numeric), round((r->>'interest_paid')::numeric), round((r->>'end_balance')::numeric))
  FROM pg_temp.section() WHERE r->>'line_type' = 'loan' AND r->>'lender' = 'Test Lender' $$;
SELECT is(pg_temp.loan_row(), '10000|5000|500|50|14500', 'a draw counts at the end of the year when its reversal is in the next year');
SELECT is((SELECT (r->>'end_balance')::numeric || '|' || (r->>'difference')::numeric FROM pg_temp.section() WHERE r->>'line_type' = 'account'), '14500.00|0.00', 'and the loan account agrees with the ledger');
SELECT create_tax_package('91700000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-12-31');
SELECT is(pg_temp.loan_row(), '14500|-3000|500|40|11000', 'the next year starts at that balance and has the reversal');
SELECT * FROM finish();
ROLLBACK;
