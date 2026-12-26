-- Tests for post_bank_transaction_entry and reverse_bank_transaction_entries:
-- docs/accounting/CONTRACTS.md, "Shared bank function". Invented data only.
BEGIN;
SELECT plan(43);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('81000000-0000-0000-0000-000000000001', 'bank-entry-owner@example.com'),
  ('81000000-0000-0000-0000-000000000002', 'bank-entry-outsider@example.com'),
  ('81000000-0000-0000-0000-000000000003', 'bank-entry-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('81000000-0000-0000-0000-0000000000a1', 'Bank Entry Test A', 'America/Chicago'),
  ('81000000-0000-0000-0000-0000000000b1', 'Bank Entry Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('81000000-0000-0000-0000-000000000001', '81000000-0000-0000-0000-0000000000a1', 'owner'),
  ('81000000-0000-0000-0000-000000000002', '81000000-0000-0000-0000-0000000000b1', 'owner'),
  ('81000000-0000-0000-0000-000000000003', '81000000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('81000000-0000-0000-0000-00000000ac01', '81000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('81000000-0000-0000-0000-00000000ac02', '81000000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('81000000-0000-0000-0000-00000000ac06', '81000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('81000000-0000-0000-0000-00000000ac07', '81000000-0000-0000-0000-0000000000a1', '6010', 'Repairs', 'expense', 'operating_expenses', 'debit');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('81000000-0000-0000-0000-0000000000a1', '2020-01-01', '2020-01-31', true, now());
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  ('81000000-0000-0000-0000-0000000000c1', '81000000-0000-0000-0000-0000000000a1', 'fa_81_1', 'Test Bank One', NULL),
  ('81000000-0000-0000-0000-0000000000c2', '81000000-0000-0000-0000-0000000000a1', 'fa_81_2', 'Test Bank Two', '81000000-0000-0000-0000-00000000ac02');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description, excluded_reason) VALUES
  -- 03:30 UTC on 2 March is the evening of 1 March in Chicago.
  ('81000000-0000-0000-0000-000000000101', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c1', 't81_1', '2026-03-02 03:30:00+00', -100.00, 'Test purchase', NULL),
  ('81000000-0000-0000-0000-000000000102', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c2', 't81_2', '2026-03-05 12:00:00+00', 80.00, 'Test refund', NULL),
  ('81000000-0000-0000-0000-000000000103', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c1', 't81_3', '2020-01-15 12:00:00+00', -30.00, 'Old month', NULL),
  ('81000000-0000-0000-0000-000000000104', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c1', 't81_4', '2026-03-06 12:00:00+00', -25.00, 'Legacy change', NULL),
  ('81000000-0000-0000-0000-000000000105', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c1', 't81_5', '2026-03-07 12:00:00+00', -40.00, 'Transfer out', NULL),
  ('81000000-0000-0000-0000-000000000106', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c2', 't81_6', '2026-03-07 12:00:00+00', 40.00, 'Transfer in', NULL),
  ('81000000-0000-0000-0000-000000000107', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c1', 't81_7', '2026-03-08 12:00:00+00', -50.00, 'Legacy unbalanced', NULL),
  ('81000000-0000-0000-0000-000000000108', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c1', 't81_8', '2026-03-09 12:00:00+00', 0.00, 'Zero line', NULL),
  ('81000000-0000-0000-0000-000000000109', '81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-0000000000c1', 't81_9', '2026-03-10 12:00:00+00', -10.00, 'Excluded line', 'Personal');

-- One debit line on Supplies or Repairs.
CREATE FUNCTION pg_temp.d(p_amount numeric, p_account text DEFAULT 'ac06') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object(
    'account_id', ('81000000-0000-0000-0000-00000000' || p_account)::uuid, 'debit', p_amount, 'credit', 0)) $$;
CREATE FUNCTION pg_temp.bal(p_account text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines
  WHERE account_id = ('81000000-0000-0000-0000-00000000' || p_account)::uuid $$;
CREATE FUNCTION pg_temp.active(p_txn text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries
  WHERE reference_type = 'bank_transaction' AND reference_id = ('81000000-0000-0000-0000-000000000' || p_txn)::uuid
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.post(p_txn text, p_lines jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT post_bank_transaction_entry(('81000000-0000-0000-0000-000000000' || p_txn)::uuid, p_lines) $$;
CREATE FUNCTION pg_temp.rev(p_txn text) RETURNS integer LANGUAGE sql AS $$
  SELECT reverse_bank_transaction_entries(('81000000-0000-0000-0000-000000000' || p_txn)::uuid, 'Test') $$;

-- Existing rows from the old writers.
-- 104: an entry on Supplies, then a 'reclassification' entry to Repairs.
INSERT INTO journal_entries (id, restaurant_id, entry_number, entry_date, description, reference_type, reference_id, total_debit, total_credit) VALUES
  ('81000000-0000-0000-0000-0000000000e1', '81000000-0000-0000-0000-0000000000a1', 'BANK-t81_4', '2026-03-06', 'Legacy change', 'bank_transaction', '81000000-0000-0000-0000-000000000104', 25, 25),
  ('81000000-0000-0000-0000-0000000000e2', '81000000-0000-0000-0000-0000000000a1', 'RECLASS-t81_4', '2026-03-06', 'Reclassification', 'reclassification', gen_random_uuid(), 25, 25),
  ('81000000-0000-0000-0000-0000000000e3', '81000000-0000-0000-0000-0000000000a1', 'SPLIT-t81_7', '2026-03-08', 'Legacy unbalanced', 'bank_transaction', '81000000-0000-0000-0000-000000000107', 50, 50);
INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount) VALUES
  ('81000000-0000-0000-0000-0000000000e1', '81000000-0000-0000-0000-00000000ac06', 25, 0),
  ('81000000-0000-0000-0000-0000000000e1', '81000000-0000-0000-0000-00000000ac01', 0, 25),
  ('81000000-0000-0000-0000-0000000000e2', '81000000-0000-0000-0000-00000000ac07', 25, 0),
  ('81000000-0000-0000-0000-0000000000e2', '81000000-0000-0000-0000-00000000ac06', 0, 25),
  ('81000000-0000-0000-0000-0000000000e3', '81000000-0000-0000-0000-00000000ac06', 49.99, 0),
  ('81000000-0000-0000-0000-0000000000e3', '81000000-0000-0000-0000-00000000ac01', 0, 50);
INSERT INTO transaction_reclassifications (restaurant_id, bank_transaction_id, original_category_id, new_category_id, reclass_journal_entry_id) VALUES
  ('81000000-0000-0000-0000-0000000000a1', '81000000-0000-0000-0000-000000000104', '81000000-0000-0000-0000-00000000ac06', '81000000-0000-0000-0000-00000000ac07', '81000000-0000-0000-0000-0000000000e2');

SELECT set_config('request.jwt.claims', '{"sub":"81000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- post
SELECT is(pg_temp.post('101', pg_temp.d(100))->>'action', 'posted', 'a bank line posts');
SELECT is((SELECT entry_date FROM journal_entries WHERE reference_id = '81000000-0000-0000-0000-000000000101'), '2026-03-01'::date, 'the entry uses the local date of the restaurant');
SELECT is((SELECT description FROM journal_entries WHERE reference_id = '81000000-0000-0000-0000-000000000101'), 'Test purchase', 'the bank description is the default');
SELECT is((SELECT sum(credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
           WHERE e.reference_id = '81000000-0000-0000-0000-000000000101' AND l.account_id = '81000000-0000-0000-0000-00000000ac01'), 100.00, 'the function adds the bank line');
SELECT is(pg_temp.post('101', pg_temp.d(100))->>'action', 'unchanged', 'a retry changes nothing');
SELECT is(pg_temp.post('101', pg_temp.d(100, 'ac07'))->>'action', 'replaced', 'different lines replace the entry');
SELECT is(pg_temp.bal('ac07'), 125.00, 'the new account has the amount');
SELECT is(pg_temp.active('101'), 1, 'one entry is active');
SELECT is(post_bank_transaction_entry('81000000-0000-0000-0000-000000000102',
  '[{"account_id":"81000000-0000-0000-0000-00000000ac06","debit":0,"credit":80}]')->>'action', 'posted', 'a deposit posts');
SELECT is(pg_temp.bal('ac02'), 80.00, 'a deposit debits the account that is linked to the bank');
SELECT throws_ok($$SELECT pg_temp.post('101', pg_temp.d(99.99))$$, 'LG001', NULL, 'lines that do not add up to the bank amount are refused');
SELECT throws_ok($$SELECT pg_temp.post('103', pg_temp.d(30))$$, 'LG002', NULL, 'a closed month refuses a bank entry');
SELECT throws_ok($$SELECT pg_temp.post('109', pg_temp.d(10))$$, 'P0001', NULL, 'an excluded line is refused');
SELECT throws_ok($$SELECT pg_temp.post('199', pg_temp.d(10))$$, 'P0001', 'Transaction not found', 'an unknown line is refused');
SELECT is(pg_temp.post('108', '[]')->>'action', 'none', 'a zero line needs no entry');
SELECT is(pg_temp.active('108'), 0, 'a zero line has no entry');

-- the older model
SELECT is(pg_temp.post('104', pg_temp.d(25, 'ac07'))->>'action', 'replaced', 'a line with a reclassification entry moves to one entry');
SELECT is(pg_temp.active('104'), 1, 'the line has one active entry');
SELECT isnt((SELECT reversed_by_entry_id FROM journal_entries WHERE id = '81000000-0000-0000-0000-0000000000e2'), NULL, 'the reclassification entry is reversed');
SELECT is(pg_temp.bal('ac07'), 125.00, 'Repairs still has the 25 only one time');
SELECT is(pg_temp.post('107', pg_temp.d(50))->>'action', 'replaced', 'an old entry that does not balance is reversed and replaced');
SELECT is((SELECT sum(l.debit_amount - l.credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
           WHERE e.reference_id = '81000000-0000-0000-0000-000000000107'), 0.00, 'all entries of that line balance together');
SELECT is((SELECT sum(l.debit_amount - l.credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
           WHERE e.reference_id = '81000000-0000-0000-0000-000000000107' AND l.account_id = '81000000-0000-0000-0000-00000000ac06'), 50.00, 'the category has the full amount');

-- a transfer
SELECT lives_ok($$SELECT post_journal_entry('81000000-0000-0000-0000-0000000000a1', '2026-03-07', 'Transfer',
  '[{"account_id":"81000000-0000-0000-0000-00000000ac02","debit":40},{"account_id":"81000000-0000-0000-0000-00000000ac01","credit":40}]',
  'bank_transfer', '81000000-0000-0000-0000-000000000105')$$, 'a transfer posts one entry');
UPDATE bank_transactions SET is_transfer = true, is_categorized = true, transfer_pair_id = '81000000-0000-0000-0000-000000000106' WHERE id = '81000000-0000-0000-0000-000000000105';
UPDATE bank_transactions SET is_transfer = true, is_categorized = true, transfer_pair_id = '81000000-0000-0000-0000-000000000105' WHERE id = '81000000-0000-0000-0000-000000000106';
SELECT is(post_bank_transaction_entry('81000000-0000-0000-0000-000000000106',
  '[{"account_id":"81000000-0000-0000-0000-00000000ac06","credit":40}]')->>'action', 'replaced', 'an entry for the deposit side replaces the transfer');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_type = 'bank_transfer' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 0, 'the transfer entry is reversed');
SELECT results_eq($$SELECT is_transfer, is_categorized, transfer_pair_id FROM bank_transactions WHERE id = '81000000-0000-0000-0000-000000000105'$$,
  $$VALUES (false, false, NULL::uuid)$$, 'the other side goes back to For Review');

-- reverse
SELECT is(pg_temp.rev('101'), 1, 'one entry is reversed');
SELECT is(pg_temp.active('101'), 0, 'the line has no active entry');
SELECT is(pg_temp.rev('101'), 0, 'a second reverse does nothing');
SELECT is(pg_temp.post('101', pg_temp.d(100))->>'action', 'posted', 'a new entry can follow a reversal');
SELECT is(pg_temp.rev('199'), 0, 'an unknown line has nothing to reverse');
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = '81000000-0000-0000-0000-0000000000a1';
SELECT pg_temp.post('103', pg_temp.d(30));
UPDATE fiscal_periods SET is_closed = true WHERE restaurant_id = '81000000-0000-0000-0000-0000000000a1';
SELECT throws_ok($$SELECT pg_temp.rev('103')$$, 'LG002', NULL, 'a closed month refuses the reversal');
SELECT is((SELECT count(*)::int FROM chart_of_accounts c WHERE c.restaurant_id = '81000000-0000-0000-0000-0000000000a1'
           AND c.current_balance <> compute_account_balance(c.id)), 0, 'the cached account balances are current');

-- access
SELECT set_config('request.jwt.claims', '{"sub":"81000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT pg_temp.post('102', pg_temp.d(80))$$, '42501', NULL, 'a user of a different restaurant cannot post');
SELECT throws_ok($$SELECT pg_temp.rev('102')$$, '42501', NULL, 'a user of a different restaurant cannot reverse');
SELECT set_config('request.jwt.claims', '{"sub":"81000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT pg_temp.post('102', pg_temp.d(80))$$, '42501', NULL, 'a staff member cannot post');
SELECT throws_ok($$SELECT pg_temp.rev('102')$$, '42501', NULL, 'a staff member cannot reverse');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT pg_temp.post('102', pg_temp.d(80))$$, '42501', NULL, 'an anonymous caller cannot post');
SELECT throws_ok($$SELECT pg_temp.rev('102')$$, '42501', NULL, 'an anonymous caller cannot reverse');
SELECT ok(NOT has_function_privilege('authenticated', 'post_bank_transaction_entry(uuid,jsonb,text,text,boolean)', 'execute')
      AND NOT has_function_privilege('anon', 'post_bank_transaction_entry(uuid,jsonb,text,text,boolean)', 'execute'), 'clients cannot call the post function');
SELECT ok(NOT has_function_privilege('authenticated', 'reverse_bank_transaction_entries(uuid,text,text)', 'execute')
      AND NOT has_function_privilege('anon', 'reverse_bank_transaction_entries(uuid,text,text)', 'execute'), 'clients cannot call the reverse function');
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT is(pg_temp.rev('102'), 1, 'the service role can reverse');

SELECT * FROM finish();
ROLLBACK;
