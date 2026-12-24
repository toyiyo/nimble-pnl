-- Tests for the rules that the database itself applies to the ledger.
-- Design: docs/accounting/packages/01-ledger.md. Invented data only.
BEGIN;
SELECT plan(19);
SET LOCAL role TO postgres;
-- u('101') is the test id 8d000000-0000-0000-0000-000000000101.
CREATE FUNCTION pg_temp.u(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('8d000000-0000-0000-0000-' || lpad(k, 12, '0'))::uuid $$;

INSERT INTO auth.users (id, email) VALUES
  (pg_temp.u('1'), 'owner-8d@example.com'), (pg_temp.u('2'), 'outsider-8d@example.com'), (pg_temp.u('3'), 'staff-8d@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.u('a1'), 'Ledger Test A 8d', 'America/Chicago'), (pg_temp.u('b1'), 'Ledger Test B 8d', 'America/Chicago');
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
  (pg_temp.u('c1'), pg_temp.u('a1'), 'fa_8d_1', 'Test Bank One', NULL),
  (pg_temp.u('c2'), pg_temp.u('a1'), 'fa_8d_2', 'Test Bank Two', pg_temp.u('ac02'));

-- One bank line. c1 posts to account 1000. c2 posts to its own account 1021.
CREATE FUNCTION pg_temp.txn(k text, bank text, ts timestamptz, amt numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description)
  VALUES (pg_temp.u(k), pg_temp.u('a1'), pg_temp.u(bank), 't8d_' || k, ts, amt, 'Test line ' || k) $$;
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

-- Insert an entry with any header and any lines, then check it as a commit does.
CREATE FUNCTION pg_temp.raw(k text, hd numeric, hc numeric, d numeric, c numeric, p_reverses text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO journal_entries (id, restaurant_id, entry_number, entry_date, description, total_debit, total_credit, reverses_entry_id)
  VALUES (pg_temp.u(k), pg_temp.u('a1'), 'RAW-' || k, '2026-03-05', 'Raw', hd, hc, pg_temp.u(p_reverses));
  IF d IS NOT NULL THEN
    INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount) VALUES
      (pg_temp.u(k), pg_temp.u('ac06'), d, 0), (pg_temp.u(k), pg_temp.u('ac01'), 0, c);
  END IF;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  RETURN 'saved';
EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
END $$;
SELECT is(pg_temp.raw('e1', 10, 10, 10, 10), 'saved', 'a balanced entry commits');
SELECT is(pg_temp.raw('e2', 10, 10, 10, 9.99), 'LG001', 'an unbalanced entry fails at commit, also when its header totals match');
SELECT is(pg_temp.raw('e3', 10, 10, NULL, NULL), 'LG001', 'an entry with no lines fails at commit');
SELECT is(pg_temp.raw('e4', 11, 11, 10, 10), 'LG001', 'header totals that differ from the lines fail at commit');
SELECT is(pg_temp.raw('e5', 10, 10, -10, -10), '23514', 'a negative line is refused');
SELECT is(pg_temp.raw('e6', 0, 0, 0, 0), '23514', 'a line with no amount is refused');
SELECT is(pg_temp.err($$INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount) VALUES (pg_temp.u('e1'), pg_temp.u('ac06'), 5, 5)$$), '23514', 'a line with two sides is refused');
SELECT is(pg_temp.err($$DELETE FROM journal_entry_lines WHERE journal_entry_id = pg_temp.u('e1') AND debit_amount > 0; SET CONSTRAINTS ALL IMMEDIATE$$), 'LG001', 'the delete of one line fails at commit');
SELECT is(pg_temp.err($$UPDATE journal_entry_lines SET debit_amount = 9 WHERE journal_entry_id = pg_temp.u('e1') AND debit_amount > 0; SET CONSTRAINTS ALL IMMEDIATE$$), 'LG001', 'a change of one line fails at commit');
SET CONSTRAINTS ALL DEFERRED;

-- An old entry that does not balance: write it with the triggers off.
SET LOCAL session_replication_role = replica;
INSERT INTO journal_entries (id, restaurant_id, entry_number, entry_date, description, reference_type, reference_id, total_debit, total_credit)
VALUES (pg_temp.u('e7'), pg_temp.u('a1'), 'SPLIT-old', '2026-03-05', 'Old', 'bank_transaction', pg_temp.u('999'), 10, 10);
INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount) VALUES
  (pg_temp.u('e7'), pg_temp.u('ac06'), 9.99, 0), (pg_temp.u('e7'), pg_temp.u('ac01'), 0, 10);
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.raw('e8', 10, 10, 10, 9.99, 'e1'), 'LG001', 'a false reversal cannot skip the balance check');
SELECT lives_ok($$SELECT ledger_reverse_legacy_entry(pg_temp.u('e7'), 'Test')$$, 'an old entry that does not balance can be reversed');
SELECT lives_ok($$SET CONSTRAINTS ALL IMMEDIATE$$, 'the exact opposite of an old entry commits');
SELECT is(pg_temp.bal('ac06') + pg_temp.bal('ac01'), 0.00, 'the old entry and its opposite net to zero');
SET CONSTRAINTS ALL DEFERRED;
SELECT is((SELECT convalidated FROM pg_constraint WHERE conname = 'journal_entry_lines_one_side'), false, 'the line rule does not check old rows, so they do not block the migration');

-- clients
SET LOCAL role TO authenticated;
SELECT throws_ok($$INSERT INTO journal_entries (restaurant_id, entry_number, entry_date, description) VALUES ('8d000000-0000-0000-0000-0000000000a1', 'X', '2026-03-05', 'x')$$, '42501', NULL, 'a client cannot insert an entry');
SELECT throws_ok($$UPDATE journal_entry_lines SET description = 'x'$$, '42501', NULL, 'a client cannot change a line');
SELECT throws_ok($$DELETE FROM journal_entries$$, '42501', NULL, 'a client cannot delete an entry');
SELECT ok((SELECT count(*) > 0 FROM journal_entries), 'a client can read the entries');
SET LOCAL role TO postgres;

-- a restaurant delete still works
INSERT INTO restaurants (id, name) VALUES (pg_temp.u('a9'), 'Ledger Test Delete');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES (pg_temp.u('c9'), pg_temp.u('a9'), 'fa_8d_9', 'Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description)
VALUES (pg_temp.u('909'), pg_temp.u('a9'), pg_temp.u('c9'), 't8d_909', '2026-03-05', -5, 'Test');
SELECT lives_ok($$DELETE FROM restaurants WHERE id = pg_temp.u('a9')$$, 'a restaurant with a bank line can be deleted');

SELECT * FROM finish();
ROLLBACK;
