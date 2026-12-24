-- Tests for each path that deletes, excludes or resets a bank line.
-- Design: docs/accounting/packages/01-ledger.md. Invented data only.
BEGIN;
SELECT plan(64);
SET LOCAL role TO postgres;
-- u('101') is the test id 8b000000-0000-0000-0000-000000000101.
CREATE FUNCTION pg_temp.u(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('8b000000-0000-0000-0000-' || lpad(k, 12, '0'))::uuid $$;

INSERT INTO auth.users (id, email) VALUES
  (pg_temp.u('1'), 'owner-8b@example.com'), (pg_temp.u('2'), 'outsider-8b@example.com'), (pg_temp.u('3'), 'staff-8b@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.u('a1'), 'Ledger Test A 8b', 'America/Chicago'), (pg_temp.u('b1'), 'Ledger Test B 8b', 'America/Chicago');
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
  (pg_temp.u('c1'), pg_temp.u('a1'), 'fa_8b_1', 'Test Bank One', NULL),
  (pg_temp.u('c2'), pg_temp.u('a1'), 'fa_8b_2', 'Test Bank Two', pg_temp.u('ac02'));

-- One bank line. c1 posts to account 1000. c2 posts to its own account 1021.
CREATE FUNCTION pg_temp.txn(k text, bank text, ts timestamptz, amt numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description)
  VALUES (pg_temp.u(k), pg_temp.u('a1'), pg_temp.u(bank), 't8b_' || k, ts, amt, 'Test line ' || k) $$;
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

SELECT pg_temp.txn('1' || lpad(n::text, 2, '0'), 'c1', '2026-03-05 12:00:00+00', -10) FROM generate_series(1, 14) n;
SELECT pg_temp.txn('190', 'c1', '2020-01-15 12:00:00+00', -30);
SELECT pg_temp.txn('201', 'c2', '2026-03-05 12:00:00+00', 10);
SELECT pg_temp.txn('202', 'c2', '2026-03-05 12:00:00+00', 10);
SELECT pg_temp.txn('203', 'c2', '2026-03-05 12:00:00+00', -70);
SELECT pg_temp.txn('204', 'c2', '2020-01-20 12:00:00+00', -5);
SELECT categorize_bank_transaction(id, pg_temp.u('ac06')) FROM bank_transactions
WHERE restaurant_id = pg_temp.u('a1') AND transaction_date > '2021-01-01' AND id NOT IN (pg_temp.u('108'), pg_temp.u('109'), pg_temp.u('201'), pg_temp.u('202'));
SELECT pg_temp.month(false);
SELECT categorize_bank_transaction(pg_temp.u('190'), pg_temp.u('ac08'));
SELECT categorize_bank_transaction(pg_temp.u('204'), pg_temp.u('ac08'));
SELECT pg_temp.month(true);
SELECT is(pg_temp.bal('ac06'), 190.00, 'the start balance is 12 lines of 10 and one line of 70');

-- the two delete functions
SELECT is(delete_bank_transaction(pg_temp.u('101'), pg_temp.u('a1'))->>'success', 'true', 'delete works');
SELECT is(pg_temp.bal('ac06'), 180.00, 'a delete reverses the entry');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id = pg_temp.u('101')), 2, 'the entry and its reversal stay');
SELECT is(bulk_delete_bank_transactions(ARRAY[pg_temp.u('102'), pg_temp.u('103')], pg_temp.u('a1'))->>'deleted_count', '2', 'bulk delete works');
SELECT is(pg_temp.bal('ac06'), 160.00, 'a bulk delete reverses each entry');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id = pg_temp.u('a1') AND current_balance <> compute_account_balance(id)), 0, 'the cached account balances are current');

-- a delete on the table, as a client
SET LOCAL role TO authenticated;
DELETE FROM bank_transactions WHERE id IN ('8b000000-0000-0000-0000-000000000104', '8b000000-0000-0000-0000-000000000105');
SET LOCAL role TO postgres;
SELECT is(pg_temp.bal('ac06'), 140.00, 'a direct delete reverses each entry');

