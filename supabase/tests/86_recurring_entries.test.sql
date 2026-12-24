-- Tests for recurring entries and the occurrence service.
-- docs/accounting/packages/05-journal-entries.md. Invented data only.
BEGIN;
SELECT plan(58);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('86000000-0000-0000-0000-000000000001', 'je86-owner@example.com'),
  ('86000000-0000-0000-0000-000000000002', 'je86-outsider@example.com'),
  ('86000000-0000-0000-0000-000000000003', 'je86-staff@example.com'),
  ('86000000-0000-0000-0000-000000000004', 'je86-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('86000000-0000-0000-0000-0000000000a1', 'Recurring Test A', 'America/Chicago'),
  ('86000000-0000-0000-0000-0000000000b1', 'Recurring Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('86000000-0000-0000-0000-000000000001', '86000000-0000-0000-0000-0000000000a1', 'owner'),
  ('86000000-0000-0000-0000-000000000002', '86000000-0000-0000-0000-0000000000b1', 'owner'),
  ('86000000-0000-0000-0000-000000000003', '86000000-0000-0000-0000-0000000000a1', 'staff'),
  ('86000000-0000-0000-0000-000000000004', '86000000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86000000-0000-0000-0000-00000000ac01', '86000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('86000000-0000-0000-0000-00000000ac02', '86000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('86000000-0000-0000-0000-00000000ac03', '86000000-0000-0000-0000-0000000000a1', '2000', 'Accounts Payable', 'liability', 'accounts_payable', 'credit'),
  ('86000000-0000-0000-0000-00000000ac04', '86000000-0000-0000-0000-0000000000a1', '3000', 'Owner Equity', 'equity', 'owners_equity', 'credit'),
  ('86000000-0000-0000-0000-00000000ac05', '86000000-0000-0000-0000-0000000000a1', '4000', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('86000000-0000-0000-0000-00000000bc01', '86000000-0000-0000-0000-0000000000b1', '1000', 'Cash', 'asset', 'cash', 'debit');

CREATE FUNCTION pg_temp.ln(a text, d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('account_id', '86000000-0000-0000-0000-00000000' || a, 'debit', d, 'credit', c) $$;
CREATE FUNCTION pg_temp.l(d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(pg_temp.ln('ac02', d, 0), pg_temp.ln('ac03', 0, c)) $$;
CREATE FUNCTION pg_temp.bal(a text, d date DEFAULT '2999-01-01') RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(SUM(l.debit_amount - l.credit_amount), 0)
  FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE l.account_id = ('86000000-0000-0000-0000-00000000' || a)::uuid AND e.entry_date <= d $$;
CREATE FUNCTION pg_temp.act_as(u int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE u
    WHEN 0 THEN '{"role":"anon"}'
    WHEN 9 THEN ''
    ELSE '{"sub":"86000000-0000-0000-0000-00000000000' || u || '","role":"authenticated"}' END, true) $$;

CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql AS $$ SELECT (now() AT TIME ZONE 'America/Chicago')::date $$;
CREATE FUNCTION pg_temp.save(t text, start date, auto boolean DEFAULT false, amt numeric DEFAULT 100, active boolean DEFAULT true, freq text DEFAULT 'monthly', until date DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  SELECT save_recurring_journal_entry('86000000-0000-0000-0000-0000000000a1', ('86000000-0000-0000-0000-0000000000' || t)::uuid, 'Insurance', pg_temp.l(amt, amt), freq, start, until, auto, active) $$;
CREATE FUNCTION pg_temp.occ(t text) RETURNS SETOF ledger_occurrences LANGUAGE sql AS $$
  SELECT * FROM ledger_occurrences WHERE reference_id = ('86000000-0000-0000-0000-0000000000' || t)::uuid ORDER BY entry_date $$;

SELECT pg_temp.act_as(4);

-- C6: it waits for approval
SELECT lives_ok($$SELECT pg_temp.save('c1', pg_temp.today())$$, 'a manager saves a template');
SELECT is((SELECT string_agg(status, ',') FROM pg_temp.occ('c1')), 'pending', 'the due occurrence waits for approval');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='86000000-0000-0000-0000-0000000000a1'), 0, 'no entry exists before the approval');
SELECT is((SELECT reference_key FROM pg_temp.occ('c1')), pg_temp.today()::text, 'the key is the date of the occurrence');
SELECT throws_ok($$SELECT pg_temp.save('c2', pg_temp.today(), true)$$, '42501', NULL, 'a manager cannot turn on automatic posting');
SELECT throws_ok($$SELECT save_recurring_journal_entry('86000000-0000-0000-0000-0000000000a1','86000000-0000-0000-0000-0000000000c2','x',pg_temp.l(5,4),'monthly',pg_temp.today())$$, 'LG001', NULL, 'a template that does not balance is refused');
SELECT throws_ok($$SELECT pg_temp.save('c2', (pg_temp.today() - interval '2 years')::date)$$, '22023', NULL, 'a first date of two years ago is refused');
SELECT throws_ok($$SELECT pg_temp.save('c2', pg_temp.today(), freq => 'daily')$$, '22023', NULL, 'an unknown frequency is refused');

-- version check
SELECT lives_ok($$SELECT pg_temp.save('c1', pg_temp.today(), amt => 120)$$, 'the manager changes the amount');
SELECT is((SELECT version FROM pg_temp.occ('c1')), 2, 'the waiting occurrence has a new version');
SELECT throws_ok($$SELECT approve_ledger_occurrence((SELECT id FROM pg_temp.occ('c1')), 1)$$, 'PT409', NULL, 'an approval of the old version is refused');
SELECT is(approve_ledger_occurrence((SELECT id FROM pg_temp.occ('c1')), 2)->>'status', 'posted', 'an approval of the current version posts');
SELECT is(pg_temp.bal('ac02'), 120.00, 'the approved amount is in the ledger');
SELECT is((SELECT reference_type || '/' || entry_kind || '/' || reference_key FROM journal_entries WHERE reference_id='86000000-0000-0000-0000-0000000000c1'), 'recurring_entry/recurring/' || pg_temp.today(), 'the entry has the contract reference');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE entity_type='ledger_occurrence' AND event_type='approved' AND actor_id='86000000-0000-0000-0000-000000000004'), 1, 'the history names the approver');

-- C5: one entry for each template and date
SELECT is(approve_ledger_occurrence((SELECT id FROM pg_temp.occ('c1')), 2)->>'status', 'posted', 'a second approval returns the same state');
SELECT pg_temp.act_as(9);
SELECT run_recurring_journal_entries();
SELECT run_recurring_journal_entries();
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='86000000-0000-0000-0000-0000000000a1'), 1, 'the job and the second approval add nothing');
SELECT pg_temp.act_as(1);
SELECT reverse_user_journal_entry((SELECT id FROM journal_entries WHERE reference_id='86000000-0000-0000-0000-0000000000c1'), 'Policy ended');
SELECT pg_temp.act_as(9);
SELECT run_recurring_journal_entries();
SELECT pg_temp.act_as(1);
SELECT approve_ledger_occurrence((SELECT id FROM pg_temp.occ('c1')), 2);
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='86000000-0000-0000-0000-0000000000c1' AND reverses_entry_id IS NULL), 1, 'a reversed occurrence does not post again');

