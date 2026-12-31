-- The owner approves the changes of older lines, and the report of old pending lines.
-- Design: docs/superpowers/specs/2026-12-26-bank-feed-follow-design.md. Invented data only.
BEGIN;
SELECT plan(43);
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

-- The release is after these lines, and Stripe posted them before it.
CREATE FUNCTION pg_temp.old(p_txn jsonb, p_event bigint DEFAULT 1772800000) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_set(p_txn, '{status_transitions}', jsonb_build_object(
    'posted_at', CASE WHEN p_txn->>'status' = 'posted' THEN p_event END, 'void_at', CASE WHEN p_txn->>'status' = 'void' THEN p_event END)) $$;
CREATE FUNCTION pg_temp.token() RETURNS text LANGUAGE sql AS $$
  SELECT preview_bank_feed_repair(pg_temp.id('a1'))->>'token' $$;
CREATE FUNCTION pg_temp.repair(p_limit int DEFAULT 50) RETURNS jsonb LANGUAGE sql AS $$
  SELECT apply_bank_feed_repair(pg_temp.id('a1'), pg_temp.token(), true, p_limit) $$;
SELECT pg_temp.line('0101', -70, 'ac06');
SELECT pg_temp.line('0102', -30, 'ac07');
SELECT pg_temp.line('0103', -10);
SELECT pg_temp.line('0104', -100);
SELECT split_bank_transaction(pg_temp.id('0104'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 60), jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 40)));
SELECT pg_temp.line('0105', -15, 'ac06', '2026-03-05', 'void');
SELECT pg_temp.line('0106', -16);
SELECT pg_temp.line('0107', -17);
UPDATE bank_transactions SET created_at = now() - interval '30 days' WHERE restaurant_id = pg_temp.id('a1');
UPDATE bank_feed_start SET started_at = now() - interval '1 day';

-- The sync holds each old difference
CREATE TEMP TABLE before AS SELECT t.id, pg_temp.state(right(t.id::text, 4)) AS state FROM bank_transactions t WHERE t.restaurant_id = pg_temp.id('a1');
SELECT is(pg_temp.sync(pg_temp.old(pg_temp.stripe('0101', 'posted', -84, 2)), pg_temp.old(pg_temp.stripe('0102', 'void', -30, 2)),
  pg_temp.old(pg_temp.stripe('0103', 'posted', -10, 2)), pg_temp.old(pg_temp.stripe('0104', 'posted', -120, 2)),
  pg_temp.old(pg_temp.stripe('0105', 'void', -15, 1)), pg_temp.old(pg_temp.stripe('0106', 'posted', -16, 2), NULL)), '{"held":6}', 'the sync holds six old differences');
SELECT is((SELECT count(*)::int FROM before b WHERE b.state IS DISTINCT FROM pg_temp.state(right(b.id::text, 4))), 0, 'no old line changes');
SELECT is((SELECT count(DISTINCT reason) || ' ' || min(reason) FROM bank_feed_changes), '1 older_line', 'each one waits for the owner');
SELECT is(get_bank_feed_changes(pg_temp.id('a1')), '{"total":0,"rows":[]}', 'the daily list does not show them');
SELECT is(pg_temp.sync(pg_temp.stripe('0107', 'posted', -18, 2)), '{"reposted":1}', 'an old line that posts after the release follows');
SELECT is(pg_temp.sync(pg_temp.stripe('0103', 'posted', -11, 3)), '{"held":1}', 'a held line stays held');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0101')$$) || pg_temp.err($$SELECT pg_temp.dismiss('0101')$$), 'LG042LG042', 'no person can accept or keep a held line alone');

-- The preview
SELECT is(preview_bank_feed_repair(pg_temp.id('a1')) - 'token' - 'rows',
  '{"total":6,"swap_count":0,"amount_count":2,"status_count":1,"review_count":3}', 'the preview counts each result');
SELECT is((SELECT string_agg(right(x->>'bank_transaction_id', 4) || ' ' || (x->>'result') || COALESCE(' ' || (x->>'reason'), ''), ', ' ORDER BY x->>'bank_transaction_id')
           FROM jsonb_array_elements(preview_bank_feed_repair(pg_temp.id('a1'))->'rows') x),
  '0101 amount, 0102 review no_copy, 0103 amount, 0104 review split, 0105 review no_copy, 0106 facts', 'each row has its result');