-- an older reclassification entry
INSERT INTO journal_entries (id, restaurant_id, entry_number, entry_date, description, reference_type, reference_id, total_debit, total_credit)
VALUES (pg_temp.u('e1'), pg_temp.u('a1'), 'RECLASS-test', '2026-03-05', 'Reclassification', 'reclassification', gen_random_uuid(), 10, 10);
INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount) VALUES
  (pg_temp.u('e1'), pg_temp.u('ac07'), 10, 0), (pg_temp.u('e1'), pg_temp.u('ac06'), 0, 10);
INSERT INTO transaction_reclassifications (restaurant_id, bank_transaction_id, original_category_id, new_category_id, reclass_journal_entry_id)
VALUES (pg_temp.u('a1'), pg_temp.u('106'), pg_temp.u('ac06'), pg_temp.u('ac07'), pg_temp.u('e1'));
DELETE FROM bank_transactions WHERE id = pg_temp.u('106');
SELECT results_eq($$SELECT pg_temp.bal('ac06'), pg_temp.bal('ac07')$$, $$VALUES (130.00, 0.00)$$, 'a delete also reverses an older reclassification entry');

-- transfers
SELECT mark_as_transfer(pg_temp.u('108'), pg_temp.u('201'));
SELECT mark_as_transfer(pg_temp.u('109'), pg_temp.u('202'));
CREATE TEMP TABLE cash AS SELECT pg_temp.bal('ac01') AS c1, pg_temp.bal('ac02') AS c2;
SELECT is(delete_bank_transaction(pg_temp.u('108'), pg_temp.u('a1'))->>'success', 'true', 'one side of a transfer can be deleted');
SELECT results_eq($$SELECT pg_temp.bal('ac01') - c1, pg_temp.bal('ac02') - c2 FROM cash$$, $$VALUES (10.00, -10.00)$$, 'the delete reverses the transfer');
SELECT results_eq($$SELECT is_transfer, transfer_pair_id, is_categorized FROM bank_transactions WHERE id = pg_temp.u('201')$$, $$VALUES (false, NULL::uuid, false)$$, 'the other side goes back to For Review');
UPDATE bank_transactions SET rules_evaluated_at = now() WHERE id = pg_temp.u('202');
SELECT lives_ok($$DELETE FROM bank_transactions WHERE id = pg_temp.u('109')$$, 'one side of a transfer can be deleted directly');
SELECT results_eq($$SELECT is_transfer, transfer_pair_id, is_categorized FROM bank_transactions WHERE id = pg_temp.u('202')$$, $$VALUES (false, NULL::uuid, false)$$, 'a direct delete also frees the other side');
SELECT is((SELECT rules_evaluated_at FROM bank_transactions WHERE id = pg_temp.u('202')), '-infinity'::timestamptz, 'the rules see the other side after the delete');
SELECT pg_temp.txn('109', 'c1', '2026-03-05 12:00:00+00', -10);
SELECT mark_as_transfer(pg_temp.u('109'), pg_temp.u('202'));
SELECT lives_ok($$DELETE FROM bank_transactions WHERE id IN (pg_temp.u('109'), pg_temp.u('202'))$$, 'both sides of a transfer can be deleted in one statement');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id = pg_temp.u('a1') AND reference_type = 'bank_transfer' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 0, 'no transfer entry is active');

