-- A stored bank line follows its Stripe transaction.
-- Design: docs/superpowers/specs/2026-12-26-bank-feed-follow-design.md. Invented data only.
BEGIN;
SELECT plan(130);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('84f00000-0000-0000-0000-000000000001', 'feed-owner@example.com'),
  ('84f00000-0000-0000-0000-000000000002', 'feed-outsider@example.com'),
  ('84f00000-0000-0000-0000-000000000003', 'feed-staff@example.com'),
  ('84f00000-0000-0000-0000-000000000004', 'feed-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('84f00000-0000-0000-0000-0000000000a1', 'Feed Test A', 'America/Chicago'),
  ('84f00000-0000-0000-0000-0000000000b1', 'Feed Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('84f00000-0000-0000-0000-000000000001', '84f00000-0000-0000-0000-0000000000a1', 'owner'),
  ('84f00000-0000-0000-0000-000000000002', '84f00000-0000-0000-0000-0000000000b1', 'owner'),
  ('84f00000-0000-0000-0000-000000000003', '84f00000-0000-0000-0000-0000000000a1', 'staff'),
  ('84f00000-0000-0000-0000-000000000004', '84f00000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('84f00000-0000-0000-0000-00000000ac00', '84f00000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('84f00000-0000-0000-0000-00000000ac01', '84f00000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('84f00000-0000-0000-0000-00000000ac02', '84f00000-0000-0000-0000-0000000000a1', '1031', 'Test Savings', 'asset', 'cash', 'debit'),
  ('84f00000-0000-0000-0000-00000000ac06', '84f00000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('84f00000-0000-0000-0000-00000000ac07', '84f00000-0000-0000-0000-0000000000a1', '6100', 'Repairs', 'expense', 'operating_expenses', 'debit');
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES
  ('84f00000-0000-0000-0000-0000000000d1', '84f00000-0000-0000-0000-0000000000a1', 'Brand One');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('84f00000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31', true, now()),
  ('84f00000-0000-0000-0000-0000000000a1', '2026-02-01', '2026-02-28', false, NULL);
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, status, ledger_account_id) VALUES
  ('84f00000-0000-0000-0000-0000000000c1', '84f00000-0000-0000-0000-0000000000a1', 'fa_84f_1', 'Test Bank', '0001', 'connected', '84f00000-0000-0000-0000-00000000ac01'),
  ('84f00000-0000-0000-0000-0000000000c2', '84f00000-0000-0000-0000-0000000000a1', 'fa_84f_2', 'Test Bank', '0002', 'connected', '84f00000-0000-0000-0000-00000000ac02');

CREATE FUNCTION pg_temp.id(p_n text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('84f00000-0000-0000-0000-00000000' || lpad(p_n, 4, '0'))::uuid $$;
-- A Stripe transaction. The amount is in dollars here, and in cents in the object.
CREATE FUNCTION pg_temp.stripe(p_n text, p_status text, p_amount numeric, p_updated int DEFAULT 1) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', 'fctxn_84f_' || p_n, 'status', p_status, 'amount', (p_amount * 100)::int,
    'description', 'Test line ' || p_n, 'transacted_at', 1772700000, 'updated', p_updated,
    'status_transitions', jsonb_build_object(
      'posted_at', CASE WHEN p_status = 'posted' THEN floor(extract(epoch FROM now()))::bigint END,
      'void_at', CASE WHEN p_status = 'void' THEN floor(extract(epoch FROM now()))::bigint END)) $$;
CREATE FUNCTION pg_temp.line(p_n text, p_amount numeric, p_category text DEFAULT NULL, p_day date DEFAULT '2026-03-05',
  p_status text DEFAULT 'pending', p_bank text DEFAULT 'c1') RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, raw_data)
  VALUES (pg_temp.id(p_n), pg_temp.id('a1'), pg_temp.id(p_bank), 'fctxn_84f_' || p_n, (p_day::text || ' 12:00:00+00')::timestamptz,
          'Test line ' || p_n, p_amount, p_status::transaction_status_enum, pg_temp.stripe(p_n, p_status, p_amount));
  IF p_category IS NOT NULL THEN
    PERFORM categorize_bank_transaction(pg_temp.id(p_n), pg_temp.id(p_category));
  END IF;
  RETURN pg_temp.id(p_n);
END $$;
CREATE FUNCTION pg_temp.sign_in(p_n text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN p_n = 'service' THEN '{"role":"service_role"}'
    ELSE json_build_object('sub', pg_temp.id(p_n), 'role', 'authenticated')::text END, true) $$;
-- The sync runs as the service role. Returns the results that are not 0.
CREATE FUNCTION pg_temp.sync(VARIADIC p_txns jsonb[]) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb; v_claims text := current_setting('request.jwt.claims', true);
BEGIN
  PERFORM pg_temp.sign_in('service');
  v := apply_bank_feed_updates(pg_temp.id('a1'), pg_temp.id('c1'), to_jsonb(p_txns));
  PERFORM set_config('request.jwt.claims', v_claims, true);
  RETURN (SELECT COALESCE(jsonb_object_agg(key, value), '{}') FROM jsonb_each(v) WHERE value NOT IN ('0', '[]'));
END $$;
CREATE FUNCTION pg_temp.state(p_n text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', t.status, t.amount, CASE WHEN t.excluded_reason IS NOT NULL THEN 'excluded' END,
    (SELECT 'entry ' || string_agg((l.debit_amount - l.credit_amount)::text, ',' ORDER BY l.debit_amount - l.credit_amount)
     FROM ledger_bank_line_entries(t.restaurant_id, t.id, t.transfer_pair_id) e
     JOIN journal_entry_lines l ON l.journal_entry_id = e.entry_id))
  FROM bank_transactions t WHERE t.id = pg_temp.id(p_n) $$;
CREATE FUNCTION pg_temp.reason(p_n text) RETURNS text LANGUAGE sql AS $$
  SELECT reason FROM bank_feed_changes WHERE bank_transaction_id = pg_temp.id(p_n) $$;
CREATE FUNCTION pg_temp.review(p_n text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT x FROM jsonb_array_elements(get_bank_feed_changes(pg_temp.id('a1'))->'rows') x WHERE x->>'bank_transaction_id' = pg_temp.id(p_n)::text $$;
CREATE FUNCTION pg_temp.bal(p_n text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = pg_temp.id(p_n) $$;
-- All that a write can change. It proves that a second run writes nothing.
CREATE FUNCTION pg_temp.snapshot() RETURNS text LANGUAGE sql AS $$
  SELECT md5(concat_ws('|',
    (SELECT string_agg(t.id || t.xmin::text || t.ctid::text, ',' ORDER BY t.id) FROM bank_transactions t WHERE t.restaurant_id = pg_temp.id('a1')),
    (SELECT string_agg(c.bank_transaction_id || c.ctid::text, ',' ORDER BY c.bank_transaction_id) FROM bank_feed_changes c),
    (SELECT count(*) FROM journal_entries), (SELECT count(*) FROM ledger_history))) $$;
-- The change that the person sees on the screen.
CREATE FUNCTION pg_temp.accept(p_n text, p_split_key text DEFAULT 'now') RETURNS jsonb LANGUAGE sql AS $$
  SELECT accept_bank_feed_change(pg_temp.id(p_n), (SELECT new_status::text FROM bank_feed_changes WHERE bank_transaction_id = pg_temp.id(p_n)),
    (SELECT new_amount FROM bank_feed_changes WHERE bank_transaction_id = pg_temp.id(p_n)),
    CASE WHEN p_split_key = 'now' THEN bank_feed_split_key(pg_temp.id(p_n)) ELSE p_split_key END) $$;
CREATE FUNCTION pg_temp.dismiss(p_n text, p_undo boolean DEFAULT false) RETURNS void LANGUAGE sql AS $$
  SELECT dismiss_bank_feed_change(pg_temp.id(p_n), (SELECT new_status::text FROM bank_feed_changes WHERE bank_transaction_id = pg_temp.id(p_n)),
    (SELECT new_amount FROM bank_feed_changes WHERE bank_transaction_id = pg_temp.id(p_n)), p_undo) $$;
CREATE FUNCTION pg_temp.err(p_query text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_query;
  RETURN 'no error';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $$;
SELECT pg_temp.sign_in('1');

-- Facts: the same amount
SELECT pg_temp.line('0101', -70);
SELECT is(pg_temp.sync(pg_temp.stripe('0101', 'posted', -70, 2)), '{"updated":1}', 'a pending line follows to posted');
SELECT is(pg_temp.state('0101'), 'posted -70.00', 'the line is posted with the same amount');
SELECT is((SELECT posted_date FROM bank_transactions WHERE id = pg_temp.id('0101')), date_trunc('second', now()), 'the line has the date from status_transitions');
SELECT is((SELECT raw_data->>'updated' FROM bank_transactions WHERE id = pg_temp.id('0101')), '2', 'raw_data is the newest copy');
SELECT is(pg_temp.sync(pg_temp.stripe('0101', 'posted', -70, 9)), '{"unchanged":1}', 'a new "updated" alone is no change');
SELECT is((SELECT raw_data->>'updated' FROM bank_transactions WHERE id = pg_temp.id('0101')), '9', 'the line keeps the newest version of an equal copy');
CREATE TEMP TABLE snap AS SELECT pg_temp.snapshot() AS s;
SELECT is(pg_temp.sync(pg_temp.stripe('0101', 'posted', -70, 9)), '{"unchanged":1}', 'the same version again is no change');
SELECT is(pg_temp.snapshot(), (SELECT s FROM snap), 'a second run writes nothing');
SELECT is(pg_temp.sync(pg_temp.stripe('0101', 'pending', -70, 10)), '{"stale":1}', 'pending cannot replace posted');
SELECT is(pg_temp.sync(pg_temp.stripe('0101', 'posted', -99, 8)), '{"stale":1}', 'a slow run cannot bring a copy from between two equal copies');
SELECT is(pg_temp.state('0101'), 'posted -70.00', 'the line stays the same after the old copies');

-- A new amount
SELECT pg_temp.line('0102', -70, 'ac06');
UPDATE bank_transactions SET notes = 'my note' WHERE id = pg_temp.id('0102');
SELECT post_bank_transaction_entry(pg_temp.id('0102'), jsonb_build_array(jsonb_build_object(
  'account_id', pg_temp.id('ac06'), 'debit', 70, 'credit', 0, 'description', 'line text', 'segment_id', pg_temp.id('d1'))), 'entry text');
SELECT is(pg_temp.sync(pg_temp.stripe('0102', 'posted', -84.5, 2)), '{"reposted":1}', 'a new amount posts again');
SELECT is(pg_temp.state('0102'), 'posted -84.50 entry -84.50,84.50', 'one entry has the new amount');
SELECT is((SELECT jsonb_build_array(je.description, l.description, l.segment_id, je.entry_date) FROM ledger_bank_line_entries(pg_temp.id('a1'), pg_temp.id('0102')) e
           JOIN journal_entries je ON je.id = e.entry_id JOIN journal_entry_lines l ON l.journal_entry_id = je.id AND l.account_id = pg_temp.id('ac06')),
  jsonb_build_array('entry text', 'line text', pg_temp.id('d1'), '2026-03-05'), 'the entry keeps its texts, brand and date');
SELECT is((SELECT jsonb_build_array(category_id, is_categorized, notes) FROM bank_transactions WHERE id = pg_temp.id('0102')),
  jsonb_build_array(pg_temp.id('ac06'), true, 'my note'), 'the line keeps its category and note');
SELECT is(pg_temp.bal('ac06') || ' ' || pg_temp.bal('ac01'), '84.50 -84.50', 'the accounts have the new amount one time');
SELECT is((SELECT current_balance FROM chart_of_accounts WHERE id = pg_temp.id('ac06')), 84.50, 'the saved balance has the new amount');
UPDATE snap SET s = pg_temp.snapshot();
SELECT is(pg_temp.sync(pg_temp.stripe('0102', 'posted', -84.5, 2)), '{"unchanged":1}', 'the second run finds an equal line');
SELECT is(pg_temp.snapshot(), (SELECT s FROM snap), 'it writes nothing');
SELECT is((SELECT count(*)::int FROM transaction_reclassifications WHERE bank_transaction_id = pg_temp.id('0102')), 0, 'no category change is in the history');
SELECT is((SELECT new_values->>'step' FROM ledger_history WHERE entity_id = pg_temp.id('0102') AND event_type = 'bank_feed_changed'), 'amount', 'the history shows the change of the bank');
SELECT pg_temp.sync(pg_temp.stripe('0102', 'posted', 10, 3));
SELECT is(pg_temp.state('0102'), 'posted 10.00 entry -10.00,10.00', 'a change of the sign posts the opposite sides');
SELECT is(pg_temp.bal('ac01'), 10.00, 'the money comes in');
SELECT pg_temp.sync(pg_temp.stripe('0102', 'posted', 0, 4));
SELECT is(pg_temp.state('0102'), 'posted 0.00', 'an amount of 0 has no entry');
SELECT pg_temp.sync(pg_temp.stripe('0102', 'posted', -5, 5));
SELECT is(pg_temp.state('0102'), 'posted -5.00 entry -5.00,5.00', 'the category posts again after 0');
SELECT pg_temp.line('0103', -12);
SELECT is(pg_temp.sync(pg_temp.stripe('0103', 'pending', -13, 2)), '{"reposted":1}', 'an open line gets the new amount');
SELECT is(pg_temp.state('0103'), 'pending -13.00', 'it has no entry');

-- Void
SELECT pg_temp.line('0104', -30, 'ac07');
SELECT is(pg_temp.sync(pg_temp.stripe('0104', 'void', -30, 2)), '{"review":1}', 'a canceled line in the books waits for a person');
SELECT is(pg_temp.state('0104') || ' ' || (pg_temp.review('0104')->>'reason'), 'pending -30.00 entry -30.00,30.00 no_copy', 'its entry stays');
SELECT is(pg_temp.accept('0104')->>'action', 'excluded', 'the person takes it out');
SELECT is(pg_temp.state('0104'), 'void -30.00 excluded', 'it is excluded and has no entry');
SELECT is(pg_temp.bal('ac07'), 0.00, 'it is not a cost');
SELECT is((SELECT excluded_reason FROM bank_transactions WHERE id = pg_temp.id('0104')), 'The bank canceled this transaction (Stripe status: void)', 'the reason is clear');
SELECT is(pg_temp.err($$SELECT undo_exclude_bank_transaction(pg_temp.id('0104'))$$), 'LG042', 'a person cannot put it back in the books');
UPDATE snap SET s = pg_temp.snapshot();
SELECT is(pg_temp.sync(pg_temp.stripe('0104', 'void', -30, 2)), '{"unchanged":1}', 'a second run finds the line excluded');
SELECT is(pg_temp.snapshot(), (SELECT s FROM snap), 'it writes nothing');

-- The bank cancels a line, then posts it
SELECT is(pg_temp.sync(pg_temp.stripe('0104', 'posted', -31, 3)), '{"review":1}', 'a canceled line that returns needs a person');
SELECT is(pg_temp.state('0104') || ' ' || pg_temp.reason('0104'), 'posted -31.00 excluded returned', 'it stays excluded with the new facts');
UPDATE snap SET s = pg_temp.snapshot();
SELECT pg_temp.sync(pg_temp.stripe('0104', 'posted', -31, 3));
SELECT is(pg_temp.snapshot(), (SELECT s FROM snap), 'a second run writes nothing');
SELECT is(pg_temp.accept('0104'), '{"action":"restored","needs_category":false}', 'accept puts it back');
SELECT is(pg_temp.state('0104'), 'posted -31.00 entry -31.00,31.00', 'the entry has the final amount');
SELECT is(pg_temp.reason('0104'), NULL, 'the review row goes away');

-- Lines that a user excluded or deleted
SELECT pg_temp.line('0105', -40, 'ac06');
SELECT exclude_bank_transaction(pg_temp.id('0105'), 'Personal');
SELECT is(pg_temp.sync(pg_temp.stripe('0105', 'posted', -44, 2)), '{"updated":1}', 'an excluded line gets the facts');
SELECT is(pg_temp.state('0105'), 'posted -44.00 excluded', 'it stays excluded');
SELECT pg_temp.sync(pg_temp.stripe('0105', 'void', -44, 3));
SELECT is((SELECT excluded_reason FROM bank_transactions WHERE id = pg_temp.id('0105')), 'Personal', 'the reason of the user stays');
SELECT pg_temp.line('0106', -9);
DELETE FROM bank_transactions WHERE id = pg_temp.id('0106');
SELECT is(pg_temp.sync(pg_temp.stripe('0106', 'posted', -9, 2)), '{}', 'a deleted line stays deleted');

-- One line for each reason. The sync must not change the line.
SELECT pg_temp.line('0201', -20, NULL, '2026-02-10');
UPDATE fiscal_periods SET is_closed = true WHERE restaurant_id = pg_temp.id('a1') AND period_start = '2026-02-01';
SELECT pg_temp.line('0202', -21, 'ac06');
SET LOCAL session_replication_role = replica;
UPDATE bank_transactions SET is_reconciled = true WHERE id = pg_temp.id('0202');
SET LOCAL session_replication_role = origin;
SELECT pg_temp.line('0203', -22);
SELECT pg_temp.line('0213', 22, NULL, '2026-03-06', 'posted', 'c2');
SELECT mark_as_transfer(pg_temp.id('0203'), pg_temp.id('0213'));
SELECT pg_temp.line('0204', -23, 'ac06');
INSERT INTO pending_outflows (restaurant_id, vendor_name, category_id, payment_method, amount, issue_date, status, linked_bank_transaction_id)
VALUES (pg_temp.id('a1'), 'Invented Vendor', pg_temp.id('ac06'), 'ach', 23, '2026-03-01', 'cleared', pg_temp.id('0204'));
SELECT pg_temp.line('0205', -100);
SELECT split_bank_transaction(pg_temp.id('0205'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 60), jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 40)));
SELECT pg_temp.line('0206', -25, 'ac06');
UPDATE bank_transactions SET category_id = pg_temp.id('ac07') WHERE id = pg_temp.id('0206');
SELECT pg_temp.line('0207', -26, 'ac06', '2026-03-05', 'reconciled');
CREATE TEMP TABLE before AS SELECT t.id, pg_temp.state(right(t.id::text, 4)) AS state FROM bank_transactions t
  WHERE t.id BETWEEN pg_temp.id('0201') AND pg_temp.id('0299');
SELECT is(pg_temp.sync(pg_temp.stripe('0201', 'posted', -30, 2), pg_temp.stripe('0202', 'posted', -30, 2), pg_temp.stripe('0203', 'posted', -30, 2),
  pg_temp.stripe('0204', 'void', -23, 2), pg_temp.stripe('0205', 'posted', -120, 2), pg_temp.stripe('0206', 'posted', -30, 2), pg_temp.stripe('0207', 'posted', -30, 2)),
  '{"review":7}', 'seven blocked lines go to the review');
SELECT is((SELECT string_agg(right(bank_transaction_id::text, 4) || ' ' || reason, ', ' ORDER BY bank_transaction_id) FROM bank_feed_changes),
  '0201 closed_period, 0202 reconciled, 0203 transfer, 0204 expense_match, 0205 split, 0206 entry_differs, 0207 reconciled', 'each line has its reason');
SELECT is((SELECT count(*)::int FROM before b WHERE b.state IS DISTINCT FROM pg_temp.state(right(b.id::text, 4))), 0, 'no blocked line changes');
UPDATE snap SET s = pg_temp.snapshot();
SELECT pg_temp.sync(pg_temp.stripe('0201', 'posted', -30, 2), pg_temp.stripe('0205', 'posted', -120, 2));
SELECT is(pg_temp.snapshot(), (SELECT s FROM snap), 'a second run does not write the review rows again');
SELECT is((get_bank_feed_changes(pg_temp.id('a1'), 2)->>'total') || ' ' || jsonb_array_length(get_bank_feed_changes(pg_temp.id('a1'), 2)->'rows'), '7 2', 'the list has a limit and the full count');
SELECT is(pg_temp.review('0205') - 'bank_transaction_id' - 'split_key', '{"entry_date":"2026-03-05","description":"Test line 0205","bank_name":"Test Bank ••0001","amount":-100.00,"new_amount":-120.00,"new_status":"posted","step":"amount","reason":"split","detail":null,"can_accept":true,"copies":[]}', 'a row has all values for the screen');
SELECT is((pg_temp.review('0201')->>'detail') || ' ' || (pg_temp.review('0202')->>'detail') || ' ' || (pg_temp.review('0207')->>'detail'), '2026-02 old_mark old_status', 'the detail gives the next step');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0204')$$), 'LG042', 'accept refuses while an expense is matched');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0201')$$), 'LG042', 'accept refuses in a closed month');
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = pg_temp.id('a1') AND period_start = '2026-02-01';
SELECT is(pg_temp.review('0201')->>'reason', NULL, 'the reason goes away when the month opens');
SELECT is(pg_temp.accept('0201'), '{"action":"reposted","needs_category":true}', 'accept then applies the change');
SELECT is(pg_temp.state('0201'), 'posted -30.00', 'the line of the open month has the new amount');
SELECT undo_bank_transfer(pg_temp.id('0203'), 'x');
SELECT is(pg_temp.sync(pg_temp.stripe('0203', 'posted', -30, 2)), '{"reposted":1}', 'the next sync applies a change with no blocker');
SELECT pg_temp.accept('0207');
SELECT is(pg_temp.state('0207'), 'reconciled -30.00 entry -30.00,30.00', 'a status of reconciled stays');

-- The person acts on the change that the screen showed
SELECT is(pg_temp.err($$SELECT accept_bank_feed_change(pg_temp.id('0205'), 'posted', -119, bank_feed_split_key(pg_temp.id('0205')))$$)
       || pg_temp.err($$SELECT dismiss_bank_feed_change(pg_temp.id('0205'), 'void', -120)$$), 'LG042LG042', 'a change that the person did not see fails');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0205', NULL)$$), 'LG042', 'a split needs a clear yes');
SELECT is(pg_temp.review('0205')->>'split_key', bank_feed_split_key(pg_temp.id('0205')), 'the row has the key of the split');
SELECT is(pg_temp.review('0206')->>'split_key', NULL, 'a line with no split has no key');
CREATE TEMP TABLE seen AS SELECT pg_temp.review('0205')->>'split_key' AS split_key;
SELECT split_bank_transaction(pg_temp.id('0205'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 30), jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 70)));
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0205', (SELECT split_key FROM seen))$$), 'LG042', 'the yes is not for a split that a different user made later');
SELECT is((SELECT sum(amount) FROM bank_transaction_splits WHERE transaction_id = pg_temp.id('0205')), 100.00, 'the new split stays');

