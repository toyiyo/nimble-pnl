-- Bank account links. Criteria: docs/accounting/packages/04-bank-accounts.md. Invented data only.
BEGIN;
SELECT plan(39);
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

-- C1: links
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c1'), pg_temp.id('ac01'))$$)->>'action', 'linked', 'a checking account links to an asset account');
SELECT is(ledger_account_for_bank(pg_temp.id('c1')), pg_temp.id('ac01'), 'the bank then uses its own ledger account');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c1'), pg_temp.id('ac01'))$$)->>'action', 'unchanged', 'the same link again changes nothing');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE entity_type = 'connected_bank' AND entity_id = pg_temp.id('c1')), 1, 'the link has one history row');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c3'), NULL, 'credit_card', 'Test Card 0003')$$)->>'action', 'linked', 'a card links to a new account');
SELECT is((SELECT account_type::text || ' ' || account_subtype::text || ' ' || normal_balance FROM chart_of_accounts WHERE id = (SELECT ledger_account_id FROM connected_banks WHERE id = pg_temp.id('c3'))), 'liability credit_card credit', 'the new card account is a liability');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c3'), NULL, 'credit_card', 'Test Card 0003')$$)->>'action', 'unchanged', 'a retry does not add a second account');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id = pg_temp.id('a1') AND account_name = 'Test Card 0003'), 1, 'one card account exists');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), NULL, 'savings', 'Test Savings 0002')$$)->>'action', 'linked', 'a savings account links to a new account');
SELECT is((SELECT account_type::text FROM chart_of_accounts WHERE id = (SELECT ledger_account_id FROM connected_banks WHERE id = pg_temp.id('c2'))), 'asset', 'the new savings account is an asset');

-- refused links
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), pg_temp.id('ac06'))$$)->>'error', 'LG004', 'an expense account is refused');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), pg_temp.id('bc01'))$$)->>'error', 'LG004', 'an account of a different restaurant is refused');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), pg_temp.id('ac08'))$$)->>'error', 'LG004', 'the transfer clearing account is refused');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), pg_temp.id('ac01'))$$)->>'error', 'LG004', 'an account that a different live bank uses is refused');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c4'), pg_temp.id('ac01'))$$)->>'action', 'linked', 'a disconnected row can share the account of the same bank account');
SELECT throws_ok($$UPDATE connected_banks SET ledger_account_id = pg_temp.id('ac06') WHERE id = pg_temp.id('c1')$$, 'LG004', NULL, 'a direct update cannot link an expense account');

-- C1: when the bank gives the kind, a card needs a liability and a bank needs an asset
UPDATE connected_banks SET ledger_account_id = NULL WHERE id = pg_temp.id('c2');
INSERT INTO bank_account_balances (connected_bank_id, account_name, account_type) VALUES (pg_temp.id('c3'), 'Card', 'credit_card'), (pg_temp.id('c2'), 'Savings', 'savings');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c3'), pg_temp.id('ac02'))$$)->>'error', 'LG004', 'a card cannot link to an asset');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), pg_temp.id('ac03'))$$)->>'error', 'LG004', 'a savings account cannot link to a liability');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), NULL, 'credit_card', 'Wrong kind')$$)->>'error', 'LG004', 'a savings account cannot link to a new card account');
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE account_name = 'Wrong kind'), 0, 'the refused link adds no account');
UPDATE chart_of_accounts SET account_subtype = 'loan' WHERE id = pg_temp.id('ac03');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c3'), pg_temp.id('ac03'))$$)->>'error', 'LG004', 'a loan account is refused');
UPDATE chart_of_accounts SET account_subtype = NULL WHERE id = pg_temp.id('ac03');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c3'), pg_temp.id('ac03'))$$)->>'action', 'linked', 'a liability with no subtype is permitted for a card');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c2'), pg_temp.id('ac02'))$$)->>'action', 'linked', 'an asset is permitted for a savings account');

-- C2: the shared PDF row
INSERT INTO bank_statement_uploads (id, restaurant_id, file_name) VALUES
  (pg_temp.id('e1'), pg_temp.id('a1'), 'checking.pdf'), (pg_temp.id('e2'), pg_temp.id('a1'), 'card.pdf');