-- exclude and reset
SELECT is(exclude_bank_transaction(pg_temp.u('107'), 'Personal')->>'success', 'true', 'a categorized line can be excluded');
SELECT is(pg_temp.bal('ac06'), 120.00, 'the exclude reverses the entry');
SELECT results_eq($$SELECT is_categorized, category_id, excluded_reason FROM bank_transactions WHERE id = pg_temp.u('107')$$, $$VALUES (true, pg_temp.u('ac06'), 'Personal'::text)$$, 'the excluded line keeps its category, so an undo can post it again');
SELECT is(pg_temp.err($$SELECT uncategorize_bank_transaction(pg_temp.u('107'))$$), 'LG042', 'an excluded line has no category to undo');
SELECT is(pg_temp.err($$SELECT exclude_bank_transaction(pg_temp.u('110'), NULL)$$), 'P0001', 'an exclude needs a reason');
SELECT is(pg_temp.err($$SELECT exclude_bank_transaction(pg_temp.u('110'), '  ')$$), 'P0001', 'an empty reason is refused');
INSERT INTO pending_outflows (restaurant_id, vendor_name, payment_method, amount, issue_date, status, linked_bank_transaction_id)
VALUES (pg_temp.u('a1'), 'Test Vendor', 'ach', 10, '2026-03-04', 'cleared', pg_temp.u('110'));
SELECT is(pg_temp.err($$SELECT exclude_bank_transaction(pg_temp.u('110'), 'x')$$), 'LG042', 'a line with a matched expense is refused');
SELECT pg_temp.txn('115', 'c1', '2026-03-05 12:00:00+00', -10), pg_temp.txn('205', 'c2', '2026-03-05 12:00:00+00', 10);
SELECT mark_as_transfer(pg_temp.u('115'), pg_temp.u('205'));
SELECT is(pg_temp.err($$SELECT exclude_bank_transaction(pg_temp.u('205'), 'x')$$), 'LG042', 'a line of an active transfer is refused');
SELECT uncategorize_bank_transaction(pg_temp.u('115'));
SELECT split_bank_transaction(pg_temp.u('111'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac07'), 'amount', 3), jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 7)));
SELECT is(uncategorize_bank_transaction(pg_temp.u('111'))->>'success', 'true', 'a split can be undone');
SELECT is((SELECT rules_evaluated_at FROM bank_transactions WHERE id = pg_temp.u('111')), '-infinity'::timestamptz, 'the undo lets the rule sweep see the line again');
SELECT results_eq($$SELECT is_split, is_categorized, pg_temp.active('111'), pg_temp.bal('ac07'), (SELECT count(*)::int FROM bank_transaction_splits WHERE transaction_id = pg_temp.u('111')) FROM bank_transactions WHERE id = pg_temp.u('111')$$, $$VALUES (false, false, 0, 0.00, 0)$$, 'the undo reverses the entry and deletes the split rows');

-- the closed month
SELECT is(pg_temp.err(q), 'LG002', 'a closed month refuses: ' || q) FROM (VALUES
  ($q$SELECT delete_bank_transaction(pg_temp.u('190'), pg_temp.u('a1'))$q$),
  ($q$SELECT bulk_delete_bank_transactions(ARRAY[pg_temp.u('190'), pg_temp.u('112')], pg_temp.u('a1'))$q$),
  ($q$DELETE FROM bank_transactions WHERE id = pg_temp.u('190')$q$),
  ($q$SELECT exclude_bank_transaction(pg_temp.u('190'), 'x')$q$),
  ($q$SELECT uncategorize_bank_transaction(pg_temp.u('190'))$q$)) AS s(q);
SELECT throws_like($$SELECT delete_bank_transaction(pg_temp.u('190'), pg_temp.u('a1'))$$, 'Cannot delete a transaction in closed fiscal period%', 'the delete names the closed month');
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE id IN (pg_temp.u('190'), pg_temp.u('112'))), 2, 'a refused bulk delete deletes no line');

-- access
SELECT pg_temp.login('2');
SELECT is(pg_temp.err(q), '42501', 'a user of a different restaurant is refused: ' || q) FROM (VALUES
  ($q$SELECT delete_bank_transaction(pg_temp.u('112'), pg_temp.u('a1'))$q$),
  ($q$SELECT bulk_delete_bank_transactions(ARRAY[pg_temp.u('112')], pg_temp.u('a1'))$q$),
  ($q$SELECT exclude_bank_transaction(pg_temp.u('112'), 'x')$q$),
  ($q$SELECT uncategorize_bank_transaction(pg_temp.u('112'))$q$),
  ($q$SELECT delete_connected_bank_data(pg_temp.u('c2'))$q$)) AS s(q);