-- A split
SELECT is(pg_temp.accept('0205'), '{"action":"reposted","needs_category":true}', 'accept of a split needs new shares');
SELECT is(pg_temp.state('0205'), 'posted -120.00', 'the split has no entry now');
SELECT is((SELECT count(*)::int FROM bank_transaction_splits WHERE transaction_id = pg_temp.id('0205')), 0, 'the old shares are deleted');
SELECT is((SELECT jsonb_build_array(is_split, is_categorized, automation_hold) FROM bank_transactions WHERE id = pg_temp.id('0205')), '[false,false,true]', 'no rule takes the line before the person');
SELECT split_bank_transaction(pg_temp.id('0205'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 60), jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 60)));
SELECT is(pg_temp.sync(pg_temp.stripe('0205', 'void', -120, 3)), '{"review":1}', 'a void of a split needs a person');
SELECT is(pg_temp.accept('0205')->>'action', 'excluded', 'accept excludes it');
SELECT is(pg_temp.state('0205'), 'void -120.00 excluded', 'the entry is reversed');

-- Keep as is
SELECT is(pg_temp.err($$SELECT pg_temp.dismiss('0206')$$), 'no error', 'the user keeps the line');
SELECT is(pg_temp.review('0206'), NULL, 'the row leaves the list');
SELECT categorize_bank_transaction(pg_temp.id('0206'), pg_temp.id('ac06'));
SELECT is(pg_temp.sync(pg_temp.stripe('0206', 'posted', -30, 3)), '{"unchanged":1}', 'the sync keeps the choice, also after the blocker is gone');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0206')$$), 'LG042', 'an old screen cannot accept a change that a person keeps as it is');
SELECT is(pg_temp.state('0206'), 'pending -25.00 entry -25.00,25.00', 'the line has the old amount');
SELECT is(pg_temp.sync(pg_temp.stripe('0206', 'posted', -30, 6)), '{"unchanged":1}', 'a new version of the same change keeps the choice');
SELECT is(pg_temp.sync(pg_temp.stripe('0206', 'posted', -32, 5)), '{"stale":1}', 'a slow run cannot replace the change with an older one');
SELECT is(pg_temp.sync(pg_temp.stripe('0206', 'posted', -30, 9) || '{"description":"New text"}'), '{"unchanged":1}', 'a new text keeps the choice');
SELECT is((SELECT stripe_data->>'updated' FROM bank_feed_changes WHERE bank_transaction_id = pg_temp.id('0206')), '9', 'the kept change has the newest copy');
SELECT is(pg_temp.sync(pg_temp.stripe('0206', 'posted', -32, 8)), '{"stale":1}', 'a slow run cannot end the choice after a new text');
SELECT pg_temp.sign_in('4');
SELECT is(pg_temp.err($$SELECT pg_temp.dismiss('0206', true)$$), 'LG042', 'an undo does not end the choice of a different user');
SELECT pg_temp.sign_in('1');
SELECT pg_temp.dismiss('0206', true);
SELECT is(pg_temp.review('0206')->>'can_accept', 'true', 'the undo puts the row back');
SELECT pg_temp.dismiss('0206');
SELECT is(pg_temp.sync(pg_temp.stripe('0206', 'posted', -31, 10)), '{"reposted":1}', 'a different amount ends the choice');

