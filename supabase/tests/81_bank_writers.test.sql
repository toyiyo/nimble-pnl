-- Tests for each function that posts a bank line.
-- Design: docs/accounting/packages/01-ledger.md. Invented data only.
BEGIN;
SELECT plan(88);
SET LOCAL role TO postgres;
-- u('101') is the test id 8a000000-0000-0000-0000-000000000101.
CREATE FUNCTION pg_temp.u(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('8a000000-0000-0000-0000-' || lpad(k, 12, '0'))::uuid $$;

INSERT INTO auth.users (id, email) VALUES
  (pg_temp.u('1'), 'owner-8a@example.com'), (pg_temp.u('2'), 'outsider-8a@example.com'), (pg_temp.u('3'), 'staff-8a@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.u('a1'), 'Ledger Test A 8a', 'America/Chicago'), (pg_temp.u('b1'), 'Ledger Test B 8a', 'America/Chicago');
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
  (pg_temp.u('c1'), pg_temp.u('a1'), 'fa_8a_1', 'Test Bank One', NULL),
  (pg_temp.u('c2'), pg_temp.u('a1'), 'fa_8a_2', 'Test Bank Two', pg_temp.u('ac02'));

-- One bank line. c1 posts to account 1000. c2 posts to its own account 1021.
CREATE FUNCTION pg_temp.txn(k text, bank text, ts timestamptz, amt numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description)
  VALUES (pg_temp.u(k), pg_temp.u('a1'), pg_temp.u(bank), 't8a_' || k, ts, amt, 'Test line ' || k) $$;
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

SELECT pg_temp.txn('101', 'c1', '2026-03-02 03:30:00+00', -100);
SELECT pg_temp.txn('102', 'c1', '2026-03-02 03:30:00+00', -100);
SELECT pg_temp.txn('103', 'c1', '2020-01-15 12:00:00+00', -30);
SELECT pg_temp.txn('104', 'c2', '2026-03-05 12:00:00+00', 80);
SELECT pg_temp.txn('105', 'c1', '2026-03-07 12:00:00+00', -40);
SELECT pg_temp.txn('106', 'c2', '2026-03-08 12:00:00+00', 40);
SELECT pg_temp.txn('107', 'c2', '2020-01-16 12:00:00+00', 30);
SELECT pg_temp.txn('109', 'c1', '2026-03-09 12:00:00+00', -10);

-- categorize, five arguments
SELECT is(categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac06'))->>'success', 'true', 'the page categorizes a line');
SELECT is(pg_temp.bal('ac06'), 100.00, 'the category has the amount');
SELECT is(categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac07'))->>'is_reclassification', 'true', 'the page changes the category');
SELECT results_eq($$SELECT pg_temp.bal('ac06'), pg_temp.bal('ac07'), pg_temp.bal('ac01')$$, $$VALUES (0.00, 100.00, -100.00)$$, 'only the new category has the amount');
SELECT is(pg_temp.active('101'), 1, 'the line has one active entry');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id = pg_temp.u('a1') AND reference_type = 'reclassification'), 0, 'a category change writes no reclassification entry');
SELECT is((SELECT count(*)::int FROM transaction_reclassifications WHERE bank_transaction_id = pg_temp.u('101')), 1, 'the category change stays in the change list');
SELECT is((SELECT count(*)::int FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.reference_id = pg_temp.u('101')), 6, 'the original, the reversal and the new entry all stay');

-- split
SELECT is(split_bank_transaction(pg_temp.u('101'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 60), jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 40)))->>'success', 'true', 'a split posts');
SELECT results_eq($$SELECT pg_temp.bal('ac06'), pg_temp.bal('ac07'), pg_temp.bal('ac08'), pg_temp.bal('ac01')$$, $$VALUES (60.00, 0.00, 40.00, -100.00)$$, 'the split has the correct net balance');
SELECT is((SELECT entry_date FROM journal_entries WHERE reference_id = pg_temp.u('101') AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), '2026-03-01'::date, 'a split uses the local date');
SELECT is((SELECT total_debit FROM journal_entries WHERE reference_id = pg_temp.u('101') AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 100.00, 'the header total is the amount');
SELECT is(pg_temp.err($$SELECT split_bank_transaction(pg_temp.u('101'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 60), jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 39.99)))$$), 'LG001', 'a split that is one cent short is refused');
SELECT is((SELECT sum(amount) FROM bank_transaction_splits WHERE transaction_id = pg_temp.u('101')), 100.00, 'the refused split changes nothing');
SELECT lives_ok($$SELECT split_bank_transaction(pg_temp.u('101'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 25), jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 75)))$$, 'a split can change');
SELECT results_eq($$SELECT pg_temp.bal('ac06'), pg_temp.bal('ac08')$$, $$VALUES (25.00, 75.00)$$, 'the new split replaces the old split');
SELECT lives_ok($$SELECT categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac06'))$$, 'a split line can get one category');
SELECT results_eq($$SELECT is_split, (SELECT count(*)::int FROM bank_transaction_splits WHERE transaction_id = pg_temp.u('101')), pg_temp.bal('ac06') FROM bank_transactions WHERE id = pg_temp.u('101')$$, $$VALUES (false, 0, 100.00)$$, 'the split rows are gone');
SELECT lives_ok($$SELECT categorize_bank_transaction_split(pg_temp.u('109'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac07'), 'amount', 4), jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 6)), pg_temp.u('a1'))$$, 'the older split function posts');
SELECT results_eq($$SELECT pg_temp.bal('ac07'), pg_temp.bal('ac08'), pg_temp.active('109')$$, $$VALUES (4.00, 6.00, 1)$$, 'the older split function has the correct net balance');

-- brands
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES (pg_temp.u('5e1'), pg_temp.u('a1'), 'Brand One'), (pg_temp.u('5e2'), pg_temp.u('a1'), 'Brand Two');
SELECT pg_temp.txn('130', 'c1', '2026-03-12 12:00:00+00', -50);
SELECT split_bank_transaction(pg_temp.u('130'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 20, 'segment_id', pg_temp.u('5e1')),
  jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 30, 'segment_id', pg_temp.u('5e2'))));
CREATE FUNCTION pg_temp.brands(k text) RETURNS TABLE (segment_id uuid, debit numeric, credit numeric) LANGUAGE sql AS $$
  SELECT l.segment_id, l.debit_amount, l.credit_amount FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE e.reference_id = pg_temp.u(k) AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL ORDER BY l.credit_amount, l.debit_amount $$;
SELECT results_eq($$SELECT * FROM pg_temp.brands('130')$$, $$VALUES (pg_temp.u('5e1'), 20.00, 0.00), (pg_temp.u('5e2'), 30.00, 0.00), (NULL::uuid, 0.00, 50.00)$$, 'two brands on one account stay two lines');
SELECT split_bank_transaction(pg_temp.u('130'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 30, 'description', 'x'), jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 20)));
SELECT results_eq($$SELECT segment_id, amount FROM bank_transaction_splits WHERE transaction_id = pg_temp.u('130') ORDER BY amount$$, $$VALUES (pg_temp.u('5e1'), 20.00), (pg_temp.u('5e2'), 30.00)$$, 'a caller that sends no brand keeps the brand of each part');
CREATE OR REPLACE FUNCTION public.resolve_segment(p_restaurant_id uuid, p_account_id uuid, p_transaction_id uuid DEFAULT NULL, p_rule_id uuid DEFAULT NULL,
  p_pos_system text DEFAULT NULL, p_item_name text DEFAULT NULL, p_pos_category text DEFAULT NULL) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN p_rule_id IS NOT NULL AND right(p_transaction_id::text, 3) = '112' THEN (SELECT id FROM ledger_segments WHERE restaurant_id = p_restaurant_id AND name = 'Brand One') WHEN p_transaction_id IS NOT NULL AND right(p_transaction_id::text, 3) IN ('130', '131') THEN right_seg.id END FROM (SELECT id FROM ledger_segments WHERE restaurant_id = p_restaurant_id AND name = 'Brand Two') right_seg $$;
