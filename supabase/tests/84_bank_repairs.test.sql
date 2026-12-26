-- Previewed repairs. Criteria: docs/accounting/packages/04-bank-accounts.md. Invented data only.
BEGIN;
SELECT plan(45);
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

SELECT pg_temp.sign_in('1');
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES (pg_temp.id('5e01'), pg_temp.id('a1'), 'Brand One');

-- An old entry on account 1000. The kernel posts it, as the old functions did.
CREATE FUNCTION pg_temp.old_entry(p_n text, p_lines jsonb) RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry(pg_temp.id('a1'), t.transaction_date::date, t.description,
    p_lines || jsonb_build_object('account_id', pg_temp.id('ac00'), 'debit', greatest(t.amount, 0), 'credit', greatest(-t.amount, 0)),
    'bank_transaction', t.id) FROM bank_transactions t WHERE t.id = pg_temp.id(p_n) $$;
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = pg_temp.id('a1');
SELECT pg_temp.line('0101', 'c1', '2026-03-05', -30);
SELECT pg_temp.line('0102', 'c1', '2026-03-06', -50);
SELECT pg_temp.line('0103', 'c1', '2026-01-10', -7);
SELECT pg_temp.line('0104', 'c2', '2026-03-06', 11);
SELECT pg_temp.old_entry('0101', jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac06'), 'debit', 30, 'segment_id', pg_temp.id('5e01'))));
SELECT pg_temp.old_entry('0102', jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac06'), 'debit', 20), jsonb_build_object('account_id', pg_temp.id('ac07'), 'debit', 30)));
SELECT pg_temp.old_entry('0103', jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac06'), 'debit', 7)));
SELECT pg_temp.old_entry('0104', jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac07'), 'credit', 11)));
UPDATE bank_transactions SET is_categorized = true WHERE restaurant_id = pg_temp.id('a1');
UPDATE fiscal_periods SET is_closed = true WHERE restaurant_id = pg_temp.id('a1');

-- C4, C5: the bank repair
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c1'), pg_temp.id('ac01'))$$)->>'entries_to_move', '2', 'the link reports the old entries that can move');
SELECT is(pg_temp.bal('ac00'), -76.00, 'a new link does not move old entries');
CREATE TEMP TABLE p AS SELECT pg_temp.call($$SELECT preview_bank_ledger_repair(pg_temp.id('a1'))$$) AS v;
SELECT is((SELECT jsonb_build_array(v->'move_count', v->'closed_month_count', v->'review_count') FROM p), '[2, 1, 0]'::jsonb, 'the preview lists two lines to move and one line in a closed month');
SELECT is(pg_temp.bal('ac00'), -76.00, 'the preview changes nothing');
SELECT is(pg_temp.call($$SELECT apply_bank_ledger_repair(pg_temp.id('a1'), (SELECT v->>'token' FROM p))$$)->>'error', 'LG043', 'the repair needs an explicit confirm');
SELECT is(pg_temp.call($$SELECT apply_bank_ledger_repair(pg_temp.id('a1'), 'old', true)$$)->>'error', 'LG043', 'the repair needs the token of the current preview');
SELECT pg_temp.sign_in('4');
SELECT is(pg_temp.call($$SELECT apply_bank_ledger_repair(pg_temp.id('a1'), (SELECT v->>'token' FROM p), true)$$)->>'error', '42501', 'only the owner runs the repair');
SELECT pg_temp.sign_in('1');
SELECT is(pg_temp.call($$SELECT apply_bank_ledger_repair(pg_temp.id('a1'), (SELECT v->>'token' FROM p), true, 1)$$)->>'remaining', '1', 'the repair works in parts');
SELECT is(pg_temp.call($$SELECT apply_bank_ledger_repair(pg_temp.id('a1'), preview_bank_ledger_repair(pg_temp.id('a1'))->>'token', true)$$)->>'remaining', '0', 'the next part completes the repair');
SELECT is(pg_temp.bal('ac01'), -80.00, 'the checking account has its two lines');
SELECT is(pg_temp.bal('ac00'), 4.00, 'account 1000 keeps the closed month and the bank with no link');
SELECT is(pg_temp.bal('ac06') || ' ' || pg_temp.bal('ac07'), '57.00 19.00', 'the categories and the split do not change');
SELECT is((SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE segment_id = pg_temp.id('5e01')), 30.00, 'the brand does not change');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id = pg_temp.id('0103')), 1, 'the closed month has no new entry');
SELECT is(pg_temp.call($$SELECT preview_bank_ledger_repair(pg_temp.id('a1'))->'move_count'$$), '0'::jsonb, 'a second preview has nothing to move');
SELECT pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c1'), pg_temp.id('ac02'))$$);
SELECT is(pg_temp.call($$SELECT preview_bank_ledger_repair(pg_temp.id('a1'))->'move_count'$$), '2'::jsonb, 'a changed link offers to move the lines from the earlier account');
SELECT pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c1'), pg_temp.id('ac01'))$$);
SELECT pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), pg_temp.id('ac02'))$$);

