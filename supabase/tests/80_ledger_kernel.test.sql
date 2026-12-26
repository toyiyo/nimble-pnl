-- Tests for the ledger kernel: docs/accounting/CONTRACTS.md. Invented data only.
BEGIN;
SELECT plan(38);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('80000000-0000-0000-0000-000000000001', 'kernel-owner@example.com'),
  ('80000000-0000-0000-0000-000000000002', 'kernel-outsider@example.com'),
  ('80000000-0000-0000-0000-000000000003', 'kernel-staff@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('80000000-0000-0000-0000-0000000000a1', 'Kernel Test A'),
  ('80000000-0000-0000-0000-0000000000b1', 'Kernel Test B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('80000000-0000-0000-0000-000000000001', '80000000-0000-0000-0000-0000000000a1', 'owner'),
  ('80000000-0000-0000-0000-000000000002', '80000000-0000-0000-0000-0000000000b1', 'owner'),
  ('80000000-0000-0000-0000-000000000003', '80000000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('80000000-0000-0000-0000-00000000ac01', '80000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('80000000-0000-0000-0000-00000000ac02', '80000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('80000000-0000-0000-0000-00000000ac03', '80000000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('80000000-0000-0000-0000-00000000bc01', '80000000-0000-0000-0000-0000000000b1', '1000', 'Cash', 'asset', 'cash', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('80000000-0000-0000-0000-0000000000a1', '2020-01-01', '2020-01-31', true, now());
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('80000000-0000-0000-0000-0000000000c1', '80000000-0000-0000-0000-0000000000a1', 'fa_kernel_1', 'Test Bank');

CREATE FUNCTION pg_temp.l(d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('account_id','80000000-0000-0000-0000-00000000ac02','debit',d,'credit',0),
    jsonb_build_object('account_id','80000000-0000-0000-0000-00000000ac01','debit',0,'credit',c)) $$;
CREATE FUNCTION pg_temp.bal(a uuid) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(SUM(debit_amount - credit_amount),0) FROM journal_entry_lines WHERE account_id = a $$;

SELECT set_config('request.jwt.claims', '{"sub":"80000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- post
SELECT lives_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','First',pg_temp.l(50,50),'test','80000000-0000-0000-0000-0000000000e1')$$, 'owner posts a balanced entry');
SELECT is(pg_temp.bal('80000000-0000-0000-0000-00000000ac02'), 50.00, 'the expense has a debit of 50');
SELECT is((SELECT total_debit FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e1'), 50.00, 'the header total comes from the lines');
SELECT is((SELECT current_balance FROM chart_of_accounts WHERE id='80000000-0000-0000-0000-00000000ac02'), 50.00, 'the cached account balance is current');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x',pg_temp.l(50,49.99),'test')$$, 'LG001', NULL, 'an unbalanced entry is refused');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x','[]','test')$$, 'LG001', NULL, 'an entry with no lines is refused');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x',pg_temp.l(-5,-5),'test')$$, 'LG001', NULL, 'a negative line is refused');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x','[{"account_id":"80000000-0000-0000-0000-00000000ac02","debit":"NaN"},{"account_id":"80000000-0000-0000-0000-00000000ac01","credit":"NaN"}]','test')$$, 'LG001', NULL, 'an amount that is not a number is refused');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x','[{"account_id":"80000000-0000-0000-0000-00000000ac02","debit":"Infinity"},{"account_id":"80000000-0000-0000-0000-00000000ac01","credit":"Infinity"}]','test')$$, 'LG001', NULL, 'an infinite amount is refused');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x',pg_temp.l(1.005,1.005),'test')$$, 'LG001', NULL, 'a fraction of a cent is refused');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x','[{"account_id":"80000000-0000-0000-0000-00000000ac02","debit":5,"credit":5},{"account_id":"80000000-0000-0000-0000-00000000ac01","debit":5,"credit":5}]','test')$$, 'LG001', NULL, 'a line with two sides is refused');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x','[{"account_id":"80000000-0000-0000-0000-00000000ac02","debit":5},{"account_id":"80000000-0000-0000-0000-00000000bc01","credit":5}]','test')$$, 'LG004', NULL, 'an account of a different restaurant is refused');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2020-01-31','x',pg_temp.l(5,5),'test')$$, 'LG002', NULL, 'a closed month refuses an entry');
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x',pg_temp.l(5,5),'test','80000000-0000-0000-0000-0000000000e1')$$, 'LG005', NULL, 'a second active entry for one source record is refused');
SELECT lives_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-04-05','key',pg_temp.l(5,5),'test','80000000-0000-0000-0000-0000000000e1','2026-04')$$, 'a different reference key is a different source');

