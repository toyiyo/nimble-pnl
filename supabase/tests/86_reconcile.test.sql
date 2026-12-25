-- Package 6: reconcile one account to the ledger. Criteria R1 to R9 and C8 of
-- docs/accounting/packages/06-reconcile-close.md. Invented data only.
BEGIN;
SELECT plan(70);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('86a00000-0000-0000-0000-000000000001', 'reconcile-owner@example.com'),
  ('86a00000-0000-0000-0000-000000000002', 'reconcile-outsider@example.com'),
  ('86a00000-0000-0000-0000-000000000003', 'reconcile-staff@example.com'),
  ('86a00000-0000-0000-0000-000000000004', 'reconcile-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('86a00000-0000-0000-0000-0000000000a1', 'Reconcile Test A', 'America/Chicago'),
  ('86a00000-0000-0000-0000-0000000000b1', 'Reconcile Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('86a00000-0000-0000-0000-000000000001', '86a00000-0000-0000-0000-0000000000a1', 'owner'),
  ('86a00000-0000-0000-0000-000000000002', '86a00000-0000-0000-0000-0000000000b1', 'owner'),
  ('86a00000-0000-0000-0000-000000000003', '86a00000-0000-0000-0000-0000000000a1', 'staff'),
  ('86a00000-0000-0000-0000-000000000004', '86a00000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86a00000-0000-0000-0000-00000000ac01', '86a00000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('86a00000-0000-0000-0000-00000000ac02', '86a00000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('86a00000-0000-0000-0000-00000000ac03', '86a00000-0000-0000-0000-0000000000a1', '2100', 'Test Card', 'liability', 'credit_card', 'credit'),
  ('86a00000-0000-0000-0000-00000000ac04', '86a00000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'sales', 'credit'),
  ('86a00000-0000-0000-0000-00000000ac05', '86a00000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('86a00000-0000-0000-0000-00000000ac06', '86a00000-0000-0000-0000-0000000000a1', '6900', 'Bank Fees', 'expense', 'operating_expenses', 'debit'),
  ('86a00000-0000-0000-0000-00000000ac07', '86a00000-0000-0000-0000-0000000000a1', '7000', 'Test Interest', 'revenue', 'other_income', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
-- Banks 1 and 2 have their own account. Banks 3 and 4 have no link.
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('86a00000-0000-0000-0000-0000000000c1', '86a00000-0000-0000-0000-0000000000a1', 'fa_86a_1', 'Test Bank', '0001', '86a00000-0000-0000-0000-00000000ac02'),
  ('86a00000-0000-0000-0000-0000000000c2', '86a00000-0000-0000-0000-0000000000a1', 'fa_86a_2', 'Test Card Co', '0002', '86a00000-0000-0000-0000-00000000ac03'),
  ('86a00000-0000-0000-0000-0000000000c3', '86a00000-0000-0000-0000-0000000000a1', 'fa_86a_3', 'Test Bank', '0003', NULL),
  ('86a00000-0000-0000-0000-0000000000c4', '86a00000-0000-0000-0000-0000000000a1', 'fa_86a_4', 'Test Bank', '0004', NULL);
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized)
VALUES ('86a00000-0000-0000-0000-000000000101', '86a00000-0000-0000-0000-0000000000a1', '86a00000-0000-0000-0000-0000000000c1', 'tx_86a_1', '2025-01-10 12:00+00', 'supplies', -200, true);

-- Helpers. An amount is positive when it increases the checking account.
CREATE FUNCTION pg_temp.login(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', jsonb_build_object(
    'sub', '86a00000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.lines(amt numeric, other text DEFAULT 'ac04', acct text DEFAULT 'ac02') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('account_id', '86a00000-0000-0000-0000-00000000' || acct, 'debit', greatest(amt, 0), 'credit', greatest(-amt, 0)),
    jsonb_build_object('account_id', '86a00000-0000-0000-0000-00000000' || other, 'debit', greatest(-amt, 0), 'credit', greatest(amt, 0))) $$;
CREATE FUNCTION pg_temp.post(d date, label text, amt numeric, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('86a00000-0000-0000-0000-0000000000a1', d, label, pg_temp.lines(amt, 'ac04', acct), 'test', NULL, label) $$;
CREATE FUNCTION pg_temp.line(label text, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT l.id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.description = label AND l.account_id = ('86a00000-0000-0000-0000-00000000' || acct)::uuid $$;
CREATE FUNCTION pg_temp.rec(d date, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM bank_reconciliations
  WHERE account_id = ('86a00000-0000-0000-0000-00000000' || acct)::uuid AND statement_date = d AND status <> 'undone' $$;
CREATE FUNCTION pg_temp.val(r uuid, k text) RETURNS numeric LANGUAGE sql AS $$
  SELECT (get_bank_reconciliation(r) ->> k)::numeric $$;
CREATE FUNCTION pg_temp.clear(r uuid, VARIADIC labels text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT set_reconciliation_lines_cleared(r, ARRAY(SELECT pg_temp.line(x) FROM unnest(labels) x), true) $$;

SELECT pg_temp.login(1);
SELECT pg_temp.post('2025-01-01', 'opening', 1000);
SELECT pg_temp.post('2025-01-05', 'deposit', 500);
SELECT post_journal_entry('86a00000-0000-0000-0000-0000000000a1', '2025-01-10', 'supplies', pg_temp.lines(-200, 'ac05'), 'bank_transaction', '86a00000-0000-0000-0000-000000000101');
SELECT pg_temp.post('2025-01-30', 'outstanding check', -40);
SELECT pg_temp.post('2025-02-03', 'february sale', 60);

-- R1: one account, and access
SELECT throws_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c3','2025-01-31',0,0,0)$$, 'LG062', NULL, 'a bank with no link to a ledger account is refused');
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1300,0,0)$$, '42501', NULL, 'a user of a different restaurant cannot start');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1300,0,0)$$, '42501', NULL, 'a staff member cannot start');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1300,0,0)$$, '42501', NULL, 'an anonymous caller cannot start');
SELECT pg_temp.login(4);
SELECT throws_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1',(now() + interval '3 days')::date,1300,0,0)$$, '22023', NULL, 'a statement date in the future is refused');
SELECT throws_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1300.005,0,0)$$, '22023', NULL, 'a fraction of a cent is refused');
SELECT throws_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1300,-1,0)$$, '22023', NULL, 'negative interest is refused');

