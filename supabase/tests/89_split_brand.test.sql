-- One bill for two brands, through the split function of package 1. Invented data only.
BEGIN;
SELECT plan(3);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES ('89200000-0000-0000-0000-000000000001', 'split-owner@example.com');
INSERT INTO restaurants (id, name) VALUES ('89200000-0000-0000-0000-0000000000a1', 'Split Test');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('89200000-0000-0000-0000-000000000001', '89200000-0000-0000-0000-0000000000a1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('89200000-0000-0000-0000-00000000ac01', '89200000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('89200000-0000-0000-0000-00000000ac02', '89200000-0000-0000-0000-0000000000a1', '6901', 'Test Supplies', 'expense', 'operating_expenses', 'debit');
INSERT INTO ledger_segments (id, restaurant_id, name, sort_order) VALUES
  ('89200000-0000-0000-0000-0000000005e1', '89200000-0000-0000-0000-0000000000a1', 'Noodle Example', 1),
  ('89200000-0000-0000-0000-0000000005e2', '89200000-0000-0000-0000-0000000000a1', 'Taco Example', 2);
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('89200000-0000-0000-0000-0000000000c1', '89200000-0000-0000-0000-0000000000a1', 'fa_split_1', 'Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status) VALUES
  ('89200000-0000-0000-0000-000000000101', '89200000-0000-0000-0000-0000000000a1', '89200000-0000-0000-0000-0000000000c1', 'split_tx_1', '2026-03-05 12:00+00', 'ONE BILL', -100, 'posted');
SELECT set_config('request.jwt.claims', '{"sub":"89200000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT lives_ok($$SELECT split_bank_transaction('89200000-0000-0000-0000-000000000101', '[
  {"category_id":"89200000-0000-0000-0000-00000000ac02","amount":60,"segment_id":"89200000-0000-0000-0000-0000000005e1"},
  {"category_id":"89200000-0000-0000-0000-00000000ac02","amount":40,"segment_id":"89200000-0000-0000-0000-0000000005e2"}]')$$, 'one bill splits into two lines on one account');
SELECT results_eq($$SELECT amount::int, segment_id FROM bank_transaction_splits WHERE transaction_id = '89200000-0000-0000-0000-000000000101' ORDER BY amount DESC$$,
  $$VALUES (60, '89200000-0000-0000-0000-0000000005e1'::uuid), (40, '89200000-0000-0000-0000-0000000005e2')$$, 'each split row keeps its brand');
SELECT results_eq($$SELECT l.debit_amount::int, l.segment_id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
    WHERE e.reference_id = '89200000-0000-0000-0000-000000000101' AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
      AND l.account_id = '89200000-0000-0000-0000-00000000ac02' ORDER BY l.debit_amount DESC$$,
  $$VALUES (60, '89200000-0000-0000-0000-0000000005e1'::uuid), (40, '89200000-0000-0000-0000-0000000005e2')$$, 'the ledger has two brands on one account');
SELECT * FROM finish();
ROLLBACK;