-- Stripe gives a new ID to a line that waits. The sync writes the ID first, and the values after it.
SELECT pg_temp.line('0208', -40);
SELECT split_bank_transaction(pg_temp.id('0208'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 30), jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 10)));
SELECT is(pg_temp.sync(pg_temp.stripe('0208', 'void', -40, 2)), '{"review":1}', 'the cancel of the first ID waits');
UPDATE bank_transactions SET stripe_transaction_id = 'fctxn_84f_0208b' WHERE id = pg_temp.id('0208');
SELECT is(pg_temp.review('0208'), NULL, 'the list does not show a change of the first ID');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0208')$$) || pg_temp.err($$SELECT pg_temp.dismiss('0208')$$), 'LG042LG042', 'no person can accept or keep a change of the first ID');
SELECT is(pg_temp.state('0208'), 'pending -40.00 entry -40.00,10.00,30.00', 'the line stays in the books');
SELECT is(pg_temp.sync(pg_temp.stripe('0208b', 'posted', -40, 1)), '{"updated":1}', 'the copy of the new ID then applies');
SELECT is(pg_temp.reason('0208'), NULL, 'the change of the first ID goes away');

-- Stripe returns to the first amount
SELECT is(pg_temp.reason('0202'), 'reconciled', 'the reconciled line waits');
SELECT is(pg_temp.sync(pg_temp.stripe('0202', 'pending', -21, 5)), '{"stale":1}', 'pending cannot replace the posted review row');
SELECT is(pg_temp.sync(pg_temp.stripe('0202', 'posted', -21, 5)), '{"updated":1}', 'the first amount returns');
SELECT is(pg_temp.reason('0202'), NULL, 'the review row goes away');