-- dates
SELECT is((SELECT recurring_occurrence_date('2026-01-31','monthly',1)), '2026-02-28'::date, 'a date after the month end moves to the last day');
SELECT is((SELECT recurring_occurrence_date('2026-01-31','monthly',2)), '2026-03-31'::date, 'the next date goes back to day 31');
SELECT is((SELECT recurring_occurrence_date('2026-01-31','quarterly',1)), '2026-04-30'::date, 'a quarter is 3 months');
SELECT is((SELECT recurring_occurrence_date('2024-02-29','yearly',1)), '2025-02-28'::date, 'a year is 12 months');

-- automatic catch-up
SELECT lives_ok($$SELECT pg_temp.save('c4', (pg_temp.today() - interval '2 months')::date, true, 10)$$, 'the owner turns on automatic posting');
SELECT is((SELECT count(*)::int FROM pg_temp.occ('c4') WHERE status='posted'), 3, 'each due occurrence posts');
SELECT throws_ok($$SELECT pg_temp.save('c4', pg_temp.today(), true, 10)$$, '22023', NULL, 'the first date cannot change after an occurrence exists');
SELECT pg_temp.act_as(4);
SELECT throws_ok($$SELECT pg_temp.save('c4', (pg_temp.today() - interval '2 months')::date, true, 999)$$, '42501', NULL, 'a manager cannot change the amount of an automatic template');
SELECT pg_temp.act_as(1);

-- end date and pause
SELECT pg_temp.save('c5', (pg_temp.today() - interval '2 months')::date, until => (pg_temp.today() - interval '1 month')::date);
SELECT is((SELECT count(*)::int FROM pg_temp.occ('c5')), 2, 'no occurrence comes after the last date');
SELECT pg_temp.save('c6', (pg_temp.today() - interval '2 months')::date, active => false);
SELECT is((SELECT count(*)::int FROM pg_temp.occ('c6')), 0, 'a paused template makes no occurrence');
SELECT pg_temp.save('c6', (pg_temp.today() - interval '2 months')::date, active => true);
SELECT is((SELECT count(*)::int FROM pg_temp.occ('c6')), (SELECT count(*)::int FROM generate_series(0, 3) k
  WHERE recurring_occurrence_date((pg_temp.today() - interval '2 months')::date, 'monthly', k) = pg_temp.today()), 'a template that starts again does not make the old occurrences');

