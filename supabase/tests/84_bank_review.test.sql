-- Exclude, duplicates and expense matches. Criteria: docs/accounting/packages/04-bank-accounts.md. Invented data only.
BEGIN;
SELECT plan(55);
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
UPDATE connected_banks SET ledger_account_id = pg_temp.id('ac02') WHERE id = pg_temp.id('c2');
SELECT pg_temp.sign_in('1');

-- C12, C13: exclude and undo of a categorized line
SELECT pg_temp.line('0101', 'c1', '2026-03-05', -70);
SELECT categorize_bank_transaction(pg_temp.id('0101'), pg_temp.id('ac06'));
SELECT ok(pg_temp.call($$SELECT exclude_bank_transaction(pg_temp.id('0101'), '  ')$$) ? 'error', 'an exclude with no reason is refused');
SELECT is(pg_temp.call($$SELECT exclude_bank_transaction(pg_temp.id('0101'), 'Personal')$$)->>'success', 'true', 'the user excludes a categorized line');
SELECT is(pg_temp.bal('ac06'), 0.00, 'the excluded line has no expense');
SELECT is(pg_temp.bal('ac01'), 0.00, 'the excluded line has no effect on the bank account');
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0101'))$$)->>'action', 'restored', 'the user undoes the exclude');
SELECT is(pg_temp.bal('ac06'), 70.00, 'the expense returns');
SELECT is(pg_temp.bal('ac01'), -70.00, 'the bank effect returns');
SELECT is((SELECT jsonb_build_array(category_id, is_categorized, excluded_reason) FROM bank_transactions WHERE id = pg_temp.id('0101')), jsonb_build_array(pg_temp.id('ac06'), true, NULL), 'the line has the same category');
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0101'))$$)->>'action', 'unchanged', 'a second undo changes nothing');
SELECT is(pg_temp.active('bank_transaction'), 1, 'the line has one active entry');

-- C13: a split
SELECT pg_temp.line('0102', 'c1', '2026-03-06', -100);
SELECT split_bank_transaction(pg_temp.id('0102'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 60, 'description', 'part one'),
  jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 40, 'description', 'part two')));
SELECT pg_temp.call($$SELECT exclude_bank_transaction(pg_temp.id('0102'), 'Personal')$$);
SELECT is(pg_temp.bal('ac07'), 0.00, 'the excluded split has no expense');
SELECT pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0102'))$$);
SELECT is(pg_temp.bal('ac06') || ' ' || pg_temp.bal('ac07'), '130.00 40.00', 'the undo restores both parts of the split');
SELECT is((SELECT count(*)::int FROM bank_transaction_splits s JOIN bank_transactions b ON b.id = s.transaction_id WHERE b.id = pg_temp.id('0102') AND b.is_split AND b.excluded_reason IS NULL), 2, 'the line has the same split rows');

-- C13: a line with no category, and a new link
SELECT pg_temp.line('0103', 'c1', '2026-03-07', -5);
SELECT pg_temp.call($$SELECT exclude_bank_transaction(pg_temp.id('0103'), 'Duplicate')$$);
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0103'))$$)->>'action', 'restored', 'a line with no category also returns');
SELECT ok((SELECT NOT is_categorized AND excluded_reason IS NULL FROM bank_transactions WHERE id = pg_temp.id('0103')), 'it returns to the review list');
SELECT is(pg_temp.active('bank_transaction'), 2, 'it posts nothing');
SELECT pg_temp.line('0104', 'c2', '2026-03-07', -8);
SELECT categorize_bank_transaction(pg_temp.id('0104'), pg_temp.id('ac07'));
SELECT pg_temp.call($$SELECT exclude_bank_transaction(pg_temp.id('0104'), 'Personal')$$);
UPDATE connected_banks SET ledger_account_id = pg_temp.id('ac03') WHERE id = pg_temp.id('c2');
SELECT pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0104'))$$);
SELECT is(pg_temp.bal('ac03'), -8.00, 'the undo uses the current link of the bank');
UPDATE connected_banks SET ledger_account_id = pg_temp.id('ac02') WHERE id = pg_temp.id('c2');

-- C14: duplicates. The first line is 21:00 local on March 9. The second is a date only.
SELECT pg_temp.line('0111', 'c1', '2026-03-10', -44);
UPDATE bank_transactions SET transaction_date = '2026-03-10 02:00:00+00' WHERE id = pg_temp.id('0111');
SELECT pg_temp.line('0112', 'c1', '2026-03-09', -44);
SELECT pg_temp.line('0113', 'c1', '2026-03-10', -44);
SELECT pg_temp.line('0114', 'c2', '2026-03-09', -44);
SELECT is(pg_temp.call($$SELECT jsonb_agg(bank_transaction_id ORDER BY bank_transaction_id) FROM get_possible_duplicate_bank_lines(pg_temp.id('a1'))$$),
  jsonb_build_array(pg_temp.id('0111'), pg_temp.id('0112')), 'the group has the same account, amount and local date');