-- A user finishes the change by hand
SELECT is(pg_temp.review('0204')->>'step', 'void', 'the canceled line waits');
UPDATE pending_outflows SET linked_bank_transaction_id = NULL, status = 'pending' WHERE linked_bank_transaction_id = pg_temp.id('0204');
SELECT exclude_bank_transaction(pg_temp.id('0204'), 'Duplicate');
SELECT is(pg_temp.review('0204'), NULL, 'an exclude by hand ends the review');

-- An entry that differs from the category: the step on the screen operates
SELECT pg_temp.line('0330', -25, 'ac06');
UPDATE bank_transactions SET category_id = pg_temp.id('ac07') WHERE id = pg_temp.id('0330');
SELECT pg_temp.sync(pg_temp.stripe('0330', 'posted', -30, 2));
SELECT categorize_bank_transaction(pg_temp.id('0330'), pg_temp.id('ac07'));
SELECT is(pg_temp.review('0330')->>'reason', 'entry_differs', 'the same category again does not change the entry');
SELECT categorize_bank_transaction(pg_temp.id('0330'), pg_temp.id('ac06'));
SELECT categorize_bank_transaction(pg_temp.id('0330'), pg_temp.id('ac07'));
SELECT is(concat_ws(' ', pg_temp.review('0330')->>'reason', pg_temp.accept('0330')->>'action'), 'reposted', 'a different category, and then the correct one, makes a correct entry');

