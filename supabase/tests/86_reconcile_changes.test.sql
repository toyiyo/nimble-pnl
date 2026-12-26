-- Package 6: changed lines are compared with what each report saved, at the date
-- of that report. Criterion R8. Invented data only.
BEGIN;
SELECT plan(29);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('86e00000-0000-0000-0000-000000000001', 'changes-owner@example.com'),
  ('86e00000-0000-0000-0000-000000000002', 'changes-outsider@example.com'),
  ('86e00000-0000-0000-0000-000000000003', 'changes-staff@example.com'),
  ('86e00000-0000-0000-0000-000000000004', 'changes-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('86e00000-0000-0000-0000-0000000000a1', 'Reconcile Test A', 'America/Chicago'),
  ('86e00000-0000-0000-0000-0000000000b1', 'Reconcile Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('86e00000-0000-0000-0000-000000000001', '86e00000-0000-0000-0000-0000000000a1', 'owner'),
  ('86e00000-0000-0000-0000-000000000002', '86e00000-0000-0000-0000-0000000000b1', 'owner'),
  ('86e00000-0000-0000-0000-000000000003', '86e00000-0000-0000-0000-0000000000a1', 'staff'),
  ('86e00000-0000-0000-0000-000000000004', '86e00000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86e00000-0000-0000-0000-00000000ac01', '86e00000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('86e00000-0000-0000-0000-00000000ac02', '86e00000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('86e00000-0000-0000-0000-00000000ac03', '86e00000-0000-0000-0000-0000000000a1', '2100', 'Test Card', 'liability', 'credit_card', 'credit'),
  ('86e00000-0000-0000-0000-00000000ac04', '86e00000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'sales', 'credit'),
  ('86e00000-0000-0000-0000-00000000ac05', '86e00000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('86e00000-0000-0000-0000-00000000ac06', '86e00000-0000-0000-0000-0000000000a1', '6900', 'Bank Fees', 'expense', 'operating_expenses', 'debit'),
  ('86e00000-0000-0000-0000-00000000ac07', '86e00000-0000-0000-0000-0000000000a1', '7000', 'Test Interest', 'revenue', 'other_income', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
-- Banks 1 and 2 have their own account. Banks 3 and 4 both fall back to 1000.
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('86e00000-0000-0000-0000-0000000000c1', '86e00000-0000-0000-0000-0000000000a1', 'fa_86e_1', 'Test Bank', '0001', '86e00000-0000-0000-0000-00000000ac02'),
  ('86e00000-0000-0000-0000-0000000000c2', '86e00000-0000-0000-0000-0000000000a1', 'fa_86e_2', 'Test Card Co', '0002', '86e00000-0000-0000-0000-00000000ac03'),
  ('86e00000-0000-0000-0000-0000000000c3', '86e00000-0000-0000-0000-0000000000a1', 'fa_86e_3', 'Test Bank', '0003', NULL),
  ('86e00000-0000-0000-0000-0000000000c4', '86e00000-0000-0000-0000-0000000000a1', 'fa_86e_4', 'Test Bank', '0004', NULL);
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized)
VALUES ('86e00000-0000-0000-0000-000000000101', '86e00000-0000-0000-0000-0000000000a1', '86e00000-0000-0000-0000-0000000000c1', 'tx_86e_1', '2025-01-10 12:00+00', 'supplies', -200, true);

-- Helpers. An amount is positive when it increases the checking account.
CREATE FUNCTION pg_temp.login(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', jsonb_build_object(
    'sub', '86e00000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.lines(amt numeric, other text DEFAULT 'ac04', acct text DEFAULT 'ac02') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('account_id', '86e00000-0000-0000-0000-00000000' || acct, 'debit', greatest(amt, 0), 'credit', greatest(-amt, 0)),
    jsonb_build_object('account_id', '86e00000-0000-0000-0000-00000000' || other, 'debit', greatest(-amt, 0), 'credit', greatest(amt, 0))) $$;
CREATE FUNCTION pg_temp.post(d date, label text, amt numeric, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('86e00000-0000-0000-0000-0000000000a1', d, label, pg_temp.lines(amt, 'ac04', acct), 'test', NULL, label) $$;
CREATE FUNCTION pg_temp.line(label text, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT l.id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.description = label AND l.account_id = ('86e00000-0000-0000-0000-00000000' || acct)::uuid $$;
CREATE FUNCTION pg_temp.rec(d date, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM bank_reconciliations
  WHERE account_id = ('86e00000-0000-0000-0000-00000000' || acct)::uuid AND statement_date = d AND status <> 'undone' $$;
CREATE FUNCTION pg_temp.val(r uuid, k text) RETURNS numeric LANGUAGE sql AS $$
  SELECT (get_bank_reconciliation(r) ->> k)::numeric $$;
CREATE FUNCTION pg_temp.clear(r uuid, VARIADIC labels text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT set_reconciliation_lines_cleared(r, ARRAY(SELECT pg_temp.line(x) FROM unnest(labels) x), true) $$;

SELECT pg_temp.login(1);
CREATE FUNCTION pg_temp.reconcile(d date, bal numeric, VARIADIC skip text[] DEFAULT '{}') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid := start_bank_reconciliation('86e00000-0000-0000-0000-0000000000c1', d, bal, 0, 0);
BEGIN
  PERFORM set_reconciliation_lines_cleared(r, ARRAY(
    SELECT (l ->> 'line_id')::uuid FROM jsonb_array_elements(get_bank_reconciliation(r) -> 'lines') l
    WHERE l ->> 'description' <> ALL (skip) AND l ->> 'state' = 'uncleared'), true);
  PERFORM finish_bank_reconciliation(r);
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.month(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM get_close_checklist('86e00000-0000-0000-0000-0000000000a1', d) WHERE check_key = 'reconciliations' $$;
CREATE FUNCTION pg_temp.effects() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(description || ' ' || balance_effect, '; ' ORDER BY description) FROM get_reconciliation_changes('86e00000-0000-0000-0000-0000000000a1') $$;
CREATE FUNCTION pg_temp.flag() RETURNS boolean LANGUAGE sql AS $$
  SELECT is_reconciled FROM bank_transactions WHERE id = '86e00000-0000-0000-0000-000000000101' $$;
CREATE FUNCTION pg_temp.bankline(acct text, amt numeric DEFAULT -200) RETURNS jsonb LANGUAGE sql AS $$
  SELECT replace_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-01-10', 'supplies', pg_temp.lines(amt, acct),
    'bank_transaction', '86e00000-0000-0000-0000-000000000101') $$;

SELECT pg_temp.post('2025-01-01', 'opening', 1000);
SELECT pg_temp.post('2025-01-05', 'deposit', 500);

-- An outstanding bank line that changed before the finish is not a changed line
SAVEPOINT a;
SELECT pg_temp.bankline('ac05');
SELECT pg_temp.bankline('ac06');
SELECT pg_temp.reconcile('2025-01-31', 1500, 'supplies');
SELECT is(pg_temp.effects(), NULL, 'an outstanding line gives no warning after the finish');
SELECT is(pg_temp.month('2025-01-01'), 'ok', 'an outstanding line does not block the close');
SELECT is(pg_temp.flag(), false, 'the outstanding bank line is not reconciled');
SELECT pg_temp.bankline('ac05', -190);
-- The new line is in no report, so the owner must reconcile again.
SELECT is(pg_temp.month('2025-01-01'), 'open', 'a new amount of an outstanding line needs a new proof');
SELECT is((SELECT string_agg(DISTINCT problem, ',') FROM get_reconciliation_changes('86e00000-0000-0000-0000-0000000000a1')), 'new_line', 'it shows as a new line, not as a changed reconciled line');
ROLLBACK TO a;

-- One entry with a cleared line and an outstanding line
SELECT post_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-01-20', 'two lines', jsonb_build_array(
  jsonb_build_object('account_id', '86e00000-0000-0000-0000-00000000ac02', 'credit', 30, 'description', 'first'),
  jsonb_build_object('account_id', '86e00000-0000-0000-0000-00000000ac02', 'credit', 70, 'description', 'second'),
  jsonb_build_object('account_id', '86e00000-0000-0000-0000-00000000ac05', 'debit', 100)), 'test', NULL, 'two');
DO $$
DECLARE r uuid := start_bank_reconciliation('86e00000-0000-0000-0000-0000000000c1', '2025-01-31', 1470, 0, 0);
BEGIN
  PERFORM set_reconciliation_lines_cleared(r, ARRAY(SELECT id FROM journal_entry_lines
    WHERE account_id = '86e00000-0000-0000-0000-00000000ac02' AND credit_amount <> 70), true);
  PERFORM finish_bank_reconciliation(r);
END $$;
SELECT is(pg_temp.effects(), NULL, 'an entry with one outstanding line gives no warning');
SELECT is(pg_temp.month('2025-01-01'), 'ok', 'the month can close with that outstanding line');
ROLLBACK TO a;

-- A reconciled line that moves to a later month
SELECT pg_temp.reconcile('2025-01-31', 1500);
SELECT replace_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-02-05', 'deposit', pg_temp.lines(500), 'test', NULL, 'deposit');
SELECT is(pg_temp.month('2025-01-01'), 'open', 'a line that left the month breaks its proof');
SELECT pg_temp.reconcile('2025-02-28', 1500);
SELECT is(pg_temp.month('2025-01-01'), 'open', 'the next reconciliation does not hide the wrong month end');
SELECT is(pg_temp.month('2025-02-01'), 'ok', 'the later month is correct');
SELECT is(pg_temp.effects(), 'deposit -500.00', 'the warning shows the effect on the first statement date');
SELECT replace_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-01-05', 'deposit', pg_temp.lines(500), 'test', NULL, 'deposit');
SELECT is(pg_temp.month('2025-01-01'), 'ok', 'the correct entry gives the proof back');
ROLLBACK TO a;

-- A change in a later month does not touch an earlier month
SELECT pg_temp.reconcile('2025-01-31', 1500);
SELECT pg_temp.post('2025-02-03', 'february sale', 60);
SELECT pg_temp.reconcile('2025-02-28', 1560);
SELECT replace_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-02-03', 'february sale', pg_temp.lines(55), 'test', NULL, 'february sale');
SELECT is(pg_temp.month('2025-01-01'), 'ok', 'a later change does not open an earlier month');
SELECT is(pg_temp.month('2025-02-01'), 'open', 'it opens its own month');
SELECT ok((SELECT detail LIKE '%changed%' FROM get_close_checklist('86e00000-0000-0000-0000-0000000000a1', '2025-02-01') WHERE check_key = 'reconciliations'), 'the text says that a line changed');
ROLLBACK TO a;

-- An undo keeps the flag that an earlier reconciliation still proves
SELECT pg_temp.bankline('ac05');
SELECT pg_temp.reconcile('2025-01-31', 1300);
SELECT is(pg_temp.flag(), true, 'the cleared bank line is reconciled');
SELECT pg_temp.bankline('ac06');
SELECT undo_bank_reconciliation(pg_temp.reconcile('2025-02-28', 1300), 'Test');
SELECT is(pg_temp.flag(), true, 'the undo of the later month keeps the flag');
SELECT undo_bank_reconciliation(pg_temp.rec('2025-01-31'), 'Test');
SELECT is(pg_temp.flag(), false, 'the undo of the first month clears it');

-- A transfer has one entry for two bank rows. Each account proves its own row.
ROLLBACK TO a;
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized, is_transfer) VALUES
  ('86e00000-0000-0000-0000-000000000102', '86e00000-0000-0000-0000-0000000000a1', '86e00000-0000-0000-0000-0000000000c1', 'tx_86e_2', '2025-01-12 12:00+00', 'pay card', -80, true, true),
  ('86e00000-0000-0000-0000-000000000103', '86e00000-0000-0000-0000-0000000000a1', '86e00000-0000-0000-0000-0000000000c2', 'tx_86e_3', '2025-01-12 12:00+00', 'card payment', 80, true, true);
UPDATE bank_transactions SET transfer_pair_id = CASE id WHEN '86e00000-0000-0000-0000-000000000102' THEN '86e00000-0000-0000-0000-000000000103'::uuid ELSE '86e00000-0000-0000-0000-000000000102'::uuid END
WHERE id IN ('86e00000-0000-0000-0000-000000000102', '86e00000-0000-0000-0000-000000000103');
SELECT post_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-01-12', 'transfer', pg_temp.lines(-80, 'ac03'), 'bank_transfer', '86e00000-0000-0000-0000-000000000102');
SELECT pg_temp.reconcile('2025-01-31', 1420);
SELECT is((SELECT array_agg(is_reconciled ORDER BY id) FROM bank_transactions WHERE is_transfer AND restaurant_id = '86e00000-0000-0000-0000-0000000000a1'), ARRAY[true, false], 'the bank proves its side of the transfer only');
SELECT finish_bank_reconciliation(r) FROM (SELECT start_bank_reconciliation('86e00000-0000-0000-0000-0000000000c2', '2025-01-31', -80) AS r) x
WHERE set_reconciliation_lines_cleared(r, ARRAY[pg_temp.line('transfer', 'ac03')], true) IS NOT NULL;
SELECT is((SELECT array_agg(is_reconciled ORDER BY id) FROM bank_transactions WHERE is_transfer AND restaurant_id = '86e00000-0000-0000-0000-0000000000a1'), ARRAY[true, true], 'the card proves the other side');

-- The transfer becomes two categories of the same amount. Both balances stay the same.
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE description = 'transfer'), 'Not a transfer');
UPDATE bank_transactions SET is_transfer = false, transfer_pair_id = NULL WHERE is_transfer AND restaurant_id = '86e00000-0000-0000-0000-0000000000a1';
SELECT post_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-01-12', 'bank side', pg_temp.lines(-80, 'ac05'), 'bank_transaction', '86e00000-0000-0000-0000-000000000102');
SELECT post_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-01-12', 'card side', pg_temp.lines(80, 'ac05', 'ac03'), 'bank_transaction', '86e00000-0000-0000-0000-000000000103');
SELECT is(pg_temp.month('2025-01-01'), 'ok', 'a transfer that becomes a category keeps the proof of both accounts');
SELECT is((SELECT sum(abs(balance_effect)) FROM get_reconciliation_changes('86e00000-0000-0000-0000-0000000000a1')), 0.00, 'the warnings show no effect');
SELECT start_bank_reconciliation(b, '2025-02-28', 0) FROM (VALUES ('86e00000-0000-0000-0000-0000000000c1'::uuid), ('86e00000-0000-0000-0000-0000000000c2')) x(b);
SELECT is((SELECT count(*)::int FROM bank_reconciliation_lines m JOIN bank_reconciliations r ON r.id = m.reconciliation_id
           WHERE r.status = 'in_progress' AND m.state = 'cleared' AND r.restaurant_id = '86e00000-0000-0000-0000-0000000000a1'), 4, 'both pairs start as cleared in the next reconciliation');
ROLLBACK TO a;

-- A direct write that exchanges the sides
SELECT pg_temp.reconcile('2025-01-31', 1500);
-- Package 5 refuses a direct write with LG006. The step turns its triggers off to
-- prove the check of this package alone.
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE journal_entries DISABLE TRIGGER journal_entries_no_change;
ALTER TABLE journal_entry_lines DISABLE TRIGGER journal_entry_lines_no_change;
UPDATE journal_entry_lines l SET debit_amount = credit_amount, credit_amount = debit_amount
FROM journal_entries e WHERE e.id = l.journal_entry_id AND e.description = 'deposit';
SELECT is(pg_temp.effects(), 'deposit -1000.00', 'an exchange of debit and credit is a change');
ROLLBACK TO a;

-- A statement in the middle of the month: the warning shows the date that breaks
SELECT pg_temp.post('2025-01-28', 'late deposit', 100);
SELECT pg_temp.reconcile('2025-02-15', 1600);
SELECT replace_journal_entry('86e00000-0000-0000-0000-0000000000a1', '2025-02-03', 'late deposit', pg_temp.lines(100), 'test', NULL, 'late deposit');
SELECT is(pg_temp.effects(), 'late deposit -100.00', 'the warning shows the effect at the month end');
SELECT pg_temp.reconcile('2025-03-15', 1600);
SELECT is(pg_temp.month('2025-01-01'), 'open', 'the January books are still wrong');
SELECT is(pg_temp.effects(), 'late deposit -100.00', 'the warning stays while the month is open');
ROLLBACK TO a;

-- The undo clears the flag also when the entry or the link is different now
SELECT pg_temp.bankline('ac05');
SELECT pg_temp.reconcile('2025-01-31', 1300);
SAVEPOINT b;
-- Package 5 refuses a direct write with LG006. The step turns its triggers off to
-- prove the check of this package alone.
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE journal_entries DISABLE TRIGGER journal_entries_no_change;
ALTER TABLE journal_entry_lines DISABLE TRIGGER journal_entry_lines_no_change;
DELETE FROM journal_entries WHERE reference_type = 'bank_transaction' AND restaurant_id = '86e00000-0000-0000-0000-0000000000a1';
SELECT undo_bank_reconciliation(pg_temp.rec('2025-01-31'), 'Test');
SELECT is(pg_temp.flag(), false, 'the undo clears the flag of a deleted entry');
ROLLBACK TO b;
UPDATE connected_banks SET ledger_account_id = NULL WHERE id = '86e00000-0000-0000-0000-0000000000c1';
SELECT undo_bank_reconciliation(pg_temp.rec('2025-01-31'), 'Test');
SELECT is(pg_temp.flag(), false, 'the undo clears the flag after a new bank link');

SELECT * FROM finish();
ROLLBACK;