-- R2, R3: the first start balance, and the ledger is the source
SELECT lives_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1300,0,0)$$, 'a manager starts');
SELECT is(pg_temp.val(pg_temp.rec('2025-01-31'), 'start_balance'), 0.00, 'the first start balance is 0.00');
SELECT is(pg_temp.val(pg_temp.rec('2025-01-31'), 'ledger_balance'), 1260.00, 'the ledger balance includes only lines up to the statement date');
SELECT is(pg_temp.val(pg_temp.rec('2025-01-31'), 'difference'), 1300.00, 'no cleared line: the difference is the full balance');
SELECT is(jsonb_array_length(get_bank_reconciliation(pg_temp.rec('2025-01-31')) -> 'lines'), 4, 'the list has the four January lines');
SELECT is((pg_temp.clear(pg_temp.rec('2025-01-31'), 'opening', 'deposit') ->> 'difference')::numeric, -200.00, 'a line that is not cleared causes a difference');
SELECT is((pg_temp.clear(pg_temp.rec('2025-01-31'), 'supplies') ->> 'difference')::numeric, 0.00, 'the three statement lines give 0.00');
SELECT is(pg_temp.val(pg_temp.rec('2025-01-31'), 'uncleared_total'), -40.00, 'the outstanding check stays in the uncleared total');
SELECT throws_ok($$SELECT pg_temp.clear(pg_temp.rec('2025-01-31'), 'february sale')$$, 'LG063', NULL, 'a line after the statement date cannot clear');
SELECT throws_ok($$SELECT set_reconciliation_lines_cleared(pg_temp.rec('2025-01-31'), ARRAY[pg_temp.line('opening','ac04')], true)$$, 'LG063', NULL, 'a line of a different account cannot clear');
SELECT pg_temp.post('2025-01-20', 'extra line', 25);
SELECT is((pg_temp.clear(pg_temp.rec('2025-01-31'), 'extra line') ->> 'difference')::numeric, -25.00, 'an extra ledger line causes a difference');
SELECT throws_ok($$SELECT finish_bank_reconciliation(pg_temp.rec('2025-01-31'))$$, 'LG064', NULL, 'a finish with an extra line is refused');
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE description = 'extra line'), 'test');
SELECT is((pg_temp.clear(pg_temp.rec('2025-01-31'), 'Reversal: extra line') ->> 'difference')::numeric, 0.00, 'a reversed pair clears with a zero effect');
SELECT lives_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1375,0,0)$$, 'a second start changes the statement details');
SELECT is((SELECT count(*)::int FROM bank_reconciliations WHERE account_id = '86a00000-0000-0000-0000-00000000ac02'), 1, 'one reconciliation is in progress for the account');
SELECT is(pg_temp.val(pg_temp.rec('2025-01-31'), 'difference'), 75.00, 'a missing ledger line causes a difference, and the clear marks stay');

