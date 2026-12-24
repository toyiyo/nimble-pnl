-- Bank transfers. Criteria: docs/accounting/packages/04-bank-accounts.md. Invented data only.
BEGIN;
SELECT plan(64);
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
UPDATE connected_banks SET ledger_account_id = pg_temp.id('ac03') WHERE id = pg_temp.id('c3');
SELECT pg_temp.sign_in('1');

-- C6: suggestions
SELECT pg_temp.line('0101', 'c1', '2026-03-05', -500);
SELECT pg_temp.line('0102', 'c2', '2026-03-10', 500);
SELECT pg_temp.line('0103', 'c1', '2026-03-05', -61);
SELECT pg_temp.line('0104', 'c2', '2026-03-11', 61);
SELECT pg_temp.line('0105', 'c1', '2026-03-05', -62);
SELECT pg_temp.line('0106', 'c1', '2026-03-06', 62);
SELECT is(pg_temp.call($$SELECT jsonb_agg(jsonb_build_array(outflow_id, inflow_id, days_apart)) FROM suggest_bank_transfers(pg_temp.id('a1'))$$),
  jsonb_build_array(jsonb_build_array(pg_temp.id('0101'), pg_temp.id('0102'), 5)),
  'the only suggestion is the pair in two accounts that is five days apart');

-- C7: a pair
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0101'), pg_temp.id('0102'))$$)->>'action', 'posted', 'the user accepts the pair');
SELECT is(pg_temp.bal('ac01'), -500.00, 'the checking account goes down');
SELECT is(pg_temp.bal('ac02'), 500.00, 'the savings account goes up');
SELECT is(pg_temp.net_income(), 0::numeric, 'net income does not change');
SELECT is(pg_temp.active('bank_transfer'), 1, 'the transfer has one entry');
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE id IN (pg_temp.id('0101'), pg_temp.id('0102')) AND is_transfer AND is_categorized AND transfer_pair_id IS NOT NULL), 2, 'both lines are one transfer and leave the review list');
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0102'), pg_temp.id('0101'))$$)->>'action', 'unchanged', 'a retry changes nothing');
SELECT is(pg_temp.entries(), 1, 'a retry adds no entry');

-- C8: a card purchase and its payment
SELECT pg_temp.line('0111', 'c3', '2026-03-12', -80);
SELECT categorize_bank_transaction(pg_temp.id('0111'), pg_temp.id('ac06'));
SELECT pg_temp.line('0112', 'c1', '2026-03-20', -80);
SELECT pg_temp.line('0113', 'c3', '2026-03-21', 80);
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0112'), pg_temp.id('0113'))$$)->>'action', 'posted', 'the card payment is a transfer');
SELECT is(pg_temp.bal('ac06'), 80.00, 'the expense counts once');
SELECT is(pg_temp.bal('ac03'), 0.00, 'the card has no balance after the payment');
SELECT is(pg_temp.bal('ac01'), -580.00, 'the payment leaves the checking account');

-- C8: a payment that was an expense by mistake
SELECT pg_temp.line('0114', 'c1', '2026-03-22', -40);
SELECT categorize_bank_transaction(pg_temp.id('0114'), pg_temp.id('ac07'));
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0114'), pg_temp.id('c3'))$$)->>'action', 'posted', 'a categorized payment can become a transfer');
SELECT is(pg_temp.bal('ac07'), 0.00, 'the wrong expense goes away');
SELECT is((SELECT category_id FROM bank_transactions WHERE id = pg_temp.id('0114')), NULL, 'the line has no category');

