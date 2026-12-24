-- Tests for opening balances.
-- docs/accounting/packages/05-journal-entries.md. Invented data only.
BEGIN;
SELECT plan(30);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('87000000-0000-0000-0000-000000000001', 'je87-owner@example.com'),
  ('87000000-0000-0000-0000-000000000002', 'je87-outsider@example.com'),
  ('87000000-0000-0000-0000-000000000003', 'je87-staff@example.com'),
  ('87000000-0000-0000-0000-000000000004', 'je87-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('87000000-0000-0000-0000-0000000000a1', 'Opening Test A', 'America/Chicago'),
  ('87000000-0000-0000-0000-0000000000b1', 'Opening Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('87000000-0000-0000-0000-000000000001', '87000000-0000-0000-0000-0000000000a1', 'owner'),
  ('87000000-0000-0000-0000-000000000002', '87000000-0000-0000-0000-0000000000b1', 'owner'),
  ('87000000-0000-0000-0000-000000000003', '87000000-0000-0000-0000-0000000000a1', 'staff'),
  ('87000000-0000-0000-0000-000000000004', '87000000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('87000000-0000-0000-0000-00000000ac01', '87000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('87000000-0000-0000-0000-00000000ac02', '87000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('87000000-0000-0000-0000-00000000ac03', '87000000-0000-0000-0000-0000000000a1', '2000', 'Accounts Payable', 'liability', 'accounts_payable', 'credit'),
  ('87000000-0000-0000-0000-00000000ac04', '87000000-0000-0000-0000-0000000000a1', '3000', 'Owner Equity', 'equity', 'owners_equity', 'credit'),
  ('87000000-0000-0000-0000-00000000ac05', '87000000-0000-0000-0000-0000000000a1', '4000', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('87000000-0000-0000-0000-00000000bc01', '87000000-0000-0000-0000-0000000000b1', '1000', 'Cash', 'asset', 'cash', 'debit');

CREATE FUNCTION pg_temp.ln(a text, d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('account_id', '87000000-0000-0000-0000-00000000' || a, 'debit', d, 'credit', c) $$;
CREATE FUNCTION pg_temp.l(d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(pg_temp.ln('ac02', d, 0), pg_temp.ln('ac03', 0, c)) $$;
CREATE FUNCTION pg_temp.bal(a text, d date DEFAULT '2999-01-01') RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(SUM(l.debit_amount - l.credit_amount), 0)
  FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE l.account_id = ('87000000-0000-0000-0000-00000000' || a)::uuid AND e.entry_date <= d $$;
CREATE FUNCTION pg_temp.act_as(u int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE u
    WHEN 0 THEN '{"role":"anon"}'
    WHEN 9 THEN ''
    ELSE '{"sub":"87000000-0000-0000-0000-00000000000' || u || '","role":"authenticated"}' END, true) $$;

CREATE FUNCTION pg_temp.tb(k numeric DEFAULT 1) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(pg_temp.ln('ac01', 700 * k, 0), pg_temp.ln('ac02', 300 * k, 0),
                           pg_temp.ln('ac03', 0, 200 * k), pg_temp.ln('ac04', 0, 300 * k), pg_temp.ln('ac05', 0, 500 * k)) $$;
SELECT pg_temp.act_as(1);

-- the old single number, its adjustment and its boundary
INSERT INTO reconciliation_boundaries (restaurant_id, balance_start_date, opening_balance, opening_balance_journal_entry_id)
VALUES ('87000000-0000-0000-0000-0000000000a1', '2025-12-31', 900, post_journal_entry('87000000-0000-0000-0000-0000000000a1','2025-12-31','Old opening',jsonb_build_array(pg_temp.ln('ac01',900,0),pg_temp.ln('ac04',0,900)),'opening_balance'));
SELECT post_journal_entry('87000000-0000-0000-0000-0000000000a1','2025-12-15','Old adjustment',jsonb_build_array(pg_temp.ln('ac01',0,50),pg_temp.ln('ac04',50,0)),'reconciliation_adjustment');

SELECT throws_ok($$SELECT post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-12-31',pg_temp.tb() || pg_temp.ln('ac01',1,0))$$, 'LG001', NULL, 'a trial balance that does not balance is refused');
SELECT is(post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-12-31',pg_temp.tb())->>'status', 'posted', 'the trial balance posts');

-- C8: the same balances
SELECT is(pg_temp.bal('ac01'), 700.00, 'cash agrees');
SELECT is(pg_temp.bal('ac02'), 300.00, 'supplies agree');
SELECT is(pg_temp.bal('ac03'), -200.00, 'accounts payable agree');
SELECT is(pg_temp.bal('ac04'), -300.00, 'equity agrees');
SELECT is(pg_temp.bal('ac05'), -500.00, 'sales agree');
SELECT is((SELECT string_agg(account_code || ':' || (debit_balance - credit_balance), ' ' ORDER BY account_code)
  FROM get_trial_balance('87000000-0000-0000-0000-0000000000a1', '2025-12-31') WHERE debit_balance <> credit_balance),
  '1000:700.00 2000:-200.00 3000:-300.00 4000:-500.00 6000:300.00', 'the trial balance report gives the balances of the old system');
SELECT is((SELECT reference_key || '/' || entry_kind FROM journal_entries WHERE reference_type='opening_balance' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL AND restaurant_id='87000000-0000-0000-0000-0000000000a1'), 'opening/opening', 'one opening entry is active');

-- C9: replace
SELECT is((SELECT count(*)::int FROM reconciliation_boundaries WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1'), 0, 'the boundary of the old number is gone');
SELECT is((SELECT (old_values->>'opening_balance')::numeric FROM ledger_history WHERE restaurant_id='87000000-0000-0000-0000-0000000000a1' AND event_type='boundary_deleted'), 900.00, 'the history keeps the old number');
SELECT is(post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-12-31',pg_temp.tb())->>'status', 'unchanged', 'the same trial balance changes nothing');
SELECT is(post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-11-30',pg_temp.tb(2))->>'status', 'replaced', 'a new trial balance replaces the old one');
SELECT is(pg_temp.bal('ac01'), 1400.00, 'the balance is the new number');

-- C10: overlap
SELECT is((get_opening_balance_overlap('87000000-0000-0000-0000-0000000000a1','2025-11-30')->>'entry_count')::int, 0, 'an opening entry is not an overlap');
SELECT post_journal_entry('87000000-0000-0000-0000-0000000000a1','2025-10-10','Early sale',jsonb_build_array(pg_temp.ln('ac01',40,0),pg_temp.ln('ac05',0,40)),'bank_transaction','87000000-0000-0000-0000-0000000000f1');
SELECT post_journal_entry('87000000-0000-0000-0000-0000000000a1','2025-11-30','Same day',jsonb_build_array(pg_temp.ln('ac01',2,0),pg_temp.ln('ac05',0,2)),'bank_transaction','87000000-0000-0000-0000-0000000000f2');
SELECT post_journal_entry('87000000-0000-0000-0000-0000000000a1','2025-12-01','Later',jsonb_build_array(pg_temp.ln('ac01',5,0),pg_temp.ln('ac05',0,5)),'bank_transaction','87000000-0000-0000-0000-0000000000f3');
SELECT reverse_journal_entry(post_journal_entry('87000000-0000-0000-0000-0000000000a1','2025-10-11','Undone',jsonb_build_array(pg_temp.ln('ac01',9,0),pg_temp.ln('ac05',0,9)),'bank_transaction','87000000-0000-0000-0000-0000000000f4'),'x');
SELECT is((get_opening_balance_overlap('87000000-0000-0000-0000-0000000000a1','2025-11-30')->>'entry_count')::int, 2, 'entries on or before the date count, a reversed pair does not');
SELECT is((SELECT (a->>'debit')::numeric FROM jsonb_array_elements(get_opening_balance_overlap('87000000-0000-0000-0000-0000000000a1','2025-11-30')->'accounts') a WHERE a->>'account_code'='1000'), 42.00, 'the overlap shows the total by account');
SELECT is(post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-11-30',pg_temp.tb(3))->>'status', 'overlap', 'an overlap stops the posting');
SELECT is(pg_temp.bal('ac01','2025-11-30'), 1442.00, 'the stopped call posts nothing');
SELECT is(post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-11-30',pg_temp.tb(3),'other')->>'status', 'overlap', 'a different overlap does not confirm');
SELECT is(post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-11-30',pg_temp.tb(3),get_opening_balance_overlap('87000000-0000-0000-0000-0000000000a1','2025-11-30')->>'fingerprint')->>'status', 'replaced', 'the overlap that the caller saw confirms');

-- closed month
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('87000000-0000-0000-0000-0000000000a1','2025-11-01','2025-11-30',true,now());
SELECT throws_ok($$SELECT post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-11-30',pg_temp.tb(4),get_opening_balance_overlap('87000000-0000-0000-0000-0000000000a1','2025-11-30')->>'fingerprint')$$, 'LG002', NULL, 'a closed month refuses the opening balances');

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
VALUES ('87000000-0000-0000-0000-00000000bc02','87000000-0000-0000-0000-0000000000b1','3000','Owner Equity','equity','owners_equity','credit');
SELECT pg_temp.act_as(2);
-- an old adjustment in a closed month does not stop a new opening date
SELECT post_journal_entry('87000000-0000-0000-0000-0000000000b1','2026-01-15','Old adjustment',jsonb_build_array(jsonb_build_object('account_id','87000000-0000-0000-0000-00000000bc01','debit',5),jsonb_build_object('account_id','87000000-0000-0000-0000-00000000bc02','credit',5)),'reconciliation_adjustment');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES ('87000000-0000-0000-0000-0000000000b1','2026-01-01','2026-01-31',true);
SELECT is(post_opening_balances('87000000-0000-0000-0000-0000000000b1','2026-02-28',jsonb_build_array(jsonb_build_object('account_id','87000000-0000-0000-0000-00000000bc01','debit',70),jsonb_build_object('account_id','87000000-0000-0000-0000-00000000bc02','credit',70)))->>'status', 'posted', 'an old adjustment in a closed month does not stop the posting');
SELECT is(pg_temp.bal('bc01'), 70.00, 'the adjustment is gone from the balance');
SELECT is((SELECT entry_date FROM journal_entries WHERE reference_type='reconciliation_adjustment' AND restaurant_id='87000000-0000-0000-0000-0000000000b1' AND reverses_entry_id IS NOT NULL), '2026-02-28'::date, 'its reversal uses the opening date');

-- C18: access
SELECT pg_temp.act_as(2);
SELECT throws_ok($$SELECT post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-12-31',pg_temp.tb())$$, '42501', NULL, 'a user of a different restaurant cannot post');
SELECT throws_ok($$SELECT get_opening_balance_overlap('87000000-0000-0000-0000-0000000000a1','2025-12-31')$$, '42501', NULL, 'a user of a different restaurant cannot read the overlap');
SELECT pg_temp.act_as(3);
SELECT throws_ok($$SELECT post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-12-31',pg_temp.tb())$$, '42501', NULL, 'a staff member cannot post');
SELECT pg_temp.act_as(0);
SELECT throws_ok($$SELECT post_opening_balances('87000000-0000-0000-0000-0000000000a1','2025-12-31',pg_temp.tb())$$, '42501', NULL, 'an anonymous caller cannot post');
SELECT is((SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
  AND p.proname IN ('post_opening_balances','get_opening_balance_overlap')
  AND NOT has_function_privilege('anon', p.oid, 'execute')), 2, 'anon has no execute right');

SELECT * FROM finish();
ROLLBACK;