-- A mark in a reconciliation that is not complete
SELECT pg_temp.line('0301', -60, 'ac07', '2026-03-05', 'posted');
CREATE TEMP TABLE rec AS SELECT start_bank_reconciliation(pg_temp.id('c1'), '2026-03-31', 0, 0, 0) AS id;
SELECT set_reconciliation_lines_cleared((SELECT id FROM rec), ARRAY(
  SELECT l.id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.reference_id = pg_temp.id('0301') AND l.account_id = pg_temp.id('ac01')), true);
SELECT pg_temp.sync(pg_temp.stripe('0301', 'posted', -61, 2));
SELECT is(pg_temp.review('0301')->>'reason' || ' ' || (pg_temp.review('0301')->>'detail'), 'reconciled in_progress', 'a cleared mark stops the change');

-- A card deposit
SELECT pg_temp.line('0302', 97);
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config)
VALUES (pg_temp.id('d2'), pg_temp.id('a1'), 'toast', 'card', pg_temp.id('c1'), 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
INSERT INTO deposit_match_items (id, restaurant_id, rule_id, business_date, expected_amount, received_amount, fee_amount, status)
VALUES (pg_temp.id('d3'), pg_temp.id('a1'), pg_temp.id('d2'), '2026-03-04', 100, 97, 3, 'matched_net');
INSERT INTO deposit_match_links (item_id, bank_transaction_id, restaurant_id, allocated_amount, state, method)
VALUES (pg_temp.id('d3'), pg_temp.id('0302'), pg_temp.id('a1'), 97, 'confirmed', 'auto');
SELECT pg_temp.sync(pg_temp.stripe('0302', 'posted', 98, 2));
SELECT is(pg_temp.reason('0302'), 'deposit', 'a matched deposit waits');
-- The app has no undo of the match. For a cancel, the person excludes the line.
SELECT pg_temp.sync(pg_temp.stripe('0302', 'void', 97, 3));
SELECT exclude_bank_transaction(pg_temp.id('0302'), 'The bank canceled it');
SELECT is(pg_temp.sync(pg_temp.stripe('0302', 'void', 97, 3)), '{"updated":1}', 'the sync then follows the cancel');
SELECT is(pg_temp.state('0302') || COALESCE(pg_temp.reason('0302'), ''), 'void 97.00 excluded', 'the deposit is out of the books and out of the list');


-- The other links of a line. The rows are direct, because their screens need much more data.
SELECT pg_temp.line('0311', -41, 'ac06'), pg_temp.line('0312', -42, 'ac06'), pg_temp.line('0313', -43, 'ac06'),
       pg_temp.line('0314', -44, 'ac06'), pg_temp.line('0315', -45, 'ac06'), pg_temp.line('0316', -46, 'ac06');
SET LOCAL session_replication_role = replica;
INSERT INTO payroll_bank_matches (bank_transaction_id, payroll_import_id, kind, restaurant_id, amount, account_id)
VALUES (pg_temp.id('0311'), pg_temp.id('f1'), 'net_pay', pg_temp.id('a1'), 41, pg_temp.id('ac06'));
INSERT INTO loans (id, restaurant_id, lender, liability_account_id, interest_account_id, start_date, annual_rate_pct)
VALUES (pg_temp.id('f2'), pg_temp.id('a1'), 'Invented Lender', pg_temp.id('ac06'), pg_temp.id('ac07'), '2026-01-01', 5);
INSERT INTO loan_payments (loan_id, restaurant_id, bank_transaction_id, payment_date, amount, interest, principal, split_source)
VALUES (pg_temp.id('f2'), pg_temp.id('a1'), pg_temp.id('0312'), '2026-03-05', 42, 0, 42, 'statement');
INSERT INTO asset_purchases (restaurant_id, asset_id, account_id, amount, bank_transaction_id)
VALUES (pg_temp.id('a1'), pg_temp.id('f3'), pg_temp.id('ac06'), 43, pg_temp.id('0313'));
INSERT INTO card_deposit_paid_days (bank_transaction_id, restaurant_id, pos_source, sale_date, item_id, amount, fee, parts, rule)
VALUES (pg_temp.id('0314'), pg_temp.id('a1'), 'toast', '2026-03-04', pg_temp.id('f4'), 44, 0, '[]', '{}');
INSERT INTO card_deposit_postings (bank_transaction_id, restaurant_id, status, lines)
VALUES (pg_temp.id('0315'), pg_temp.id('a1'), 'posted', jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac06'))));
-- An old status of reconciled does not hide a different reason.
UPDATE bank_transactions SET status = 'reconciled', category_id = pg_temp.id('ac07') WHERE id = pg_temp.id('0316');
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.sync(pg_temp.stripe('0311', 'posted', -50, 2), pg_temp.stripe('0312', 'posted', -50, 2), pg_temp.stripe('0313', 'posted', -50, 2),
  pg_temp.stripe('0314', 'posted', -50, 2), pg_temp.stripe('0315', 'posted', -50, 2), pg_temp.stripe('0316', 'posted', -50, 2)), '{"review":6}', 'each link stops the change');
SELECT is((SELECT string_agg(reason, ' ' ORDER BY bank_transaction_id) FROM bank_feed_changes WHERE bank_transaction_id BETWEEN pg_temp.id('0311') AND pg_temp.id('0316')),
  'payroll loan asset deposit deposit entry_differs', 'each link has its reason');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0316')$$), 'LG042', 'accept does not go around the other reason');

-- A canceled line with an old status of reconciled stays out of the books
SELECT pg_temp.line('0317', -47, 'ac06', '2026-03-05', 'reconciled');
SELECT pg_temp.sync(pg_temp.stripe('0317', 'void', -47, 2));
SELECT pg_temp.accept('0317');
SELECT is(pg_temp.err($$SELECT undo_exclude_bank_transaction(pg_temp.id('0317'))$$), 'LG042', 'a person cannot put it back');
-- An imported line can have a column with this name. It is not a Stripe status.
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, raw_data)
VALUES (pg_temp.id('0318'), pg_temp.id('a1'), pg_temp.id('c1'), 'csv_84f_0318', '2026-03-05 12:00+00', 'Imported line', -48, 'posted', '{"status":"void"}');
SELECT exclude_bank_transaction(pg_temp.id('0318'), 'Personal');
SELECT lives_ok($$SELECT undo_exclude_bank_transaction(pg_temp.id('0318'))$$, 'a person can put an imported line back');