-- C17: the clearing repair. Two lines are one transfer. One line has no partner.
SELECT pg_temp.line('0111', 'c1', '2026-03-08', -300);
SELECT pg_temp.line('0112', 'c2', '2026-03-09', 300);
SELECT pg_temp.line('0113', 'c1', '2026-03-12', -45);
SELECT categorize_bank_transaction(pg_temp.id('0111'), pg_temp.id('ac08'));
SELECT categorize_bank_transaction(pg_temp.id('0112'), pg_temp.id('ac09'));
SELECT categorize_bank_transaction(pg_temp.id('0113'), pg_temp.id('ac08'));
-- A line that left the clearing account with an older category change. The two
-- entries are correct together, so the repair must not touch the line.
SELECT pg_temp.line('0114', 'c1', '2026-03-10', -88);
SELECT pg_temp.line('0115', 'c2', '2026-03-11', 88);
SELECT pg_temp.old_entry('0114', jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac08'), 'debit', 88)));
INSERT INTO transaction_reclassifications (restaurant_id, bank_transaction_id, new_category_id, reclass_journal_entry_id)
SELECT pg_temp.id('a1'), pg_temp.id('0114'), pg_temp.id('ac07'), post_journal_entry(pg_temp.id('a1'), '2026-03-10', 'Older change',
  jsonb_build_array(jsonb_build_object('account_id', pg_temp.id('ac07'), 'debit', 88), jsonb_build_object('account_id', pg_temp.id('ac08'), 'credit', 88)),
  'reclassification', gen_random_uuid());
CREATE TEMP TABLE q AS SELECT pg_temp.call($$SELECT preview_transfer_clearing_repair(pg_temp.id('a1'))$$) AS v;
SELECT is((SELECT jsonb_build_array(v->'pair_count', v->'pair_total', v->'single_count') FROM q), '[1, 300.00, 1]'::jsonb, 'the clearing preview finds one pair, its total, and one line with no partner');
SELECT is(pg_temp.call($$SELECT stop_transfer_clearing(pg_temp.id('a1'), true)$$)->>'error', 'LG042', 'the clearing accounts cannot stop while a line needs a fix');
SELECT is(pg_temp.call($$SELECT apply_transfer_clearing_repair(pg_temp.id('a1'), (SELECT v->>'token' FROM q))$$)->>'error', 'LG043', 'the clearing repair needs an explicit confirm');
SELECT is(pg_temp.call($$SELECT apply_transfer_clearing_repair(pg_temp.id('a1'), (SELECT v->>'token' FROM q), true)$$)->>'moved', '1', 'the owner runs the clearing repair');
SELECT is(pg_temp.active('bank_transfer'), 1, 'the pair becomes one transfer');
SELECT is(pg_temp.bal('ac09'), 0.00, 'account 3010 has no balance');
SELECT is(pg_temp.bal('ac08'), 45.00, 'the clearing account keeps only the line with no partner');
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0113'), pg_temp.id('c2'))$$);
SELECT is(pg_temp.bal('ac08'), 0.00, 'a one-sided transfer moves the last balance');
SELECT is(pg_temp.call($$SELECT stop_transfer_clearing(pg_temp.id('a1'), true)$$)->>'stopped', '2', 'the two clearing accounts stop');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE id IN (pg_temp.id('ac08'), pg_temp.id('ac09')) AND is_active), 0, 'the accounts are not active');

-- C2: the upload repair
INSERT INTO bank_statement_uploads (id, restaurant_id, file_name) VALUES
  (pg_temp.id('e1'), pg_temp.id('a1'), 'card.pdf'), (pg_temp.id('e2'), pg_temp.id('a1'), 'savings.pdf');