SELECT pg_temp.txn('131', 'c1', '2026-03-12 12:00:00+00', -5);
SELECT categorize_bank_transaction(pg_temp.u('131'), pg_temp.u('ac08'));
SELECT results_eq($$SELECT * FROM pg_temp.brands('131')$$, $$VALUES (pg_temp.u('5e2'), 5.00, 0.00), (NULL::uuid, 0.00, 5.00)$$, 'a category line gets the brand of resolve_segment, and the bank line has none');
SELECT split_bank_transaction(pg_temp.u('130'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac08'), 'amount', 20), jsonb_build_object('category_id', pg_temp.u('ac07'), 'amount', 30)));
SELECT results_eq($$SELECT * FROM pg_temp.brands('130')$$, $$VALUES (pg_temp.u('5e1'), 20.00, 0.00), (pg_temp.u('5e2'), 30.00, 0.00), (NULL::uuid, 0.00, 50.00)$$, 'an explicit brand wins over resolve_segment');
SELECT uncategorize_bank_transaction(pg_temp.u('130')), uncategorize_bank_transaction(pg_temp.u('131'));

-- the connector and the page
SELECT is(bulk_categorize_bank_transactions(ARRAY[pg_temp.u('102')], pg_temp.u('ac06'), pg_temp.u('a1'), false, 'connector')->>'categorized_count', '1', 'the connector categorizes a line');
SELECT results_eq(
  $$SELECT e.entry_date, e.reference_type, l.account_id, l.debit_amount, l.credit_amount, l.description FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id WHERE e.reference_id = pg_temp.u('102') ORDER BY l.account_id$$,
  $$SELECT e.entry_date, e.reference_type, l.account_id, l.debit_amount, l.credit_amount, l.description FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id WHERE e.reference_id = pg_temp.u('101') AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL ORDER BY l.account_id$$,
  'the connector and the page produce the same entry');
SELECT is((SELECT entry_source FROM journal_entries WHERE reference_id = pg_temp.u('102')), 'connector', 'the entry shows its source');
SELECT is(bulk_categorize_bank_transactions(ARRAY[pg_temp.u('102')], pg_temp.u('ac07'), pg_temp.u('a1'))->>'reclassified_count', '1', 'a bulk change counts as a change');
SELECT is(pg_temp.active('102'), 1, 'a bulk change leaves one active entry');

-- categorize, three arguments
SELECT lives_ok($$SELECT categorize_bank_transaction(pg_temp.u('104'), pg_temp.u('ac08'), pg_temp.u('a1'))$$, 'the three-argument function posts');
SELECT is(pg_temp.bal('ac02'), 80.00, 'it uses the account that is linked to the bank');
SELECT lives_ok($$SELECT categorize_bank_transaction(pg_temp.u('104'), pg_temp.u('ac07'), pg_temp.u('a1'))$$, 'the three-argument function can change the category');
SELECT is(pg_temp.active('104'), 1, 'it leaves one active entry');
SELECT throws_ok($$SELECT categorize_bank_transaction(pg_temp.u('109'), pg_temp.u('ac07'), pg_temp.u('a1'))$$, 'P0001', NULL, 'the three-argument function refuses a split line');

-- transfer
SELECT is(pg_temp.err($$SELECT mark_as_transfer(pg_temp.u('105'), pg_temp.u('104'))$$), 'P0001', 'two amounts that differ are not a transfer');
UPDATE bank_transactions SET is_reconciled = true WHERE id = pg_temp.u('106');
SELECT is(pg_temp.err($$SELECT mark_as_transfer(pg_temp.u('105'), pg_temp.u('106'))$$), 'LG042', 'a reconciled line cannot become a transfer');
UPDATE bank_transactions SET is_reconciled = false WHERE id = pg_temp.u('106');
SELECT is(pg_temp.err($$SELECT mark_as_transfer(pg_temp.u('105'), pg_temp.u('105'))$$), 'P0001', 'one line is not a transfer');
SELECT lives_ok($$SELECT categorize_bank_transaction(pg_temp.u('106'), pg_temp.u('ac06'))$$, 'one side has a category first');
CREATE TEMP TABLE before_transfer AS SELECT pg_temp.bal('ac01') AS b1, pg_temp.bal('ac02') AS b2, pg_temp.bal('ac06') AS b6;
SELECT lives_ok($$SELECT mark_as_transfer(pg_temp.u('106'), pg_temp.u('105'))$$, 'a transfer posts');
SELECT results_eq($$SELECT pg_temp.bal('ac01') - b1, pg_temp.bal('ac02') - b2, pg_temp.bal('ac06') - b6 FROM before_transfer$$, $$VALUES (-40.00, 0.00, 40.00)$$, 'the transfer moves 40 between the two bank accounts, and the category is gone');
SELECT results_eq($$SELECT reference_type, entry_date FROM journal_entries WHERE reference_id IN (pg_temp.u('105'), pg_temp.u('106')) AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL$$, $$VALUES ('bank_transfer', '2026-03-08'::date)$$, 'the pair has one entry');
SELECT results_eq($$SELECT status::text, is_transfer, is_categorized, category_id, transfer_pair_id FROM bank_transactions WHERE id = pg_temp.u('106')$$, $$SELECT 'posted', true, true, NULL::uuid, pg_temp.u('105')$$, 'the line shows the transfer, and its status does not change');
SELECT is(pg_temp.err($$SELECT mark_as_transfer(pg_temp.u('105'), pg_temp.u('106'))$$), 'LG042', 'a line of an active transfer is refused');
SELECT pg_temp.txn('120', 'c1', '2026-03-07 12:00:00+00', -12), pg_temp.txn('121', 'c1', '2026-03-07 12:00:00+00', 12);
SELECT is(pg_temp.err($$SELECT mark_as_transfer(pg_temp.u('120'), pg_temp.u('121'))$$), 'LG042', 'two lines on the same ledger account are refused');
SELECT is(pg_temp.err(format($q$SELECT post_bank_transaction_entry(pg_temp.u('106'), jsonb_build_array(jsonb_build_object('account_id', pg_temp.u('ac06'), 'credit', 40)), NULL, %L)$q$, src)), 'LG042', 'the source ' || src || ' cannot change a transfer') FROM (VALUES ('rule'), ('ai')) AS s(src);
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_type = 'bank_transfer' AND restaurant_id = pg_temp.u('a1')), 1, 'the refused calls add no entry');

