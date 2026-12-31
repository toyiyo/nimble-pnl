-- A canceled copy in the books and its good copy. The payment stays in the books one time.
-- Design: docs/superpowers/specs/2026-12-30-bank-feed-good-copy-design.md. Invented data only.
BEGIN;
SELECT plan(70);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('84c00000-0000-0000-0000-000000000001', 'copies-owner@example.com'),
  ('84c00000-0000-0000-0000-000000000002', 'copies-outsider@example.com'),
  ('84c00000-0000-0000-0000-000000000003', 'copies-staff@example.com'),
  ('84c00000-0000-0000-0000-000000000004', 'copies-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('84c00000-0000-0000-0000-0000000000a1', 'Copies Test A', 'America/Chicago'),
  ('84c00000-0000-0000-0000-0000000000b1', 'Copies Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('84c00000-0000-0000-0000-000000000001', '84c00000-0000-0000-0000-0000000000a1', 'owner'),
  ('84c00000-0000-0000-0000-000000000002', '84c00000-0000-0000-0000-0000000000b1', 'owner'),
  ('84c00000-0000-0000-0000-000000000003', '84c00000-0000-0000-0000-0000000000a1', 'staff'),
  ('84c00000-0000-0000-0000-000000000004', '84c00000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('84c00000-0000-0000-0000-00000000ac00', '84c00000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('84c00000-0000-0000-0000-00000000ac01', '84c00000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('84c00000-0000-0000-0000-00000000ac02', '84c00000-0000-0000-0000-0000000000a1', '1031', 'Test Savings', 'asset', 'cash', 'debit'),
  ('84c00000-0000-0000-0000-00000000ac06', '84c00000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('84c00000-0000-0000-0000-00000000ac07', '84c00000-0000-0000-0000-0000000000a1', '6100', 'Repairs', 'expense', 'operating_expenses', 'debit');
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES
  ('84c00000-0000-0000-0000-0000000000d1', '84c00000-0000-0000-0000-0000000000a1', 'Brand One');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('84c00000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31', true, now()),
  ('84c00000-0000-0000-0000-0000000000a1', '2026-02-01', '2026-02-28', false, NULL);
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, status, ledger_account_id) VALUES
  ('84c00000-0000-0000-0000-0000000000c1', '84c00000-0000-0000-0000-0000000000a1', 'fa_84c_1', 'Test Bank', '0001', 'connected', '84c00000-0000-0000-0000-00000000ac01'),
  ('84c00000-0000-0000-0000-0000000000c2', '84c00000-0000-0000-0000-0000000000a1', 'fa_84c_2', 'Test Bank', '0002', 'connected', '84c00000-0000-0000-0000-00000000ac02');

CREATE FUNCTION pg_temp.id(p_n text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('84c00000-0000-0000-0000-00000000' || lpad(p_n, 4, '0'))::uuid $$;
-- A Stripe transaction. The amount is in dollars here, and in cents in the object.
CREATE FUNCTION pg_temp.stripe(p_n text, p_status text, p_amount numeric, p_updated int DEFAULT 1) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', 'fctxn_84c_' || p_n, 'status', p_status, 'amount', (p_amount * 100)::int,
    'description', 'Test line ' || p_n, 'transacted_at', 1772700000, 'updated', p_updated,
    'status_transitions', jsonb_build_object(
      'posted_at', CASE WHEN p_status = 'posted' THEN floor(extract(epoch FROM now()))::bigint END,
      'void_at', CASE WHEN p_status = 'void' THEN floor(extract(epoch FROM now()))::bigint END)) $$;
CREATE FUNCTION pg_temp.line(p_n text, p_amount numeric, p_category text DEFAULT NULL, p_day date DEFAULT '2026-03-05',
  p_status text DEFAULT 'pending', p_bank text DEFAULT 'c1') RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, raw_data)
  VALUES (pg_temp.id(p_n), pg_temp.id('a1'), pg_temp.id(p_bank), 'fctxn_84c_' || p_n, (p_day::text || ' 12:00:00+00')::timestamptz,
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
-- The books: each entry, each entry line, each saved balance, and each link of a bank line.
CREATE FUNCTION pg_temp.books() RETURNS text LANGUAGE sql AS $$
  SELECT md5(concat_ws('|',
    (SELECT string_agg(e::text, ',' ORDER BY e.id) FROM journal_entries e WHERE e.restaurant_id = pg_temp.id('a1')),
    (SELECT string_agg(l::text, ',' ORDER BY l.id) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.restaurant_id = pg_temp.id('a1')),
    (SELECT string_agg(a.id || ' ' || a.current_balance, ',' ORDER BY a.id) FROM chart_of_accounts a WHERE a.restaurant_id = pg_temp.id('a1')),
    (SELECT string_agg(s::text, ',' ORDER BY s.id) FROM bank_transaction_splits s JOIN bank_transactions t ON t.id = s.transaction_id WHERE t.restaurant_id = pg_temp.id('a1')),
    (SELECT string_agg(o.id || ' ' || o.linked_bank_transaction_id, ',' ORDER BY o.id) FROM pending_outflows o WHERE o.restaurant_id = pg_temp.id('a1')),
    (SELECT string_agg(p::text, ',' ORDER BY p.id) FROM loan_payments p WHERE p.restaurant_id = pg_temp.id('a1')),
    (SELECT string_agg(concat_ws(' ', t.id, t.amount, t.transaction_date, t.description, t.category_id, t.is_categorized, t.is_split, t.is_transfer,
       t.transfer_pair_id, t.is_reconciled, t.excluded_reason), ',' ORDER BY t.id) FROM bank_transactions t WHERE t.restaurant_id = pg_temp.id('a1')))) $$;
-- All that the feed can write.
CREATE FUNCTION pg_temp.snapshot() RETURNS text LANGUAGE sql AS $$
  SELECT md5(concat_ws('|', pg_temp.books(),
    (SELECT string_agg(t::text, ',' ORDER BY t.id) FROM bank_transactions t WHERE t.restaurant_id = pg_temp.id('a1')),
    (SELECT string_agg(c::text, ',' ORDER BY c.bank_transaction_id) FROM bank_feed_changes c),
    (SELECT count(*) FROM ledger_history WHERE restaurant_id = pg_temp.id('a1')))) $$;
-- The first line is in the books. The second line is its copy, two days later, and the older cleanup excluded it.
CREATE FUNCTION pg_temp.pair(p_book text, p_copy text, p_amount numeric, p_category text DEFAULT NULL, p_day date DEFAULT '2026-03-05',
  p_reason text DEFAULT 'Copy of a line that is already in this account') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.line(p_book, p_amount, p_category, p_day, 'posted');
  PERFORM pg_temp.line(p_copy, p_amount, NULL, p_day + 2, 'posted');
  UPDATE bank_transactions SET excluded_reason = p_reason WHERE id = pg_temp.id(p_copy);
END $$;
-- The Stripe ID and the status of a row, after the prefix.
CREATE FUNCTION pg_temp.bank(p_n text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', right(t.stripe_transaction_id, 4), t.status, right(t.raw_data->>'id', 4), t.raw_data->>'status',
    CASE WHEN t.excluded_reason IS NULL THEN 'in' ELSE 'out' END)
  FROM bank_transactions t WHERE t.id = pg_temp.id(p_n) $$;
CREATE FUNCTION pg_temp.row_of(p_n text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT x FROM jsonb_array_elements(preview_bank_feed_repair(pg_temp.id('a1'))->'rows') x WHERE x->>'bank_transaction_id' = pg_temp.id(p_n)::text $$;
CREATE FUNCTION pg_temp.cancel(p_n text, p_amount numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.old(pg_temp.stripe(p_n, 'void', p_amount, 2)) $$;
CREATE FUNCTION pg_temp.choose(p_n text, p_copy text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT accept_bank_feed_change(pg_temp.id(p_n), 'void', (SELECT amount FROM bank_transactions WHERE id = pg_temp.id(p_n)),
    bank_feed_split_key(pg_temp.id(p_n)), pg_temp.id(p_copy)) $$;

-- ---------------------------------------------------------------------------
-- 1. The owner repair: one good copy
-- ---------------------------------------------------------------------------
-- A category with a brand
SELECT pg_temp.pair('0101', '0201', -11, 'ac06');
SELECT post_bank_transaction_entry(pg_temp.id('0101'), jsonb_build_array(jsonb_build_object(
  'account_id', pg_temp.id('ac06'), 'debit', 11, 'credit', 0, 'segment_id', pg_temp.id('d1'))), 'entry text');
-- A split
SELECT pg_temp.pair('0102', '0202', -100);
SELECT split_bank_transaction(pg_temp.id('0102'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 60), jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 40)));
-- A transfer
SELECT pg_temp.pair('0103', '0203', -13);
SELECT pg_temp.line('0113', 13, NULL, '2026-03-06', 'posted', 'c2');
SELECT mark_as_transfer(pg_temp.id('0103'), pg_temp.id('0113'));
-- An expense match
SELECT pg_temp.pair('0104', '0204', -14, 'ac06');
INSERT INTO pending_outflows (restaurant_id, vendor_name, category_id, payment_method, amount, issue_date, status, linked_bank_transaction_id)
VALUES (pg_temp.id('a1'), 'Invented Vendor', pg_temp.id('ac06'), 'ach', 14, '2026-03-01', 'cleared', pg_temp.id('0104'));
-- A loan payment
SELECT pg_temp.pair('0105', '0205', -15, 'ac07');
SET LOCAL session_replication_role = replica;
INSERT INTO loans (id, restaurant_id, lender, liability_account_id, interest_account_id, start_date, annual_rate_pct)
VALUES (pg_temp.id('f2'), pg_temp.id('a1'), 'Invented Lender', pg_temp.id('ac06'), pg_temp.id('ac07'), '2026-01-01', 5);
INSERT INTO loan_payments (loan_id, restaurant_id, bank_transaction_id, payment_date, amount, interest, principal, split_source)
VALUES (pg_temp.id('f2'), pg_temp.id('a1'), pg_temp.id('0105'), '2026-03-05', 15, 0, 15, 'statement');
SET LOCAL session_replication_role = origin;
-- A reconciled line, with the old status
SELECT pg_temp.pair('0106', '0206', -16, 'ac06');
SET LOCAL session_replication_role = replica;
UPDATE bank_transactions SET is_reconciled = true, status = 'reconciled' WHERE id = pg_temp.id('0106');
SET LOCAL session_replication_role = origin;
-- A closed month
SELECT pg_temp.pair('0107', '0207', -17, 'ac06', '2026-02-26');
-- An open line with no category
SELECT pg_temp.pair('0108', '0208', -18);
-- The reason of the app
SELECT pg_temp.pair('0109', '0209', -19, 'ac06', '2026-03-05', 'Duplicate');

-- ---------------------------------------------------------------------------
-- 2. The owner repair: a person decides
-- ---------------------------------------------------------------------------
-- Two possible copies
SELECT pg_temp.pair('0121', '0221', -21, 'ac06');
SELECT pg_temp.line('0231', -21, NULL, '2026-03-04', 'posted');
UPDATE bank_transactions SET excluded_reason = 'Copy of the final line that the bank sent' WHERE id = pg_temp.id('0231');
-- Two canceled lines and one copy
SELECT pg_temp.pair('0122', '0222', -22, 'ac06');
SELECT pg_temp.line('0132', -22, 'ac06', '2026-03-06', 'posted');
-- The only copy has a different reason
SELECT pg_temp.pair('0123', '0223', -23, 'ac06', '2026-03-05', 'Personal');
-- The copy has its own match
SELECT pg_temp.pair('0124', '0224', -24, 'ac06');
INSERT INTO pending_outflows (restaurant_id, vendor_name, category_id, payment_method, amount, issue_date, status, linked_bank_transaction_id)
VALUES (pg_temp.id('a1'), 'Invented Vendor', pg_temp.id('ac06'), 'ach', 24, '2026-03-01', 'cleared', pg_temp.id('0224'));
-- The copy is a line of a file import
SELECT pg_temp.line('0125', -25, 'ac06', '2026-03-05', 'posted');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, raw_data, excluded_reason)
VALUES (pg_temp.id('0225'), pg_temp.id('a1'), pg_temp.id('c1'), 'csv_84c_0225', '2026-03-05 12:00+00', 'Imported line', -25, 'posted', '{"status":"void"}', 'Duplicate');
-- No copy, and copies that do not fit: a far date, a different bank, a different sign, a different amount, and a canceled copy
SELECT pg_temp.pair('0126', '0226', -26, 'ac06');
UPDATE bank_transactions SET transaction_date = '2026-03-13 12:00+00' WHERE id = pg_temp.id('0226');
SELECT pg_temp.line('0236', -26, NULL, '2026-03-05', 'posted', 'c2'), pg_temp.line('0246', 26, NULL, '2026-03-05', 'posted'),
       pg_temp.line('0256', -26.01, NULL, '2026-03-05', 'posted'), pg_temp.line('0266', -26, NULL, '2026-03-05', 'void');
UPDATE bank_transactions SET excluded_reason = 'Duplicate' WHERE id IN (pg_temp.id('0236'), pg_temp.id('0246'), pg_temp.id('0256'), pg_temp.id('0266'));
-- No copy, no category
SELECT pg_temp.line('0127', -27, NULL, '2026-03-05', 'posted');
-- No copy in a closed month
SELECT pg_temp.line('0128', -28, 'ac06', '2026-02-10', 'posted');
-- The held change of the only copy is a cancel too
SELECT pg_temp.pair('0129', '0229', -29, 'ac06');
-- The good copy has a held change of its status
SELECT pg_temp.line('0110', -10, 'ac06', '2026-03-05', 'posted');
SELECT pg_temp.line('0210', -10, NULL, '2026-03-06');
UPDATE bank_transactions SET excluded_reason = 'Duplicate' WHERE id = pg_temp.id('0210');

UPDATE fiscal_periods SET is_closed = true WHERE restaurant_id = pg_temp.id('a1') AND period_start = '2026-02-01';
UPDATE bank_transactions SET created_at = now() - interval '30 days' WHERE restaurant_id = pg_temp.id('a1');
UPDATE bank_feed_start SET started_at = now() - interval '1 day';
CREATE TEMP TABLE mark AS SELECT pg_temp.books() AS books, ''::text AS snap;

SELECT is(pg_temp.sync(pg_temp.cancel('0101', -11), pg_temp.cancel('0102', -100), pg_temp.cancel('0103', -13), pg_temp.cancel('0104', -14),
  pg_temp.cancel('0105', -15), pg_temp.cancel('0106', -16), pg_temp.cancel('0107', -17), pg_temp.cancel('0108', -18), pg_temp.cancel('0109', -19),
  pg_temp.cancel('0121', -21), pg_temp.cancel('0122', -22), pg_temp.cancel('0132', -22), pg_temp.cancel('0123', -23), pg_temp.cancel('0124', -24),
  pg_temp.cancel('0125', -25), pg_temp.cancel('0126', -26), pg_temp.cancel('0127', -27), pg_temp.cancel('0128', -28),
  pg_temp.cancel('0129', -29), pg_temp.cancel('0229', -29), pg_temp.cancel('0110', -10), pg_temp.old(pg_temp.stripe('0210', 'posted', -10, 2))),
  '{"held":22}', 'the sync holds each old difference');
SELECT is((SELECT string_agg(right(x->>'bank_transaction_id', 4) || ' ' || (x->>'result') || COALESCE(' ' || (x->>'reason'), ''), ', ' ORDER BY x->>'bank_transaction_id')
           FROM jsonb_array_elements(preview_bank_feed_repair(pg_temp.id('a1'))->'rows') x),
  '0101 swap, 0102 swap, 0103 swap, 0104 swap, 0105 swap, 0106 swap, 0107 swap, 0108 swap, 0109 swap, 0110 swap, '
  '0121 review copy_choice, 0122 review copy_choice, 0123 review no_copy, 0124 review copy_in_use, 0125 review copy_in_use, 0126 review no_copy, '
  '0127 review no_copy, 0128 review closed_period, 0129 review no_copy, 0132 review copy_choice, 0210 facts, 0229 facts', 'the report has the result of each line');
SELECT is(preview_bank_feed_repair(pg_temp.id('a1')) - 'token' - 'rows',
  '{"total":22,"swap_count":10,"amount_count":0,"status_count":2,"review_count":10}', 'the report counts each group');
SELECT is(pg_temp.row_of('0101')->>'copy_date' || ' ' || (pg_temp.row_of('0101')->>'copy_description'), '2026-03-07 Test line 0201', 'a swap shows its good copy');
SELECT is(pg_temp.row_of('0121')->>'copy_date', NULL, 'the report selects no copy when there are two');
SELECT is(pg_temp.books(), (SELECT books FROM mark), 'the report changes nothing');

-- The good copy changes after the preview
CREATE TEMP TABLE old_token AS SELECT pg_temp.token() AS t;
UPDATE bank_transactions SET excluded_reason = 'Personal' WHERE id = pg_temp.id('0201');
SELECT is(pg_temp.err($$SELECT apply_bank_feed_repair(pg_temp.id('a1'), (SELECT t FROM old_token), true)$$), 'LG043', 'an old report fails when the good copy goes away');
UPDATE bank_transactions SET excluded_reason = 'Copy of a line that is already in this account' WHERE id = pg_temp.id('0201');

-- Three parts. The swap of 0110 also completes the held change of 0210, which is in a later part.
CREATE TEMP TABLE part AS SELECT 1 AS n, pg_temp.repair(10) AS r;
SELECT is((SELECT r - 'next_token' FROM part WHERE n = 1), '{"moved":11,"applied":11,"sent_to_review":0,"remaining":11}', 'the first part swaps ten lines and completes one more');
INSERT INTO part SELECT 2, apply_bank_feed_repair(pg_temp.id('a1'), r->>'next_token', true, 5) FROM part WHERE n = 1;
SELECT is((SELECT r - 'next_token' FROM part WHERE n = 2), '{"moved":5,"applied":0,"sent_to_review":5,"remaining":6}', 'the second part sends five lines to a person');
INSERT INTO part SELECT 3, apply_bank_feed_repair(pg_temp.id('a1'), r->>'next_token', true) FROM part WHERE n = 2;
SELECT is((SELECT r - 'next_token' FROM part WHERE n = 3), '{"moved":6,"applied":1,"sent_to_review":5,"remaining":0}', 'the last part does the other lines');

SELECT is((SELECT string_agg(n || ' ' || pg_temp.bank('01' || n) || ' / ' || pg_temp.bank('02' || n), ', ' ORDER BY n) FROM unnest(ARRAY['01','02','03','04','05','07','08','09','10']) n),
  (SELECT string_agg(format('%1$s 02%1$s posted 02%1$s posted in / 01%1$s void 01%1$s void out', n), ', ' ORDER BY n) FROM unnest(ARRAY['01','02','03','04','05','07','08','09','10']) n),
  'the good copy has the place in the books, and the canceled copy is excluded');
SELECT is(pg_temp.bank('0106') || ' / ' || pg_temp.bank('0206'), '0206 reconciled 0206 posted in / 0106 void 0106 void out', 'a reconciled line stays reconciled');
SELECT is(pg_temp.books(), (SELECT books FROM mark), 'no entry, balance, category, split, transfer, match, loan payment or mark changes, also in the closed month');
SELECT is((SELECT string_agg(right(bank_transaction_id::text, 4) || ' ' || reason, ', ' ORDER BY bank_transaction_id) FROM bank_feed_changes),
  '0121 copy_choice, 0122 copy_choice, 0123 no_copy, 0124 copy_in_use, 0125 copy_in_use, 0126 no_copy, 0127 no_copy, 0128 closed_period, 0129 no_copy, 0132 copy_choice', 'ten lines wait for a person');
SELECT is((SELECT jsonb_build_array(old_values, new_values) FROM ledger_history WHERE entity_id = pg_temp.id('0101') AND event_type = 'bank_feed_swapped'),
  jsonb_build_array(jsonb_build_object('stripe_transaction_id', 'fctxn_84c_0101', 'status', 'posted'),
    jsonb_build_object('stripe_transaction_id', 'fctxn_84c_0201', 'status', 'posted', 'copy_id', pg_temp.id('0201'))), 'the history shows the swap');

-- A second run
UPDATE mark SET snap = pg_temp.snapshot();
SELECT is(pg_temp.repair() - 'next_token', '{"moved":0,"applied":0,"sent_to_review":0,"remaining":0}', 'a second repair finds nothing');
SELECT is(pg_temp.sync(pg_temp.cancel('0101', -11), pg_temp.old(pg_temp.stripe('0201', 'posted', -11, 1)), pg_temp.cancel('0110', -10), pg_temp.old(pg_temp.stripe('0210', 'posted', -10, 2)),
  pg_temp.cancel('0121', -21), pg_temp.cancel('0126', -26)) - 'updated', '{"unchanged":3,"review":2}', 'the next sync finds equal lines');
SELECT is(pg_temp.err($$SELECT undo_exclude_bank_transaction(pg_temp.id('0201'))$$), 'LG042', 'a person cannot put the canceled copy in the books');

-- ---------------------------------------------------------------------------
-- 3. The person decides
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.review('0121') - 'split_key' - 'bank_transaction_id' - 'bank_name', jsonb_build_object('entry_date', '2026-03-05', 'description', 'Test line 0121', 'amount', -21.00,
  'new_amount', -21.00, 'new_status', 'void', 'step', 'void', 'reason', 'copy_choice', 'detail', NULL, 'can_accept', false, 'copies', jsonb_build_array(
    jsonb_build_object('id', pg_temp.id('0231'), 'entry_date', '2026-03-04', 'description', 'Test line 0231'),
    jsonb_build_object('id', pg_temp.id('0221'), 'entry_date', '2026-03-07', 'description', 'Test line 0221'))), 'the person sees both copies');
SELECT is(pg_temp.review('0124')->'copies', '[]', 'a copy with its own match is not a choice');
SELECT is(pg_temp.review('0126')->'copies' || jsonb_build_array(pg_temp.review('0126')->'can_accept'), '[true]', 'with no copy, the person can take the line out');
SELECT is(pg_temp.err($$SELECT pg_temp.accept('0121')$$) || pg_temp.err($$SELECT pg_temp.accept('0124')$$), 'LG042LG042', 'a line cannot leave the books while a copy exists');
SELECT is(pg_temp.err($$SELECT pg_temp.choose('0121', '0201')$$) || pg_temp.err($$SELECT pg_temp.choose('0121', '0223')$$) || pg_temp.err($$SELECT pg_temp.choose('0124', '0224')$$),
  'LG042LG042LG042', 'the person can select only a copy of this line');
UPDATE mark SET books = pg_temp.books();
SELECT is(pg_temp.choose('0121', '0231'), '{"action":"swapped","needs_category":false}', 'the person selects one copy');
SELECT is(pg_temp.bank('0121') || ' / ' || pg_temp.bank('0231') || ' / ' || pg_temp.bank('0221'),
  '0231 posted 0231 posted in / 0121 void 0121 void out / 0221 posted 0221 posted out', 'the selected copy has the place in the books');
-- Two canceled lines and one copy. The copy can belong to the line that the person keeps.
SELECT lives_ok($$SELECT pg_temp.dismiss('0132')$$, 'the person keeps one of the two canceled lines');
SELECT is(pg_temp.sync(pg_temp.cancel('0122', -22), pg_temp.cancel('0132', -22)), '{"review":1,"unchanged":1}', 'the other line still waits for a person');
SELECT is(pg_temp.choose('0122', '0222')->>'action', 'swapped', 'the person selects the copy');
SELECT is(pg_temp.bank('0122') || ' / ' || pg_temp.bank('0132'), '0222 posted 0222 posted in / 0132 posted 0132 posted in', 'the kept line does not change');
SELECT is(pg_temp.books(), (SELECT books FROM mark), 'the choices change no entry and no balance');
SELECT lives_ok($$SELECT pg_temp.dismiss('0126')$$, 'the person keeps the line with no copy');
SELECT is(pg_temp.sync(pg_temp.cancel('0126', -26)), '{"unchanged":1}', 'the sync respects this choice');
SELECT is(pg_temp.state('0126'), 'posted -26.00 entry -26.00,26.00', 'the kept line stays in the books');
SELECT is(pg_temp.accept('0123')->>'action', 'excluded', 'the person takes a line out');
SELECT is(pg_temp.state('0123'), 'void -23.00 excluded', 'the line has no entry');

-- ---------------------------------------------------------------------------
-- 4. A new cancel in the sync
-- ---------------------------------------------------------------------------
SELECT pg_temp.pair('0141', '0241', -41, 'ac06');
SELECT pg_temp.line('0142', -42, 'ac06', '2026-03-05', 'posted');
SELECT pg_temp.line('0143', -43);
UPDATE mark SET books = pg_temp.books();
-- The batch has both IDs. The good copy keeps its new status, and the row of each ID is correct.
SELECT is(pg_temp.sync(pg_temp.stripe('0141', 'void', -41, 2), pg_temp.stripe('0241', 'posted', -41, 5), pg_temp.stripe('0142', 'void', -42, 2)),
  '{"swapped":1,"unchanged":1,"review":1}', 'a new cancel swaps to the good copy, or it waits for a person');
SELECT is(pg_temp.bank('0141') || ' / ' || pg_temp.bank('0241'), '0241 posted 0241 posted in / 0141 void 0141 void out', 'the good copy is in the books');
SELECT is((SELECT raw_data->>'updated' FROM bank_transactions WHERE id = pg_temp.id('0141')), '5', 'the line has the newest copy');
SELECT is(pg_temp.review('0142')->>'reason', 'no_copy', 'the other line waits');
SELECT is(pg_temp.books(), (SELECT books FROM mark), 'the books are the same');
SELECT is(pg_temp.sync(pg_temp.stripe('0143', 'void', -43, 2)), '{"review":1}', 'a canceled line with no category also waits for a person');
SELECT is(pg_temp.accept('0143')->>'action', 'excluded', 'the person takes it out of the list');
UPDATE mark SET snap = pg_temp.snapshot();
SELECT is(pg_temp.sync(pg_temp.stripe('0141', 'void', -41, 2), pg_temp.stripe('0241', 'posted', -41, 5), pg_temp.stripe('0142', 'void', -42, 2)), '{"unchanged":2,"review":1}', 'a second sync finds equal lines');
SELECT is(pg_temp.snapshot(), (SELECT snap FROM mark), 'it writes nothing');
-- The bank cancels the good copy too
SELECT is(pg_temp.sync(pg_temp.stripe('0241', 'void', -41, 6)), '{"review":1}', 'a cancel of the last copy waits for a person');
SELECT is(pg_temp.state('0141'), 'posted -41.00 entry -41.00,41.00', 'the payment stays in the books');
-- The bank posts the first copy again
SELECT is(pg_temp.sync(pg_temp.stripe('0141', 'posted', -41, 7), pg_temp.stripe('0241', 'void', -41, 6)), '{"swapped":1,"updated":1}', 'a copy that returns is the good copy again');
SELECT is(pg_temp.bank('0141') || ' / ' || pg_temp.bank('0241'), '0141 posted 0141 posted in / 0241 void 0241 void out', 'one copy is in the books');
-- Two cancels and one copy in one batch
SELECT pg_temp.pair('0144', '0244', -44, 'ac06');
SELECT pg_temp.line('0154', -44, 'ac06', '2026-03-06', 'posted');
SELECT is(pg_temp.sync(pg_temp.stripe('0144', 'void', -44, 2), pg_temp.stripe('0154', 'void', -44, 2)), '{"review":2}', 'the order in the batch selects no line');
-- Both copies are canceled in one batch
SELECT pg_temp.pair('0145', '0245', -45, 'ac06');
SELECT is(pg_temp.sync(pg_temp.stripe('0145', 'void', -45, 2), pg_temp.stripe('0245', 'void', -45, 2)), '{"updated":1,"review":1}', 'a copy that the same batch cancels is not good');
SELECT is(pg_temp.state('0145'), 'posted -45.00 entry -45.00,45.00', 'the payment waits in the books');
-- The copy can belong to a different line that is good in the books. A swap here counts that payment two times.
SELECT pg_temp.pair('0147', '0247', -47, 'ac06');
SELECT pg_temp.line('0157', -47, 'ac06', '2026-03-08', 'posted');
SELECT is(pg_temp.sync(pg_temp.stripe('0157', 'void', -47, 2)) || jsonb_build_object('reason', pg_temp.review('0157')->>'reason'), '{"review":1,"reason":"copy_choice"}', 'the copy of a different payment is not used without a person');
-- The other line can be in a different bank account
SELECT pg_temp.pair('0150', '0250', -50, 'ac06');
SELECT pg_temp.line('0160', -50, 'ac06', '2026-03-06', 'posted', 'c2');
SELECT is(pg_temp.sync(pg_temp.stripe('0150', 'void', -50, 2)) || jsonb_build_object('reason', pg_temp.review('0150')->>'reason'), '{"review":1,"reason":"copy_choice"}', 'a line of a different bank account can own the copy');
-- The bank gives the payment a new ID, and that line is not excluded
SELECT pg_temp.line('0151', -51, 'ac06');
SELECT pg_temp.line('0161', -51, 'ac06', '2026-03-08', 'posted');
SELECT is(pg_temp.sync(pg_temp.stripe('0151', 'void', -51, 2)), '{"review":1}', 'a canceled hold with a posted line waits for a person');
SELECT is(pg_temp.review('0151') - 'split_key' @> '{"reason":"other_line","detail":"Mar 8, 2026 Test line 0161","can_accept":true,"copies":[]}', true, 'the person sees the other line');
SELECT is(pg_temp.accept('0151')->>'action', 'excluded', 'the person takes the canceled one out');
-- One bank row can hold two Stripe accounts
SELECT pg_temp.pair('0148', '0248', -48, 'ac06');
UPDATE bank_transactions SET raw_data = raw_data || '{"account":"fca_other"}' WHERE id = pg_temp.id('0248');
SELECT is(pg_temp.sync(pg_temp.stripe('0148', 'void', -48, 2)) || jsonb_build_object('reason', pg_temp.review('0148')->>'reason'), '{"review":1,"reason":"copy_choice"}', 'a copy of a different account needs a person');
-- A pending copy
SELECT pg_temp.line('0149', -49, 'ac06', '2026-03-05', 'posted');
SELECT pg_temp.line('0249', -49);
UPDATE bank_transactions SET excluded_reason = 'Duplicate' WHERE id = pg_temp.id('0249');
SELECT is(pg_temp.sync(pg_temp.stripe('0149', 'void', -49, 2)), '{"review":1}', 'a posted line does not get a pending copy without a person');
SELECT is(pg_temp.sync(pg_temp.stripe('0149', 'void', -49, 2), pg_temp.stripe('0249', 'posted', -49, 3)), '{"swapped":1,"updated":1}', 'after the copy posts, the sync swaps it');

-- ---------------------------------------------------------------------------
-- 5. A held amount of a different line does not change a result during the repair
-- ---------------------------------------------------------------------------
-- 0162 becomes -52, so it also fits the copy 0252. 0163 leaves -53. The copy 0254 becomes -54.
SELECT pg_temp.pair('0152', '0252', -52, 'ac06');
SELECT pg_temp.line('0162', -62, 'ac06', '2026-03-06');
SELECT pg_temp.pair('0163', '0253', -53, 'ac06');
SELECT pg_temp.line('0153', -53, 'ac06', '2026-03-06');
SELECT pg_temp.line('0164', -54, 'ac06', '2026-03-05', 'posted');
SELECT pg_temp.line('0155', -64, NULL, '2026-03-05', 'posted');
UPDATE bank_transactions SET excluded_reason = 'Duplicate' WHERE id = pg_temp.id('0155');
UPDATE bank_transactions SET created_at = now() - interval '30 days' WHERE id IN (pg_temp.id('0152'), pg_temp.id('0162'), pg_temp.id('0163'), pg_temp.id('0153'), pg_temp.id('0164'), pg_temp.id('0155'));
SELECT is(pg_temp.sync(pg_temp.cancel('0152', -52), pg_temp.old(pg_temp.stripe('0162', 'posted', -52, 2)), pg_temp.cancel('0163', -53),
  pg_temp.old(pg_temp.stripe('0153', 'posted', -63, 2)), pg_temp.cancel('0164', -54), pg_temp.old(pg_temp.stripe('0155', 'posted', -54, 2))), '{"held":6}', 'six old differences wait');
CREATE TEMP TABLE seen AS SELECT right(x->>'bank_transaction_id', 4) AS n, concat_ws(' ', x->>'result', x->>'reason') AS result
  FROM jsonb_array_elements(preview_bank_feed_repair(pg_temp.id('a1'))->'rows') x;
SELECT is((SELECT string_agg(n || ' ' || result, ', ' ORDER BY n) FROM seen),
  '0152 review copy_choice, 0153 amount, 0155 facts, 0162 amount, 0163 swap, 0164 swap', 'the report uses the newest amount of each line');
CREATE TEMP TABLE step AS SELECT 0 AS n, jsonb_build_object('next_token', pg_temp.token()) AS r;
DO $$ BEGIN
  FOR i IN 1..6 LOOP
    INSERT INTO step SELECT i, apply_bank_feed_repair(pg_temp.id('a1'), r->>'next_token', true, 1) FROM step WHERE n = i - 1 AND COALESCE((r->>'remaining')::int, 1) > 0;
  END LOOP;
END $$;
SELECT is((SELECT r->>'remaining' FROM step ORDER BY n DESC LIMIT 1), '0', 'a repair with one line in each part completes');
SELECT is(pg_temp.bank('0163') || ' / ' || pg_temp.bank('0164') || ' / ' || pg_temp.reason('0152'), '0253 posted 0253 posted in / 0155 posted 0155 posted in / copy_choice', 'each line gets the result of the report');
SELECT is(pg_temp.state('0155') || ' / ' || pg_temp.state('0164'), 'void -54.00 excluded / posted -54.00 entry -54.00,54.00', 'both rows of the swap have the amount of the payment');

-- A swap puts a good line near a different canceled line. The token stays correct.
SELECT pg_temp.line('0171', -71, 'ac06', '2026-03-05', 'posted');
SELECT pg_temp.line('0271', -71, NULL, '2026-03-01', 'posted');
SELECT pg_temp.line('0181', -71, 'ac06', '2026-03-10', 'posted');
UPDATE bank_transactions SET excluded_reason = 'Duplicate' WHERE id = pg_temp.id('0271');
UPDATE bank_transactions SET created_at = now() - interval '30 days' WHERE id IN (pg_temp.id('0171'), pg_temp.id('0271'), pg_temp.id('0181'));
SELECT pg_temp.sync(pg_temp.cancel('0171', -71), pg_temp.cancel('0181', -71));
DELETE FROM step;
INSERT INTO step SELECT 1, pg_temp.repair(1);
INSERT INTO step SELECT 2, apply_bank_feed_repair(pg_temp.id('a1'), r->>'next_token', true, 1) FROM step WHERE n = 1;
SELECT is((SELECT string_agg(r->>'applied', ' ' ORDER BY n) FROM step) || ' ' || pg_temp.reason('0181'), '1 0 other_line', 'the first part swaps, and the second part accepts its token');
-- A person kept the old amount of the copy, but the bank has a different amount
SELECT pg_temp.pair('0172', '0272', -72, 'ac06');
INSERT INTO bank_feed_changes (bank_transaction_id, restaurant_id, reason, stripe_data, new_status, new_amount, dismissed_at)
VALUES (pg_temp.id('0272'), pg_temp.id('a1'), 'split', pg_temp.stripe('0272', 'posted', -82, 2), 'posted', -82, now());
SELECT is(pg_temp.sync(pg_temp.stripe('0172', 'void', -72, 2)) || jsonb_build_object('reason', pg_temp.review('0172')->>'reason'), '{"review":1,"reason":"copy_in_use"}', 'a copy with a different bank amount is not used');

-- ---------------------------------------------------------------------------
-- 6. Rights
-- ---------------------------------------------------------------------------
SELECT is((SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'bank\_feed\_%'
           AND (has_function_privilege('authenticated', p.oid, 'execute') OR has_function_privilege('anon', p.oid, 'execute'))), 0, 'no client can call an internal function');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, status)
VALUES (pg_temp.id('c3'), pg_temp.id('b1'), 'fa_84c_3', 'Test Bank', '0003', 'connected');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, raw_data, excluded_reason)
VALUES (pg_temp.id('0344'), pg_temp.id('b1'), pg_temp.id('c3'), 'fctxn_84c_0344', '2026-03-05 12:00+00', 'Other line', -44, 'posted', pg_temp.stripe('0344', 'posted', -44), 'Duplicate');
SELECT is(pg_temp.err($$SELECT pg_temp.choose('0144', '0344')$$) || ' ' || pg_temp.bank('0344'), 'LG042 0344 posted 0344 posted out', 'a user cannot select a line of a different restaurant');
SELECT pg_temp.sign_in('3');
SELECT is(pg_temp.err($$SELECT pg_temp.choose('0144', '0244')$$), '42501', 'staff cannot select a copy');
SELECT pg_temp.sign_in('2');
SELECT is(pg_temp.err($$SELECT pg_temp.choose('0144', '0244')$$), '42501', 'a user of a different restaurant cannot select a copy');

SELECT * FROM finish();
ROLLBACK;
