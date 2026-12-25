-- Package 6: close and reopen a month. Criteria C1 to C9 of
-- docs/accounting/packages/06-reconcile-close.md. Invented data only.
BEGIN;
SELECT plan(58);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('86b00000-0000-0000-0000-000000000001', 'close-owner@example.com'),
  ('86b00000-0000-0000-0000-000000000002', 'close-outsider@example.com'),
  ('86b00000-0000-0000-0000-000000000003', 'close-staff@example.com'),
  ('86b00000-0000-0000-0000-000000000004', 'close-manager@example.com'),
  ('86b00000-0000-0000-0000-000000000005', 'close-accountant@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('86b00000-0000-0000-0000-0000000000a1', 'Close Test A', 'America/Chicago'),
  ('86b00000-0000-0000-0000-0000000000b1', 'Close Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('86b00000-0000-0000-0000-000000000001', '86b00000-0000-0000-0000-0000000000a1', 'owner'),
  ('86b00000-0000-0000-0000-000000000002', '86b00000-0000-0000-0000-0000000000b1', 'owner'),
  ('86b00000-0000-0000-0000-000000000003', '86b00000-0000-0000-0000-0000000000a1', 'staff'),
  ('86b00000-0000-0000-0000-000000000004', '86b00000-0000-0000-0000-0000000000a1', 'manager'),
  ('86b00000-0000-0000-0000-000000000005', '86b00000-0000-0000-0000-0000000000a1', 'collaborator_accountant')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86b00000-0000-0000-0000-00000000ac01', '86b00000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('86b00000-0000-0000-0000-00000000ac02', '86b00000-0000-0000-0000-0000000000a1', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('86b00000-0000-0000-0000-00000000ac03', '86b00000-0000-0000-0000-0000000000a1', '1190', 'Card Sales Clearing', 'asset', 'other_current_assets', 'debit'),
  ('86b00000-0000-0000-0000-00000000ac04', '86b00000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'sales', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('86b00000-0000-0000-0000-0000000000a1', 'card_receivable', '86b00000-0000-0000-0000-00000000ac03')
ON CONFLICT (restaurant_id, role, qualifier) DO UPDATE SET account_id = EXCLUDED.account_id;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('86b00000-0000-0000-0000-0000000000c1', '86b00000-0000-0000-0000-0000000000a1', 'fa_86b_1', 'Test Bank', '0001', '86b00000-0000-0000-0000-00000000ac02');

CREATE FUNCTION pg_temp.login(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', jsonb_build_object(
    'sub', '86b00000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.post(d date, label text, amt numeric, acct text DEFAULT 'ac02') RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('86b00000-0000-0000-0000-0000000000a1', d, label, jsonb_build_array(
    jsonb_build_object('account_id', '86b00000-0000-0000-0000-00000000' || acct, 'debit', amt),
    jsonb_build_object('account_id', '86b00000-0000-0000-0000-00000000ac04', 'credit', amt)), 'test', NULL, label) $$;
CREATE FUNCTION pg_temp.item(d date, k text) RETURNS text LANGUAGE sql AS $$
  SELECT status || ' ' || count FROM get_close_checklist('86b00000-0000-0000-0000-0000000000a1', d) WHERE check_key = k $$;
CREATE FUNCTION pg_temp.reconcile(d date, bal numeric) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r uuid := start_bank_reconciliation('86b00000-0000-0000-0000-0000000000c1', d, bal, 0, 0);
BEGIN
  PERFORM set_reconciliation_lines_cleared(r, ARRAY(
    SELECT (l ->> 'line_id')::uuid FROM jsonb_array_elements(get_bank_reconciliation(r) -> 'lines') l), true);
  RETURN finish_bank_reconciliation(r);
END $$;
CREATE FUNCTION pg_temp.closed() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(period_start || '..' || period_end, ' ' ORDER BY period_start)
  FROM fiscal_periods WHERE restaurant_id = '86b00000-0000-0000-0000-0000000000a1' AND is_closed $$;

SELECT pg_temp.login(1);
SELECT pg_temp.post('2025-01-10', 'january sale', 100);
SELECT pg_temp.post('2025-01-31', 'card sales', 70, 'ac03');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized) VALUES
  ('86b00000-0000-0000-0000-000000000101', '86b00000-0000-0000-0000-0000000000a1', '86b00000-0000-0000-0000-0000000000c1', 'tx_86b_1', '2025-01-15 18:30+00', 'to review', -5, false),
  -- 03:00 UTC on 1 February is 31 January in Chicago.
  ('86b00000-0000-0000-0000-000000000102', '86b00000-0000-0000-0000-0000000000a1', '86b00000-0000-0000-0000-0000000000c1', 'tx_86b_2', '2025-02-01 03:00+00', 'late local line', -6, false),
  ('86b00000-0000-0000-0000-000000000103', '86b00000-0000-0000-0000-0000000000a1', '86b00000-0000-0000-0000-0000000000c1', 'tx_86b_3', '2025-02-01 18:00+00', 'february line', -7, false);

-- C1: the checklist
SELECT is((SELECT string_agg(check_key, ',') FROM get_close_checklist('86b00000-0000-0000-0000-0000000000a1','2025-01-01')),
  'reconciliations,uncategorized,clearing_accounts,payroll,depreciation,trial_balance', 'the checklist has six items in order');
SELECT is((SELECT string_agg(check_key, ',') FROM get_close_checklist('86b00000-0000-0000-0000-0000000000a1','2025-01-01') WHERE NOT can_waive),
  'reconciliations,trial_balance', 'the owner cannot waive two of the items');
SELECT is(pg_temp.item('2025-01-20','reconciliations'), 'open 1', 'an account with no reconciliation is open');
SELECT is(pg_temp.item('2025-01-01','uncategorized'), 'open 2', 'the local month has two uncategorized lines');
SELECT is(pg_temp.item('2025-01-01','clearing_accounts'), 'open 1', 'a clearing account with a balance is open');
SELECT is(pg_temp.item('2025-01-01','payroll'), 'not_applicable 0', 'payroll does not apply without a payroll import');
SELECT is(pg_temp.item('2025-01-01','depreciation'), 'not_applicable 0', 'depreciation does not apply without assets');
SELECT is(pg_temp.item('2025-01-01','trial_balance'), 'ok 0', 'the trial balance agrees');
INSERT INTO assets (restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, salvage_value, useful_life_months)
VALUES ('86b00000-0000-0000-0000-0000000000a1', 'Test Oven', 'Kitchen Equipment', '2024-12-01', 1200, 1200, 0, 12);
SELECT is(pg_temp.item('2025-01-01','depreciation'), 'open 1', 'an asset without depreciation for the month is open');

-- The month list, the latest first
SELECT is((SELECT array_agg(period_start) FROM (SELECT * FROM get_close_months('86b00000-0000-0000-0000-0000000000a1')) m WHERE period_start < '2025-04-01'),
  ARRAY['2025-03-01','2025-02-01','2025-01-01']::date[], 'the list has each month from the first entry, the latest first');

-- C2: the items that always block
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01',
  '{"reconciliations":{"reason":"skip","count":1},"uncategorized":{"reason":"a","count":2},"clearing_accounts":{"reason":"b","count":1},"depreciation":{"reason":"c","count":1}}')$$, 'LG061', NULL, 'an open reconciliation blocks the close, also with a reason');