SELECT is(pg_temp.call($$SELECT dismiss_duplicate_bank_lines(ARRAY[pg_temp.id('0111'), pg_temp.id('0112')])$$)->>'dismissed', '2', 'the user says that these are not duplicates');
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_possible_duplicate_bank_lines(pg_temp.id('a1'))$$), '0'::jsonb, 'the group goes away');
SELECT pg_temp.line('0115', 'c1', '2026-03-09', -44);
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_possible_duplicate_bank_lines(pg_temp.id('a1'))$$), '3'::jsonb, 'a third line shows the group again');
SELECT pg_temp.call($$SELECT exclude_bank_transaction(pg_temp.id('0115'), 'Duplicate')$$);
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_possible_duplicate_bank_lines(pg_temp.id('a1'))$$), '0'::jsonb, 'an excluded line is not in a group');

-- C15: a match
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date) VALUES
  (pg_temp.id('f1'), pg_temp.id('a1'), 'Vendor One', pg_temp.id('ac07'), 'check', 25, '2026-03-14'),
  (pg_temp.id('f2'), pg_temp.id('a1'), 'Vendor Two', pg_temp.id('ac07'), 'check', 25, '2026-03-14');
SELECT pg_temp.line('0121', 'c1', '2026-03-15', -25);
SELECT pg_temp.line('0122', 'c1', '2026-03-16', -25);
CREATE TEMP TABLE start_repairs AS SELECT pg_temp.bal('ac07') AS n;
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f1'), pg_temp.id('0121'))$$)->>'action', 'matched', 'the user accepts the match');
SELECT is((SELECT status || ' ' || linked_bank_transaction_id FROM pending_outflows WHERE id = pg_temp.id('f1')), 'cleared ' || pg_temp.id('0121'), 'the expense closes');
SELECT is(pg_temp.bal('ac07') - (SELECT n FROM start_repairs), 25.00, 'the expense counts once');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f1'), pg_temp.id('0121'))$$)->>'action', 'unchanged', 'a retry changes nothing');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f1'), pg_temp.id('0122'))$$)->>'error', 'LG042', 'a second bank line cannot use the same expense');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f2'), pg_temp.id('0121'))$$)->>'error', 'LG042', 'a second expense cannot use the same bank line');
SELECT is(pg_temp.bal('ac07') - (SELECT n FROM start_repairs), 25.00, 'the refused matches count nothing');
SELECT ok(pg_temp.call($$SELECT exclude_bank_transaction(pg_temp.id('0121'), 'Personal')$$) ? 'error', 'a matched line cannot be excluded');
UPDATE bank_transactions SET excluded_reason = 'Personal' WHERE id = pg_temp.id('0122');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f2'), pg_temp.id('0122'))$$)->>'error', 'LG042', 'an excluded line cannot match');

INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date) VALUES
  (pg_temp.id('f3'), pg_temp.id('a1'), 'Vendor Three', NULL, 'ach', 17, '2026-03-18');
SELECT pg_temp.line('0131', 'c1', '2026-03-18', -17);
UPDATE bank_transactions SET category_id = pg_temp.id('ac07'), is_categorized = true WHERE id = pg_temp.id('0131');
SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f3'), pg_temp.id('0131'))$$);
SELECT is(pg_temp.covers('0131'), 1, 'a line with a category and no entry gets its entry');
SELECT is((SELECT category_id FROM pending_outflows WHERE id = pg_temp.id('f3')), pg_temp.id('ac07'), 'the expense takes the category of the line');

-- C15: lines that cannot match, and the notes
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date, notes) VALUES
  (pg_temp.id('f4'), pg_temp.id('a1'), 'Vendor Four', pg_temp.id('ac07'), 'ach', 18, '2026-03-18', 'Invoice note');