-- the rule sweep
SELECT pg_temp.txn('110', 'c1', '2026-03-10 12:00:00+00', -10.01);
SELECT pg_temp.txn('111', 'c1', '2026-03-10 12:00:00+00', -0.02);
SELECT pg_temp.txn('112', 'c1', '2026-03-10 12:00:00+00', -3);
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, is_split_rule, split_categories, is_active, auto_apply)
SELECT pg_temp.u('a1'), 'Half and half', 'bank_transactions', 'Test line 110', 'exact', true, jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac06'), 'percentage', 50), jsonb_build_object('category_id', pg_temp.u('ac07'), 'percentage', 50)), true, true
UNION ALL SELECT pg_temp.u('a1'), 'Four parts', 'bank_transactions', 'Test line 111', 'exact', true, jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.u('ac06'), 'percentage', 25), jsonb_build_object('category_id', pg_temp.u('ac07'), 'percentage', 25),
  jsonb_build_object('category_id', pg_temp.u('ac08'), 'percentage', 25), jsonb_build_object('category_id', pg_temp.u('ac08'), 'percentage', 25)), true, true;
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, is_active, auto_apply)
SELECT pg_temp.u('a1'), 'Any test line', 'bank_transactions', 'Test line 10', 'starts_with', pg_temp.u('ac08'), true, true
UNION ALL SELECT pg_temp.u('a1'), 'Brand rule', 'bank_transactions', 'Test line 112', 'exact', pg_temp.u('ac07'), true, true;
SELECT lives_ok($$SELECT * FROM apply_rules_to_bank_transactions_internal(pg_temp.u('a1'), 100)$$, 'the rule sweep runs');
SELECT results_eq($$SELECT sum(l.debit_amount), sum(l.credit_amount), max(e.entry_source) FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id WHERE e.reference_id = pg_temp.u('110')$$, $$VALUES (10.01, 10.01, 'rule'::text)$$, 'a percentage split balances to the cent');
SELECT results_eq($$SELECT sum(l.debit_amount), sum(l.credit_amount), min(greatest(l.debit_amount, l.credit_amount)) > 0 FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id WHERE e.reference_id = pg_temp.u('111')$$, $$VALUES (0.02, 0.02, true)$$, 'a very small percentage split has no zero line');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_type = 'bank_transfer' AND restaurant_id = pg_temp.u('a1') AND reversed_by_entry_id IS NULL), 1, 'the rule sweep does not change a transfer');
SELECT is(pg_temp.active('103'), 0, 'the rule sweep does not post into a closed month');

