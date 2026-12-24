-- The bank reconciliation reports in the tax package (functions of package 6).
BEGIN;
SELECT plan(9);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES ('91600000-0000-0000-0000-000000000001', 'rec-owner@example.com'), ('91600000-0000-0000-0000-000000000002', 'rec-preparer@example.com');
INSERT INTO restaurants (id, name) VALUES ('91600000-0000-0000-0000-0000000000a1', 'Rec A');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91600000-0000-0000-0000-000000000001', '91600000-0000-0000-0000-0000000000a1', 'owner'),
  ('91600000-0000-0000-0000-000000000002', '91600000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('91600000-0000-0000-0000-00000000ac01', '91600000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('91600000-0000-0000-0000-00000000ac02', '91600000-0000-0000-0000-0000000000a1', '1022', 'Test Savings', 'asset', 'cash', 'debit'),
  ('91600000-0000-0000-0000-00000000ac03', '91600000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'food_sales', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
CREATE FUNCTION pg_temp.act_as(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', '91600000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.section() RETURNS TABLE (r jsonb, m jsonb) LANGUAGE sql AS $$
  WITH p AS (SELECT * FROM tax_packages WHERE restaurant_id = '91600000-0000-0000-0000-0000000000a1' ORDER BY package_number DESC LIMIT 1)
  SELECT x.r, (SELECT m FROM jsonb_array_elements(p.manifest) m WHERE m->>'section' = 'bank_reconciliations')
  FROM p JOIN tax_package_pages g ON g.package_id = p.id AND g.section = 'bank_reconciliations'
  LEFT JOIN LATERAL jsonb_array_elements(g.rows) x(r) ON true $$;

SELECT pg_temp.act_as(2);
SELECT create_tax_package('91600000-0000-0000-0000-0000000000a1', '2025-01-01', '2025-12-31');
SELECT is((SELECT (m->>'status') || ': ' || (m->>'reason') FROM pg_temp.section()), 'not_available: No bank account is connected', 'with no bank the section is not available');

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('91600000-0000-0000-0000-0000000000c1', '91600000-0000-0000-0000-0000000000a1', 'fa_rec_1', 'Test Bank', '1111', '91600000-0000-0000-0000-00000000ac01'),
  ('91600000-0000-0000-0000-0000000000c2', '91600000-0000-0000-0000-0000000000a1', 'fa_rec_2', 'Test Bank', '2222', '91600000-0000-0000-0000-00000000ac02');
INSERT INTO bank_reconciliations (id, restaurant_id, account_id, connected_bank_id, statement_date, start_balance, end_balance, ledger_balance, cleared_total, uncleared_total, status, completed_at, completed_by) VALUES
  ('91600000-0000-0000-0000-0000000000d1', '91600000-0000-0000-0000-0000000000a1', '91600000-0000-0000-0000-00000000ac01', '91600000-0000-0000-0000-0000000000c1', '2025-11-30', 0, 100, 130, 100, 30, 'completed', '2025-12-02', '91600000-0000-0000-0000-000000000001'),
  ('91600000-0000-0000-0000-0000000000d2', '91600000-0000-0000-0000-0000000000a1', '91600000-0000-0000-0000-00000000ac01', '91600000-0000-0000-0000-0000000000c1', '2024-11-30', 0, 5, 5, 5, 0, 'completed', '2024-12-02', NULL),
  ('91600000-0000-0000-0000-0000000000d3', '91600000-0000-0000-0000-0000000000a1', '91600000-0000-0000-0000-00000000ac01', '91600000-0000-0000-0000-0000000000c1', '2025-12-31', 100, 100, NULL, NULL, NULL, 'in_progress', NULL, NULL);
INSERT INTO bank_reconciliation_lines (reconciliation_id, journal_entry_line_id, journal_entry_id, state, entry_date, description, source_key, amount) VALUES
  ('91600000-0000-0000-0000-0000000000d1', gen_random_uuid(), gen_random_uuid(), 'cleared', '2025-11-03', 'Cleared deposit', 'a', 100),
  ('91600000-0000-0000-0000-0000000000d1', gen_random_uuid(), gen_random_uuid(), 'uncleared', '2025-11-29', 'Open deposit', 'b', 30);
SELECT lives_ok($$SELECT create_tax_package('91600000-0000-0000-0000-0000000000a1', '2025-01-01', '2025-12-31')$$, 'a tax preparer makes a package with reconciliations');
SELECT is((SELECT DISTINCT m->>'status' FROM pg_temp.section()), 'ready', 'the section is available');
SELECT is((SELECT count(*) FROM pg_temp.section() WHERE r->>'line_type' = 'report')::int, 1, 'only a completed report of the period is in the section');
SELECT is((SELECT concat_ws('|', r->>'account_name', r->>'bank', r->>'statement_date', round((r->>'start_balance')::numeric, 2), round((r->>'cleared_total')::numeric, 2), round((r->>'end_balance')::numeric, 2),
    round((r->>'uncleared_total')::numeric, 2), round((r->>'ledger_balance')::numeric, 2)) FROM pg_temp.section() WHERE r->>'line_type' = 'report'),
  'Test Checking|Test Bank 1111|2025-11-30|0.00|100.00|100.00|30.00|130.00', 'the report has the saved balances');
SELECT is((SELECT concat_ws('|', r->>'account_name', r->>'entry_date', r->>'note', round((r->>'uncleared_total')::numeric, 2)) FROM pg_temp.section() WHERE r->>'line_type' = 'open_item'),
  'Test Checking|2025-11-29|Open deposit|30.00', 'the section lists the open items, not the cleared lines');
SELECT ok((SELECT (r->>'changes_after')::int FROM pg_temp.section() WHERE r->>'line_type' = 'report') > 0, 'the report shows that records changed after it');
SELECT is((SELECT concat_ws('|', r->>'account_name', r->>'bank', r->>'note') FROM pg_temp.section() WHERE r->>'line_type' = 'missing'),
  'Test Savings|Test Bank 2222|No completed reconciliation in this period', 'an account with no report is named');
SELECT is((SELECT (m->>'row_count')::int FROM pg_temp.section() LIMIT 1), 3, 'the manifest has the row count');
SELECT * FROM finish();
ROLLBACK;