-- R4, R5: interest and fee
SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1295.01,5,10);
SELECT is(pg_temp.val(pg_temp.rec('2025-01-31'), 'difference'), 0.01, 'the typed interest and fee are part of the difference');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_type = 'reconciliation'), 0, 'nothing posts before the finish');
SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1295,5,10);
SELECT throws_ok($$SELECT finish_bank_reconciliation(pg_temp.rec('2025-01-31'))$$, 'LG007', NULL, 'the finish needs an account for the interest and the fee');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('86a00000-0000-0000-0000-0000000000a1', 'bank_interest_income', '86a00000-0000-0000-0000-00000000ac07'),
  ('86a00000-0000-0000-0000-0000000000a1', 'bank_fees', '86a00000-0000-0000-0000-00000000ac06')
ON CONFLICT (restaurant_id, role, qualifier) DO UPDATE SET account_id = EXCLUDED.account_id;
SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1295.01,5,10);
SELECT throws_ok($$SELECT finish_bank_reconciliation(pg_temp.rec('2025-01-31'))$$, 'LG064', NULL, 'a difference of 0.01 is refused');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_type = 'reconciliation'), 0, 'a refused finish posts nothing');
SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1295,5,10);
SELECT lives_ok($$SELECT finish_bank_reconciliation(pg_temp.rec('2025-01-31'))$$, 'the finish works at 0.00');
SELECT is(
  (SELECT string_agg(e.reference_key || ' ' || a.account_code || ' ' || l.debit_amount || ' ' || l.credit_amount, '; ' ORDER BY e.reference_key, a.account_code)
   FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id JOIN chart_of_accounts a ON a.id = l.account_id
   WHERE e.reference_type = 'reconciliation' AND e.reference_id = pg_temp.rec('2025-01-31') AND e.entry_date = '2025-01-31'),
  'fee 1021 0.00 10.00; fee 6900 10.00 0.00; interest 1021 5.00 0.00; interest 7000 0.00 5.00',
  'the interest and the fee post on the statement date');
SELECT throws_ok($$SELECT finish_bank_reconciliation(pg_temp.rec('2025-01-31'))$$, 'LG063', NULL, 'a completed reconciliation cannot finish again');

-- R6: the report
SELECT is((SELECT completed_by FROM bank_reconciliations WHERE id = pg_temp.rec('2025-01-31')), '86a00000-0000-0000-0000-000000000004'::uuid, 'the report has the user');
SELECT ok((SELECT completed_at IS NOT NULL FROM bank_reconciliations WHERE id = pg_temp.rec('2025-01-31')), 'the report has the date');
SELECT is((SELECT count(*)::int FROM bank_reconciliation_lines WHERE reconciliation_id = pg_temp.rec('2025-01-31') AND state = 'cleared'), 7, 'the report has the cleared lines');
SELECT is((SELECT string_agg(description || ' ' || amount, ';') FROM bank_reconciliation_lines WHERE reconciliation_id = pg_temp.rec('2025-01-31') AND state = 'uncleared'), 'outstanding check -40.00', 'the report has the uncleared line');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE event_type = 'reconciliation_completed' AND entity_id = pg_temp.rec('2025-01-31')), 1, 'the finish goes to the history');
SELECT is((SELECT is_reconciled FROM bank_transactions WHERE id = '86a00000-0000-0000-0000-000000000101'), true, 'the bank row shows as reconciled');
SELECT throws_ok($$SELECT pg_temp.clear(pg_temp.rec('2025-01-31'), 'outstanding check')$$, 'LG063', NULL, 'the marks of a completed reconciliation cannot change');