-- C9: a one-sided transfer that starts from the inflow
SELECT pg_temp.line('0121', 'c2', '2026-03-23', 200);
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0121'), pg_temp.id('c1'))$$)->>'action', 'posted', 'the transfer posts before the other line arrives');
SELECT is(pg_temp.bal('ac02'), 700.00, 'the savings account goes up now');
SELECT is(pg_temp.bal('ac01'), -820.00, 'the chosen account goes down now');
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0121'), pg_temp.id('c1'))$$)->>'action', 'unchanged', 'a retry of the one-sided transfer changes nothing');
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0121'), pg_temp.id('c3'))$$)->>'error', 'LG005', 'a second transfer to a different account is refused');
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM get_open_bank_transfers(pg_temp.id('a1')) WHERE bank_transaction_id = pg_temp.id('0121')$$), '1'::jsonb, 'the screen lists the transfer that waits');
CREATE TEMP TABLE before_join AS SELECT pg_temp.entries() AS n;
SELECT pg_temp.line('0122', 'c1', '2026-03-25', -200);
SELECT is((SELECT transfer_pair_id FROM bank_transactions WHERE id = pg_temp.id('0122')), pg_temp.id('0121'), 'the other line joins when it arrives');
SELECT is((SELECT transfer_pair_id FROM bank_transactions WHERE id = pg_temp.id('0121')), pg_temp.id('0122'), 'the first line points to the other line');
SELECT ok((SELECT is_transfer AND is_categorized FROM bank_transactions WHERE id = pg_temp.id('0122')), 'the other line does not go to the review list');
SELECT is(pg_temp.entries(), (SELECT n FROM before_join), 'the other line posts nothing');
SELECT pg_temp.line('0123', 'c1', '2026-03-25', -200);
SELECT ok((SELECT NOT is_transfer AND NOT is_categorized FROM bank_transactions WHERE id = pg_temp.id('0123')), 'a second line with the same amount stays in the review list');
SELECT pg_temp.line('0124', 'c1', '2026-03-26', -201);
SELECT ok((SELECT NOT is_transfer FROM bank_transactions WHERE id = pg_temp.id('0124')), 'a line with a different amount does not join');

-- C9: the other side is already here
SELECT pg_temp.line('0125', 'c2', '2026-03-26', 201);
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0125'), pg_temp.id('c1'))$$)->>'action', 'other_side_exists', 'a one-sided transfer stops when the other line is here');
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0125'), pg_temp.id('c1'))$$)->>'other_side_id', pg_temp.id('0124')::text, 'the answer names the other line');
SELECT is(pg_temp.entries(), (SELECT n FROM before_join), 'it posts nothing');

SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0125'), pg_temp.id('c1'), true)$$)->>'action', 'posted', 'the user can say that the lines are not the same transfer');
SELECT pg_temp.call($$SELECT undo_bank_transfer(pg_temp.id('0125'), 'Test')$$);

-- C9: a line that arrives after the join window
SELECT pg_temp.line('0131', 'c1', '2026-03-01', -33);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0131'), pg_temp.id('c2'))$$);
SELECT pg_temp.line('0132', 'c2', '2026-04-20', 33);
SELECT ok((SELECT NOT is_transfer FROM bank_transactions WHERE id = pg_temp.id('0132')), 'a line after 30 days does not join by itself');
DELETE FROM before_join; INSERT INTO before_join SELECT pg_temp.entries();
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0132'), pg_temp.id('c1'))$$)->>'other_side_id', pg_temp.id('0131')::text, 'a transfer from the late line finds the transfer that waits');
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0131'), pg_temp.id('0132'))$$)->>'action', 'joined', 'the user joins the late line');
SELECT is(pg_temp.entries(), (SELECT n FROM before_join), 'the late line posts nothing');

