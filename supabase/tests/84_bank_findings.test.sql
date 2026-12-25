-- Findings of the independent review. Criteria: docs/accounting/packages/04-bank-accounts.md. Invented data only.
BEGIN;
SELECT plan(70);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('84000000-0000-0000-0000-000000000001', 'bank-owner@example.com'),
  ('84000000-0000-0000-0000-000000000002', 'bank-outsider@example.com'),
  ('84000000-0000-0000-0000-000000000003', 'bank-staff@example.com'),
  ('84000000-0000-0000-0000-000000000004', 'bank-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('84000000-0000-0000-0000-0000000000a1', 'Bank Test A', 'America/Chicago'),
  ('84000000-0000-0000-0000-0000000000b1', 'Bank Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('84000000-0000-0000-0000-000000000001', '84000000-0000-0000-0000-0000000000a1', 'owner'),
  ('84000000-0000-0000-0000-000000000002', '84000000-0000-0000-0000-0000000000b1', 'owner'),
  ('84000000-0000-0000-0000-000000000003', '84000000-0000-0000-0000-0000000000a1', 'staff'),
  ('84000000-0000-0000-0000-000000000004', '84000000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('84000000-0000-0000-0000-00000000ac00', '84000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('84000000-0000-0000-0000-00000000ac01', '84000000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('84000000-0000-0000-0000-00000000ac02', '84000000-0000-0000-0000-0000000000a1', '1031', 'Test Savings', 'asset', 'cash', 'debit'),
  ('84000000-0000-0000-0000-00000000ac03', '84000000-0000-0000-0000-0000000000a1', '2011', 'Test Card', 'liability', 'credit_card', 'credit'),
  ('84000000-0000-0000-0000-00000000ac06', '84000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('84000000-0000-0000-0000-00000000ac07', '84000000-0000-0000-0000-0000000000a1', '6100', 'Repairs', 'expense', 'operating_expenses', 'debit'),
  ('84000000-0000-0000-0000-00000000ac08', '84000000-0000-0000-0000-0000000000a1', '1050', 'Transfer Clearing Account', 'asset', 'cash', 'debit'),
  ('84000000-0000-0000-0000-00000000ac09', '84000000-0000-0000-0000-0000000000a1', '3010', 'Inter-Account Transfer', 'equity', 'owners_equity', 'credit'),
  ('84000000-0000-0000-0000-00000000bc01', '84000000-0000-0000-0000-0000000000b1', '1000', 'Cash', 'asset', 'cash', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
-- The migration adds these roles for the restaurants that exist before it.
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('84000000-0000-0000-0000-0000000000a1', 'transfer_clearing', '', '84000000-0000-0000-0000-00000000ac08'),
  ('84000000-0000-0000-0000-0000000000a1', 'transfer_clearing', 'equity', '84000000-0000-0000-0000-00000000ac09')
ON CONFLICT DO NOTHING;
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('84000000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31', true, now());
-- c1 checking, c2 savings, c3 card, c4 a disconnected row, c5 the shared PDF row
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, status) VALUES
  ('84000000-0000-0000-0000-0000000000c1', '84000000-0000-0000-0000-0000000000a1', 'fa_84_1', 'Test Bank', '0001', 'connected'),
  ('84000000-0000-0000-0000-0000000000c2', '84000000-0000-0000-0000-0000000000a1', 'fa_84_2', 'Test Bank', '0002', 'connected'),
  ('84000000-0000-0000-0000-0000000000c3', '84000000-0000-0000-0000-0000000000a1', 'fa_84_3', 'Test Card Co', '0003', 'connected'),
  ('84000000-0000-0000-0000-0000000000c4', '84000000-0000-0000-0000-0000000000a1', 'fa_84_4', 'Test Bank', NULL, 'disconnected'),
  ('84000000-0000-0000-0000-0000000000c5', '84000000-0000-0000-0000-0000000000a1', 'manual_84', 'Manual Upload', NULL, 'connected');

-- A bank line. The time 12:00 UTC marks a date with no time.
CREATE FUNCTION pg_temp.line(p_n text, p_bank text, p_day date, p_amount numeric) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (('84000000-0000-0000-0000-00000000' || p_n)::uuid, '84000000-0000-0000-0000-0000000000a1',
          ('84000000-0000-0000-0000-0000000000' || p_bank)::uuid, 'txn_84_' || p_n,
          (p_day::text || ' 12:00:00+00')::timestamptz, 'Test line ' || p_n, p_amount)
  RETURNING id $$;
CREATE FUNCTION pg_temp.id(p_n text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('84000000-0000-0000-0000-00000000' || lpad(p_n, 4, '0'))::uuid $$;
CREATE FUNCTION pg_temp.bal(p_n text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = pg_temp.id(p_n) $$;
CREATE FUNCTION pg_temp.net_income() RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount - l.debit_amount), 0) FROM journal_entry_lines l
  JOIN chart_of_accounts a ON a.id = l.account_id
  WHERE a.restaurant_id = pg_temp.id('a1') AND a.account_type IN ('revenue', 'expense', 'cogs') $$;
CREATE FUNCTION pg_temp.active(p_type text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries WHERE restaurant_id = pg_temp.id('a1') AND reference_type = p_type
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
-- The number of active entries that count one bank line.
CREATE FUNCTION pg_temp.covers(p_n text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries WHERE restaurant_id = pg_temp.id('a1')
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL
    AND ((reference_type = 'bank_transaction' AND reference_id = pg_temp.id(p_n))
      OR (reference_type = 'bank_transfer' AND reference_id IN (
            SELECT pg_temp.id(p_n) UNION SELECT transfer_pair_id FROM bank_transactions WHERE id = pg_temp.id(p_n)))) $$;
CREATE FUNCTION pg_temp.entries() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries WHERE restaurant_id = pg_temp.id('a1') $$;
-- Run a query that returns one value. An error becomes {"error": code}, so
-- one missing function does not stop the file.
CREATE FUNCTION pg_temp.call(p_query text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  EXECUTE p_query INTO v;
  RETURN v;
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('error', SQLSTATE, 'message', SQLERRM);
END $$;
CREATE FUNCTION pg_temp.sign_in(p_n text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN p_n = 'anon' THEN '{"role":"anon"}'
    ELSE json_build_object('sub', pg_temp.id(p_n), 'role', 'authenticated')::text END, true) $$;

UPDATE connected_banks SET ledger_account_id = pg_temp.id('ac01') WHERE id = pg_temp.id('c1');
UPDATE connected_banks SET ledger_account_id = pg_temp.id('ac03') WHERE id = pg_temp.id('c3');
SELECT pg_temp.sign_in('1');

-- 1. Undo of an exclude, while a transfer waits for the line
SELECT pg_temp.line('0101', 'c3', '2026-03-05', 70);
SELECT categorize_bank_transaction(pg_temp.id('0101'), pg_temp.id('ac06'));
SELECT exclude_bank_transaction(pg_temp.id('0101'), 'Test');
SELECT pg_temp.line('0102', 'c1', '2026-03-05', -70);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0102'), pg_temp.id('c3'))$$);
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0101'))$$)->>'action', 'joined', 'the line joins the transfer that waits for it');
SELECT is(pg_temp.net_income(), 0::numeric, 'the undo adds no income');
SELECT is(pg_temp.bal('ac03'), 70.00, 'the card counts the money one time');
SELECT is((SELECT jsonb_build_array(transfer_pair_id, category_id, is_split) FROM bank_transactions WHERE id = pg_temp.id('0101')), jsonb_build_array(pg_temp.id('0102'), NULL, false), 'the line has no category now');
SELECT pg_temp.line('0103', 'c3', '2026-03-06', 71);
SELECT exclude_bank_transaction(pg_temp.id('0103'), 'Test');
SELECT pg_temp.line('0104', 'c1', '2026-03-06', -71);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0104'), pg_temp.id('c3'))$$);
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0103'))$$)->>'action', 'joined', 'a line with no category joins too');
SELECT pg_temp.line('0105', 'c3', '2026-05-20', 72);
SELECT categorize_bank_transaction(pg_temp.id('0105'), pg_temp.id('ac06'));
SELECT exclude_bank_transaction(pg_temp.id('0105'), 'Test');
SELECT pg_temp.line('0106', 'c1', '2026-03-06', -72);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0106'), pg_temp.id('c3'))$$);
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0105'))$$)->>'action', 'needs_review', 'a late line goes to the review list and posts nothing');
SELECT is(pg_temp.net_income(), 0::numeric, 'the late line adds no income');

-- 2. Move of an upload with an older category change
CREATE FUNCTION pg_temp.move(p_upload text, p_bank text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.call(format('SELECT move_statement_upload(%L, %L, true, move_statement_upload(%L, %L)->>''token'')',
    pg_temp.id(p_upload), pg_temp.id(p_bank), pg_temp.id(p_upload), pg_temp.id(p_bank))) $$;
INSERT INTO bank_statement_uploads (id, restaurant_id, file_name) VALUES
  (pg_temp.id('e1'), pg_temp.id('a1'), 'a.pdf'), (pg_temp.id('e2'), pg_temp.id('a1'), 'b.pdf');
CREATE FUNCTION pg_temp.old_change(p_n text, p_now text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_amount numeric := (SELECT -amount FROM bank_transactions WHERE id = pg_temp.id(p_n)); v_entry uuid;
BEGIN
  PERFORM post_journal_entry(pg_temp.id('a1'), '2026-03-10', 'Old', jsonb_build_array(
    jsonb_build_object('account_id', pg_temp.id('ac06'), 'debit', v_amount), jsonb_build_object('account_id', pg_temp.id('ac00'), 'credit', v_amount)),
    'bank_transaction', pg_temp.id(p_n));
  v_entry := post_journal_entry(pg_temp.id('a1'), '2026-03-10', 'Older change', jsonb_build_array(
    jsonb_build_object('account_id', pg_temp.id('ac07'), 'debit', v_amount), jsonb_build_object('account_id', pg_temp.id('ac06'), 'credit', v_amount)),
    'reclassification', gen_random_uuid());
  INSERT INTO transaction_reclassifications (restaurant_id, bank_transaction_id, new_category_id, reclass_journal_entry_id)
  VALUES (pg_temp.id('a1'), pg_temp.id(p_n), pg_temp.id('ac07'), v_entry);
  UPDATE bank_transactions SET is_categorized = true, category_id = pg_temp.id(p_now) WHERE id = pg_temp.id(p_n);
END $$;
SELECT pg_temp.line('0111', 'c5', '2026-03-10', -40);
SELECT pg_temp.old_change('0111', 'ac07');
SELECT pg_temp.line('0112', 'c5', '2026-03-10', -41);
SELECT pg_temp.old_change('0112', 'ac06');
UPDATE bank_transactions SET statement_upload_id = pg_temp.id('e1') WHERE id = pg_temp.id('0111');
UPDATE bank_transactions SET statement_upload_id = pg_temp.id('e2') WHERE id = pg_temp.id('0112');
SELECT is(pg_temp.move('e1', 'c1')->>'action', 'moved', 'the upload moves');
SELECT is(pg_temp.covers('0111'), 1, 'the moved line has one entry');
SELECT is((SELECT sum(l.debit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
           WHERE e.reference_id = pg_temp.id('0111') AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL AND l.account_id = pg_temp.id('ac07')), 40.00, 'the entry uses the present category');
SELECT is(pg_temp.call($$SELECT move_statement_upload(pg_temp.id('e2'), pg_temp.id('c1'))->'problems'->0->'bank_transaction_id'$$), to_jsonb(pg_temp.id('0112')), 'the preview shows a line whose category and entries differ');
SELECT is(pg_temp.move('e2', 'c1')->>'error', 'LG042', 'the move refuses that line');

-- 11. The token of the upload move
SELECT is(pg_temp.call($$SELECT move_statement_upload(pg_temp.id('e2'), pg_temp.id('c1'), true)$$)->>'error', 'LG043', 'the move needs the token of the preview');
SELECT is(pg_temp.call($$SELECT move_statement_upload(pg_temp.id('e2'), pg_temp.id('c1'), true, 'old')$$)->>'error', 'LG043', 'an old token is refused');

-- 3. A link after the import
SELECT pg_temp.line('0121', 'c1', '2026-03-12', -80);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0121'), pg_temp.id('c3'))$$);
UPDATE connected_banks SET status = 'disconnected' WHERE id = pg_temp.id('c3');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES (pg_temp.id('c6'), pg_temp.id('a1'), 'fa_84_6', 'Test Card Co');
SELECT pg_temp.line('0122', 'c6', '2026-03-13', 80);
SELECT ok((SELECT NOT is_transfer FROM bank_transactions WHERE id = pg_temp.id('0122')), 'a line of a row with no link does not join');
SELECT pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c6'), pg_temp.id('ac03'))$$);
SELECT is((SELECT transfer_pair_id FROM bank_transactions WHERE id = pg_temp.id('0122')), pg_temp.id('0121'), 'the link joins the line to the transfer that waits');
SELECT pg_temp.line('0123', 'c1', '2026-03-12', -81);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0123'), pg_temp.id('c3'))$$);
SELECT pg_temp.line('0124', 'c2', '2026-03-13', 81);
SELECT categorize_bank_transaction(pg_temp.id('0124'), pg_temp.id('ac06'));
UPDATE bank_transactions SET connected_bank_id = pg_temp.id('c6') WHERE id = pg_temp.id('0124');
SELECT is(pg_temp.call($$SELECT to_jsonb(other_side_id) FROM get_open_bank_transfers(pg_temp.id('a1')) WHERE bank_transaction_id = pg_temp.id('0123')$$), to_jsonb(pg_temp.id('0124')), 'the screen shows a fitting line that already has a category');

-- A line that pays an expense is not the other side of a transfer
SELECT pg_temp.line('0125', 'c1', '2026-03-12', 82);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0125'), pg_temp.id('c3'))$$);
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES (pg_temp.id('c7'), pg_temp.id('a1'), 'fa_84_7', 'Test Card Two');
SELECT pg_temp.line('0126', 'c7', '2026-03-13', -82);
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, payment_method, amount, issue_date) VALUES (pg_temp.id('f7'), pg_temp.id('a1'), 'Vendor Seven', 'ach', 82, '2026-03-12');
SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f7'), pg_temp.id('0126'))$$);
UPDATE connected_banks SET status = 'disconnected' WHERE id = pg_temp.id('c6');
SELECT pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c7'), pg_temp.id('ac03'))$$);
SELECT is((SELECT jsonb_build_array(b.ledger_account_id, t.is_transfer) FROM bank_transactions t JOIN connected_banks b ON b.id = t.connected_bank_id WHERE t.id = pg_temp.id('0126')), jsonb_build_array(pg_temp.id('ac03'), false), 'a link does not join a line that pays an expense');
UPDATE connected_banks SET status = 'disconnected' WHERE id = pg_temp.id('c7');
UPDATE connected_banks SET status = 'connected' WHERE id = pg_temp.id('c6');

-- 4. An exclude always has an undo
SELECT pg_temp.line('0131', 'c1', '2026-03-14', -30);
SELECT categorize_bank_transaction(pg_temp.id('0131'), pg_temp.id('ac07'));
SELECT exclude_bank_transaction(pg_temp.id('0131'), 'Test');
UPDATE chart_of_accounts SET is_active = false WHERE id = pg_temp.id('ac07');
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0131'))$$)->>'action', 'needs_review', 'the undo works when the category is off');
SELECT is((SELECT jsonb_build_array(excluded_reason, is_categorized, category_id) FROM bank_transactions WHERE id = pg_temp.id('0131')), jsonb_build_array(NULL, false, NULL), 'the line is in the review list with no category');
UPDATE chart_of_accounts SET is_active = true WHERE id = pg_temp.id('ac07');
SELECT pg_temp.line('0132', 'c1', '2026-03-14', -31);
UPDATE bank_transactions SET is_categorized = true, excluded_reason = 'Old' WHERE id = pg_temp.id('0132');
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0132'))$$)->>'action', 'needs_review', 'the undo works when there is no earlier entry');

-- 5. The mark of a line that had no transfer check
SELECT pg_temp.line('0141', 'c1', '2026-03-15', -11);
UPDATE bank_transactions SET is_transfer = true WHERE id = pg_temp.id('0141');
SELECT pg_temp.line('0142', 'c1', '2026-03-15', -12);
SELECT pg_temp.call($$WITH x AS (UPDATE bank_transactions SET is_transfer = true, transfer_check_pending = true WHERE id = pg_temp.id('0142') RETURNING 1) SELECT to_jsonb(count(*)) FROM x$$);
SELECT pg_temp.call($$SELECT to_jsonb(resolve_pending_transfer_checks())$$);
SELECT is((SELECT jsonb_build_array(is_transfer, to_jsonb(b)->'transfer_check_pending') FROM bank_transactions b WHERE id = pg_temp.id('0142')), '[false, false]'::jsonb, 'the next check clears the mark when no transfer waits');
SELECT ok((SELECT is_transfer FROM bank_transactions WHERE id = pg_temp.id('0141')), 'the check keeps a mark that a person set');
SELECT pg_temp.line('0143', 'c1', '2026-03-15', -13);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0143'), pg_temp.id('c6'))$$);
SELECT pg_temp.line('0144', 'c2', '2026-03-15', 13);
SELECT exclude_bank_transaction(pg_temp.id('0144'), 'Test');
UPDATE bank_transactions SET connected_bank_id = pg_temp.id('c6'), is_transfer = true, transfer_check_pending = true WHERE id = pg_temp.id('0144');
SELECT pg_temp.call($$SELECT to_jsonb(resolve_pending_transfer_checks())$$);
SELECT is((SELECT jsonb_build_array(is_transfer, transfer_check_pending, transfer_pair_id, excluded_reason) FROM bank_transactions WHERE id = pg_temp.id('0144')), '[false, false, null, "Test"]'::jsonb, 'the check never joins an excluded line');
SELECT is((SELECT count(*)::int FROM cron.job WHERE jobname = 'resolve-pending-transfer-checks'), 1, 'a job runs the check');

-- 6. Currency
SELECT pg_temp.line('0151', 'c1', '2026-03-16', -90);
SELECT pg_temp.line('0152', 'c6', '2026-03-16', 90);
UPDATE bank_transactions SET currency = 'cad' WHERE id = pg_temp.id('0152');
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM suggest_bank_transfers(pg_temp.id('a1')) WHERE outflow_id = pg_temp.id('0151')$$), '0'::jsonb, 'two currencies give no suggestion');
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0151'), pg_temp.id('0152'))$$)->>'error', 'LG042', 'two currencies are not one transfer');
UPDATE bank_transactions SET currency = 'usd' WHERE id = pg_temp.id('0152');
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0151'), pg_temp.id('0152'))$$)->>'action', 'posted', 'usd and USD are the same currency');
SELECT pg_temp.line('0153', 'c1', '2026-03-16', -91);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0153'), pg_temp.id('c6'))$$);
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, currency)
VALUES (pg_temp.id('0154'), pg_temp.id('a1'), pg_temp.id('c6'), 'txn_84_cad', '2026-03-17 12:00+00', 'Test', 91, 'CAD');
SELECT is((SELECT transfer_pair_id FROM bank_transactions WHERE id = pg_temp.id('0154')), NULL, 'a line in a different currency does not join');
SELECT pg_temp.line('0155', 'c1', '2026-03-17', -92);
SELECT pg_temp.line('0156', 'c1', '2026-03-17', -92);
UPDATE bank_transactions SET currency = 'cad' WHERE id = pg_temp.id('0156');
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_possible_duplicate_bank_lines(pg_temp.id('a1')) WHERE amount = -92$$), '0'::jsonb, 'two currencies are not a duplicate');

-- 7. One refresh of the balances in each request
-- Each refresh is one UPDATE statement on the accounts.
CREATE TEMP TABLE refreshes (n int);
CREATE FUNCTION pg_temp.count_refresh() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO refreshes VALUES (1); RETURN NULL; END $$;
CREATE TRIGGER zz_count_refresh AFTER UPDATE ON chart_of_accounts FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.count_refresh();
CREATE FUNCTION pg_temp.refresh_count(p_query text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  DELETE FROM refreshes;
  v := pg_temp.call(p_query);
  RETURN CASE WHEN v ? 'error' THEN -1 ELSE (SELECT count(*) FROM refreshes) END;
END $$;
SELECT pg_temp.line('0161', 'c1', '2026-03-18', -13);
SELECT categorize_bank_transaction(pg_temp.id('0161'), pg_temp.id('ac07'));
SELECT is(pg_temp.refresh_count($$SELECT create_one_sided_transfer(pg_temp.id('0161'), pg_temp.id('c6'))$$), 1, 'a transfer of a categorized line refreshes the balances one time');
SELECT pg_temp.line('0162', 'c1', '2026-03-18', -14);
SELECT pg_temp.line('0163', 'c6', '2026-03-18', 14);
SELECT categorize_bank_transaction(pg_temp.id('0162'), pg_temp.id('ac07'));
SELECT categorize_bank_transaction(pg_temp.id('0163'), pg_temp.id('ac07'));
SELECT is(pg_temp.refresh_count($$SELECT accept_bank_transfer(pg_temp.id('0162'), pg_temp.id('0163'))$$), 1, 'an accepted pair refreshes the balances one time');
SELECT pg_temp.line('0164', 'c1', '2026-03-19', -15);
SELECT pg_temp.line('0165', 'c6', '2026-03-19', 15);
SELECT pg_temp.line('0166', 'c1', '2026-03-20', -16);
SELECT pg_temp.line('0167', 'c6', '2026-03-20', 16);
SELECT categorize_bank_transaction(pg_temp.id(n), pg_temp.id('ac08')) FROM unnest(ARRAY['0164', '0165', '0166', '0167']) n;
SELECT is(pg_temp.refresh_count($$SELECT apply_transfer_clearing_repair(pg_temp.id('a1'), preview_transfer_clearing_repair(pg_temp.id('a1'))->>'token', true)$$), 1, 'the clearing repair of two pairs refreshes the balances one time');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id = pg_temp.id('a1') AND current_balance <> compute_account_balance(id)), 0, 'the cached account balances are current');

-- 8. The brand of an entry that the match posts
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES (pg_temp.id('5e01'), pg_temp.id('a1'), 'Brand One');
UPDATE chart_of_accounts SET default_segment_id = pg_temp.id('5e01') WHERE id = pg_temp.id('ac07');
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date) VALUES
  (pg_temp.id('f1'), pg_temp.id('a1'), 'Vendor One', pg_temp.id('ac07'), 'ach', 17, '2026-03-21'),
  (pg_temp.id('f2'), pg_temp.id('a1'), 'Vendor Two', pg_temp.id('ac07'), 'ach', 500, '2026-03-21');
SELECT pg_temp.line('0171', 'c1', '2026-03-21', -17);
UPDATE bank_transactions SET is_categorized = true, category_id = pg_temp.id('ac07') WHERE id = pg_temp.id('0171');
SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f1'), pg_temp.id('0171'))$$);
SELECT is((SELECT l.segment_id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
           WHERE e.reference_id = pg_temp.id('0171') AND l.account_id = pg_temp.id('ac07')), pg_temp.id('5e01'), 'the posted entry has the brand of the account');

-- 9. An account with a different job
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES (pg_temp.id('a1'), 'tips_payable', pg_temp.id('ac02'));
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), pg_temp.id('ac02'))$$)->>'error', 'LG004', 'an account with a role cannot be the account of a bank');
SELECT throws_ok($$SELECT link_bank_ledger_account('84000000-0000-0000-0000-0000000000c2', '84000000-0000-0000-0000-00000000ac02')$$, 'LG004', 'The books use this account for a different job. Choose a different account', 'the error gives the reason');

