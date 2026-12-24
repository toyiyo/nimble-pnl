-- Tests for the ledger check and the repair.
-- Design: docs/accounting/packages/01-ledger.md. Invented data only.
BEGIN;
SELECT plan(30);
SET LOCAL role TO postgres;
-- u('101') is the test id 8e000000-0000-0000-0000-000000000101.
CREATE FUNCTION pg_temp.u(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('8e000000-0000-0000-0000-' || lpad(k, 12, '0'))::uuid $$;

INSERT INTO auth.users (id, email) VALUES
  (pg_temp.u('1'), 'owner-8e@example.com'), (pg_temp.u('2'), 'outsider-8e@example.com'), (pg_temp.u('3'), 'staff-8e@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.u('a1'), 'Ledger Test A 8e', 'America/Chicago'), (pg_temp.u('b1'), 'Ledger Test B 8e', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  (pg_temp.u('1'), pg_temp.u('a1'), 'owner'), (pg_temp.u('2'), pg_temp.u('b1'), 'owner'), (pg_temp.u('3'), pg_temp.u('a1'), 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.u('ac01'), pg_temp.u('a1'), '1000', 'Cash', 'asset', 'cash', 'debit'),
  (pg_temp.u('ac02'), pg_temp.u('a1'), '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  (pg_temp.u('ac03'), pg_temp.u('a1'), '3000', 'Owner Equity', 'equity', 'owners_equity', 'credit'),
  (pg_temp.u('ac06'), pg_temp.u('a1'), '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.u('ac07'), pg_temp.u('a1'), '6010', 'Repairs', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.u('ac08'), pg_temp.u('a1'), '6020', 'Cleaning', 'expense', 'operating_expenses', 'debit');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  (pg_temp.u('a1'), '2020-01-01', '2020-01-31', true, now());
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  (pg_temp.u('c1'), pg_temp.u('a1'), 'fa_8e_1', 'Test Bank One', NULL),
  (pg_temp.u('c2'), pg_temp.u('a1'), 'fa_8e_2', 'Test Bank Two', pg_temp.u('ac02'));

-- One bank line. c1 posts to account 1000. c2 posts to its own account 1021.
CREATE FUNCTION pg_temp.txn(k text, bank text, ts timestamptz, amt numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description)
  VALUES (pg_temp.u(k), pg_temp.u('a1'), pg_temp.u(bank), 't8e_' || k, ts, amt, 'Test line ' || k) $$;
-- Debits minus credits of one account, over ALL entries.
CREATE FUNCTION pg_temp.bal(acct text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = pg_temp.u(acct) $$;
CREATE FUNCTION pg_temp.active(k text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries WHERE reference_id = pg_temp.u(k)
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.login(k text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    CASE WHEN k = 'anon' THEN '{"role":"anon"}' WHEN k = 'service' THEN '{"role":"service_role"}'
         ELSE json_build_object('sub', pg_temp.u(k), 'role', 'authenticated')::text END, true) $$;
CREATE FUNCTION pg_temp.month(p_closed boolean) RETURNS void LANGUAGE sql AS $$
  UPDATE fiscal_periods SET is_closed = p_closed WHERE restaurant_id = pg_temp.u('a1') $$;
-- The error code of a statement, or 'none'.
CREATE FUNCTION pg_temp.err(q text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE q;
  RETURN 'none';
EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
END $$;
SELECT pg_temp.login('1');

SELECT pg_temp.txn('1' || lpad(n::text, 2, '0'), 'c1', '2026-03-05 12:00:00+00', -10) FROM generate_series(1, 15) n;
SELECT pg_temp.txn('190', 'c1', '2020-01-15 12:00:00+00', -30);
SELECT pg_temp.txn('201', 'c2', '2026-03-05 12:00:00+00', 10);
SELECT pg_temp.txn('202', 'c1', '2026-03-05 12:00:00+00', 0);

-- An entry of the older writers. d6, d7: debits. c1: the credit on Cash.
CREATE FUNCTION pg_temp.old(k text, p_txn text, d6 numeric, d7 numeric, c1 numeric, p_type text DEFAULT 'bank_transaction') RETURNS void LANGUAGE sql AS $$
  INSERT INTO journal_entries (id, restaurant_id, entry_number, entry_date, description, reference_type, reference_id, total_debit, total_credit)
  VALUES (pg_temp.u(k), pg_temp.u('a1'), 'BANK-' || k, '2026-03-05', 'Old ' || k, p_type, pg_temp.u(p_txn), c1, c1);
  INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount)
  SELECT pg_temp.u(k), a, greatest(d, 0), greatest(-d, 0) FROM (VALUES (pg_temp.u('ac06'), d6), (pg_temp.u('ac07'), d7), (pg_temp.u('ac01'), -c1)) v(a, d) WHERE d <> 0; $$;
SET LOCAL session_replication_role = replica;
UPDATE bank_transactions SET is_categorized = true, category_id = pg_temp.u('ac06')
WHERE id IN (SELECT pg_temp.u(k) FROM unnest(ARRAY['101','102','103','104','105','109','110','190','202']) k);
-- 101 is correct. 102 has no entry.
SELECT pg_temp.old('e101', '101', 10, 0, 10);
-- 103: the entry does not balance.
SELECT pg_temp.old('e103', '103', 9.99, 0, 10);
-- 104: an entry on Repairs and a reclassification entry to Supplies.
SELECT pg_temp.old('e104', '104', 0, 10, 10);
SELECT pg_temp.old('f104', 'f999', 10, -10, 0, 'reclassification');
INSERT INTO transaction_reclassifications (restaurant_id, bank_transaction_id, original_category_id, new_category_id, reclass_journal_entry_id)
VALUES (pg_temp.u('a1'), pg_temp.u('104'), pg_temp.u('ac07'), pg_temp.u('ac06'), pg_temp.u('f104'));
-- 105: the connector changed the category and wrote no entry.
SELECT pg_temp.old('e105', '105', 0, 10, 10);
-- 106: no category, but an entry (an older split undo).
SELECT pg_temp.old('e106', '106', 10, 0, 10);
-- 888: the bank line is gone.
SELECT pg_temp.old('e888', '888', 10, 0, 10);
-- 107: a split with no entry. 108: a manual entry that does not balance.
UPDATE bank_transactions SET is_categorized = true, is_split = true WHERE id = pg_temp.u('107');
INSERT INTO bank_transaction_splits (transaction_id, category_id, amount) VALUES (pg_temp.u('107'), pg_temp.u('ac06'), 4), (pg_temp.u('107'), pg_temp.u('ac07'), 6);
SELECT pg_temp.old('e777', '777', 7, 0, 8, 'manual_entry');
-- 666: an adjustment that the bank sync posted.
SELECT pg_temp.old('e666', '666', 5, 0, 5, 'reconciliation_adjustment');
-- 109: reconciled, no entry. 110: an inactive category, no entry.
UPDATE bank_transactions SET is_reconciled = true WHERE id = pg_temp.u('109');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance, is_active)
VALUES (pg_temp.u('ac09'), pg_temp.u('a1'), '6099', 'Old Category', 'expense', 'operating_expenses', 'debit', false);
UPDATE bank_transactions SET category_id = pg_temp.u('ac09') WHERE id = pg_temp.u('110');
SET LOCAL session_replication_role = origin;
-- 111 and 201 are a transfer. 112 comes from the current writer.
SELECT mark_as_transfer(pg_temp.u('111'), pg_temp.u('201'));
SELECT categorize_bank_transaction(pg_temp.u('112'), pg_temp.u('ac06'));
SELECT categorize_bank_transaction(pg_temp.u('112'), pg_temp.u('ac07'));

CREATE FUNCTION pg_temp.report() RETURNS TABLE (issue text, k text) LANGUAGE sql AS $$
  SELECT c.issue, ltrim(right(COALESCE(c.bank_transaction_id, c.journal_entry_id)::text, 12), '0') FROM get_ledger_check(pg_temp.u('a1')) c $$;
SELECT results_eq($$SELECT issue, k FROM pg_temp.report() ORDER BY issue, k$$, $$VALUES
  ('automatic_adjustment'::text, 'e666'::text), ('bank_line_gone', 'e888'), ('category_differs', '105'), ('entry_without_category', '106'),
  ('more_than_one_entry', '104'), ('no_entry', '102'), ('no_entry', '107'), ('no_entry', '109'), ('no_entry', '110'), ('no_entry', '190'),
  ('not_balanced', '103'), ('not_balanced', 'e777')$$, 'the check lists each fault, and it does not list a correct line or a transfer');

-- preview
CREATE FUNCTION pg_temp.rows() RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_agg(to_jsonb(c)) FROM get_ledger_check(pg_temp.u('a1')) c $$;
CREATE TEMP TABLE snapshot AS SELECT (SELECT count(*) FROM journal_entries) e, (SELECT count(*) FROM journal_entry_lines) l, (SELECT count(*) FROM ledger_history) h,
  (SELECT md5(string_agg(t::text, '' ORDER BY t.id)) FROM bank_transactions t) b, (SELECT md5(string_agg(t::text, '' ORDER BY t.id)) FROM chart_of_accounts t) a;
SELECT results_eq($$SELECT ltrim(right(COALESCE(bank_transaction_id, journal_entry_id)::text, 12), '0') k, action, result FROM repair_ledger(pg_temp.u('a1'), pg_temp.rows()) ORDER BY 1$$, $$VALUES
  ('102'::text, 'post'::text, 'preview'::text), ('103', 'replace', 'preview'), ('104', 'replace', 'preview'), ('105', 'replace', 'preview'), ('106', 'reverse', 'preview'),
  ('107', 'post', 'preview'), ('109', 'needs_person', 'preview'), ('110', 'needs_person', 'preview'), ('190', 'closed_month', 'preview'), ('e666', 'needs_person', 'preview'), ('e777', 'needs_person', 'preview'), ('e888', 'reverse', 'preview')$$, 'the preview shows one action for each row');
SELECT results_eq($$SELECT (SELECT count(*) FROM journal_entries) e, (SELECT count(*) FROM journal_entry_lines) l, (SELECT count(*) FROM ledger_history) h,
  (SELECT md5(string_agg(t::text, '' ORDER BY t.id)) FROM bank_transactions t) b, (SELECT md5(string_agg(t::text, '' ORDER BY t.id)) FROM chart_of_accounts t) a$$, 'SELECT * FROM snapshot', 'the preview changes nothing');
SELECT is((SELECT lines FROM repair_ledger(pg_temp.u('a1'), pg_temp.rows()) WHERE bank_transaction_id = pg_temp.u('107'))->0->>'debit', '4.00', 'the preview shows the lines');
SELECT is((SELECT count(*)::int FROM repair_ledger(pg_temp.u('a1'), jsonb_build_array(jsonb_build_object('issue', 'no_entry', 'bank_transaction_id', pg_temp.u('101'))))), 0, 'a row that the check does not list is ignored');
SELECT is((SELECT count(*)::int FROM repair_ledger(pg_temp.u('a1'), pg_temp.rows(), NULL)), 12, 'a NULL confirm is a preview');
SELECT is((SELECT e FROM snapshot), (SELECT count(*) FROM journal_entries), 'a NULL confirm changes nothing');

-- confirm
SELECT is(pg_temp.err($$SELECT * FROM repair_ledger(pg_temp.u('a1'), pg_temp.rows(), true)$$), 'LG043', 'a confirm needs the token of a preview');
CREATE TEMP TABLE token AS SELECT max(preview_token) AS t FROM repair_ledger(pg_temp.u('a1'), pg_temp.rows());
UPDATE bank_transaction_splits SET segment_id = NULL, amount = amount + CASE WHEN amount = 4 THEN 1 ELSE -1 END WHERE transaction_id = pg_temp.u('107');
SELECT is(pg_temp.err($$SELECT * FROM repair_ledger(pg_temp.u('a1'), pg_temp.rows(), true, (SELECT t FROM token))$$), 'LG043', 'a stale preview is refused');
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES (pg_temp.u('5e1'), pg_temp.u('a1'), 'Brand One');
UPDATE bank_transaction_splits SET amount = CASE WHEN amount = 5 AND category_id = pg_temp.u('ac06') THEN 4 ELSE 6 END, segment_id = pg_temp.u('5e1') WHERE transaction_id = pg_temp.u('107');
CREATE FUNCTION pg_temp.confirm() RETURNS SETOF text LANGUAGE sql AS $$
  SELECT result FROM repair_ledger(pg_temp.u('a1'), pg_temp.rows(), true, (SELECT max(preview_token) FROM repair_ledger(pg_temp.u('a1'), pg_temp.rows()))) $$;
SELECT is((SELECT count(*)::int FROM pg_temp.confirm() result WHERE result = 'done'), 7, 'confirm fixes seven rows');
SELECT is((SELECT count(*)::int FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id WHERE e.reference_id = pg_temp.u('107') AND l.segment_id = pg_temp.u('5e1')), 2, 'the repair keeps the brand of each split part');
SELECT results_eq($$SELECT issue, k FROM pg_temp.report() ORDER BY issue, k$$, $$VALUES ('automatic_adjustment'::text, 'e666'::text), ('no_entry', '109'), ('no_entry', '110'), ('no_entry', '190'), ('not_balanced', 'e777')$$, 'only the rows that need a person or an open month stay');
SELECT results_eq($$SELECT pg_temp.active('102'), pg_temp.active('103'), pg_temp.active('104'), pg_temp.active('105'), pg_temp.active('106'), pg_temp.active('107'), pg_temp.active('888')$$, $$VALUES (1, 1, 1, 1, 0, 1, 0)$$, 'each line has the correct number of active entries');
-- Supplies: 101, 102, 103, 104, 105 at 10, 107 at 4, the manual 7, the adjustment 5. Repairs: 107 at 6, 112 at 10.
SELECT results_eq($$SELECT pg_temp.bal('ac06'), pg_temp.bal('ac07')$$, $$VALUES (66.00, 16.00)$$, 'the net balances are correct');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id = pg_temp.u('a1') AND is_active AND current_balance <> compute_account_balance(id)), 0, 'the cached account balances are current');
SELECT ok((SELECT count(*) > 0 FROM ledger_history WHERE restaurant_id = pg_temp.u('a1') AND event_type = 'repaired'), 'the history shows the repair');
SELECT lives_ok($$SET CONSTRAINTS ALL IMMEDIATE$$, 'the repaired entries pass the commit check');
SELECT is((SELECT count(*)::int FROM pg_temp.confirm() result WHERE result = 'done'), 0, 'a second run does nothing');

-- access: owners only
SELECT pg_temp.login('2');
SELECT is(pg_temp.err(q), '42501', 'a user of a different restaurant is refused: ' || q) FROM (VALUES
  ($q$SELECT * FROM get_ledger_check(pg_temp.u('a1'))$q$),
  ($q$SELECT * FROM repair_ledger(pg_temp.u('a1'), '[]')$q$),
  ($q$SELECT * FROM repair_ledger(pg_temp.u('a1'), '[]', true)$q$)) AS s(q);
SELECT pg_temp.login('3');
SELECT is(pg_temp.err(q), '42501', 'a staff member is refused: ' || q) FROM (VALUES
  ($q$SELECT * FROM get_ledger_check(pg_temp.u('a1'))$q$),
  ($q$SELECT * FROM repair_ledger(pg_temp.u('a1'), '[]')$q$),
  ($q$SELECT * FROM repair_ledger(pg_temp.u('a1'), '[]', true)$q$)) AS s(q);
SELECT pg_temp.login('anon');
SELECT is(pg_temp.err(q), '42501', 'an anonymous caller is refused: ' || q) FROM (VALUES
  ($q$SELECT * FROM get_ledger_check(pg_temp.u('a1'))$q$),
  ($q$SELECT * FROM repair_ledger(pg_temp.u('a1'), '[]')$q$),
  ($q$SELECT * FROM repair_ledger(pg_temp.u('a1'), '[]', true)$q$)) AS s(q);
SELECT pg_temp.login('1');

UPDATE user_restaurants SET role = 'manager' WHERE user_id = pg_temp.u('3');
SELECT pg_temp.login('3');
SELECT is(pg_temp.err($$SELECT * FROM get_ledger_check(pg_temp.u('a1'))$$), '42501', 'a manager is refused: the check is for owners');
SELECT is((SELECT count(*)::int FROM unnest(ARRAY[
  'get_ledger_check(uuid)',
  'repair_ledger(uuid,jsonb,boolean,text)']) f WHERE has_function_privilege('anon', f, 'execute')), 0, 'the anonymous role cannot execute these functions');
SELECT is(to_regprocedure('backfill_bank_transaction_journal_entries()')::text, NULL, 'the repair replaces the old backfill function');

SELECT * FROM finish();
ROLLBACK;