-- R2: the second month
SELECT throws_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1295,0,0)$$, 'LG063', NULL, 'a statement date that is not after the last one is refused');
SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-02-28',1315,0,0);
SELECT is(pg_temp.val(pg_temp.rec('2025-02-28'), 'start_balance'), 1295.00, 'the second month starts from the end balance of the first');
SELECT is((SELECT string_agg(l ->> 'description', ',' ORDER BY l ->> 'entry_date') FROM jsonb_array_elements(get_bank_reconciliation(pg_temp.rec('2025-02-28')) -> 'lines') l), 'outstanding check,february sale', 'the second month lists the old uncleared line and the new line');
SELECT is((pg_temp.clear(pg_temp.rec('2025-02-28'), 'outstanding check', 'february sale') ->> 'difference')::numeric, 0.00, 'both lines give 0.00');
SELECT lives_ok($$SELECT finish_bank_reconciliation(pg_temp.rec('2025-02-28'))$$, 'the second month completes');

-- R8, R9: a reconciled line changes
SELECT is((SELECT count(*)::int FROM get_reconciliation_changes('86a00000-0000-0000-0000-0000000000a1')), 0, 'no warning after the finish');
SELECT replace_journal_entry('86a00000-0000-0000-0000-0000000000a1', '2025-01-10', 'supplies', pg_temp.lines(-200, 'ac06'), 'bank_transaction', '86a00000-0000-0000-0000-000000000101');
SELECT is((SELECT balance_effect FROM get_reconciliation_changes('86a00000-0000-0000-0000-0000000000a1')), 0.00, 'a new category warns, with no effect on the balance');
SELECT ok((SELECT count(*) > 0 FROM ledger_history WHERE event_type = 'reconciled_line_changed' AND entity_id = pg_temp.rec('2025-01-31')), 'the change goes to the history');
SELECT pg_temp.post('2025-03-04', 'march sale', 10);
SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-03-31',1325,0,0);
SELECT is(pg_temp.val(pg_temp.rec('2025-03-31'), 'difference'), 10.00, 'the reversal and its new line start as cleared');
SELECT lives_ok($$SELECT cancel_bank_reconciliation(pg_temp.rec('2025-03-31'))$$, 'a reconciliation in progress can be cancelled');
SELECT is(pg_temp.rec('2025-03-31'), NULL, 'the cancelled reconciliation is gone');
SELECT replace_journal_entry('86a00000-0000-0000-0000-0000000000a1', '2025-01-05', 'deposit', pg_temp.lines(450), 'test', NULL, 'deposit');
SELECT is((SELECT sum(balance_effect) FROM get_reconciliation_changes('86a00000-0000-0000-0000-0000000000a1')), -50.00, 'a new amount shows its effect on the reconciled balance');
SELECT is((SELECT amount FROM bank_reconciliation_lines WHERE reconciliation_id = pg_temp.rec('2025-01-31') AND description = 'deposit'), 500.00, 'the old report does not change');
SELECT is((SELECT count(*)::int FROM get_reconciliation_changes('86a00000-0000-0000-0000-0000000000a1')), 2, 'each changed line shows one time');

-- R7: undo
SELECT throws_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-02-28'), 'wrong')$$, '42501', NULL, 'a manager cannot undo');
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT throws_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-02-28'), 'wrong')$$, '42501', NULL, 'the service role cannot undo');
SELECT pg_temp.login(1);
SELECT throws_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-02-28'), '  ')$$, '22023', NULL, 'an undo needs a reason');
SELECT throws_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-01-31'), 'wrong')$$, 'LG063', NULL, 'an undo of an older reconciliation is refused');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES ('86a00000-0000-0000-0000-0000000000a1', '2025-02-01', '2025-02-28', true);
SELECT throws_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-02-28'), 'wrong')$$, 'LG002', NULL, 'an undo is refused when a closed month depends on it');
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = '86a00000-0000-0000-0000-0000000000a1';
SELECT undo_bank_reconciliation(pg_temp.rec('2025-02-28'), 'wrong');
CREATE TEMP TABLE jan AS SELECT pg_temp.rec('2025-01-31') AS id;
SELECT lives_ok($$SELECT undo_bank_reconciliation(pg_temp.rec('2025-01-31'), 'Test reason')$$, 'the owner undoes in order');
SELECT is((SELECT sum(l.debit_amount - l.credit_amount) FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
           WHERE e.reference_type = 'reconciliation' AND l.account_id = '86a00000-0000-0000-0000-00000000ac02'), 0.00, 'the undo reverses the interest and the fee');
