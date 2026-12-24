-- Tests for manual entries, self-reversing entries and their reversal.
-- docs/accounting/packages/05-journal-entries.md. Invented data only.
BEGIN;
SELECT plan(60);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('85000000-0000-0000-0000-000000000001', 'je85-owner@example.com'),
  ('85000000-0000-0000-0000-000000000002', 'je85-outsider@example.com'),
  ('85000000-0000-0000-0000-000000000003', 'je85-staff@example.com'),
  ('85000000-0000-0000-0000-000000000004', 'je85-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('85000000-0000-0000-0000-0000000000a1', 'Journal Test A', 'America/Chicago'),
  ('85000000-0000-0000-0000-0000000000b1', 'Journal Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('85000000-0000-0000-0000-000000000001', '85000000-0000-0000-0000-0000000000a1', 'owner'),
  ('85000000-0000-0000-0000-000000000002', '85000000-0000-0000-0000-0000000000b1', 'owner'),
  ('85000000-0000-0000-0000-000000000003', '85000000-0000-0000-0000-0000000000a1', 'staff'),
  ('85000000-0000-0000-0000-000000000004', '85000000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('85000000-0000-0000-0000-00000000ac01', '85000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('85000000-0000-0000-0000-00000000ac02', '85000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('85000000-0000-0000-0000-00000000ac03', '85000000-0000-0000-0000-0000000000a1', '2000', 'Accounts Payable', 'liability', 'accounts_payable', 'credit'),
  ('85000000-0000-0000-0000-00000000ac04', '85000000-0000-0000-0000-0000000000a1', '3000', 'Owner Equity', 'equity', 'owners_equity', 'credit'),
  ('85000000-0000-0000-0000-00000000ac05', '85000000-0000-0000-0000-0000000000a1', '4000', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('85000000-0000-0000-0000-00000000bc01', '85000000-0000-0000-0000-0000000000b1', '1000', 'Cash', 'asset', 'cash', 'debit');

CREATE FUNCTION pg_temp.ln(a text, d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('account_id', '85000000-0000-0000-0000-00000000' || a, 'debit', d, 'credit', c) $$;
CREATE FUNCTION pg_temp.l(d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(pg_temp.ln('ac02', d, 0), pg_temp.ln('ac03', 0, c)) $$;
CREATE FUNCTION pg_temp.bal(a text, d date DEFAULT '2999-01-01') RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(SUM(l.debit_amount - l.credit_amount), 0)
  FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE l.account_id = ('85000000-0000-0000-0000-00000000' || a)::uuid AND e.entry_date <= d $$;
CREATE FUNCTION pg_temp.act_as(u int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE u
    WHEN 0 THEN '{"role":"anon"}'
    WHEN 9 THEN ''
    ELSE '{"sub":"85000000-0000-0000-0000-00000000000' || u || '","role":"authenticated"}' END, true) $$;

SELECT pg_temp.act_as(1);

-- C1: balance
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','Bad',pg_temp.l(50,49.99))$$, 'LG001', NULL, 'an entry that does not balance is refused');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='85000000-0000-0000-0000-0000000000a1'), 0, 'the refused entry leaves no row');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','  ',pg_temp.l(50,50))$$, '22023', NULL, 'an entry needs a memo');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1',NULL,'2026-03-31','x',pg_temp.l(50,50))$$, '22023', NULL, 'an entry needs a request id');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2226-03-31','x',pg_temp.l(50,50))$$, '22023', NULL, 'a date far in the future is refused');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','x',pg_temp.l(50,50),false,'rule')$$, '22023', NULL, 'a user cannot name a system source');

SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','x','[{"account_id":"85000000-0000-0000-0000-00000000ac02","debit":"NaN"},{"account_id":"85000000-0000-0000-0000-00000000ac03","credit":"NaN"}]')$$, 'LG001', NULL, 'an amount that is not a number is refused');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','x',pg_temp.l(9000000000000,9000000000000))$$, 'LG001', NULL, 'an amount that is too large is refused');
SELECT throws_ok($$SELECT post_journal_entry('85000000-0000-0000-0000-0000000000a1','2026-03-31','x','[{"account_id":"85000000-0000-0000-0000-00000000ac02","debit":"NaN"},{"account_id":"85000000-0000-0000-0000-00000000ac03","credit":"NaN"}]','test')$$, 'LG001', NULL, 'the kernel refuses NaN from each poster');

-- dry run
SELECT is(create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','Check',pg_temp.l(50,50),true,'user',true)->>'status', 'checked', 'a dry run checks the entry');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='85000000-0000-0000-0000-0000000000a1') + (SELECT count(*)::int FROM ledger_history WHERE restaurant_id='85000000-0000-0000-0000-0000000000a1'), 0, 'a dry run writes no entry and no history');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','x',pg_temp.l(50,49),false,'user',true)$$, 'LG001', NULL, 'a dry run gives the error of the kernel');