-- One bad line does not stop the batch
SELECT pg_temp.line('0303', -7, 'ac07');
SELECT pg_temp.line('0304', -8, 'ac06');
UPDATE chart_of_accounts SET is_active = false WHERE id = pg_temp.id('ac07');
SELECT is(pg_temp.sync(pg_temp.stripe('0303', 'posted', -9, 2), pg_temp.stripe('0304', 'posted', -9, 2)), '{"review":1,"reposted":1}', 'the other line of the batch changes');
SELECT is(pg_temp.state('0303') || ' ' || (pg_temp.review('0303')->>'reason'), 'pending -7.00 entry -7.00,7.00 not_posted', 'the bad line keeps its amount and entry');
UPDATE chart_of_accounts SET is_active = true WHERE id = pg_temp.id('ac07');
SELECT is(pg_temp.accept('0303')->>'action', 'reposted', 'accept posts it after the fix');

-- A transfer that waits for the new amount
SELECT pg_temp.line('0305', -500, NULL, '2026-03-05', 'posted', 'c2');
SELECT create_one_sided_transfer(pg_temp.id('0305'), pg_temp.id('c1'));
SELECT pg_temp.line('0306', 499);
SELECT pg_temp.sync(pg_temp.stripe('0306', 'posted', 500, 2));
SELECT resolve_pending_transfer_checks();
SELECT is((SELECT transfer_pair_id FROM bank_transactions WHERE id = pg_temp.id('0305')), pg_temp.id('0306'), 'the line joins the transfer that waits for it');