-- C7: closed month
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at)
VALUES ('86000000-0000-0000-0000-0000000000a1', date_trunc('month', pg_temp.today())::date, (date_trunc('month', pg_temp.today()) + interval '1 month - 1 day')::date, true, now());
SELECT pg_temp.save('c7', pg_temp.today(), true, 33);
SELECT is((SELECT status FROM pg_temp.occ('c7')), 'blocked', 'a closed month blocks the occurrence');
SELECT ok((SELECT reason LIKE '%closed fiscal period%' FROM pg_temp.occ('c7')), 'the occurrence shows the reason');
SELECT pg_temp.act_as(9);
SELECT run_recurring_journal_entries();
SELECT is((SELECT status FROM pg_temp.occ('c7')), 'blocked', 'the job leaves it blocked');
SELECT pg_temp.act_as(1);
SELECT pg_temp.save('c9', pg_temp.today(), true, 44);
SELECT pg_temp.save('c9', pg_temp.today(), false, 44, false);
SELECT is((SELECT status || version FROM pg_temp.occ('c9')), 'pending2', 'a stopped template takes back the approval of a blocked occurrence');
SELECT throws_ok($$SELECT save_recurring_journal_entry('86000000-0000-0000-0000-0000000000a1','86000000-0000-0000-0000-0000000000c9','Insurance',pg_temp.l(44,44),'monthly',pg_temp.today(),NULL,true,true,'2020-01-01')$$, 'PT409', NULL, 'an edit of an old version of a template is refused');
SELECT pg_temp.act_as(9);
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id='86000000-0000-0000-0000-0000000000a1';
SELECT run_recurring_journal_entries();
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='86000000-0000-0000-0000-0000000000c9'), 0, 'a stopped template does not post after the month opens');
SELECT is((SELECT status || coalesce(reason, '') FROM pg_temp.occ('c7')), 'posted', 'the job posts it after the month opens');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id='86000000-0000-0000-0000-0000000000c7'), 1, 'one entry exists');
SELECT is((SELECT current_balance FROM chart_of_accounts WHERE id='86000000-0000-0000-0000-00000000ac02'), pg_temp.bal('ac02', CURRENT_DATE), 'the job refreshes the cached balance');

-- the service for package 8
SELECT is(post_ledger_occurrence('86000000-0000-0000-0000-0000000000a1','amortization','86000000-0000-0000-0000-0000000000d1','2026-05','2026-05-31','Loan cost',pg_temp.l(9,9))->>'status', 'pending', 'the service makes a waiting occurrence');
SELECT is(post_ledger_occurrence('86000000-0000-0000-0000-0000000000a1','amortization','86000000-0000-0000-0000-0000000000d1','2026-05','2026-05-31','Loan cost',pg_temp.l(9,9),true)->>'status', 'posted', 'the service posts the same occurrence');
SELECT is(post_ledger_occurrence('86000000-0000-0000-0000-0000000000a1','amortization','86000000-0000-0000-0000-0000000000d1','2026-05','2026-05-31','Loan cost',pg_temp.l(11,11),true)->>'status', 'posted', 'a third call returns the same state');
SELECT is((SELECT sum(total_debit) FROM journal_entries WHERE reference_id='86000000-0000-0000-0000-0000000000d1'), 9.00, 'one entry with the first amount exists');
SELECT post_journal_entry('86000000-0000-0000-0000-0000000000a1','2026-05-31','Old path',pg_temp.l(4,4),'asset_depreciation','86000000-0000-0000-0000-0000000000d2','2026-05','system');
SELECT is(post_ledger_occurrence('86000000-0000-0000-0000-0000000000a1','asset_depreciation','86000000-0000-0000-0000-0000000000d2','2026-05','2026-05-31','Depreciation',pg_temp.l(4,4),true)->>'journal_entry_id',
          (SELECT id::text FROM journal_entries WHERE reference_id='86000000-0000-0000-0000-0000000000d2'), 'the service links to an entry that already exists');
SELECT is(post_ledger_occurrence('86000000-0000-0000-0000-0000000000a1','amortization','86000000-0000-0000-0000-0000000000d3','2026-05','2026-05-31','Bad',pg_temp.l(9,8),true)->>'status', 'blocked', 'an entry that does not balance is blocked with a reason');

