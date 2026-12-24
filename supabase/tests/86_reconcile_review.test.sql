-- Package 6: the findings of the integration review, points 1 to 3 and 6 to 9.
-- Point 5 is in 86_reconcile_card. Invented data only.
BEGIN;
SELECT plan(46);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('86000000-0000-0000-0000-000000000001', 'review-owner@example.com'),
  ('86000000-0000-0000-0000-000000000002', 'review-outsider@example.com'),
  ('86000000-0000-0000-0000-000000000003', 'review-staff@example.com'),
  ('86000000-0000-0000-0000-000000000004', 'review-manager@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('86000000-0000-0000-0000-0000000000a1', 'Reconcile Test A', 'America/Chicago'),
  ('86000000-0000-0000-0000-0000000000b1', 'Reconcile Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('86000000-0000-0000-0000-000000000001', '86000000-0000-0000-0000-0000000000a1', 'owner'),
  ('86000000-0000-0000-0000-000000000002', '86000000-0000-0000-0000-0000000000b1', 'owner'),
  ('86000000-0000-0000-0000-000000000003', '86000000-0000-0000-0000-0000000000a1', 'staff'),
  ('86000000-0000-0000-0000-000000000004', '86000000-0000-0000-0000-0000000000a1', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86000000-0000-0000-0000-00000000ac01', '86000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('86000000-0000-0000-0000-00000000ac02', '86000000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('86000000-0000-0000-0000-00000000ac03', '86000000-0000-0000-0000-0000000000a1', '2100', 'Test Card', 'liability', 'credit_card', 'credit'),
  ('86000000-0000-0000-0000-00000000ac04', '86000000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'sales', 'credit'),
  ('86000000-0000-0000-0000-00000000ac05', '86000000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('86000000-0000-0000-0000-00000000ac06', '86000000-0000-0000-0000-0000000000a1', '6900', 'Bank Fees', 'expense', 'operating_expenses', 'debit'),
  ('86000000-0000-0000-0000-00000000ac07', '86000000-0000-0000-0000-0000000000a1', '7000', 'Test Interest', 'revenue', 'other_income', 'credit'),
  ('86000000-0000-0000-0000-00000000ac08', '86000000-0000-0000-0000-0000000000a1', '1022', 'Test Savings', 'asset', 'cash', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
-- Banks 1 and 2 have their own account. Banks 3 and 4 both fall back to 1000.
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('86000000-0000-0000-0000-0000000000c1', '86000000-0000-0000-0000-0000000000a1', 'fa_860_1', 'Test Bank', '0001', '86000000-0000-0000-0000-00000000ac02'),
  ('86000000-0000-0000-0000-0000000000c2', '86000000-0000-0000-0000-0000000000a1', 'fa_860_2', 'Test Card Co', '0002', '86000000-0000-0000-0000-00000000ac03'),
  ('86000000-0000-0000-0000-0000000000c3', '86000000-0000-0000-0000-0000000000a1', 'fa_860_3', 'Test Savings Bank', '0003', '86000000-0000-0000-0000-00000000ac08'),
  ('86000000-0000-0000-0000-0000000000c4', '86000000-0000-0000-0000-0000000000a1', 'fa_860_4', 'Test Bank', '0004', NULL);

-- Helpers. An amount is positive when it increases the checking account.
CREATE FUNCTION pg_temp.login(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', jsonb_build_object(
    'sub', '86000000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.lines(amt numeric, other text DEFAULT 'ac04', acct text DEFAULT 'ac02') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('account_id', '86000000-0000-0000-0000-00000000' || acct, 'debit', greatest(amt, 0), 'credit', greatest(-amt, 0)),
    jsonb_build_object('account_id', '86000000-0000-0000-0000-00000000' || other, 'debit', greatest(-amt, 0), 'credit', greatest(amt, 0))) $$;
CREATE FUNCTION pg_temp.post(d date, label text, amt numeric, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('86000000-0000-0000-0000-0000000000a1', d, label, pg_temp.lines(amt, 'ac04', acct), 'test', NULL, label) $$;
CREATE FUNCTION pg_temp.line(label text, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT l.id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.description = label AND l.account_id = ('86000000-0000-0000-0000-00000000' || acct)::uuid $$;
CREATE FUNCTION pg_temp.rec(d date, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM bank_reconciliations
  WHERE account_id = ('86000000-0000-0000-0000-00000000' || acct)::uuid AND statement_date = d AND status <> 'undone' $$;
CREATE FUNCTION pg_temp.val(r uuid, k text) RETURNS numeric LANGUAGE sql AS $$
  SELECT (get_bank_reconciliation(r) ->> k)::numeric $$;
CREATE FUNCTION pg_temp.clear(r uuid, VARIADIC labels text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT set_reconciliation_lines_cleared(r, ARRAY(SELECT pg_temp.line(x) FROM unnest(labels) x), true) $$;

SELECT pg_temp.login(1);
CREATE FUNCTION pg_temp.statement(acct text, d date, bal numeric, VARIADIC skip text[] DEFAULT '{}') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_account uuid := ('86000000-0000-0000-0000-00000000' || acct)::uuid;
  r uuid := start_bank_reconciliation((SELECT connected_bank_id FROM get_reconciliation_accounts('86000000-0000-0000-0000-0000000000a1') WHERE account_id = v_account),
              d, bal, 0, 0, v_account);
BEGIN
  PERFORM set_reconciliation_lines_cleared(r, ARRAY(
    SELECT (l ->> 'line_id')::uuid FROM jsonb_array_elements(get_bank_reconciliation(r) -> 'lines') l
    WHERE l ->> 'description' <> ALL (skip) AND l ->> 'state' = 'uncleared'), true);
  PERFORM finish_bank_reconciliation(r);
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.item(d date, k text DEFAULT 'reconciliations') RETURNS text LANGUAGE sql AS $$
  SELECT status || ' ' || count FROM get_close_checklist('86000000-0000-0000-0000-0000000000a1', d) WHERE check_key = k $$;
CREATE FUNCTION pg_temp.detail(d date, k text DEFAULT 'reconciliations') RETURNS text LANGUAGE sql AS $$
  SELECT detail FROM get_close_checklist('86000000-0000-0000-0000-0000000000a1', d) WHERE check_key = k $$;
CREATE FUNCTION pg_temp.bankrow(n int, bank text, day date, amt numeric) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (('86000000-0000-0000-0000-000000000' || n)::uuid, '86000000-0000-0000-0000-0000000000a1', ('86000000-0000-0000-0000-0000000000' || bank)::uuid,
          'tx_860_' || n, day + time '12:00' AT TIME ZONE 'UTC', 'row ' || n, amt) RETURNING id $$;
CREATE FUNCTION pg_temp.flag(n int) RETURNS boolean LANGUAGE sql AS $$
  SELECT is_reconciled FROM bank_transactions WHERE id = ('86000000-0000-0000-0000-000000000' || n)::uuid $$;
SAVEPOINT a;

-- Point 1: a new line on or before the statement date blocks the close
SELECT pg_temp.post('2025-01-05', 'deposit', 100);
SELECT pg_temp.statement('ac02', '2025-01-31', 100);
SELECT is(pg_temp.item('2025-01-01'), 'ok 0', 'the fresh proof is ok');
SELECT pg_temp.post('2025-01-20', 'late post', 500);
SELECT is(pg_temp.item('2025-01-01'), 'open 1', 'a new line before the statement date blocks the month');
SELECT ok(pg_temp.detail('2025-01-01') LIKE '%Test Bank 0001%1 new line%500.00%', 'the text has the account, the count and the total');
SELECT throws_ok($$SELECT close_fiscal_month('86000000-0000-0000-0000-0000000000a1', '2025-01-01')$$, 'LG061', NULL, 'the month does not close on the old proof');
SELECT is((SELECT problem FROM get_reconciliation_changes('86000000-0000-0000-0000-0000000000a1') WHERE description = 'late post'), 'new_line', 'the warning list has the new line');
SELECT pg_temp.statement('ac02', '2025-02-28', 600);
SELECT is(pg_temp.item('2025-01-01'), 'ok 0', 'the month is ok when a later report holds the line');
ROLLBACK TO a;
SELECT pg_temp.post('2025-01-05', 'deposit', 100);
SELECT pg_temp.post('2025-01-30', 'open check', -40);
SELECT pg_temp.statement('ac02', '2025-01-31', 100, 'open check');
SELECT is(pg_temp.item('2025-01-01'), 'ok 1', 'a line that the report lists as open is a warning');
SELECT ok(pg_temp.detail('2025-01-01') LIKE '%Test Bank 0001: 1 line, total -40.00%', 'the warning has the count and the total, for a bank too');
SELECT pg_temp.post('2025-02-02', 'february', 7);
SELECT is(pg_temp.item('2025-01-01'), 'ok 1', 'a line after the month changes nothing');
ROLLBACK TO a;

-- Point 2: an old reconciled mark with no report
SELECT pg_temp.bankrow(201, 'c1', '2025-01-10', -20);
SELECT pg_temp.bankrow(202, 'c1', '2025-01-11', -30);
UPDATE bank_transactions SET is_reconciled = true, reconciled_at = now() WHERE id IN ('86000000-0000-0000-0000-000000000201', '86000000-0000-0000-0000-000000000202');
UPDATE bank_transactions SET is_categorized = true, category_id = '86000000-0000-0000-0000-00000000ac05' WHERE id = '86000000-0000-0000-0000-000000000202';
SELECT post_journal_entry('86000000-0000-0000-0000-0000000000a1', '2025-01-11', 'row 202', pg_temp.lines(-30, 'ac05'), 'bank_transaction', '86000000-0000-0000-0000-000000000202');
SELECT pg_temp.statement('ac02', '2025-01-31', -30);
SELECT ok(pg_temp.detail('2025-01-01', 'uncategorized') LIKE '%clear_old_reconciled_marks%', 'the close item names the function that helps');
SELECT is((SELECT array_agg(bank_transaction_id) FROM get_old_reconciled_marks('86000000-0000-0000-0000-0000000000a1')), ARRAY['86000000-0000-0000-0000-000000000201']::uuid[], 'the report has the old mark only, not the proved line');
SELECT throws_ok($$SELECT clear_old_reconciled_marks('86000000-0000-0000-0000-0000000000a1', 'x')$$, 'LG043', NULL, 'the function needs a confirm');
SELECT throws_ok($$SELECT clear_old_reconciled_marks('86000000-0000-0000-0000-0000000000a1', 'x', true)$$, 'LG043', NULL, 'the function needs the token of the preview');
SELECT is(pg_temp.flag(201), true, 'a refused call changes nothing');
SELECT pg_temp.login(4);
SELECT throws_ok($$SELECT * FROM get_old_reconciled_marks('86000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a manager cannot read the report');
SELECT throws_ok($$SELECT clear_old_reconciled_marks('86000000-0000-0000-0000-0000000000a1', 'x', true)$$, '42501', NULL, 'a manager cannot clear the marks');
SELECT pg_temp.login(1);
SELECT is(clear_old_reconciled_marks('86000000-0000-0000-0000-0000000000a1', (SELECT DISTINCT preview_token FROM get_old_reconciled_marks('86000000-0000-0000-0000-0000000000a1')), true) ->> 'cleared', '1', 'the owner clears the old mark');
SELECT is(ARRAY[pg_temp.flag(201), pg_temp.flag(202)], ARRAY[false, true], 'the proved line keeps its mark');
SELECT lives_ok($$SELECT exclude_bank_transaction('86000000-0000-0000-0000-000000000201', 'Test')$$, 'the user can work on the line again');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE event_type = 'old_reconciled_marks_cleared' AND restaurant_id = '86000000-0000-0000-0000-0000000000a1'), 1, 'the change goes to the history');
ROLLBACK TO a;

-- Point 3: a transfer that starts from the inflow line. The other line comes later.
SELECT pg_temp.bankrow(301, 'c3', '2025-01-12', 80);
SELECT create_one_sided_transfer('86000000-0000-0000-0000-000000000301', '86000000-0000-0000-0000-0000000000c1');
SELECT pg_temp.statement('ac02', '2025-01-31', -80);
SELECT is(pg_temp.flag(301), false, 'the checking statement does not mark the savings line');
SELECT pg_temp.bankrow(302, 'c1', '2025-01-12', -80);
SELECT is(ARRAY[pg_temp.flag(301), pg_temp.flag(302)], ARRAY[false, true], 'the checking line has the mark when it comes');
SELECT ok(pg_temp.detail('2025-01-01') NOT LIKE '%0001%', 'the late line does not break the checking proof');
SELECT pg_temp.statement('ac08', '2025-01-31', 80);
SELECT is(ARRAY[pg_temp.flag(301), pg_temp.flag(302)], ARRAY[true, true], 'the savings statement marks its own line');
SELECT is(pg_temp.item('2025-01-01'), 'ok 0', 'both accounts are proved');
SELECT undo_bank_reconciliation(pg_temp.rec('2025-01-31', 'ac02'), 'Test');
SELECT is(ARRAY[pg_temp.flag(301), pg_temp.flag(302)], ARRAY[true, false], 'the undo of checking clears only the checking line');
ROLLBACK TO a;
-- The other direction, with both lines here
SELECT pg_temp.bankrow(301, 'c3', '2025-01-12', 80);
SELECT pg_temp.bankrow(302, 'c1', '2025-01-12', -80);
SELECT mark_as_transfer('86000000-0000-0000-0000-000000000302', '86000000-0000-0000-0000-000000000301');
SELECT pg_temp.statement('ac08', '2025-01-31', 80);
SELECT is(ARRAY[pg_temp.flag(301), pg_temp.flag(302)], ARRAY[true, false], 'the savings statement marks the savings line of a pair');
ROLLBACK TO a;

-- Point 6: a bank with no link, or with an account of the wrong type
INSERT INTO bank_account_balances (connected_bank_id, account_name, account_type) VALUES ('86000000-0000-0000-0000-0000000000c4', 'Test Card', 'credit_card');
SELECT is((SELECT problem || ' ' || is_card FROM get_reconciliation_accounts('86000000-0000-0000-0000-0000000000a1') WHERE connected_bank_id = '86000000-0000-0000-0000-0000000000c4'), 'not_linked true', 'a card with no link shows as a card that needs a link');
SELECT is((SELECT account_id FROM get_reconciliation_accounts('86000000-0000-0000-0000-0000000000a1') WHERE connected_bank_id = '86000000-0000-0000-0000-0000000000c4'), NULL, 'it does not show the Cash account');
SELECT throws_ok($$SELECT start_bank_reconciliation('86000000-0000-0000-0000-0000000000c4', '2025-01-31', 0)$$, 'LG062', NULL, 'it cannot reconcile');
INSERT INTO bank_account_balances (connected_bank_id, account_name, account_type) VALUES ('86000000-0000-0000-0000-0000000000c3', 'Test Card', 'credit_card');
SELECT is((SELECT problem FROM get_reconciliation_accounts('86000000-0000-0000-0000-0000000000a1') WHERE connected_bank_id = '86000000-0000-0000-0000-0000000000c3'), 'not_linked', 'a card on an asset account needs a new link');
ROLLBACK TO a;

-- Point 7: a deleted bank row does not delete the need for a proof
SELECT pg_temp.post('2025-01-05', 'deposit', 100);
SELECT pg_temp.statement('ac02', '2025-01-31', 100);
SELECT pg_temp.post('2025-01-06', 'savings deposit', 40, 'ac08');
SELECT is(pg_temp.item('2025-02-01'), 'open 2', 'both accounts need a proof for February');
SET LOCAL role TO authenticated;
SELECT pg_temp.login(4);
DELETE FROM connected_banks WHERE id IN ('86000000-0000-0000-0000-0000000000c1', '86000000-0000-0000-0000-0000000000c3');
SET LOCAL role TO postgres;
SELECT pg_temp.login(1);
SELECT is((SELECT count(*)::int FROM connected_banks WHERE id IN ('86000000-0000-0000-0000-0000000000c1', '86000000-0000-0000-0000-0000000000c3')), 0, 'the manager deleted both rows');
SELECT is(pg_temp.item('2025-02-01'), 'open 2', 'both accounts still need a proof');
SELECT is((SELECT count(*)::int FROM get_reconciliation_accounts('86000000-0000-0000-0000-0000000000a1') WHERE account_id IN ('86000000-0000-0000-0000-00000000ac02', '86000000-0000-0000-0000-00000000ac08') AND connected_bank_id IS NULL), 2, 'the list has both accounts');
SELECT lives_ok($$SELECT pg_temp.statement('ac02', '2025-02-28', 100), pg_temp.statement('ac08', '2025-02-28', 40)$$, 'an account with no bank row can reconcile');
SELECT is(pg_temp.item('2025-02-01'), 'ok 0', 'the statements prove them');
ROLLBACK TO a;

-- Point 8: the type of an account in a closed month
SELECT pg_temp.post('2025-01-05', 'deposit', 100, 'ac05');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES ('86000000-0000-0000-0000-0000000000a1', '2025-01-01', '2025-01-31', true);
SELECT throws_ok($$UPDATE chart_of_accounts SET account_type = 'asset' WHERE id = '86000000-0000-0000-0000-00000000ac05'$$, 'LG002', NULL, 'the type cannot change');
SELECT throws_ok($$UPDATE chart_of_accounts SET normal_balance = 'credit' WHERE id = '86000000-0000-0000-0000-00000000ac05'$$, 'LG002', NULL, 'the normal balance cannot change');
SELECT lives_ok($$UPDATE chart_of_accounts SET account_name = 'New name', account_type = 'expense' WHERE id = '86000000-0000-0000-0000-00000000ac05'$$, 'a new name with the same type is permitted');
SELECT lives_ok($$UPDATE chart_of_accounts SET account_type = 'cogs' WHERE id = '86000000-0000-0000-0000-00000000ac06'$$, 'an account with no line in the closed month can change');
ROLLBACK TO a;

-- Point 9: the reason belongs to the count that the owner saw
SELECT pg_temp.post('2024-10-05', 'october', 5, 'ac05');
SELECT pg_temp.post('2025-01-05', 'january', 5, 'ac05');
SELECT pg_temp.bankrow(901, 'c4', '2025-01-10', -20);
UPDATE connected_banks SET ledger_account_id = '86000000-0000-0000-0000-00000000ac01' WHERE id = '86000000-0000-0000-0000-0000000000c4';
SELECT pg_temp.statement('ac01', '2025-01-31', 0);
SELECT pg_temp.bankrow(902, 'c4', '2025-01-11', -30);
SELECT throws_like($$SELECT close_fiscal_month('86000000-0000-0000-0000-0000000000a1', '2025-01-01', '{"uncategorized":{"reason":"One small line","count":1}}', true)$$, '%changed%', 'a reason for one line does not cover two lines');
SELECT throws_ok($$SELECT close_fiscal_month('86000000-0000-0000-0000-0000000000a1', '2025-01-01', '{"uncategorized":{"reason":"No count"}}', true)$$, 'LG061', NULL, 'a reason with no count is refused');
SELECT is(close_fiscal_month('86000000-0000-0000-0000-0000000000a1', '2025-01-01', '{"uncategorized":{"reason":"Two small lines","count":2}}', true) ->> 'action', 'closed', 'the reason with the present count closes the months');
SELECT is((SELECT new_values -> 'reasons' -> 'uncategorized' ->> 'count' FROM ledger_history WHERE restaurant_id = '86000000-0000-0000-0000-0000000000a1' AND event_type = 'closed' AND new_values ->> 'period_start' = '2025-01-01'), '2', 'the history has the count');
SELECT is((SELECT string_agg(new_values ->> 'period_start', ',' ORDER BY new_values ->> 'period_start') FROM ledger_history
           WHERE restaurant_id = '86000000-0000-0000-0000-0000000000a1' AND event_type = 'closed'),
  '1900-01-01,2024-10-01,2024-11-01,2024-12-01,2025-01-01', 'each empty month between has its own history row');

SELECT * FROM finish();
ROLLBACK;