-- The undo of an automatic posting after a new amount
SELECT pg_temp.line('0307', -15, 'ac06');
INSERT INTO bank_transaction_proposals (id, restaurant_id, transaction_id, source, action, account_id, confidence, fingerprint, direction, status, journal_entry_id, prior)
SELECT pg_temp.id('e1'), pg_temp.id('a1'), pg_temp.id('0307'), 'rule', 'categorize', pg_temp.id('ac06'), 'high', 'x', 'debit', 'posted', e.entry_id,
       '{"category_id":null,"is_categorized":false,"is_split":false}' FROM ledger_bank_line_entries(pg_temp.id('a1'), pg_temp.id('0307')) e;
SELECT pg_temp.sync(pg_temp.stripe('0307', 'posted', -16, 2));
SELECT is(undo_bank_automation(pg_temp.id('e1'))->>'success', 'true', 'the user undoes the automatic posting');
SELECT is(pg_temp.state('0307'), 'posted -16.00', 'the line has the new amount and no entry');

-- The same undo after a new brand: the entry has a different ID, but it is still the automatic posting
SELECT pg_temp.line('0308', -17, 'ac06');
INSERT INTO bank_transaction_proposals (id, restaurant_id, transaction_id, source, action, account_id, confidence, fingerprint, direction, status, journal_entry_id, prior)
SELECT pg_temp.id('e2'), pg_temp.id('a1'), pg_temp.id('0308'), 'rule', 'categorize', pg_temp.id('ac06'), 'high', 'y', 'debit', 'posted', e.entry_id,
       '{"category_id":null,"is_categorized":false,"is_split":false}' FROM ledger_bank_line_entries(pg_temp.id('a1'), pg_temp.id('0308')) e;
SELECT post_bank_transaction_entry(pg_temp.id('0308'), jsonb_build_array(jsonb_build_object(
  'account_id', pg_temp.id('ac06'), 'debit', 17, 'credit', 0, 'segment_id', pg_temp.id('d1'))), 'x');