-- a balance that is too large in one restaurant does not stop the others
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
VALUES ('86000000-0000-0000-0000-00000000bc02', '86000000-0000-0000-0000-0000000000b1', '2000', 'Accounts Payable', 'liability', 'accounts_payable', 'credit');
SELECT post_journal_entry('86000000-0000-0000-0000-0000000000b1', CURRENT_DATE, 'Large ' || g, (
  SELECT jsonb_agg(jsonb_build_object('account_id', '86000000-0000-0000-0000-00000000bc02', 'credit', 9000000000))
      || jsonb_agg(jsonb_build_object('account_id', '86000000-0000-0000-0000-00000000bc01', 'debit', 9000000000)) FROM generate_series(1, 600)),
  'test', p_skip_rebuild => true) FROM generate_series(1, 2) g;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
ALTER TABLE journal_entries DISABLE TRIGGER journal_entries_no_change;
UPDATE journal_entries SET created_at = now() - interval '9 days' WHERE restaurant_id = '86000000-0000-0000-0000-0000000000b1';
ALTER TABLE journal_entries ENABLE TRIGGER journal_entries_no_change;
UPDATE fiscal_periods SET is_closed = true WHERE restaurant_id = '86000000-0000-0000-0000-0000000000a1';
SELECT post_ledger_occurrence('86000000-0000-0000-0000-0000000000a1','amortization','86000000-0000-0000-0000-0000000000d5','x', pg_temp.today(),'Other tenant',pg_temp.l(1,1),true);
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = '86000000-0000-0000-0000-0000000000a1';
SELECT lives_ok($$SELECT run_recurring_journal_entries()$$, 'the job continues after a fault of one restaurant');
SELECT is((SELECT status FROM ledger_occurrences WHERE reference_id = '86000000-0000-0000-0000-0000000000d5'), 'posted', 'a different restaurant still gets its entry');

-- skip
SELECT pg_temp.act_as(4);
SELECT is(skip_ledger_occurrence((SELECT id FROM ledger_occurrences WHERE reference_id='86000000-0000-0000-0000-0000000000d3'), 1, 'Not needed')->>'status', 'skipped', 'a manager skips an occurrence');
SELECT is(approve_ledger_occurrence((SELECT id FROM ledger_occurrences WHERE reference_id='86000000-0000-0000-0000-0000000000d3'), 1)->>'status', 'skipped', 'a skipped occurrence does not post');

-- C18: access
SELECT pg_temp.act_as(2);
SELECT throws_ok($$SELECT pg_temp.save('c1', pg_temp.today())$$, '42501', NULL, 'a user of a different restaurant cannot save');
SELECT throws_ok($$SELECT approve_ledger_occurrence((SELECT id FROM pg_temp.occ('c1')), 2)$$, '42501', NULL, 'a user of a different restaurant cannot approve');
SELECT throws_ok($$SELECT save_recurring_journal_entry('86000000-0000-0000-0000-0000000000b1','86000000-0000-0000-0000-0000000000c1','x','[{"account_id":"86000000-0000-0000-0000-00000000bc01","debit":5},{"account_id":"86000000-0000-0000-0000-00000000bc01","credit":5}]','monthly',pg_temp.today())$$, '42501', NULL, 'a template id of a different restaurant is refused');
SELECT pg_temp.act_as(3);
SELECT throws_ok($$SELECT pg_temp.save('c8', pg_temp.today())$$, '42501', NULL, 'a staff member cannot save');
SELECT throws_ok($$SELECT skip_ledger_occurrence((SELECT id FROM pg_temp.occ('c1')), 2, 'x')$$, '42501', NULL, 'a staff member cannot skip');
SELECT pg_temp.act_as(0);
SELECT throws_ok($$SELECT pg_temp.save('c8', pg_temp.today())$$, '42501', NULL, 'an anonymous caller cannot save');
SELECT ok(NOT has_function_privilege('authenticated','run_recurring_journal_entries(uuid,uuid)','execute')
  AND NOT has_function_privilege('authenticated','post_ledger_occurrence(uuid,text,uuid,text,date,text,jsonb,boolean,text,boolean)','execute'), 'clients cannot call the job or the service');
SELECT is((SELECT count(*)::int FROM cron.job WHERE jobname='recurring-journal-entries'), 1, 'one cron job exists');
SET LOCAL role TO authenticated;
SELECT pg_temp.act_as(3);
SELECT is((SELECT count(*)::int FROM ledger_occurrences) + (SELECT count(*)::int FROM recurring_journal_entries), 0, 'a staff member reads no template and no occurrence');
SELECT throws_ok($$INSERT INTO ledger_occurrences (restaurant_id, reference_type, reference_id, reference_key, entry_date, description, lines) VALUES ('86000000-0000-0000-0000-0000000000a1','x',gen_random_uuid(),'x','2026-01-01','x','[]')$$, '42501', NULL, 'a client cannot insert an occurrence');

SELECT * FROM finish();
ROLLBACK;