SELECT is((SELECT count(*)::int FROM before b WHERE b.state IS DISTINCT FROM pg_temp.state(right(b.id::text, 4)) AND right(b.id::text, 4) <> '0107'), 0, 'the preview changes nothing');
SELECT is(pg_temp.err($$SELECT apply_bank_feed_repair(pg_temp.id('a1'), pg_temp.token())$$), 'LG043', 'the owner must confirm');
SELECT is(pg_temp.err($$SELECT apply_bank_feed_repair(pg_temp.id('a1'), 'old', true)$$), 'LG043', 'an old token fails');
SELECT pg_temp.sign_in('4');
SELECT is(pg_temp.err($$SELECT preview_bank_feed_repair(pg_temp.id('a1'))$$), '42501', 'a manager cannot see the preview');
SELECT is(pg_temp.err($$SELECT apply_bank_feed_repair(pg_temp.id('a1'), 'x', true)$$), '42501', 'a manager cannot apply it');
SELECT pg_temp.sign_in('1');

-- The report comes before the repair
SELECT is((SELECT jsonb_build_array(connected_bank_id, line_count, held_count, total_amount, oldest_date) FROM get_old_pending_bank_lines(pg_temp.id('a1'))),
  jsonb_build_array(pg_temp.id('c1'), 0, 5, 0, '2026-03-05'), 'the report counts the held lines apart');

-- Two parts
CREATE TEMP TABLE part AS SELECT pg_temp.repair(4) AS r;
SELECT is((SELECT r - 'next_token' FROM part), '{"moved":4,"applied":2,"sent_to_review":2,"remaining":2}', 'the first part has four lines');
SELECT is((SELECT apply_bank_feed_repair(pg_temp.id('a1'), r->>'next_token', true) - 'next_token' FROM part),
  '{"moved":2,"applied":1,"sent_to_review":1,"remaining":0}', 'the next token does the remaining lines');
-- A sync adds a line between two parts
SELECT pg_temp.line('0111', -21);
SELECT pg_temp.line('0112', -22);
SELECT pg_temp.line('0113', -23);
UPDATE bank_transactions SET created_at = now() - interval '30 days' WHERE id IN (pg_temp.id('0111'), pg_temp.id('0112'), pg_temp.id('0113'));
SELECT pg_temp.sync(pg_temp.old(pg_temp.stripe('0111', 'posted', -31, 2)), pg_temp.old(pg_temp.stripe('0112', 'posted', -32, 2)));
CREATE TEMP TABLE part2 AS SELECT pg_temp.repair(1) AS r;
SELECT pg_temp.sync(pg_temp.old(pg_temp.stripe('0113', 'posted', -33, 2)));
SELECT is(pg_temp.err($$SELECT apply_bank_feed_repair(pg_temp.id('a1'), (SELECT r->>'next_token' FROM part2), true)$$), 'LG043', 'a line that the owner did not see stops the repair');
SELECT is(pg_temp.state('0112') || ' / ' || pg_temp.state('0113'), 'pending -22.00 / pending -23.00', 'the lines wait for a new preview');
SELECT is(pg_temp.repair()->>'moved', '2', 'the new preview does them');
SELECT is(pg_temp.state('0101'), 'posted -84.00 entry -84.00,84.00', 'the owner repair posts the final amount');
SELECT is(pg_temp.state('0102') || ' / ' || pg_temp.state('0105'), 'pending -30.00 entry -30.00,30.00 / void -15.00 entry -15.00,15.00', 'no canceled line leaves the books in the repair');
SELECT is((pg_temp.accept('0102')->>'action') || ' ' || (pg_temp.accept('0105')->>'action'), 'excluded excluded', 'the owner takes both lines out');
SELECT is(pg_temp.state('0102') || ' / ' || pg_temp.state('0105'), 'void -30.00 excluded / void -15.00 excluded', 'both canceled lines leave the books');
SELECT is(pg_temp.state('0103') || ' / ' || pg_temp.state('0106'), 'posted -11.00 / posted -16.00', 'the open lines have the bank values');
SELECT is(pg_temp.state('0104') || ' ' || pg_temp.reason('0104'), 'pending -100.00 entry -100.00,40.00,60.00 split', 'the split line moves to the review');
SELECT is(pg_temp.bal('ac06') || ' ' || pg_temp.bal('ac07') || ' ' || pg_temp.bal('ac01'), '144.00 40.00 -184.00', 'the accounts agree with the lines');
SELECT is((SELECT count(*)::int FROM chart_of_accounts c WHERE c.id IN (pg_temp.id('ac01'), pg_temp.id('ac06'), pg_temp.id('ac07'))
           AND abs(c.current_balance) <> abs(pg_temp.bal(right(c.id::text, 4)))), 0, 'the saved balances agree');