-- post and retry
SELECT is(create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','Supplies',pg_temp.l(50,50))->>'status', 'posted', 'the owner posts a balanced entry');
SELECT is(pg_temp.bal('ac02'), 50.00, 'the expense has a debit of 50');
SELECT is(create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','Supplies',pg_temp.l(50,50)) - 'auto_reversal_id' - 'auto_reversal_date',
          jsonb_build_object('status','duplicate','journal_entry_id',(SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e1')), 'a retry returns the first entry');
SELECT is(pg_temp.bal('ac02'), 50.00, 'a retry adds nothing');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','Supplies',pg_temp.l(60,60))$$, 'LG005', NULL, 'the same request id with other content is refused');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE restaurant_id='85000000-0000-0000-0000-0000000000a1' AND event_type='posted'), 1, 'one posting writes one history row');
SELECT is((SELECT actor_id FROM ledger_history WHERE restaurant_id='85000000-0000-0000-0000-0000000000a1' AND event_type='posted'), '85000000-0000-0000-0000-000000000001'::uuid, 'the history row names the user');

-- reverse, then retry
SELECT is(reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e1'),'Wrong account')->>'status', 'reversed', 'the owner reverses the entry');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE restaurant_id='85000000-0000-0000-0000-0000000000a1' AND event_type='reversed' AND reason='Wrong account'), 1, 'one reversal writes one history row with the reason');
SELECT is(create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e1','2026-03-31','Supplies',pg_temp.l(50,50))->>'status', 'duplicate', 'a late retry after a reversal does not post again');
SELECT is(pg_temp.bal('ac02'), 0.00, 'the balance stays at zero');
SELECT throws_ok($$SELECT reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e1' AND reverses_entry_id IS NULL),' ')$$, '22023', NULL, 'a reversal needs a reason');

-- C3: self-reversing pair
SELECT is(create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e2','2026-01-31','Unpaid bill',pg_temp.l(80,80),true)->>'auto_reversal_date', '2026-02-01', 'the second entry is on the first day of the next month');
SELECT is(pg_temp.bal('ac02','2026-01-31'), 80.00, 'month 1 has the expense');
SELECT is(pg_temp.bal('ac02','2026-02-28'), 0.00, 'the two months net to zero');
SELECT is(pg_temp.bal('ac03','2026-02-28'), 0.00, 'the liability also nets to zero');
SELECT is((SELECT string_agg(reference_type, ',' ORDER BY entry_date) FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e2'), 'manual_entry,auto_reversal', 'the pair is two standard entries');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e2' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 2, 'the two entries are active');
SELECT is(create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e2','2026-01-31','Unpaid bill',pg_temp.l(80,80),true)->>'status', 'duplicate', 'a retry of a pair adds nothing');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e2','2026-01-31','Unpaid bill',pg_temp.l(80,80),false)$$, 'LG005', NULL, 'the same id without the second entry is different content');

-- C4: the pair reverses together
SELECT is(jsonb_array_length(reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e2' AND reference_type='auto_reversal'),'Paid in cash')->'reversal_ids'), 2, 'a reversal of the second half reverses the two halves');
SELECT is(pg_temp.bal('ac02','2026-01-31'), 0.00, 'month 1 has no expense after the reversal');
SELECT is(pg_temp.bal('ac02','2026-02-28'), 0.00, 'month 2 has no expense after the reversal');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e2'), 4, 'the pair and its two reversals stay');
SELECT lives_ok($$SELECT reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e2' AND reference_type='manual_entry' AND reverses_entry_id IS NULL),'again')$$, 'a second reversal is not an error');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e2'), 4, 'a second reversal adds nothing');

-- the label of the year-end entries of the accountant
SELECT is(create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e7','2025-12-31','Year end',pg_temp.l(6,6),p_entry_kind => 'adjusting')->>'status', 'posted', 'the function accepts an adjusting entry');
SELECT is((SELECT string_agg(DISTINCT entry_kind, ',') FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e7')||','||(SELECT string_agg(DISTINCT entry_kind, ',') FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e2'), 'adjusting,standard', 'only the entry that asks for it has the label');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e7','2025-12-31','Year end',pg_temp.l(6,6))$$, 'LG005', NULL, 'the same id with a different label is different content');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e8','2025-12-31','x',pg_temp.l(6,6),p_entry_kind => 'opening')$$, '22023', NULL, 'a manual entry cannot use the opening label');

-- closed month
SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e3','2026-04-30','April bill',pg_temp.l(20,20),true);
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('85000000-0000-0000-0000-0000000000a1','2026-04-01','2026-04-30',true,now());
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e4','2026-04-15','x',pg_temp.l(5,5))$$, 'LG002', NULL, 'a closed month refuses an entry');
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e4','2026-03-31','x',pg_temp.l(5,5),true)$$, 'LG002', NULL, 'a closed next month refuses the pair');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e4'), 0, 'the refused pair leaves no half');
SELECT is(create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e3','2026-04-30','April bill',pg_temp.l(20,20),true)->>'status', 'duplicate', 'a retry after a close still finds the entry');
SELECT throws_ok($$SELECT reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e3' AND reference_type='manual_entry'),'x')$$, 'LG002', NULL, 'a reversal in a closed month needs a date');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e3'), 2, 'the refused reversal leaves no half');
SELECT lives_ok($$SELECT reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e3' AND reference_type='manual_entry'),'x','2026-06-10')$$, 'the reversal can use a date in an open month');
SELECT is((SELECT string_agg(entry_date::text, ',' ORDER BY entry_date) FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000e3' AND reverses_entry_id IS NOT NULL), '2026-05-01,2026-06-10', 'only the closed month uses the other date');

-- entries of other features
SELECT post_journal_entry('85000000-0000-0000-0000-0000000000a1','2026-03-05','Bank line',pg_temp.l(7,7),'bank_transaction','85000000-0000-0000-0000-0000000000f1');
SELECT throws_ok($$SELECT reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000f1'),'x')$$, 'LG006', NULL, 'a bank entry changes on the Banking page');

-- history read
SELECT ok((SELECT count(*) FROM get_ledger_history('85000000-0000-0000-0000-0000000000a1')) >= 5, 'the owner reads the history');
SELECT is((SELECT entry_number FROM get_ledger_history('85000000-0000-0000-0000-0000000000a1', (SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000f1'))), (SELECT entry_number FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000f1'), 'the history of one entry shows its number');

-- C18: access
SELECT pg_temp.act_as(2);
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e9','2026-03-31','x',pg_temp.l(5,5))$$, '42501', NULL, 'a user of a different restaurant cannot post');
SELECT throws_ok($$SELECT reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='85000000-0000-0000-0000-0000000000f1'),'x')$$, '42501', NULL, 'a user of a different restaurant cannot reverse');
SELECT throws_ok($$SELECT * FROM get_ledger_history('85000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot read the history');
SELECT pg_temp.act_as(3);
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e9','2026-03-31','x',pg_temp.l(5,5))$$, '42501', NULL, 'a staff member cannot post');
SELECT throws_ok($$SELECT * FROM get_ledger_history('85000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member cannot read the history');
SELECT pg_temp.act_as(0);
SELECT throws_ok($$SELECT create_manual_journal_entry('85000000-0000-0000-0000-0000000000a1','85000000-0000-0000-0000-0000000000e9','2026-03-31','x',pg_temp.l(5,5))$$, '42501', NULL, 'an anonymous caller cannot post');
SELECT is((SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
  AND p.proname IN ('create_manual_journal_entry','reverse_user_journal_entry','get_ledger_history')
  AND NOT has_function_privilege('anon', p.oid, 'execute') AND has_function_privilege('authenticated', p.oid, 'execute')), 3, 'signed-in users can call the 3 functions and anon cannot');

SELECT * FROM finish();
ROLLBACK;
