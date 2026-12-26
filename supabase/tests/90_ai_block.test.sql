-- The account block for AI and rules: docs/accounting/packages/10-ai.md. Invented data only.
BEGIN;
SELECT plan(36);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES ('90000000-0000-0000-0000-000000000001', 'aiblock-owner@example.com');
INSERT INTO restaurants (id, name) VALUES ('90000000-0000-0000-0000-0000000000a1', 'AI Block Test');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('90000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-0000000000a1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('90000000-0000-0000-0000-00000000ac01', '90000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('90000000-0000-0000-0000-00000000ac02', '90000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('90000000-0000-0000-0000-00000000ac03', '90000000-0000-0000-0000-0000000000a1', '1511', 'Accumulated Depreciation', 'asset', 'accumulated_depreciation', 'credit'),
  ('90000000-0000-0000-0000-00000000ac04', '90000000-0000-0000-0000-0000000000a1', '1050', 'Transfer Clearing Account', 'asset', 'cash', 'debit'),
  ('90000000-0000-0000-0000-00000000ac05', '90000000-0000-0000-0000-0000000000a1', '3001', 'Opening Balance Equity', 'equity', 'owners_equity', 'credit'),
  ('90000000-0000-0000-0000-00000000ac06', '90000000-0000-0000-0000-0000000000a1', '3002', 'Retained Earnings', 'equity', 'retained_earnings', 'credit'),
  ('90000000-0000-0000-0000-00000000ac07', '90000000-0000-0000-0000-0000000000a1', '3003', 'Owner Draws', 'equity', 'distributions', 'debit'),
  ('90000000-0000-0000-0000-00000000ac08', '90000000-0000-0000-0000-0000000000a1', '1061', 'Holding', 'asset', 'cash', 'debit'),
  ('90000000-0000-0000-0000-00000000ac09', '90000000-0000-0000-0000-0000000000a1', '7100', 'Depreciation', 'expense', 'depreciation', 'debit'),
  ('90000000-0000-0000-0000-0000000ac010', '90000000-0000-0000-0000-0000000000a1', '1062', 'Clearing Checking', 'asset', 'cash', 'debit'),
  ('90000000-0000-0000-0000-0000000ac012', '90000000-0000-0000-0000-0000000000a1', '2500', 'Equipment Note', 'liability', 'loan', 'credit'),
  ('90000000-0000-0000-0000-0000000ac011', '90000000-0000-0000-0000-0000000000a1', '6900', 'Snow Clearing', 'expense', 'operating_expenses', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('90000000-0000-0000-0000-0000000000a1', 'transfer_clearing', '90000000-0000-0000-0000-00000000ac08');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  ('90000000-0000-0000-0000-0000000000c1', '90000000-0000-0000-0000-0000000000a1', 'fa_aiblock_1', 'Test Bank', '90000000-0000-0000-0000-0000000ac010');
SELECT set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.post(acct int, src text, ref text DEFAULT 'bank_transaction', kind text DEFAULT 'standard') RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('90000000-0000-0000-0000-0000000000a1', '2026-03-05', src || acct,
    jsonb_build_array(
      jsonb_build_object('account_id', '90000000-0000-0000-0000-0000000' || CASE WHEN acct < 10 THEN '0ac0' ELSE 'ac0' END || acct, 'debit', 10),
      jsonb_build_object('account_id', '90000000-0000-0000-0000-00000000ac01', 'credit', 10)),
    ref, gen_random_uuid(), '', src, kind) $$;

SELECT throws_ok($$SELECT pg_temp.post(3, 'ai')$$, 'LG008', NULL, 'AI cannot post to accumulated depreciation');
SELECT throws_ok($$SELECT pg_temp.post(4, 'ai')$$, 'LG008', NULL, 'AI cannot post to a clearing account with no role');
SELECT throws_ok($$SELECT pg_temp.post(5, 'ai')$$, 'LG008', NULL, 'AI cannot post to opening balance equity');
SELECT throws_ok($$SELECT pg_temp.post(6, 'ai')$$, 'LG008', NULL, 'AI cannot post to retained earnings');
SELECT throws_ok($$SELECT pg_temp.post(7, 'ai')$$, 'LG008', NULL, 'AI cannot post to owner equity');
SELECT throws_ok($$SELECT pg_temp.post(8, 'ai')$$, 'LG008', NULL, 'AI cannot post to the account with the clearing role');
SELECT throws_ok($$SELECT pg_temp.post(3, 'rule')$$, 'LG008', NULL, 'a rule cannot post to accumulated depreciation');
SELECT throws_ok($$SELECT pg_temp.post(4, 'rule')$$, 'LG008', NULL, 'a rule cannot post to a clearing account');
SELECT throws_ok($$SELECT pg_temp.post(5, 'rule')$$, 'LG008', NULL, 'a rule cannot post to opening balance equity');
SELECT throws_ok($$SELECT pg_temp.post(6, 'rule')$$, 'LG008', NULL, 'a rule cannot post to retained earnings');
SELECT throws_ok($$SELECT pg_temp.post(7, 'rule')$$, 'LG008', NULL, 'a rule cannot post to owner equity');
SELECT lives_ok($$SELECT pg_temp.post(2, 'ai')$$, 'AI can post to an expense account');
SELECT lives_ok($$SELECT pg_temp.post(2, 'rule')$$, 'a rule can post to an expense account');
SELECT lives_ok($$SELECT pg_temp.post(7, 'user')$$, 'a person can pick owner equity');
SELECT lives_ok($$SELECT pg_temp.post(3, 'system', 'asset_depreciation')$$, 'the depreciation run can post');
SELECT lives_ok($$SELECT pg_temp.post(3, 'system', 'recurring_entry', 'recurring')$$, 'a recurring entry can post');
SELECT lives_ok($$SELECT pg_temp.post(8, 'ai', 'bank_transfer')$$, 'an accepted transfer can use the transfer clearing account');
SELECT throws_ok($$SELECT pg_temp.post(7, 'ai', 'bank_transfer')$$, 'LG008', NULL, 'the transfer exception does not open owner equity');
SELECT throws_ok($$SELECT pg_temp.post(12, 'ai')$$, 'LG008', NULL, 'AI cannot post to a loan account, because the interest is not on the P&L then');
SELECT throws_ok($$SELECT pg_temp.post(12, 'rule')$$, 'LG008', NULL, 'a rule cannot post to a loan account');
SELECT lives_ok($$SELECT pg_temp.post(12, 'user')$$, 'a person can post to a loan account');
SELECT lives_ok($$SELECT pg_temp.post(10, 'ai')$$, 'a linked bank account passes, also with the word clearing in its name');
SELECT lives_ok($$SELECT pg_temp.post(11, 'ai')$$, 'the name check does not apply to an expense account');
SELECT lives_ok($$SELECT pg_temp.post(7, 'connector')$$, 'the connector passes, because a person confirms the preview');
SELECT ok(NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname IN ('accept_bank_proposal', 'undo_bank_automation')
    AND 'p_source' = ANY (proargnames))
  AND (SELECT count(*) FROM pg_proc WHERE proname IN ('accept_bank_proposal', 'undo_bank_automation')) = 2,
  'a client cannot give the source to a wrapper function');

-- No other path goes around the block.
SELECT throws_ok($$INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount)
  SELECT id, '90000000-0000-0000-0000-00000000ac07', 1 FROM journal_entries WHERE description = 'ai2'$$,
  'LG008', NULL, 'a direct insert is refused');
SELECT throws_ok($$UPDATE journal_entry_lines SET account_id = '90000000-0000-0000-0000-00000000ac07'
  WHERE account_id = '90000000-0000-0000-0000-00000000ac02'
    AND journal_entry_id = (SELECT id FROM journal_entries WHERE description = 'ai2')$$,
  'LG008', NULL, 'an update of the account is refused');
SELECT throws_ok($$UPDATE journal_entries SET entry_source = 'ai' WHERE description = 'user7'$$,
  'LG008', NULL, 'an entry of a person cannot become an AI entry');
SELECT throws_ok($$SELECT replace_journal_entry('90000000-0000-0000-0000-0000000000a1', '2026-03-05', 'x',
  '[{"account_id":"90000000-0000-0000-0000-00000000ac07","debit":10},{"account_id":"90000000-0000-0000-0000-00000000ac01","credit":10}]',
  'bank_transaction', (SELECT reference_id FROM journal_entries WHERE description = 'ai2'), '', 'ai')$$,
  'LG008', NULL, 'replace_journal_entry is refused');

-- A job that posts the entry of a person again (a new brand) places nothing.
SELECT pg_temp.post(5, 'user');
CREATE FUNCTION pg_temp.again(amt int, src text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT replace_journal_entry('90000000-0000-0000-0000-0000000000a1', '2026-03-06', 'user5',
    jsonb_build_array(jsonb_build_object('account_id', '90000000-0000-0000-0000-00000000ac05', 'debit', amt),
                      jsonb_build_object('account_id', '90000000-0000-0000-0000-00000000ac01', 'credit', amt)),
    'bank_transaction', (SELECT reference_id FROM journal_entries WHERE description = 'user5' LIMIT 1), '', src) $$;
SELECT throws_ok($$SELECT pg_temp.again(11, 'rule')$$, 'LG008', NULL, 'a job cannot change the amount on a blocked account');
SELECT throws_ok($$SELECT pg_temp.again(10, 'ai')$$, 'LG008', NULL, 'AI cannot post a blocked account again');
SELECT lives_ok($$SELECT pg_temp.again(10, 'rule')$$, 'a job can post the same account and amount again');

-- An entry from before the block must still reverse.
SELECT lives_ok($$SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE description = 'user7'), 'undo', NULL, 'rule')$$,
  'a reversal passes, also with source rule');
SELECT ok(NOT has_function_privilege('anon', 'ledger_account_needs_person(uuid)', 'execute'), 'an anonymous caller cannot read the block list');

SELECT is(account_needs_person('90000000-0000-0000-0000-0000000000a1', '90000000-0000-0000-0000-00000000ac07'), true, 'the preview can ask if an account needs a person');
SELECT set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-0000000000ff","role":"authenticated"}', true);
SELECT throws_ok($$SELECT account_needs_person('90000000-0000-0000-0000-0000000000a1', '90000000-0000-0000-0000-00000000ac07')$$, '42501', NULL, 'a different user cannot ask');

SELECT * FROM finish();
ROLLBACK;