-- 10. A match with two amounts
SELECT pg_temp.line('0181', 'c1', '2026-03-21', -20);
CREATE TEMP TABLE m AS SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f2'), pg_temp.id('0181'))$$) AS v;
SELECT is((SELECT v FROM m), '{"action": "amount_differs", "expense_amount": 500.00, "bank_amount": 20.00}'::jsonb, 'a match with two amounts asks first');
SELECT is((SELECT status FROM pending_outflows WHERE id = pg_temp.id('f2')), 'pending', 'the expense stays open');
SELECT is(pg_temp.covers('0181'), 0, 'the line has no entry');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f2'), pg_temp.id('0181'), true)$$)->>'action', 'matched', 'the user confirms the difference');

-- 13. The source of an accepted suggestion
CREATE FUNCTION pg_temp.sources(p_n text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(entry_source, ',' ORDER BY reverses_entry_id IS NOT NULL) FROM journal_entries e
  WHERE e.reference_id = pg_temp.id(p_n) OR e.reverses_entry_id IN (SELECT id FROM journal_entries WHERE reference_id = pg_temp.id(p_n)) $$;
SELECT pg_temp.line('0191', 'c1', '2026-03-22', -61);
SELECT pg_temp.line('0192', 'c6', '2026-03-22', 61);
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0191'), pg_temp.id('0192'), 'ai')$$)->>'action', 'posted', 'an accepted suggestion can name its source');
SELECT is(pg_temp.sources('0191'), 'ai', 'the transfer entry has the source ai');
SELECT pg_temp.line('0193', 'c1', '2026-03-22', -62);
SELECT pg_temp.line('0194', 'c6', '2026-03-22', 62);
SELECT categorize_bank_transaction(pg_temp.id('0194'), pg_temp.id('ac07'));
SELECT pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0193'), pg_temp.id('0194'), 'connector')$$);
SELECT is(pg_temp.sources('0194'), 'user,connector', 'the reversal of the earlier category has the source connector');
SELECT pg_temp.line('0195', 'c1', '2026-03-22', -63);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0195'), pg_temp.id('c6'))$$);
SELECT pg_temp.line('0196', 'c6', '2026-05-22', 63);
SELECT pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0195'), pg_temp.id('0196'), 'ai')$$);
SELECT is((SELECT source FROM ledger_history WHERE event_type = 'transfer_joined' AND entity_id = pg_temp.id('0195')), 'ai', 'a join posts no entry, so the history has the source');
SELECT pg_temp.line('0197', 'c1', '2026-03-22', -64);
SELECT pg_temp.line('0198', 'c6', '2026-03-22', 64);
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0197'), pg_temp.id('0198'), 'system')$$)->>'error', '22023', 'a transfer refuses a different source');
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0197'), pg_temp.id('0198'), NULL)$$)->>'error', '22023', 'a transfer refuses an empty source');
SELECT pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0197'), pg_temp.id('0198'))$$);
SELECT is(pg_temp.sources('0197'), 'user', 'the call with two arguments has the source user');
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date)
SELECT pg_temp.id(f), pg_temp.id('a1'), 'Vendor ' || f, pg_temp.id('ac07'), 'ach', 18, '2026-03-21' FROM unnest(ARRAY['f3', 'f4', 'f5', 'f6']) f;
SELECT pg_temp.line(n, 'c1', '2026-03-23', -18) FROM unnest(ARRAY['0201', '0202', '0203', '0204']) n;
SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f3'), pg_temp.id('0201'), false, 'ai')$$);
SELECT is(pg_temp.sources('0201'), 'ai', 'the entry of a match has the source ai');
UPDATE bank_transactions SET is_categorized = true, category_id = pg_temp.id('ac07') WHERE id = pg_temp.id('0202');
SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f4'), pg_temp.id('0202'), p_source => 'connector')$$);
SELECT is(pg_temp.sources('0202'), 'connector', 'a missing entry has the source of the match');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f5'), pg_temp.id('0203'), false, 'rule')$$)->>'error', '22023', 'a match refuses a different source');
SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f5'), pg_temp.id('0203'))$$);
SELECT is(pg_temp.sources('0203'), 'user', 'the match with two arguments has the source user');
UPDATE bank_transactions SET is_reconciled = true WHERE id = pg_temp.id('0204');
SELECT throws_ok($$SELECT confirm_pending_outflow_match('84000000-0000-0000-0000-0000000000f6', '84000000-0000-0000-0000-000000000204', false, 'ai')$$, 'LG042', 'Cannot categorize a reconciled transaction', 'a reconciled line with no category cannot match');