SELECT results_eq($$SELECT l.segment_id FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id WHERE e.reference_id = pg_temp.u('112') AND l.account_id = pg_temp.u('ac07')$$, $$SELECT pg_temp.u('5e1')$$, 'the rule sweep sends the rule to resolve_segment');

-- a category with no entry
SELECT pg_temp.txn('140', 'c1', '2026-03-13 12:00:00+00', -9), pg_temp.txn('141', 'c1', '2026-03-13 12:00:00+00', -9);
UPDATE bank_transactions SET is_categorized = true, category_id = pg_temp.u('ac07') WHERE id IN (pg_temp.u('140'), pg_temp.u('141'));
SELECT categorize_bank_transaction(pg_temp.u('140'), pg_temp.u('ac07'));
SELECT categorize_bank_transaction(pg_temp.u('141'), pg_temp.u('ac07'), pg_temp.u('a1'));
SELECT results_eq($$SELECT pg_temp.active('140'), pg_temp.active('141')$$, $$VALUES (1, 1)$$, 'a save of the same category posts the missing entry');

-- one side of a transfer gets a category
UPDATE bank_transactions SET is_reconciled = true WHERE id = pg_temp.u('106');
SELECT is(pg_temp.err($$SELECT categorize_bank_transaction(pg_temp.u('105'), pg_temp.u('ac07'))$$), 'LG042', 'a transfer with a reconciled line does not change');
UPDATE bank_transactions SET is_reconciled = false WHERE id = pg_temp.u('106');
SELECT lives_ok($$SELECT categorize_bank_transaction(pg_temp.u('105'), pg_temp.u('ac07'))$$, 'one side of a transfer can get a category');
SELECT results_eq($$SELECT is_transfer, is_categorized, category_id FROM bank_transactions WHERE id IN (pg_temp.u('105'), pg_temp.u('106')) ORDER BY id$$, $$VALUES (false, true, pg_temp.u('ac07')), (false, false, NULL::uuid)$$, 'the other side goes back to For Review');
SELECT is((SELECT rules_evaluated_at FROM bank_transactions WHERE id = pg_temp.u('106')), '-infinity'::timestamptz, 'the rules see the other side again');