-- access
SELECT set_config('request.jwt.claims', '{"sub":"80000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x',pg_temp.l(5,5),'test')$$, '42501', NULL, 'a user of a different restaurant cannot post');
SELECT throws_ok($$SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE description='First'),'x')$$, '42501', NULL, 'a user of a different restaurant cannot reverse');
SELECT set_config('request.jwt.claims', '{"sub":"80000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x',pg_temp.l(5,5),'test')$$, '42501', NULL, 'a staff member cannot post');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','x',pg_temp.l(5,5),'test')$$, '42501', NULL, 'an anonymous caller cannot post');
SELECT ok(NOT has_function_privilege('authenticated','post_journal_entry(uuid,date,text,jsonb,text,uuid,text,text,text,boolean)','execute')
      AND NOT has_function_privilege('anon','post_journal_entry(uuid,date,text,jsonb,text,uuid,text,text,text,boolean)','execute'), 'clients cannot call the kernel directly');
SELECT set_config('request.jwt.claims', '{"sub":"80000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- replace
SELECT is(replace_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','First',pg_temp.l(50,50),'test','80000000-0000-0000-0000-0000000000e1')->>'action', 'unchanged', 'the same content changes nothing');
SELECT is(replace_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','First',pg_temp.l(70,70),'test','80000000-0000-0000-0000-0000000000e1')->>'action', 'replaced', 'new content replaces the entry');
SELECT is(pg_temp.bal('80000000-0000-0000-0000-00000000ac02'), 75.00, 'the net balance is the new entry plus the other key');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e1' AND reference_key='' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 1, 'one entry is active');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e1' AND reference_key=''), 3, 'the original, the reversal and the new entry all stay');
SELECT is(replace_journal_entry('80000000-0000-0000-0000-0000000000a1','2026-03-05','New',pg_temp.l(9,9),'test','80000000-0000-0000-0000-0000000000e2')->>'action', 'posted', 'replace posts when no entry is active');

-- reverse
SELECT isnt(reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e2'),'undo'), NULL, 'an entry reverses');
SELECT is(pg_temp.bal('80000000-0000-0000-0000-00000000ac02'), 75.00, 'the reversal nets to zero');
SELECT is(reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e2' AND reverses_entry_id IS NULL),'again'),
          (SELECT id FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e2' AND reverses_entry_id IS NOT NULL), 'a second reverse returns the first reversal');
SELECT throws_ok($$SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e2' AND reverses_entry_id IS NOT NULL),'x')$$, 'LG006', NULL, 'a reversal cannot be reversed');
UPDATE fiscal_periods SET is_closed=false WHERE restaurant_id='80000000-0000-0000-0000-0000000000a1';
SELECT post_journal_entry('80000000-0000-0000-0000-0000000000a1','2020-01-10','Old',pg_temp.l(3,3),'test','80000000-0000-0000-0000-0000000000e3');
UPDATE fiscal_periods SET is_closed=true WHERE restaurant_id='80000000-0000-0000-0000-0000000000a1';
SELECT throws_ok($$SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e3'),'x')$$, 'LG002', NULL, 'a closed month refuses a reversal on the original date');
SELECT lives_ok($$SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_id='80000000-0000-0000-0000-0000000000e3'),'x','2026-05-01')$$, 'the reversal can use a date in an open month');

-- account links
SELECT is(ledger_account_for_bank('80000000-0000-0000-0000-0000000000c1'), '80000000-0000-0000-0000-00000000ac01'::uuid, 'a bank with no link uses account 1000');
UPDATE connected_banks SET ledger_account_id='80000000-0000-0000-0000-00000000ac03' WHERE id='80000000-0000-0000-0000-0000000000c1';
SELECT is(ledger_account_for_bank('80000000-0000-0000-0000-0000000000c1'), '80000000-0000-0000-0000-00000000ac03'::uuid, 'a linked bank uses its own account');
SELECT throws_ok($$SELECT get_ledger_account('80000000-0000-0000-0000-0000000000a1','tips_payable')$$, 'LG007', NULL, 'a role with no account raises an error');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES ('80000000-0000-0000-0000-0000000000a1','tips_payable','80000000-0000-0000-0000-00000000ac03');
SELECT is(get_ledger_account('80000000-0000-0000-0000-0000000000a1','tips_payable'), '80000000-0000-0000-0000-00000000ac03'::uuid, 'a role returns its account');

-- history
SELECT is((SELECT count(*)::int FROM ledger_history WHERE restaurant_id='80000000-0000-0000-0000-0000000000a1' AND entity_type='journal_entry'),
          (SELECT count(*)::int FROM journal_entries WHERE restaurant_id='80000000-0000-0000-0000-0000000000a1'), 'each posting and each reversal writes one history row');

-- The posting functions look for the active entry one time for each line of a
-- batch. Without the index, 1,000 lines take more than the API time limit.
SELECT is(
  (SELECT count(*)::int FROM pg_proc
   WHERE pronamespace = 'public'::regnamespace AND proname IN ('post_journal_entry', 'replace_journal_entry')
     AND prosrc LIKE '%ledger_active_entry(%' AND prosrc NOT LIKE '%reference_id IS NOT DISTINCT FROM%'),
  2, 'both posting functions use the indexed lookup');

SELECT * FROM finish();
ROLLBACK;
