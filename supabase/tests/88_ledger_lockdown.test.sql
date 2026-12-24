-- Tests for the append-only history and the lock on posted entries.
-- docs/accounting/packages/05-journal-entries.md. Invented data only.
BEGIN;
SELECT plan(28);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('88000000-0000-0000-0000-000000000001', 'je88-owner@example.com'),
  ('88000000-0000-0000-0000-000000000002', 'je88-outsider@example.com'),
  ('88000000-0000-0000-0000-000000000003', 'je88-staff@example.com'),
  ('88000000-0000-0000-0000-000000000004', 'je88-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('88000000-0000-0000-0000-0000000000a1', 'Lock Test A', 'America/Chicago'),
  ('88000000-0000-0000-0000-0000000000b1', 'Lock Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('88000000-0000-0000-0000-000000000001', '88000000-0000-0000-0000-0000000000a1', 'owner'),
  ('88000000-0000-0000-0000-000000000002', '88000000-0000-0000-0000-0000000000b1', 'owner'),
  ('88000000-0000-0000-0000-000000000003', '88000000-0000-0000-0000-0000000000a1', 'staff'),
  ('88000000-0000-0000-0000-000000000004', '88000000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('88000000-0000-0000-0000-00000000ac01', '88000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('88000000-0000-0000-0000-00000000ac02', '88000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('88000000-0000-0000-0000-00000000ac03', '88000000-0000-0000-0000-0000000000a1', '2000', 'Accounts Payable', 'liability', 'accounts_payable', 'credit'),
  ('88000000-0000-0000-0000-00000000ac04', '88000000-0000-0000-0000-0000000000a1', '3000', 'Owner Equity', 'equity', 'owners_equity', 'credit'),
  ('88000000-0000-0000-0000-00000000ac05', '88000000-0000-0000-0000-0000000000a1', '4000', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('88000000-0000-0000-0000-00000000bc01', '88000000-0000-0000-0000-0000000000b1', '1000', 'Cash', 'asset', 'cash', 'debit');

CREATE FUNCTION pg_temp.ln(a text, d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('account_id', '88000000-0000-0000-0000-00000000' || a, 'debit', d, 'credit', c) $$;
CREATE FUNCTION pg_temp.l(d numeric, c numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(pg_temp.ln('ac02', d, 0), pg_temp.ln('ac03', 0, c)) $$;
CREATE FUNCTION pg_temp.bal(a text, d date DEFAULT '2999-01-01') RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(SUM(l.debit_amount - l.credit_amount), 0)
  FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE l.account_id = ('88000000-0000-0000-0000-00000000' || a)::uuid AND e.entry_date <= d $$;
CREATE FUNCTION pg_temp.act_as(u int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE u
    WHEN 0 THEN '{"role":"anon"}'
    WHEN 9 THEN ''
    ELSE '{"sub":"88000000-0000-0000-0000-00000000000' || u || '","role":"authenticated"}' END, true) $$;

SELECT pg_temp.act_as(1);
SELECT post_journal_entry('88000000-0000-0000-0000-0000000000a1','2026-03-05','One',pg_temp.l(50,50),'test','88000000-0000-0000-0000-0000000000e1');
SELECT post_journal_entry('88000000-0000-0000-0000-0000000000a1','2026-03-06','Two',pg_temp.l(60,60),'test','88000000-0000-0000-0000-0000000000e2');

-- C13: triggers stop all roles, also the table owner
SELECT throws_ok($$UPDATE journal_entries SET description='x' WHERE reference_id='88000000-0000-0000-0000-0000000000e1'$$, 'LG006', NULL, 'an update of a posted entry fails for the table owner');
SELECT throws_ok($$UPDATE journal_entries SET entry_date='2026-01-01' WHERE reference_id='88000000-0000-0000-0000-0000000000e1'$$, 'LG006', NULL, 'the date of a posted entry cannot change');
SELECT throws_ok($$DELETE FROM journal_entries WHERE reference_id='88000000-0000-0000-0000-0000000000e1'$$, 'LG006', NULL, 'a delete of a posted entry fails for the table owner');
SELECT throws_ok($$UPDATE journal_entry_lines SET debit_amount=1 WHERE debit_amount=50$$, 'LG006', NULL, 'an update of a line fails for the table owner');
SELECT throws_ok($$DELETE FROM journal_entry_lines WHERE debit_amount=50$$, 'LG006', NULL, 'a delete of a line fails for the table owner');
SET CONSTRAINTS ALL IMMEDIATE; -- TRUNCATE refuses a table that has open deferred checks
SET CONSTRAINTS ALL DEFERRED;
SELECT throws_ok($$TRUNCATE journal_entry_lines$$, 'LG006', NULL, 'a truncate fails');
SELECT throws_ok($$UPDATE journal_entries SET reversed_by_entry_id=(SELECT id FROM journal_entries WHERE reference_id='88000000-0000-0000-0000-0000000000e2') WHERE reference_id='88000000-0000-0000-0000-0000000000e1'$$, 'LG006', NULL, 'the link must point to the reversal of this entry');
SELECT lives_ok($$SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_id='88000000-0000-0000-0000-0000000000e1'),'x')$$, 'the kernel can still set the link');
SELECT throws_ok($$UPDATE journal_entries SET reversed_by_entry_id=NULL WHERE reference_id='88000000-0000-0000-0000-0000000000e1' AND reverses_entry_id IS NULL$$, 'LG006', NULL, 'the link cannot go back to NULL');

-- C12: history
SELECT throws_ok($$UPDATE ledger_history SET reason='x' WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1'$$, 'LG006', NULL, 'an update of the history fails for the table owner');
SELECT throws_ok($$DELETE FROM ledger_history WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1'$$, 'LG006', NULL, 'a delete of the history fails for the table owner');
SELECT throws_ok($$TRUNCATE ledger_history$$, 'LG006', NULL, 'a truncate of the history fails');

-- C11: categorize and close events
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES ('88000000-0000-0000-0000-0000000000c1','88000000-0000-0000-0000-0000000000a1','fa_lock_1','Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount) VALUES
  ('88000000-0000-0000-0000-0000000000d1','88000000-0000-0000-0000-0000000000a1','88000000-0000-0000-0000-0000000000c1','txn_lock_1','2026-03-07','Test line',-10);
UPDATE bank_transactions SET category_id='88000000-0000-0000-0000-00000000ac02', is_categorized=true WHERE id='88000000-0000-0000-0000-0000000000d1';
UPDATE bank_transactions SET notes='no event' WHERE id='88000000-0000-0000-0000-0000000000d1';
SELECT is((SELECT count(*)::int FROM ledger_history WHERE event_type='categorized' AND entity_id='88000000-0000-0000-0000-0000000000d1'), 1, 'a category change writes one history row');
UPDATE bank_transactions SET category_id='88000000-0000-0000-0000-00000000ac03' WHERE id='88000000-0000-0000-0000-0000000000d1';
SELECT is((SELECT (old_values->>'category_id') || '>' || (new_values->>'category_id') FROM ledger_history WHERE event_type='categorized' AND entity_id='88000000-0000-0000-0000-0000000000d1' ORDER BY id DESC LIMIT 1), '88000000-0000-0000-0000-00000000ac02>88000000-0000-0000-0000-00000000ac03', 'the row has the old and the new category');
INSERT INTO fiscal_periods (id, restaurant_id, period_start, period_end, is_closed) VALUES ('88000000-0000-0000-0000-0000000000b2','88000000-0000-0000-0000-0000000000a1','2026-01-01','2026-01-31',false);
UPDATE fiscal_periods SET is_closed=true WHERE id='88000000-0000-0000-0000-0000000000b2';
UPDATE fiscal_periods SET is_closed=false WHERE id='88000000-0000-0000-0000-0000000000b2';
INSERT INTO fiscal_periods (id, restaurant_id, period_start, period_end, is_closed) VALUES ('88000000-0000-0000-0000-0000000000b3','88000000-0000-0000-0000-0000000000a1','2026-02-01','2026-02-28',true);
DELETE FROM fiscal_periods WHERE id='88000000-0000-0000-0000-0000000000b3';
SELECT is((SELECT string_agg(event_type, ',' ORDER BY id) FROM ledger_history WHERE entity_type='fiscal_period' AND restaurant_id='88000000-0000-0000-0000-0000000000a1'), 'closed,reopened,closed,reopened', 'each close and each reopen writes one row');
SELECT ok((SELECT bool_and(actor_id IS NOT DISTINCT FROM '88000000-0000-0000-0000-000000000001'::uuid) FROM ledger_history WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1'), 'each row names the user');

-- grants
SELECT is((SELECT count(*)::int FROM unnest(ARRAY['journal_entries','journal_entry_lines','ledger_history']) t,
  unnest(ARRAY['anon','authenticated','service_role']) r, unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE']) p
  WHERE has_table_privilege(r, t, p)), 0, 'no client role and no service role can write the ledger tables');
SELECT is((SELECT count(*)::int FROM pg_policies WHERE tablename IN ('journal_entries','journal_entry_lines') AND cmd <> 'SELECT' AND NOT roles = '{anon}'), 0, 'no write policy stays');
SET LOCAL role TO authenticated;
SELECT ok((SELECT count(*) FROM journal_entries WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1') = 3, 'the owner still reads the entries');
SELECT ok((SELECT count(*) FROM journal_entry_lines) = 6, 'the owner still reads the lines');
SELECT throws_ok($$INSERT INTO journal_entries (restaurant_id, entry_number, entry_date, description) VALUES ('88000000-0000-0000-0000-0000000000a1','X-1','2026-03-05','x')$$, '42501', NULL, 'a client cannot insert an entry');
SELECT throws_ok($$UPDATE journal_entries SET description='x' WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1'$$, '42501', NULL, 'a client cannot update an entry');
SELECT throws_ok($$DELETE FROM journal_entry_lines$$, '42501', NULL, 'a client cannot delete a line');
SELECT pg_temp.act_as(3);
SELECT is((SELECT count(*)::int FROM journal_entries) + (SELECT count(*)::int FROM journal_entry_lines), 0, 'a staff member reads no entry and no line');
SELECT pg_temp.act_as(1);
RESET role;
SET LOCAL role TO service_role;
SELECT throws_ok($$DELETE FROM journal_entries WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1'$$, '42501', NULL, 'the service role cannot delete an entry');
RESET role;
SET LOCAL role TO postgres;

-- C14: cascade
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES ('88000000-0000-0000-0000-0000000000a1','tips_payable','88000000-0000-0000-0000-00000000ac03');
UPDATE connected_banks SET ledger_account_id='88000000-0000-0000-0000-00000000ac01' WHERE id='88000000-0000-0000-0000-0000000000c1';
SELECT throws_ok($t$DO $d$ BEGIN DELETE FROM chart_of_accounts WHERE id='88000000-0000-0000-0000-00000000ac02'; SET CONSTRAINTS ALL IMMEDIATE; END $d$$t$, '23503', NULL, 'an account with posted lines cannot be deleted');
SELECT lives_ok($t$DO $d$ BEGIN DELETE FROM restaurants WHERE id='88000000-0000-0000-0000-0000000000a1'; SET CONSTRAINTS ALL IMMEDIATE; END $d$$t$, 'a restaurant with a ledger can be deleted');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1') + (SELECT count(*)::int FROM journal_entries WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1') + (SELECT count(*)::int FROM journal_entry_lines WHERE account_id::text LIKE '88000000%'), 0, 'the cascade deletes the ledger and the history');

SELECT * FROM finish();
ROLLBACK;