-- the closed month
SELECT throws_like($$SELECT categorize_bank_transaction(pg_temp.u('103'), pg_temp.u('ac06'))$$, 'Cannot categorize transaction in closed fiscal period%', 'categorize names the closed month');
SELECT is(pg_temp.err(q), 'LG002', 'a closed month refuses: ' || q) FROM (VALUES
  ($q$SELECT categorize_bank_transaction(pg_temp.u('103'), pg_temp.u('ac06'))$q$),
  ($q$SELECT categorize_bank_transaction(pg_temp.u('103'), pg_temp.u('ac06'), pg_temp.u('a1'))$q$),
  ($q$SELECT split_bank_transaction(pg_temp.u('103'), jsonb_build_array(jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 10), jsonb_build_object('category_id', pg_temp.u('ac07'), 'amount', 20)))$q$),
  ($q$SELECT categorize_bank_transaction_split(pg_temp.u('103'), jsonb_build_array(jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 10), jsonb_build_object('category_id', pg_temp.u('ac07'), 'amount', 20)), pg_temp.u('a1'))$q$),
  ($q$SELECT mark_as_transfer(pg_temp.u('103'), pg_temp.u('107'))$q$)) AS s(q);
SELECT is(bulk_categorize_bank_transactions(ARRAY[pg_temp.u('103')], pg_temp.u('ac06'), pg_temp.u('a1'))->'skipped'->0->>'reason', 'closed_period', 'a bulk call skips a closed month');
SELECT is(pg_temp.active('103') + pg_temp.active('107'), 0, 'the closed month has no new entry');