-- C10: one line, one count. A writer can refuse or replace. It cannot add.
SELECT pg_temp.line('0141', 'c2', '2026-03-28', 90);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0141'), pg_temp.id('c1'))$$);
SELECT pg_temp.line('0142', 'c1', '2026-05-20', -90);
SELECT pg_temp.call($$SELECT mark_as_transfer(pg_temp.id('0142'), pg_temp.id('0141'))$$);
SELECT is(pg_temp.covers('0141'), 1, 'mark_as_transfer on a line of a one-sided transfer adds no second entry');
SELECT pg_temp.line('0161', 'c1', '2026-04-05', -12);
SELECT pg_temp.line('0162', 'c2', '2026-04-06', 12);
SELECT pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0161'), pg_temp.id('0162'))$$);
SELECT pg_temp.call($$SELECT categorize_bank_transaction(pg_temp.id('0162'), pg_temp.id('ac06'))$$);
SELECT is(pg_temp.covers('0162'), 1, 'a category on a transfer line does not count the line twice');
SELECT ok((SELECT is_transfer = (pg_temp.covers('0161') = 1) FROM bank_transactions WHERE id = pg_temp.id('0161')), 'the other line is a transfer with an entry, or it is in the review list');
SELECT pg_temp.line('0163', 'c1', '2026-04-08', -13);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0163'), pg_temp.id('c3'))$$);
SELECT is(pg_temp.covers('0163'), 1, 'the one-sided transfer has an entry');
SELECT delete_bank_transaction(pg_temp.id('0163'), pg_temp.id('a1'));
SELECT is(pg_temp.covers('0163'), 0, 'a deleted line leaves no transfer entry');

-- C11: undo
SELECT is(pg_temp.call($$SELECT undo_bank_transfer(pg_temp.id('0122'), 'Wrong account')$$)->>'action', 'undone', 'the user undoes the transfer from either line');
SELECT is(pg_temp.bal('ac02'), 635.00, 'the savings account returns to its earlier balance');
SELECT is((SELECT count(*)::int FROM bank_transactions b WHERE id IN (pg_temp.id('0121'), pg_temp.id('0122')) AND NOT is_transfer AND NOT is_categorized AND transfer_pair_id IS NULL AND to_jsonb(b)->>'transfer_counter_bank_id' IS NULL), 2, 'both lines return to the review list');
SELECT is(pg_temp.call($$SELECT undo_bank_transfer(pg_temp.id('0122'), 'Wrong account')$$)->>'action', 'unchanged', 'a second undo changes nothing');

-- refused transfers
SELECT pg_temp.line('0151', 'c1', '2026-01-10', -15);
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0151'), pg_temp.id('c2'))$$)->>'error', 'LG002', 'a closed month refuses a transfer');
SELECT ok((SELECT NOT is_transfer FROM bank_transactions WHERE id = pg_temp.id('0151')), 'the refused line keeps its state');
SELECT pg_temp.line('0152', 'c1', '2026-03-10', -16);
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0152'), pg_temp.id('c1'))$$)->>'error', 'LG004', 'a transfer to the same account is refused');
UPDATE bank_transactions SET excluded_reason = 'Personal' WHERE id = pg_temp.id('0152');
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0152'), pg_temp.id('c2'))$$)->>'error', 'LG042', 'an excluded line is refused');

-- C11: an older action set only the flag
SELECT pg_temp.line('0165', 'c1', '2026-04-09', -14);
SELECT categorize_bank_transaction(pg_temp.id('0165'), pg_temp.id('ac07'));
UPDATE bank_transactions SET is_transfer = true WHERE id = pg_temp.id('0165');
SELECT pg_temp.call($$SELECT undo_bank_transfer(pg_temp.id('0165'), 'x')$$);
SELECT is((SELECT jsonb_build_array(is_transfer, is_categorized, category_id) FROM bank_transactions WHERE id = pg_temp.id('0165')), jsonb_build_array(false, true, pg_temp.id('ac07')), 'an undo of a flag with no transfer entry keeps the category');

