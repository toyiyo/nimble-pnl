-- The loan balances in the tax package (functions of package 8).
BEGIN;
SELECT plan(8);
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
CREATE FUNCTION pg_temp.post(d date, a jsonb) RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('91700000-0000-0000-0000-0000000000a1', d, 'Loan', a, 'test') $$;

SELECT pg_temp.act_as(2);
SELECT create_tax_package('91700000-0000-0000-0000-0000000000a1', '2025-01-01', '2025-12-31');
SELECT is((SELECT (m->>'status') || ': ' || (m->>'reason') FROM pg_temp.section()), 'not_available: The app has no loan for this restaurant', 'with no loan the section is not available');

SELECT pg_temp.act_as(1);
INSERT INTO loans (id, restaurant_id, lender, liability_account_id, interest_account_id, start_date, annual_rate_pct, opening_principal, opening_date) VALUES
  ('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000a1', 'Test Lender', '91700000-0000-0000-0000-00000000ac02', '91700000-0000-0000-0000-00000000ac03', '2024-06-01', 6, 0, NULL),
  ('91700000-0000-0000-0000-0000000000f2', '91700000-0000-0000-0000-0000000000a1', 'Later Lender', '91700000-0000-0000-0000-00000000ac02', '91700000-0000-0000-0000-00000000ac03', '2026-02-01', 6, 700, '2026-02-01');
INSERT INTO loan_disbursements (loan_id, restaurant_id, disbursement_date, principal_amount, lines, journal_entry_id) VALUES
  ('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000a1', '2024-06-01', 10000, '[]', pg_temp.post('2024-06-01', '[{"account_id":"91700000-0000-0000-0000-00000000ac01","debit":10000},{"account_id":"91700000-0000-0000-0000-00000000ac02","credit":10000}]')),
  ('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000a1', '2025-02-01', 2000, '[]', pg_temp.post('2025-02-01', '[{"account_id":"91700000-0000-0000-0000-00000000ac01","debit":2000},{"account_id":"91700000-0000-0000-0000-00000000ac02","credit":2000}]'));
INSERT INTO loan_payments (loan_id, restaurant_id, payment_date, amount, interest, principal, split_source, journal_entry_id) VALUES
  ('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000a1', '2025-03-01', 550, 50, 500, 'statement', pg_temp.post('2025-03-01', '[{"account_id":"91700000-0000-0000-0000-00000000ac02","debit":500},{"account_id":"91700000-0000-0000-0000-00000000ac03","debit":50},{"account_id":"91700000-0000-0000-0000-00000000ac01","credit":550}]')),
  ('91700000-0000-0000-0000-0000000000f1', '91700000-0000-0000-0000-0000000000a1', '2026-01-01', 540, 40, 500, 'statement', pg_temp.post('2026-01-01', '[{"account_id":"91700000-0000-0000-0000-00000000ac02","debit":500},{"account_id":"91700000-0000-0000-0000-00000000ac03","debit":40},{"account_id":"91700000-0000-0000-0000-00000000ac01","credit":540}]'));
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
SELECT * FROM finish();
ROLLBACK;