SELECT pg_temp.reconcile('2025-01-31', 100);
SELECT is(pg_temp.item('2025-01-01','reconciliations'), 'ok 0', 'the account is proved');
SELECT is(pg_temp.item('2025-02-01','reconciliations'), 'open 1', 'the next month needs its own proof');

-- C3: the reasons
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, 'LG061', NULL, 'an open item without a reason blocks the close');
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01','{"uncategorized":{"reason":"a","count":2},"clearing_accounts":{"reason":" ","count":1},"depreciation":{"reason":"c","count":1}}')$$, 'LG061', NULL, 'an empty reason is not a reason');

-- C4: only the owner
SELECT pg_temp.login(4);
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, '42501', NULL, 'a manager cannot close');
SELECT throws_ok($$SELECT reopen_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01','x')$$, '42501', NULL, 'a manager cannot reopen');
SELECT lives_ok($$SELECT * FROM get_close_checklist('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, 'a manager can read the checklist');
SELECT pg_temp.login(5);
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, '42501', NULL, 'an accountant cannot close');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, '42501', NULL, 'a staff member cannot close');
SELECT throws_ok($$SELECT * FROM get_close_checklist('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, '42501', NULL, 'a staff member cannot read the checklist');
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT * FROM get_close_months('86b00000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'the owner of a different restaurant cannot read the months');
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, '42501', NULL, 'the owner of a different restaurant cannot close');
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, '42501', NULL, 'the service role cannot close');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01')$$, '42501', NULL, 'an anonymous caller cannot close');
SELECT pg_temp.login(1);

-- C5, C6: close and reopen
SELECT is(close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-17','{"uncategorized":{"reason":"Two small lines","count":2},"clearing_accounts":{"reason":"Paid in February","count":1},"depreciation":{"reason":"Posted at year end","count":1}}') ->> 'action', 'closed', 'the owner closes the month');
SELECT is(pg_temp.closed(), '1900-01-01..2024-12-31 2025-01-01..2025-01-31', 'the close uses the whole month and closes the empty time before it');
SELECT is((SELECT new_values -> 'reasons' -> 'clearing_accounts' ->> 'reason' FROM ledger_history WHERE restaurant_id = '86b00000-0000-0000-0000-0000000000a1' AND event_type = 'closed' AND new_values ? 'checklist'), 'Paid in February', 'the reasons go to the history');
SELECT is((SELECT array_agg(period_start) FROM get_close_months('86b00000-0000-0000-0000-0000000000a1') WHERE is_closed AND closed_at IS NOT NULL), ARRAY['2025-01-01']::date[], 'the list shows the closed month');
SELECT is(close_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01') ->> 'action', 'unchanged', 'a second close changes nothing');
SELECT throws_ok($$SELECT pg_temp.post('2025-01-31','late',1)$$, 'LG002', NULL, 'the closed month refuses an entry');
SELECT throws_ok($$SELECT pg_temp.post('2024-12-31','opening',1)$$, 'LG002', 'The date 2024-12-31 is in a closed fiscal period. Reopen 2025-01 first', 'the empty days before the first closed month name the month to reopen');
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000a1',(now() AT TIME ZONE 'America/Chicago')::date)$$, '22023', NULL, 'the current month cannot close');
SELECT throws_ok($$SELECT reopen_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01','')$$, '22023', NULL, 'a reopen needs a reason');
SELECT is(reopen_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01','Missing invoice') ->> 'action', 'reopened', 'the owner reopens the month');
SELECT is((SELECT reason FROM ledger_history WHERE restaurant_id = '86b00000-0000-0000-0000-0000000000a1' AND event_type = 'reopened'), 'Missing invoice', 'the reason goes to the history');
SELECT lives_ok($$SELECT pg_temp.post('2025-01-31','late',1)$$, 'the open month accepts an entry');
SELECT is(pg_temp.closed(), NULL, 'a reopen of the first closed month opens the empty days before it');
SELECT is(reopen_fiscal_month('86b00000-0000-0000-0000-0000000000a1','2025-01-01','again') ->> 'action', 'unchanged', 'a second reopen changes nothing');

-- C2: a reconciled line that changed blocks again
SELECT replace_journal_entry('86b00000-0000-0000-0000-0000000000a1','2025-01-10','january sale','[{"account_id":"86b00000-0000-0000-0000-00000000ac02","debit":90},{"account_id":"86b00000-0000-0000-0000-00000000ac04","credit":90}]','test',NULL,'january sale');
SELECT is(pg_temp.item('2025-01-01','reconciliations'), 'open 1', 'a changed reconciled line opens the item');

-- C7: rows of a different shape, in the other restaurant. It has no bank.
SELECT pg_temp.login(2);
CREATE FUNCTION pg_temp.closed_b() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(period_start || '..' || period_end, ' ' ORDER BY period_start)
  FROM fiscal_periods WHERE restaurant_id = '86b00000-0000-0000-0000-0000000000b1' AND is_closed $$;
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at, closed_by) VALUES
  ('86b00000-0000-0000-0000-0000000000b1', '2024-01-01', '2024-03-31', true, '2024-04-05 12:00+00', '86b00000-0000-0000-0000-000000000002');
SELECT reopen_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-03-01','Test split');
SELECT is(pg_temp.closed_b(), '2024-01-01..2024-02-29', 'a reopen of one month keeps the other months of the quarter closed');
SELECT is((SELECT closed_at FROM fiscal_periods WHERE restaurant_id = '86b00000-0000-0000-0000-0000000000b1' AND is_closed), '2024-04-05 12:00+00'::timestamptz, 'the split keeps the close date');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES
  ('86b00000-0000-0000-0000-0000000000b1', '2024-06-20', '2024-07-10', true);
SELECT lives_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-07-01')$$, 'a month with no activity closes without a reason');
SELECT is(pg_temp.closed_b(), '1900-01-01..2023-12-31 2024-01-01..2024-02-29 2024-03-01..2024-06-19 2024-06-20..2024-06-30 2024-07-01..2024-07-31',
  'a close gives no overlap and closes each empty day before the month');

-- C9: months close in order and reopen in the opposite order
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86b00000-0000-0000-0000-00000000bc01', '86b00000-0000-0000-0000-0000000000b1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('86b00000-0000-0000-0000-00000000bc04', '86b00000-0000-0000-0000-0000000000b1', '4000', 'Sales', 'revenue', 'sales', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
SELECT post_journal_entry('86b00000-0000-0000-0000-0000000000b1', d, 'sale',
  '[{"account_id":"86b00000-0000-0000-0000-00000000bc01","debit":5},{"account_id":"86b00000-0000-0000-0000-00000000bc04","credit":5}]', 'test')
FROM unnest(ARRAY['2024-08-10','2024-09-10','2024-11-10']::date[]) d;
SELECT throws_like($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-11-01')$$, '%2024-08, 2024-09%', 'a close names the earlier open months with entries');
SELECT throws_ok($$SELECT close_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-11-01')$$, 'LG065', NULL, 'a close after an open month is refused');
SELECT is((SELECT count(*)::int FROM get_close_checklist('86b00000-0000-0000-0000-0000000000b1','2024-11-01', true)), 18, 'the checklist of the earlier months has six items for each month');
SELECT is(close_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-11-01','{}', true) -> 'months', '["2024-08-01", "2024-09-01", "2024-11-01"]'::jsonb, 'one action closes the earlier months');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE restaurant_id = '86b00000-0000-0000-0000-0000000000b1' AND event_type = 'closed' AND new_values ? 'checklist' AND new_values ->> 'period_start' >= '2024-08-01'), 3, 'each closed month has its own history row');
SELECT is((SELECT count(*)::int FROM ledger_history WHERE restaurant_id = '86b00000-0000-0000-0000-0000000000b1' AND event_type = 'closed' AND reason = 'No activity' AND new_values ->> 'period_start' = '2024-10-01'), 1, 'the empty month between has a history row');
SELECT throws_ok($$SELECT post_journal_entry('86b00000-0000-0000-0000-0000000000b1','2024-10-10','x','[{"account_id":"86b00000-0000-0000-0000-00000000bc01","debit":5},{"account_id":"86b00000-0000-0000-0000-00000000bc04","credit":5}]','test')$$, 'LG002', NULL, 'an empty month before a closed month refuses an entry');
SELECT throws_like($$SELECT reopen_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-09-01','x')$$, '%2024-10, 2024-11%', 'a reopen names the later closed months');
SELECT throws_ok($$SELECT reopen_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-09-01','x')$$, 'LG065', NULL, 'a reopen before a closed month is refused');
SELECT reopen_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-11-01','x');
SELECT reopen_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-10-01','x');
SELECT lives_ok($$SELECT reopen_fiscal_month('86b00000-0000-0000-0000-0000000000b1','2024-09-01','x')$$, 'the months reopen from the last to the first');
SELECT pg_temp.login(1);

-- A user of a different restaurant gets the RLS error, not the state of the month
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES ('86b00000-0000-0000-0000-0000000000a1','2022-01-01','2022-01-31',true);
SELECT pg_temp.login(2);
SET LOCAL role TO authenticated;
SELECT throws_ok($$INSERT INTO journal_entries (restaurant_id, entry_number, entry_date, description) VALUES ('86b00000-0000-0000-0000-0000000000a1','X-1','2022-01-05','x')$$, '42501', NULL, 'an outsider cannot learn that a month is closed');
SELECT pg_temp.login(1);

-- C8: clients cannot write the periods
SELECT throws_ok($$INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES ('86b00000-0000-0000-0000-0000000000a1','2023-01-01','2023-01-31',true)$$, '42501', NULL, 'an owner cannot insert a period directly');
SELECT throws_ok($$UPDATE fiscal_periods SET is_closed = false$$, '42501', NULL, 'an owner cannot update a period directly');
SELECT throws_ok($$DELETE FROM reconciliation_boundaries$$, '42501', NULL, 'an owner cannot write the old boundaries directly');
SELECT * FROM finish();
ROLLBACK;