SELECT pg_temp.login('3');
SELECT is(pg_temp.err(q), '42501', 'a staff member is refused: ' || q) FROM (VALUES
  ($q$SELECT delete_bank_transaction(pg_temp.u('112'), pg_temp.u('a1'))$q$),
  ($q$SELECT bulk_delete_bank_transactions(ARRAY[pg_temp.u('112')], pg_temp.u('a1'))$q$),
  ($q$SELECT exclude_bank_transaction(pg_temp.u('112'), 'x')$q$),
  ($q$SELECT uncategorize_bank_transaction(pg_temp.u('112'))$q$),
  ($q$SELECT delete_connected_bank_data(pg_temp.u('c2'))$q$)) AS s(q);
SELECT pg_temp.login('anon');
SELECT is(pg_temp.err(q), '42501', 'an anonymous caller is refused: ' || q) FROM (VALUES
  ($q$SELECT delete_bank_transaction(pg_temp.u('112'), pg_temp.u('a1'))$q$),
  ($q$SELECT bulk_delete_bank_transactions(ARRAY[pg_temp.u('112')], pg_temp.u('a1'))$q$),
  ($q$SELECT exclude_bank_transaction(pg_temp.u('112'), 'x')$q$),
  ($q$SELECT uncategorize_bank_transaction(pg_temp.u('112'))$q$),
  ($q$SELECT delete_connected_bank_data(pg_temp.u('c2'))$q$)) AS s(q);
SELECT pg_temp.login('1');
SELECT is((SELECT count(*)::int FROM unnest(ARRAY[
  'delete_bank_transaction(uuid,uuid)',
  'bulk_delete_bank_transactions(uuid[],uuid)',
  'exclude_bank_transaction(uuid,text)',
  'uncategorize_bank_transaction(uuid)',
  'delete_connected_bank_data(uuid,integer)',
  'restore_deleted_transaction(uuid,uuid)',
  'permanently_delete_tombstone(uuid,uuid)']) f WHERE has_function_privilege('anon', f, 'execute')), 0, 'the anonymous role cannot execute these functions');

-- the bank disconnect
SELECT ok(NOT has_function_privilege('authenticated', 'delete_connected_bank_data(uuid,integer)', 'execute'), 'only the server can delete the data of a bank');
SELECT pg_temp.login('service');
SELECT is(delete_connected_bank_data(pg_temp.u('c2'), 1)->>'deleted', '1', 'the disconnect deletes one batch');
SELECT ok((delete_connected_bank_data(pg_temp.u('c2'), 100)->>'remaining')::int = 0, 'the next batch deletes the rest');
SELECT results_eq($$SELECT id FROM bank_transactions WHERE connected_bank_id = pg_temp.u('c2')$$, $$SELECT pg_temp.u('204')$$, 'a line in a closed month stays');
SELECT is(delete_connected_bank_data(pg_temp.u('c2'), 100)->>'kept_closed_month', '1', 'the result counts the lines that stay');
SELECT is(pg_temp.active('203'), 0, 'the disconnect reverses the entries');
SELECT is(pg_temp.active('204'), 1, 'the entry in the closed month stays');

-- the cascade
SELECT pg_temp.login('1');
SELECT is(pg_temp.err($$DELETE FROM connected_banks WHERE id = pg_temp.u('c2')$$), 'LG002', 'a bank with a line in a closed month cannot be deleted');
SELECT pg_temp.month(false);
SELECT lives_ok($$DELETE FROM connected_banks WHERE id = pg_temp.u('c1')$$, 'a bank can be deleted');
SELECT results_eq($$SELECT count(*)::int FROM bank_transactions WHERE connected_bank_id = pg_temp.u('c1')$$, $$VALUES (0)$$, 'the cascade deletes its lines');
SELECT results_eq($$SELECT pg_temp.bal('ac06'), pg_temp.bal('ac07'), pg_temp.bal('ac01'), pg_temp.bal('ac08')$$, $$VALUES (0.00, 0.00, 0.00, 5.00)$$, 'the cascade reverses each entry');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id = pg_temp.u('a1') AND current_balance <> compute_account_balance(id)), 0, 'the cached account balances are current after the cascade');
SELECT is((SELECT count(*)::int FROM bank_transactions bt WHERE bt.restaurant_id = pg_temp.u('a1') AND bt.connected_bank_id = pg_temp.u('c2')), 1, 'the other bank keeps its line');

SELECT * FROM finish();
ROLLBACK;