-- 14. accept_bank_transfer checks the currency and the expenses. mark_as_transfer does not
SELECT ok(NOT has_function_privilege('authenticated', 'mark_as_transfer(uuid, uuid)', 'execute')
      AND NOT has_function_privilege('anon', 'mark_as_transfer(uuid, uuid)', 'execute')
      AND has_function_privilege('service_role', 'mark_as_transfer(uuid, uuid)', 'execute'), 'a client cannot call mark_as_transfer');

-- 12. Direct writes of a client
SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('1'), 'role', 'authenticated')::text, true);
CREATE TEMP TABLE writes AS SELECT * FROM (VALUES
  ('amount', 'amount = -1'), ('date', 'transaction_date = now()'), ('category', 'category_id = NULL'),
  ('categorized flag', 'is_categorized = false'), ('bank', 'connected_bank_id = ''84000000-0000-0000-0000-0000000000c1'''),
  ('id', 'id = gen_random_uuid()'), ('upload', 'statement_upload_id = ''84000000-0000-0000-0000-0000000000e1'''),
  ('split flag', 'is_split = true'), ('transfer flag', 'is_transfer = false'), ('exclude reason', 'excluded_reason = ''x''')) v(name, change);
GRANT SELECT ON writes TO authenticated;
SET LOCAL role TO authenticated;
SELECT throws_ok('UPDATE bank_transactions SET ' || change || ' WHERE id = ''84000000-0000-0000-0000-0000000001' || CASE WHEN name = 'bank' THEN '22' ELSE '81' END || '''', '42501', NULL, 'a client cannot change the ' || name || ' of a line') FROM writes WHERE name <> 'transfer flag';
SELECT throws_ok($$UPDATE bank_transactions SET is_transfer = false WHERE id = '84000000-0000-0000-0000-000000000122'$$, '42501', NULL, 'a client cannot change the transfer flag of a line');
SELECT throws_ok($$INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized)
  VALUES ('84000000-0000-0000-0000-0000000000a1', '84000000-0000-0000-0000-0000000000c1', 'txn_84_direct', now(), 'x', -1, true)$$, '42501', NULL, 'a client cannot add a line that is already categorized');
SELECT lives_ok($$INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized)
  VALUES ('84000000-0000-0000-0000-0000000000a1', '84000000-0000-0000-0000-0000000000c1', 'txn_84_import', '2026-03-25', 'x', -1, false)$$, 'the statement import can add a line');
SELECT lives_ok($$UPDATE bank_transactions SET notes = 'A note', suggested_category_id = '84000000-0000-0000-0000-00000000ac06' WHERE id = '84000000-0000-0000-0000-000000000181'$$, 'a client can change the notes and the suggestion');
SELECT throws_ok($$UPDATE connected_banks SET stripe_financial_account_id = 'other' WHERE id = '84000000-0000-0000-0000-0000000000c1'$$, '42501', NULL, 'a client cannot change the bank id of a row');
SELECT throws_ok($$INSERT INTO bank_transaction_splits (transaction_id, category_id, amount) VALUES ('84000000-0000-0000-0000-000000000181', '84000000-0000-0000-0000-00000000bc01', 20)$$, '42501', NULL, 'a client cannot write a split row');
SET LOCAL role TO postgres;
SET CONSTRAINTS ALL IMMEDIATE;
-- A line that names the upload of a different restaurant
INSERT INTO restaurants (id, name) VALUES (pg_temp.id('a9'), 'Other Test');
INSERT INTO bank_statement_uploads (id, restaurant_id, file_name) VALUES (pg_temp.id('e9'), pg_temp.id('a9'), 'other.pdf');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES (pg_temp.id('c9'), pg_temp.id('a1'), 'manual_84_9', 'Manual Upload');
INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, statement_upload_id)
VALUES (pg_temp.id('a1'), pg_temp.id('c9'), 'txn_84_foreign', '2026-03-25', 'x', -1, pg_temp.id('e9'));
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_shared_statement_uploads(pg_temp.id('a1')) WHERE file_name = 'other.pdf'$$), '0'::jsonb, 'the list never shows the upload of a different restaurant');

SELECT * FROM finish();
ROLLBACK;