SELECT pg_temp.line('0132', 'c1', '2026-03-18', -18);
UPDATE bank_transactions SET is_split = true WHERE id = pg_temp.id('0132');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f4'), pg_temp.id('0132'))$$)->>'error', 'LG042', 'a split line cannot match');
UPDATE bank_transactions SET is_split = false, is_transfer = true WHERE id = pg_temp.id('0132');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f4'), pg_temp.id('0132'))$$)->>'error', 'LG042', 'a transfer line cannot match');
UPDATE bank_transactions SET is_transfer = false, is_reconciled = true WHERE id = pg_temp.id('0132');
SELECT ok(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f4'), pg_temp.id('0132'))$$) ? 'error', 'a reconciled line with no category cannot match');
SELECT is((SELECT status FROM pending_outflows WHERE id = pg_temp.id('f4')), 'pending', 'a refused match leaves the expense open');
UPDATE bank_transactions SET is_reconciled = false, notes = 'Bank note, Invoice note' WHERE id = pg_temp.id('0132');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f4'), pg_temp.id('0132'))$$)->>'categorized', 'true', 'the line matches when it is open');
SELECT is((SELECT notes FROM bank_transactions WHERE id = pg_temp.id('0132')), 'Bank note, Invoice note', 'the match does not add the same note twice');

INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date, notes) VALUES
  (pg_temp.id('f5'), pg_temp.id('a1'), 'Vendor Five', pg_temp.id('ac07'), 'ach', 19, '2026-03-18', 'Expense note'),
  (pg_temp.id('f6'), pg_temp.id('a1'), 'Vendor Six', pg_temp.id('ac07'), 'ach', 23, '2026-01-10', NULL),
  (pg_temp.id('f7'), pg_temp.id('a1'), 'Vendor Seven', NULL, 'ach', 24, '2026-03-18', NULL),
  (pg_temp.id('f8'), pg_temp.id('a1'), 'Vendor Eight', NULL, 'ach', 26, '2026-03-18', NULL);
SELECT pg_temp.line('0133', 'c1', '2026-03-18', -19);
UPDATE bank_transactions SET notes = 'Bank note' WHERE id = pg_temp.id('0133');
SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f5'), pg_temp.id('0133'))$$);
SELECT is((SELECT notes FROM bank_transactions WHERE id = pg_temp.id('0133')), E'Bank note\n\nExpense note', 'the line keeps its notes and gets the notes of the expense');
SELECT pg_temp.line('0134', 'c1', '2026-01-11', -23);
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f6'), pg_temp.id('0134'))$$)->>'error', 'LG002', 'a closed month refuses the match');
SELECT is((SELECT status || COALESCE(linked_bank_transaction_id::text, '') FROM pending_outflows WHERE id = pg_temp.id('f6')), 'pending', 'the expense of the closed month stays open');
SELECT pg_temp.line('0135', 'c1', '2026-03-18', -24);
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f7'), pg_temp.id('0135'))$$)->>'categorized', 'false', 'a match with no category asks for a category later');
SELECT is(pg_temp.covers('0135'), 0, 'a match with no category posts nothing');
-- A reversed entry is not an entry. The match must post a new one.
SELECT pg_temp.line('0136', 'c1', '2026-03-18', -26);
SELECT categorize_bank_transaction(pg_temp.id('0136'), pg_temp.id('ac07'));
SELECT reverse_bank_transaction_entries(pg_temp.id('0136'), 'Test');
SELECT is(pg_temp.covers('0136'), 0, 'the line has a category and only a reversed entry');
SELECT pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f8'), pg_temp.id('0136'))$$);
SELECT is(pg_temp.covers('0136'), 1, 'a reversed entry does not count, so the match posts the entry');

-- The line already has the category of the expense and its entry
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date) VALUES
  (pg_temp.id('f9'), pg_temp.id('a1'), 'Vendor Nine', pg_temp.id('ac07'), 'ach', 27, '2026-03-18');
SELECT pg_temp.line('0137', 'c1', '2026-03-18', -27);
SELECT categorize_bank_transaction(pg_temp.id('0137'), pg_temp.id('ac07'));
CREATE TEMP TABLE same_category AS SELECT pg_temp.entries() AS n;
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f9'), pg_temp.id('0137'))$$)->>'action', 'matched', 'a line with the same category matches');
SELECT is(pg_temp.entries(), (SELECT n FROM same_category), 'a match with the same category keeps the entry and adds none');

-- C18: access
SELECT pg_temp.sign_in('2');
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0115'))$$)->>'error', '42501', 'a user of a different restaurant cannot undo an exclude');
SELECT is(pg_temp.call($$SELECT exclude_bank_transaction(pg_temp.id('0103'), 'x')$$)->>'error', '42501', 'a user of a different restaurant cannot exclude');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f2'), pg_temp.id('0112'))$$)->>'error', '42501', 'a user of a different restaurant cannot match');
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_possible_duplicate_bank_lines(pg_temp.id('a1'))$$)->>'error', '42501', 'a user of a different restaurant cannot read the duplicates');
SELECT pg_temp.sign_in('3');
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0115'))$$)->>'error', '42501', 'a staff member cannot undo an exclude');
SELECT is(pg_temp.call($$SELECT confirm_pending_outflow_match(pg_temp.id('f2'), pg_temp.id('0112'))$$)->>'error', '42501', 'a staff member cannot match');
SELECT pg_temp.sign_in('anon');
SELECT is(pg_temp.call($$SELECT undo_exclude_bank_transaction(pg_temp.id('0115'))$$)->>'error', '42501', 'an anonymous caller cannot undo an exclude');
SET CONSTRAINTS ALL IMMEDIATE;

SELECT * FROM finish();
ROLLBACK;
