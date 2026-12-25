-- Package 6: a card with a statement in the middle of the month. Criteria K1 to
-- K4 of docs/accounting/packages/06-reconcile-close.md. Invented data only.
BEGIN;
SELECT plan(31);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('86f00000-0000-0000-0000-000000000001', 'card-owner@example.com'),
  ('86f00000-0000-0000-0000-000000000002', 'card-outsider@example.com'),
  ('86f00000-0000-0000-0000-000000000003', 'card-staff@example.com'),
  ('86f00000-0000-0000-0000-000000000004', 'card-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('86f00000-0000-0000-0000-0000000000a1', 'Reconcile Test A', 'America/Chicago'),
  ('86f00000-0000-0000-0000-0000000000b1', 'Reconcile Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('86f00000-0000-0000-0000-000000000001', '86f00000-0000-0000-0000-0000000000a1', 'owner'),
  ('86f00000-0000-0000-0000-000000000002', '86f00000-0000-0000-0000-0000000000b1', 'owner'),
  ('86f00000-0000-0000-0000-000000000003', '86f00000-0000-0000-0000-0000000000a1', 'staff'),
  ('86f00000-0000-0000-0000-000000000004', '86f00000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86f00000-0000-0000-0000-00000000ac01', '86f00000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('86f00000-0000-0000-0000-00000000ac02', '86f00000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('86f00000-0000-0000-0000-00000000ac03', '86f00000-0000-0000-0000-0000000000a1', '2100', 'Test Card', 'liability', 'credit_card', 'credit'),
  ('86f00000-0000-0000-0000-00000000ac04', '86f00000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'sales', 'credit'),
  ('86f00000-0000-0000-0000-00000000ac05', '86f00000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('86f00000-0000-0000-0000-00000000ac06', '86f00000-0000-0000-0000-0000000000a1', '6900', 'Bank Fees', 'expense', 'operating_expenses', 'debit'),
  ('86f00000-0000-0000-0000-00000000ac07', '86f00000-0000-0000-0000-0000000000a1', '7000', 'Test Interest', 'revenue', 'other_income', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
-- Banks 1 and 2 have their own account. Banks 3 and 4 both fall back to 1000.
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('86f00000-0000-0000-0000-0000000000c1', '86f00000-0000-0000-0000-0000000000a1', 'fa_86f_1', 'Test Bank', '0001', '86f00000-0000-0000-0000-00000000ac02'),
  ('86f00000-0000-0000-0000-0000000000c2', '86f00000-0000-0000-0000-0000000000a1', 'fa_86f_2', 'Test Card Co', '0002', '86f00000-0000-0000-0000-00000000ac03'),
  ('86f00000-0000-0000-0000-0000000000c3', '86f00000-0000-0000-0000-0000000000a1', 'fa_86f_3', 'Test Bank', '0003', NULL),
  ('86f00000-0000-0000-0000-0000000000c4', '86f00000-0000-0000-0000-0000000000a1', 'fa_86f_4', 'Test Bank', '0004', NULL);

-- Helpers. An amount is positive when it increases the checking account.
CREATE FUNCTION pg_temp.login(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', jsonb_build_object(
    'sub', '86f00000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.lines(amt numeric, other text DEFAULT 'ac04', acct text DEFAULT 'ac02') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('account_id', '86f00000-0000-0000-0000-00000000' || acct, 'debit', greatest(amt, 0), 'credit', greatest(-amt, 0)),
    jsonb_build_object('account_id', '86f00000-0000-0000-0000-00000000' || other, 'debit', greatest(-amt, 0), 'credit', greatest(amt, 0))) $$;
CREATE FUNCTION pg_temp.post(d date, label text, amt numeric, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('86f00000-0000-0000-0000-0000000000a1', d, label, pg_temp.lines(amt, 'ac04', acct), 'test', NULL, label) $$;
CREATE FUNCTION pg_temp.line(label text, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT l.id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.description = label AND l.account_id = ('86f00000-0000-0000-0000-00000000' || acct)::uuid $$;
CREATE FUNCTION pg_temp.rec(d date, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM bank_reconciliations
  WHERE account_id = ('86f00000-0000-0000-0000-00000000' || acct)::uuid AND statement_date = d AND status <> 'undone' $$;
CREATE FUNCTION pg_temp.val(r uuid, k text) RETURNS numeric LANGUAGE sql AS $$
  SELECT (get_bank_reconciliation(r) ->> k)::numeric $$;
CREATE FUNCTION pg_temp.clear(r uuid, VARIADIC labels text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT set_reconciliation_lines_cleared(r, ARRAY(SELECT pg_temp.line(x) FROM unnest(labels) x), true) $$;

INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('86f00000-0000-0000-0000-0000000000a1', 'bank_fees', '86f00000-0000-0000-0000-00000000ac06')
ON CONFLICT (restaurant_id, role, qualifier) DO UPDATE SET account_id = EXCLUDED.account_id;
SELECT pg_temp.login(1);
-- A card purchase increases the balance owed.
CREATE FUNCTION pg_temp.buy(d date, label text, amt numeric) RETURNS uuid LANGUAGE sql AS $$ SELECT pg_temp.post(d, label, -amt, 'ac03') $$;
CREATE FUNCTION pg_temp.statement(bank text, d date, bal numeric) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid := start_bank_reconciliation(('86f00000-0000-0000-0000-0000000000' || bank)::uuid, d, bal, 0, 0);
BEGIN
  PERFORM set_reconciliation_lines_cleared(r, ARRAY(
    SELECT (l ->> 'line_id')::uuid FROM jsonb_array_elements(get_bank_reconciliation(r) -> 'lines') l), true);
  PERFORM finish_bank_reconciliation(r);
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.month(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status || ' ' || count FROM get_close_checklist('86f00000-0000-0000-0000-0000000000a1', d) WHERE check_key = 'reconciliations' $$;
CREATE FUNCTION pg_temp.close(d date) RETURNS text LANGUAGE sql AS $$
  SELECT close_fiscal_month('86f00000-0000-0000-0000-0000000000a1', d) ->> 'action' $$;
CREATE FUNCTION pg_temp.entries() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries WHERE restaurant_id = '86f00000-0000-0000-0000-0000000000a1' $$;

-- Month 1: a statement on the 15th
SELECT pg_temp.buy('2025-01-10', 'jan before', 100);
SELECT pg_temp.buy('2025-01-20', 'jan after', 30);
SELECT is(pg_temp.month('2025-01-01'), 'open 1', 'a card without a statement is open');
SELECT pg_temp.statement('c2', '2025-01-15', 100);
SELECT is(pg_temp.month('2025-01-01'), 'ok 1', 'a statement on the 15th proves the month, with one line as a warning');
SELECT ok((SELECT detail LIKE '%Test Card Co 0002%1 line%30.00%' FROM get_close_checklist('86f00000-0000-0000-0000-0000000000a1', '2025-01-01') WHERE check_key = 'reconciliations'), 'the warning has the account, the count and the total');
SAVEPOINT a;
SELECT replace_journal_entry('86f00000-0000-0000-0000-0000000000a1', '2025-01-10', 'jan before', pg_temp.lines(-90, 'ac04', 'ac03'), 'test', NULL, 'jan before');
SELECT is(pg_temp.month('2025-01-01'), 'open 1', 'a changed line before the statement date blocks the close');
ROLLBACK TO a;
SELECT replace_journal_entry('86f00000-0000-0000-0000-0000000000a1', '2025-01-20', 'jan after', pg_temp.lines(-35, 'ac04', 'ac03'), 'test', NULL, 'jan after');
SELECT is(pg_temp.month('2025-01-01'), 'ok 1', 'a change after the statement date is not a block, and a reversed pair does not count');
ROLLBACK TO a;
SELECT is(pg_temp.close('2025-01-01'), 'closed', 'the first month closes');
SELECT is((SELECT c ->> 'count' FROM ledger_history h, jsonb_array_elements(h.new_values -> 'checklist') c
           WHERE h.restaurant_id = '86f00000-0000-0000-0000-0000000000a1' AND h.event_type = 'closed' AND c ->> 'check_key' = 'reconciliations'), '1', 'the warning goes to the history');
SELECT throws_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-01-15', 'ac03'), 'x')$$, 'LG002', NULL, 'the statement of a closed month cannot be undone');

-- Month 2: the next statement includes the line of the closed month
SELECT pg_temp.buy('2025-02-10', 'feb before', 50);
SELECT pg_temp.buy('2025-02-20', 'feb after', 7);
SELECT is(pg_temp.month('2025-02-01'), 'open 1', 'the statement of January does not prove February');
CREATE TEMP TABLE n AS SELECT pg_temp.entries() AS before;
SELECT lives_ok($$SELECT pg_temp.statement('c2', '2025-02-15', 180)$$, 'a line of a closed month can clear');
SELECT is((SELECT string_agg(description, ',' ORDER BY entry_date) FROM bank_reconciliation_lines WHERE reconciliation_id = pg_temp.rec('2025-02-15', 'ac03') AND state = 'cleared'), 'jan after,feb before', 'the second statement has the late January line');
SELECT is((SELECT start_balance FROM bank_reconciliations WHERE id = pg_temp.rec('2025-02-15', 'ac03')), 100.00, 'the second statement starts from the first');
SELECT is(pg_temp.entries(), (SELECT before FROM n), 'the clear marks post nothing');
SELECT is(pg_temp.month('2025-02-01'), 'ok 1', 'February is proved with its own late line');
SELECT is(pg_temp.close('2025-02-01'), 'closed', 'the second month closes');

-- Month 3
SELECT pg_temp.buy('2025-03-10', 'mar before', 20);
SELECT pg_temp.statement('c2', '2025-03-15', 207);
SELECT is(pg_temp.month('2025-03-01'), 'ok 0', 'a month with no line after the statement has no warning');
SELECT is(pg_temp.close('2025-03-01'), 'closed', 'the third month closes');
SELECT is((SELECT ledger_balance FROM bank_reconciliations WHERE id = pg_temp.rec('2025-03-15', 'ac03')), 207.00, 'three statements prove the full balance');
SELECT reopen_fiscal_month('86f00000-0000-0000-0000-0000000000a1', '2025-03-01', 'Test');
SELECT lives_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-03-15', 'ac03'), 'x')$$, 'the undo works when no closed month depends on it');
SELECT throws_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-02-15', 'ac03'), 'x')$$, 'LG002', NULL, 'the statement of February is still necessary');

-- The last day of the earlier month proves a month of 30 days only with a reason
ROLLBACK TO a;
SELECT pg_temp.statement('c2', '2025-03-30', 130);
SELECT is(pg_temp.month('2025-04-01'), 'open 1', 'a statement 32 days back does not prove the month');
SELECT undo_bank_reconciliation(pg_temp.rec('2025-03-30', 'ac03'), 'x');
SELECT pg_temp.statement('c2', '2025-03-31', 130);
SELECT is(pg_temp.month('2025-04-01'), 'open 1', 'a statement on the last day of March does not prove April alone');
CREATE FUNCTION pg_temp.waive(d date) RETURNS boolean LANGUAGE sql AS $$
  SELECT can_waive FROM get_close_checklist('86f00000-0000-0000-0000-0000000000a1', d) WHERE check_key = 'reconciliations' $$;
SELECT is(pg_temp.waive('2025-04-01'), true, 'the owner can use it with a reason');
SELECT is(pg_temp.waive('2025-05-01'), false, 'it cannot prove May');
SELECT throws_ok($$SELECT close_fiscal_month('86f00000-0000-0000-0000-0000000000a1', '2025-04-01', '{}', true)$$, 'LG061', NULL, 'April does not close without the reason');
SAVEPOINT b;
SELECT is(close_fiscal_month('86f00000-0000-0000-0000-0000000000a1', '2025-04-01', '{"reconciliations":{"reason":"The April statement comes late","count":1}}', true) ->> 'action', 'closed', 'April closes with the reason');
SELECT throws_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-03-31', 'ac03'), 'x')$$, 'LG002', NULL, 'the statement that proves April cannot be undone');
ROLLBACK TO b;
-- The April statement with interest comes before the close, so the interest can post.
SELECT lives_ok($$SELECT finish_bank_reconciliation(start_bank_reconciliation('86f00000-0000-0000-0000-0000000000c2', '2025-04-30', 131, 1))$$, 'the statement of 30 April posts its interest');
SELECT is(pg_temp.month('2025-04-01'), 'ok 0', 'a statement in the month needs no reason');
SELECT undo_bank_reconciliation(pg_temp.rec('2025-04-30', 'ac03'), 'x');
SELECT undo_bank_reconciliation(pg_temp.rec('2025-03-31', 'ac03'), 'x');
SELECT pg_temp.statement('c2', '2025-04-30', 130);
SELECT is(pg_temp.waive('2025-05-01'), false, 'a statement 32 days back does not prove a month of 31 days, also with a reason');

-- A bank account keeps the strict rule
SELECT pg_temp.post('2025-01-05', 'bank deposit', 500);
SELECT pg_temp.statement('c1', '2025-01-15', 500);
SELECT is(pg_temp.month('2025-01-01'), 'open 1', 'a bank needs a proof through the last day');

SELECT * FROM finish();
ROLLBACK;