SELECT is((SELECT reason FROM ledger_history WHERE event_type = 'reconciliation_undone' AND entity_id = (SELECT id FROM jan)), 'Test reason', 'the reason goes to the history');
SELECT is((SELECT is_reconciled FROM bank_transactions WHERE id = '86a00000-0000-0000-0000-000000000101'), false, 'the bank row is open again');
SELECT is((SELECT count(*)::int FROM bank_reconciliation_lines WHERE reconciliation_id = (SELECT id FROM jan) AND state = 'cleared'), 0, 'the undo releases the lines');

-- R5: a card. The balance is the amount owed, and interest is a cost.
SELECT pg_temp.post('2025-01-08', 'card purchase', -300, 'ac03');
SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c2','2025-01-15',312,12,0);
SELECT set_reconciliation_lines_cleared(pg_temp.rec('2025-01-15','ac03'), ARRAY[pg_temp.line('card purchase','ac03')], true);
SELECT lives_ok($$SELECT finish_bank_reconciliation(pg_temp.rec('2025-01-15','ac03'))$$, 'a card with interest completes');
SELECT is((SELECT l.debit_amount FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
           WHERE e.reference_id = pg_temp.rec('2025-01-15','ac03') AND l.account_id = '86a00000-0000-0000-0000-00000000ac06'), 12.00, 'the card interest is a cost');

-- R10: an old automatic adjustment shows in the list with its own type
SELECT post_journal_entry('86a00000-0000-0000-0000-0000000000a1', '2025-01-17', 'old adjustment', pg_temp.lines(33), 'reconciliation_adjustment');
SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c1','2025-01-31',1300,0,0);
SELECT is((SELECT l ->> 'reference_type' FROM jsonb_array_elements(get_bank_reconciliation(pg_temp.rec('2025-01-31')) -> 'lines') l WHERE l ->> 'description' = 'old adjustment'),
  'reconciliation_adjustment', 'an old automatic adjustment shows in the list');
SELECT is((get_bank_reconciliation(pg_temp.rec('2025-01-31')) ->> 'adjustment_count')::int, 1, 'the detail counts the automatic adjustments');

-- R1: two bank rows with a link to one account are one account. Package 4
-- permits this when one of them is disconnected.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
VALUES ('86a00000-0000-0000-0000-00000000ac08', '86a00000-0000-0000-0000-0000000000a1', '1022', 'Test Savings', 'asset', 'cash', 'debit');
UPDATE connected_banks SET ledger_account_id = '86a00000-0000-0000-0000-00000000ac08'
WHERE id = '86a00000-0000-0000-0000-0000000000c3';
UPDATE connected_banks SET status = 'disconnected', ledger_account_id = '86a00000-0000-0000-0000-00000000ac08'
WHERE id = '86a00000-0000-0000-0000-0000000000c4';
SELECT lives_ok($$SELECT start_bank_reconciliation('86a00000-0000-0000-0000-0000000000c3','2025-01-31',0,0,0)$$, 'two bank rows with a link to the same account can reconcile');
SELECT is((SELECT count(*)::int FROM get_reconciliation_accounts('86a00000-0000-0000-0000-0000000000a1') WHERE account_id = '86a00000-0000-0000-0000-00000000ac08'), 1, 'the account shows one time');

-- C8: clients cannot write the state
SET LOCAL role TO authenticated;
SELECT throws_ok($$UPDATE bank_transactions SET is_reconciled = true WHERE id = '86a00000-0000-0000-0000-000000000101'$$, '42501', NULL, 'a client cannot mark a bank row as reconciled');
SELECT throws_ok($$UPDATE bank_reconciliations SET end_balance = 0$$, '42501', NULL, 'a client cannot write a reconciliation');
SELECT * FROM finish();
ROLLBACK;