SELECT pg_temp.line('0101', 'c5', '2026-03-02', -10);
SELECT pg_temp.line('0102', 'c5', '2026-03-03', -20);
UPDATE bank_transactions SET statement_upload_id = pg_temp.id('e1') WHERE id = pg_temp.id('0101');
UPDATE bank_transactions SET statement_upload_id = pg_temp.id('e2') WHERE id = pg_temp.id('0102');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c5'), pg_temp.id('ac02'))$$)->>'error', 'LG041', 'a row with the lines of two statement uploads cannot link');

SELECT throws_ok($$UPDATE connected_banks SET ledger_account_id = pg_temp.id('ac02') WHERE id = pg_temp.id('c5')$$, 'LG041', NULL, 'a direct update cannot link the shared row');

-- the list for the screen
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_bank_ledger_links(pg_temp.id('a1'))$$), '5'::jsonb, 'the list shows each bank row');
SELECT is(pg_temp.call($$SELECT to_jsonb(upload_count) FROM get_bank_ledger_links(pg_temp.id('a1')) WHERE connected_bank_id = pg_temp.id('c5')$$), '2'::jsonb, 'the list shows the number of uploads in the shared row');

SELECT is(pg_temp.call($$SELECT to_jsonb(shares_account_with) FROM get_bank_ledger_links(pg_temp.id('a1')) WHERE connected_bank_id = pg_temp.id('c1')$$), '"Test Bank"'::jsonb, 'the list shows a second row that uses the same ledger account');

-- A reconnect keeps a valid link and never fails
UPDATE connected_banks SET status = 'disconnected' WHERE id = pg_temp.id('c2');
UPDATE chart_of_accounts SET is_active = false WHERE id = (SELECT ledger_account_id FROM connected_banks WHERE id = pg_temp.id('c2'));
SELECT lives_ok($$UPDATE connected_banks SET status = 'connected' WHERE id = pg_temp.id('c2')$$, 'a reconnect works when the linked account is not active');
SELECT is((SELECT ledger_account_id FROM connected_banks WHERE id = pg_temp.id('c2')), NULL, 'the link that is not valid goes away');

-- C3: posting functions. The exceptions find the fallback account, check it, or read a report. They do not post.
SELECT is((SELECT COALESCE(string_agg(proname, ', ' ORDER BY proname), '') FROM pg_proc
           WHERE pronamespace = 'public'::regnamespace AND prosrc ~ $$'1000'$$
             AND proname NOT IN ('ledger_account_for_bank', 'bank_prior_ledger_accounts', 'ledger_cash_accounts', 'ledger_assert_cash_account', 'transfer_clearing_repair_rows', 'reconciliation_bank_accounts')), '', 'no posting function reads account 1000');

SELECT is((SELECT count(*)::int FROM pg_constraint WHERE contype = 'f' AND conrelid = 'bank_transactions'::regclass AND confrelid = 'connected_banks'::regclass), 1, 'one foreign key links the lines to the banks, so the REST embeds work');

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES (pg_temp.id('cb'), pg_temp.id('b1'), 'fa_84_b', 'Other Bank');
SELECT throws_ok($$INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (pg_temp.id('a1'), pg_temp.id('cb'), 'txn_84_x', '2026-03-01', 'x', 1)$$, '23503', NULL, 'a line cannot use a bank of a different restaurant');
SELECT is(count_bank_lines_with_wrong_restaurant(), 0::bigint, 'the count finds no line with a wrong restaurant');

-- C18: access
SELECT pg_temp.sign_in('2');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c1'), pg_temp.id('ac02'))$$)->>'error', '42501', 'a user of a different restaurant cannot link');
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_bank_ledger_links(pg_temp.id('a1'))$$)->>'error', '42501', 'a user of a different restaurant cannot read the links');
SELECT pg_temp.sign_in('3');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c1'), pg_temp.id('ac02'))$$)->>'error', '42501', 'a staff member cannot link');
SELECT pg_temp.sign_in('anon');
SELECT is(pg_temp.call($$SELECT link_bank_ledger_account(pg_temp.id('c1'), pg_temp.id('ac02'))$$)->>'error', '42501', 'an anonymous caller cannot link');
SELECT ok(COALESCE(NOT has_function_privilege('anon', to_regprocedure('link_bank_ledger_account(uuid,uuid,text,text)'), 'execute'), false), 'an anonymous caller has no execute right');

SELECT * FROM finish();
ROLLBACK;