SELECT is(pg_temp.repair() - 'next_token', '{"moved":0,"applied":0,"sent_to_review":0,"remaining":0}', 'a new run does nothing');
SELECT is(pg_temp.sync(pg_temp.old(pg_temp.stripe('0104', 'posted', -120, 2))), '{"review":1}', 'the next sync does not hold the approved line again');
SELECT is(pg_temp.accept('0104')->>'action', 'reposted', 'the user can accept it now');

-- Stripe gives a new ID to a held line, and the sync stops before the new values
SELECT pg_temp.line('0114', -24);
UPDATE bank_transactions SET created_at = now() - interval '30 days' WHERE id = pg_temp.id('0114');
SELECT pg_temp.sync(pg_temp.old(pg_temp.stripe('0114', 'void', -24, 2)));
CREATE TEMP TABLE old_token AS SELECT pg_temp.token() AS t;
UPDATE bank_transactions SET stripe_transaction_id = 'fctxn_84f_0114b' WHERE id = pg_temp.id('0114');
SELECT is(preview_bank_feed_repair(pg_temp.id('a1'))->>'total', '0', 'the preview has no change of the first ID');
SELECT is(pg_temp.err($$SELECT apply_bank_feed_repair(pg_temp.id('a1'), (SELECT t FROM old_token), true)$$), 'LG043', 'a preview from before the new ID fails');
SELECT is((SELECT jsonb_build_array(line_count, held_count) FROM get_old_pending_bank_lines(pg_temp.id('a1'))), '[1,0]', 'the report shows the line as pending');
SELECT is(pg_temp.sync(pg_temp.old(pg_temp.stripe('0114b', 'posted', -24, 1))), '{"held":1}', 'the copy of the new ID waits for the owner');
SELECT is(pg_temp.repair() - 'next_token', '{"moved":1,"applied":1,"sent_to_review":0,"remaining":0}', 'the owner approves the new copy');
SELECT is(pg_temp.state('0114'), 'posted -24.00', 'the line stays in the books');

-- The report
SELECT pg_temp.line('0201', -5);
SELECT pg_temp.line('0202', -6);
SELECT pg_temp.line('0203', -7, NULL, (now() - interval '2 days')::date);
SELECT exclude_bank_transaction(pg_temp.id('0202'), 'x');
SELECT is((SELECT jsonb_build_array(line_count, held_count, total_amount) FROM get_old_pending_bank_lines(pg_temp.id('a1'))), '[1,0,-5.00]', 'the report has no excluded or new line');
SELECT is((SELECT line_count FROM get_old_pending_bank_lines(pg_temp.id('a1'), 1)), 2, 'the number of days can change');
UPDATE bank_transactions SET created_at = now() WHERE id = pg_temp.id('0201');
SELECT split_bank_transaction(pg_temp.id('0201'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 3), jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 2)));
SELECT pg_temp.sync(pg_temp.stripe('0201', 'posted', -6, 2));
SELECT is((SELECT jsonb_build_array(line_count, held_count) FROM get_old_pending_bank_lines(pg_temp.id('a1'))), '[0,1]', 'a posted line in the review is not an old hold');
SELECT is(pg_temp.err($$SELECT * FROM get_old_pending_bank_lines()$$), '42501', 'a user cannot read all restaurants');
SELECT pg_temp.sign_in('2');
SELECT is(pg_temp.err($$SELECT * FROM get_old_pending_bank_lines(pg_temp.id('a1'))$$), '42501', 'a user cannot read a different restaurant');
SELECT pg_temp.sign_in('service');
SELECT is((SELECT count(*)::int FROM get_old_pending_bank_lines() WHERE restaurant_id = pg_temp.id('a1')), 1, 'the service role reads all restaurants');

SELECT * FROM finish();
ROLLBACK;