SELECT pg_temp.line('0121', 'c5', '2026-03-02', -10);
SELECT pg_temp.line('0122', 'c5', '2026-03-03', 20);
UPDATE bank_transactions SET statement_upload_id = pg_temp.id('e1') WHERE id = pg_temp.id('0121');
UPDATE bank_transactions SET statement_upload_id = pg_temp.id('e2') WHERE id = pg_temp.id('0122');
SELECT is(pg_temp.call($$SELECT move_statement_upload(pg_temp.id('e1'), pg_temp.id('c3')) - 'token'$$), '{"action": "preview", "line_count": 1, "total": -10.00, "problems": []}'::jsonb, 'the upload repair shows a preview first');
SELECT is((SELECT connected_bank_id FROM bank_transactions WHERE id = pg_temp.id('0121')), pg_temp.id('c5'), 'the preview moves nothing');
SELECT is(pg_temp.call($$SELECT move_statement_upload(pg_temp.id('e1'), pg_temp.id('c3'), true, move_statement_upload(pg_temp.id('e1'), pg_temp.id('c3'))->>'token')$$)->>'action', 'moved', 'the owner moves the upload to its account');
SELECT is((SELECT connected_bank_id FROM bank_transactions WHERE id = pg_temp.id('0121')), pg_temp.id('c3'), 'the lines are in the correct account');

SELECT is(pg_temp.bal('ac00'), -84.00, 'the move of a line with no entry posts nothing');
SELECT categorize_bank_transaction(pg_temp.id('0122'), pg_temp.id('ac07'));
SELECT is(pg_temp.bal('ac00'), -64.00, 'a line in the shared row uses account 1000');
SELECT pg_temp.call($$SELECT move_statement_upload(pg_temp.id('e2'), pg_temp.id('c1'), true, move_statement_upload(pg_temp.id('e2'), pg_temp.id('c1'))->>'token')$$);
SELECT is(pg_temp.bal('ac00'), -84.00, 'the move replaces the entry on account 1000');
SELECT is(pg_temp.covers('0122'), 1, 'the moved line has one entry');
INSERT INTO bank_statement_uploads (id, restaurant_id, file_name) VALUES (pg_temp.id('e3'), pg_temp.id('a1'), 'closed.pdf');
UPDATE bank_transactions SET statement_upload_id = pg_temp.id('e3') WHERE id = pg_temp.id('0103');
SELECT is(pg_temp.call($$SELECT move_statement_upload(pg_temp.id('e3'), pg_temp.id('c2'), true, move_statement_upload(pg_temp.id('e3'), pg_temp.id('c2'))->>'token')$$)->>'error', 'LG002', 'a line in a closed month stops the move');
SELECT is((SELECT connected_bank_id FROM bank_transactions WHERE id = pg_temp.id('0103')), pg_temp.id('c1'), 'the refused move changes nothing');

-- C4: a transfer entry that used account 1000 for a bank with no link
SELECT pg_temp.line('0131', 'c1', '2026-03-15', -9);
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0131'), pg_temp.id('c3'))$$)->>'action', 'posted', 'a transfer to a bank with no link uses account 1000');
SELECT pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c3'), pg_temp.id('ac03'))$$);
SELECT pg_temp.call($$SELECT apply_bank_ledger_repair(pg_temp.id('a1'), preview_bank_ledger_repair(pg_temp.id('a1'))->>'token', true)$$);
SELECT is(pg_temp.bal('ac03'), 9.00, 'the repair moves that side of the transfer to the card');
SELECT is(pg_temp.bal('ac00'), -95.00, 'account 1000 keeps the closed month and the line on a stopped account');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id = pg_temp.id('a1') AND current_balance <> compute_account_balance(id)), 0, 'the cached account balances are current');

-- C18: access
SELECT pg_temp.sign_in('2');
SELECT is(pg_temp.call($$SELECT preview_bank_ledger_repair(pg_temp.id('a1'))$$)->>'error', '42501', 'a user of a different restaurant cannot read the bank repair');
SELECT is(pg_temp.call($$SELECT preview_transfer_clearing_repair(pg_temp.id('a1'))$$)->>'error', '42501', 'a user of a different restaurant cannot read the clearing repair');
SELECT is(pg_temp.call($$SELECT move_statement_upload(pg_temp.id('e2'), pg_temp.id('c3'), true, move_statement_upload(pg_temp.id('e2'), pg_temp.id('c3'))->>'token')$$)->>'error', '42501', 'a user of a different restaurant cannot move an upload');
SELECT pg_temp.sign_in('3');
SELECT is(pg_temp.call($$SELECT stop_transfer_clearing(pg_temp.id('a1'), true)$$)->>'error', '42501', 'a staff member cannot stop the clearing accounts');
SELECT pg_temp.sign_in('anon');
SELECT is(pg_temp.call($$SELECT apply_bank_ledger_repair(pg_temp.id('a1'), 'x', true)$$)->>'error', '42501', 'an anonymous caller cannot run a repair');
SET CONSTRAINTS ALL IMMEDIATE;

SELECT * FROM finish();
ROLLBACK;