-- access
SELECT pg_temp.login('2');
SELECT is(pg_temp.err(q), '42501', 'a user of a different restaurant is refused: ' || q) FROM (VALUES
  ($q$SELECT categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac08'))$q$),
  ($q$SELECT categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac08'), pg_temp.u('a1'))$q$),
  ($q$SELECT split_bank_transaction(pg_temp.u('101'), jsonb_build_array(jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 100)))$q$),
  ($q$SELECT categorize_bank_transaction_split(pg_temp.u('101'), jsonb_build_array(jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 100)), pg_temp.u('a1'))$q$),
  ($q$SELECT mark_as_transfer(pg_temp.u('105'), pg_temp.u('106'))$q$),
  ($q$SELECT bulk_categorize_bank_transactions(ARRAY[pg_temp.u('101')], pg_temp.u('ac08'), pg_temp.u('a1'))$q$)) AS s(q);
SELECT pg_temp.login('3');
SELECT is(pg_temp.err(q), '42501', 'a staff member is refused: ' || q) FROM (VALUES
  ($q$SELECT categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac08'))$q$),
  ($q$SELECT categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac08'), pg_temp.u('a1'))$q$),
  ($q$SELECT split_bank_transaction(pg_temp.u('101'), jsonb_build_array(jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 100)))$q$),
  ($q$SELECT categorize_bank_transaction_split(pg_temp.u('101'), jsonb_build_array(jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 100)), pg_temp.u('a1'))$q$),
  ($q$SELECT mark_as_transfer(pg_temp.u('105'), pg_temp.u('106'))$q$),
  ($q$SELECT bulk_categorize_bank_transactions(ARRAY[pg_temp.u('101')], pg_temp.u('ac08'), pg_temp.u('a1'))$q$)) AS s(q);
SELECT pg_temp.login('anon');
SELECT is(pg_temp.err(q), '42501', 'an anonymous caller is refused: ' || q) FROM (VALUES
  ($q$SELECT categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac08'))$q$),
  ($q$SELECT categorize_bank_transaction(pg_temp.u('101'), pg_temp.u('ac08'), pg_temp.u('a1'))$q$),
  ($q$SELECT split_bank_transaction(pg_temp.u('101'), jsonb_build_array(jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 100)))$q$),
  ($q$SELECT categorize_bank_transaction_split(pg_temp.u('101'), jsonb_build_array(jsonb_build_object('category_id', pg_temp.u('ac06'), 'amount', 100)), pg_temp.u('a1'))$q$),
  ($q$SELECT mark_as_transfer(pg_temp.u('105'), pg_temp.u('106'))$q$),
  ($q$SELECT bulk_categorize_bank_transactions(ARRAY[pg_temp.u('101')], pg_temp.u('ac08'), pg_temp.u('a1'))$q$)) AS s(q);
SELECT pg_temp.login('1');

SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id = pg_temp.u('a1') AND current_balance <> compute_account_balance(id)), 0, 'the cached account balances are current');
SELECT ok((SELECT count(*) < 2500 FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'advisory'), 'the lock count of one transaction has a limit');
SELECT is((SELECT count(*)::int FROM (SELECT l.journal_entry_id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.restaurant_id = pg_temp.u('a1') GROUP BY 1 HAVING sum(l.debit_amount) <> sum(l.credit_amount)) x), 0, 'each entry balances');
SELECT is((SELECT count(*)::int FROM unnest(ARRAY[
  'categorize_bank_transaction(uuid,uuid,uuid)',
  'categorize_bank_transaction(uuid,uuid,text,text,uuid)',
  'categorize_bank_transaction_split(uuid,jsonb,uuid)',
  'split_bank_transaction(uuid,jsonb)',
  'mark_as_transfer(uuid,uuid)',
  'apply_rules_to_bank_transactions(uuid,integer,boolean)']) f WHERE has_function_privilege('anon', f, 'execute')), 0, 'the anonymous role cannot execute these functions');

SELECT * FROM finish();
ROLLBACK;