-- C10: an insert never waits and never fails because of a transfer
ALTER TABLE bank_transactions DISABLE TRIGGER bank_transactions_join_transfer;
SELECT pg_temp.line('0171', 'c2', '2026-04-10', 21);
SELECT pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0171'), pg_temp.id('c1'))$$);
ALTER TABLE bank_transactions ENABLE TRIGGER bank_transactions_join_transfer;
CREATE FUNCTION pg_temp.fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
CREATE TRIGGER zz_fail BEFORE UPDATE ON bank_transactions FOR EACH ROW WHEN (NEW.transfer_pair_id IS NOT NULL) EXECUTE FUNCTION pg_temp.fail();
SELECT lives_ok($$SELECT pg_temp.line('0172', 'c1', '2026-04-11', -21)$$, 'an error in the join does not stop the import');
SELECT ok((SELECT is_transfer AND NOT is_categorized AND transfer_pair_id IS NULL FROM bank_transactions WHERE id = pg_temp.id('0172')), 'the line waits for a person');
DROP TRIGGER zz_fail ON bank_transactions;
SELECT is(pg_temp.call($$SELECT to_jsonb(other_side_id) FROM get_open_bank_transfers(pg_temp.id('a1')) WHERE bank_transaction_id = pg_temp.id('0171')$$), to_jsonb(pg_temp.id('0172')), 'the screen shows the line that fits');
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0171'), pg_temp.id('0172'))$$)->>'action', 'joined', 'the person joins the line');
-- C10: the rules sweep must skip a transfer line and a line that waits for a person
SELECT pg_temp.line('0173', 'c1', '2026-04-12', -22);
UPDATE bank_transactions SET is_transfer = true WHERE id = pg_temp.id('0173');
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, transaction_type, category_id, auto_apply)
VALUES (pg_temp.id('a1'), 'Test rule', 'bank_transactions', 'any', pg_temp.id('ac06'), true);
SELECT apply_rules_to_bank_transactions_internal(pg_temp.id('a1'), 100, true);
SELECT is(pg_temp.covers('0173'), 0, 'a rule does not post a line that waits for a person');
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE restaurant_id = pg_temp.id('a1') AND is_transfer AND category_id IS NOT NULL), 0, 'a rule does not change a transfer line');

-- C18: a link to a line of a different restaurant
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES (pg_temp.id('cb'), pg_temp.id('b1'), 'fa_84_b', 'Other Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized)
VALUES (pg_temp.id('01b1'), pg_temp.id('b1'), pg_temp.id('cb'), 'txn_84_b', '2026-04-10', 'Other line', 5, true);
UPDATE bank_transactions SET transfer_pair_id = pg_temp.id('01b1') WHERE id = pg_temp.id('0173');
SELECT pg_temp.call($$SELECT undo_bank_transfer(pg_temp.id('0173'), 'x')$$);
SELECT ok((SELECT is_categorized FROM bank_transactions WHERE id = pg_temp.id('01b1')), 'an undo does not change a line of a different restaurant');
SET LOCAL role TO authenticated;
SELECT throws_ok($$UPDATE bank_transactions SET transfer_pair_id = '84000000-0000-0000-0000-0000000001b1' WHERE id = '84000000-0000-0000-0000-000000000103'$$, '42501', NULL, 'a client cannot set a transfer link');
SET LOCAL role TO postgres;

-- C18: access
SELECT pg_temp.sign_in('2');
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0103'), pg_temp.id('0104'))$$)->>'error', '42501', 'a user of a different restaurant cannot accept');
SELECT is(pg_temp.call($$SELECT create_one_sided_transfer(pg_temp.id('0103'), pg_temp.id('c2'))$$)->>'error', '42501', 'a user of a different restaurant cannot post');
SELECT is(pg_temp.call($$SELECT undo_bank_transfer(pg_temp.id('0101'), 'x')$$)->>'error', '42501', 'a user of a different restaurant cannot undo');
SELECT is(pg_temp.call($$SELECT to_jsonb(count(*)) FROM suggest_bank_transfers(pg_temp.id('a1'))$$)->>'error', '42501', 'a user of a different restaurant cannot read the suggestions');
SELECT pg_temp.sign_in('3');
SELECT is(pg_temp.call($$SELECT accept_bank_transfer(pg_temp.id('0103'), pg_temp.id('0104'))$$)->>'error', '42501', 'a staff member cannot accept');
SELECT pg_temp.sign_in('anon');
SELECT is(pg_temp.call($$SELECT undo_bank_transfer(pg_temp.id('0101'), 'x')$$)->>'error', '42501', 'an anonymous caller cannot undo');
SET CONSTRAINTS ALL IMMEDIATE;

SELECT * FROM finish();
ROLLBACK;