SELECT pg_temp.sync(pg_temp.stripe('0308', 'posted', -18, 2));
SELECT is(undo_bank_automation(pg_temp.id('e2'))->>'success', 'true', 'the undo follows the replaced entry');

-- A suggestion for the old amount
SELECT pg_temp.line('0309', -19);
INSERT INTO bank_transaction_proposals (id, restaurant_id, transaction_id, source, action, account_id, confidence, fingerprint, direction, status)
SELECT pg_temp.id('e3'), t.restaurant_id, t.id, 'ai', 'categorize', pg_temp.id('ac06'), 'high', bank_txn_fingerprint(t), 'debit', 'pending'
FROM bank_transactions t WHERE t.id = pg_temp.id('0309');
SELECT pg_temp.sync(pg_temp.stripe('0309', 'posted', -19, 2));
SELECT is((SELECT status FROM bank_transaction_proposals WHERE id = pg_temp.id('e3')), 'pending', 'a new status keeps the suggestion');
SELECT pg_temp.sync(pg_temp.stripe('0309', 'posted', -20, 3));
SELECT is((SELECT status FROM bank_transaction_proposals WHERE id = pg_temp.id('e3')), 'superseded', 'a new amount ends the suggestion, because nobody can accept it');

-- A transfer suggestion on the other line has the old amount too
SELECT pg_temp.line('0320', -61);
SELECT pg_temp.line('0321', 61, NULL, '2026-03-05', 'posted', 'c2');
SELECT pg_temp.line('0322', -62);
SELECT pg_temp.line('0323', 62, NULL, '2026-03-05', 'posted', 'c2');
INSERT INTO bank_transaction_proposals (id, restaurant_id, transaction_id, source, action, candidate_id, confidence, fingerprint, candidate_fingerprint, direction, status)
SELECT pg_temp.id(v.p), t.restaurant_id, t.id, 'ai', 'transfer', o.id, 'high', bank_txn_fingerprint(t), bank_txn_fingerprint(o), 'credit', 'pending'
FROM (VALUES ('e4', '0321', '0320'), ('e5', '0323', '0322')) v(p, line, other)
JOIN bank_transactions t ON t.id = pg_temp.id(v.line) JOIN bank_transactions o ON o.id = pg_temp.id(v.other);
SELECT pg_temp.sync(pg_temp.stripe('0320', 'posted', -60, 2), pg_temp.stripe('0322', 'void', -62, 2));
SELECT pg_temp.accept('0322');
SELECT is((SELECT string_agg(status, ' ') FROM bank_transaction_proposals WHERE id IN (pg_temp.id('e4'), pg_temp.id('e5'))), 'superseded superseded',
  'a new amount and a cancel end the transfer suggestion of the other line');

-- Rights
SELECT is(has_function_privilege('authenticated', 'apply_bank_feed_updates(uuid,uuid,jsonb)', 'execute')
       OR has_function_privilege('authenticated', 'bank_feed_apply_line(uuid,jsonb,text,uuid)', 'execute')
       OR has_table_privilege('authenticated', 'bank_feed_changes', 'select, insert, update, delete')
       OR has_table_privilege('anon', 'bank_feed_start', 'select, insert, update, delete'), false, 'a user cannot call the sync or read the tables');
SELECT is(pg_temp.err($$SELECT apply_bank_feed_updates(pg_temp.id('a1'), pg_temp.id('c1'), (SELECT jsonb_agg('{}'::jsonb) FROM generate_series(1, 201)))$$), '22023', 'a batch has 200 transactions or fewer');
SELECT is((SELECT apply_bank_feed_updates(pg_temp.id('b1'), pg_temp.id('c1'), jsonb_build_array(pg_temp.stripe('0304', 'void', -9, 9)))->>'excluded'), '0', 'a batch cannot change a line of a different restaurant');
SELECT pg_temp.sign_in('3');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0301')$$) || pg_temp.err($$SELECT pg_temp.dismiss('0301')$$), '4250142501', 'staff cannot accept or keep');
SELECT pg_temp.sign_in('2');
SELECT is(pg_temp.err($$SELECT get_bank_feed_changes(pg_temp.id('a1'))$$) || pg_temp.err($$SELECT pg_temp.accept('0301')$$), '4250142501', 'a different restaurant sees nothing');
SELECT pg_temp.sign_in('4');
SELECT is(pg_temp.review('0301')->>'reason', 'reconciled', 'a manager sees the list');
SET LOCAL role TO authenticated;
SELECT throws_ok($$UPDATE bank_transactions SET status = 'posted' WHERE id = '84f00000-0000-0000-0000-000000000103'$$, '42501', NULL, 'a client cannot change the status');
SELECT throws_ok($$UPDATE bank_transactions SET raw_data = '{}' WHERE id = '84f00000-0000-0000-0000-000000000103'$$, '42501', NULL, 'a client cannot change raw_data');
SELECT throws_ok($$UPDATE bank_transactions SET created_at = '2020-01-01' WHERE id = '84f00000-0000-0000-0000-000000000103'$$, '42501', NULL, 'a client cannot change created_at');
SELECT throws_ok($$INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status)
  VALUES ('84f00000-0000-0000-0000-0000000000a1', '84f00000-0000-0000-0000-0000000000c1', 'fctxn_invented', now(), 'x', -1, 'posted')$$, '42501', NULL, 'a client cannot add a line with a Stripe ID');
SELECT lives_ok($$UPDATE bank_transactions SET notes = 'x' WHERE id = '84f00000-0000-0000-0000-000000000103'$$, 'a client can change the notes');
SET LOCAL role TO postgres;

SELECT * FROM finish();
ROLLBACK;
