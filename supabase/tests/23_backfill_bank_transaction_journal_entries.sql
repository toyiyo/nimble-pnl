-- File: supabase/tests/23_backfill_bank_transaction_journal_entries.sql
-- repair_ledger() replaces backfill_bank_transaction_journal_entries(). The
-- fixtures and the rules for each row are the same as before. The result shape
-- differs: the repair returns one row for each fault, for one restaurant.

BEGIN;
SELECT plan(20);

SET LOCAL role TO postgres;

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

-- R_BF_MAIN: fully provisioned (cash account 1000, one active category, one
-- inactive category). Carries one row per exclusion rule plus the one row
-- that must gain an entry.
-- Pin the timezone: the local-entry-day assertion below depends on it.
INSERT INTO restaurants (id, name, timezone) VALUES
  ('00000000-0000-0000-0000-000000000810'::uuid, 'Backfill Main Restaurant', 'America/Chicago')
ON CONFLICT (id) DO UPDATE SET timezone = 'America/Chicago';

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance, is_active) VALUES
  ('00000000-0000-0000-0000-000000000811'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '1000', 'Cash', 'asset', 'cash', 'debit', true),
  ('00000000-0000-0000-0000-000000000812'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '6000', 'Supplies Expense', 'expense', 'operating_expenses', 'debit', true),
  ('00000000-0000-0000-0000-000000000813'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '6099', 'Old Category', 'expense', 'operating_expenses', 'debit', false)
ON CONFLICT (id) DO UPDATE SET account_name = EXCLUDED.account_name, is_active = EXCLUDED.is_active;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status) VALUES
  ('00000000-0000-0000-0000-000000000815'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, 'fa_test_backfill_main_001', 'Test Bank', 'connected')
ON CONFLICT (id) DO NOTHING;

-- R_BF_NOCASH: has an active category but NO account_code '1000'. Used only
-- by the "restaurant without a cash account" exclusion test.
INSERT INTO restaurants (id, name) VALUES
  ('00000000-0000-0000-0000-000000000820'::uuid, 'Backfill No-Cash Restaurant')
ON CONFLICT (id) DO NOTHING;

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance, is_active) VALUES
  ('00000000-0000-0000-0000-000000000821'::uuid, '00000000-0000-0000-0000-000000000820'::uuid, '6000', 'Supplies Expense', 'expense', 'operating_expenses', 'debit', true)
ON CONFLICT (id) DO UPDATE SET account_name = EXCLUDED.account_name, is_active = EXCLUDED.is_active;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status) VALUES
  ('00000000-0000-0000-0000-000000000825'::uuid, '00000000-0000-0000-0000-000000000820'::uuid, 'fa_test_backfill_nocash_001', 'Test Bank', 'connected')
ON CONFLICT (id) DO NOTHING;

-- Closed fiscal period covering the 2020-01-15 transaction below.
INSERT INTO fiscal_periods (id, restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('00000000-0000-0000-0000-000000000840'::uuid, '00000000-0000-0000-0000-000000000810'::uuid,
   DATE '2020-01-01', DATE '2020-01-31', true, now())
ON CONFLICT (id) DO UPDATE SET is_closed = true;

-- Candidate rows: categorized, entry-less, no journal_entries row exists for
-- any of them yet.
INSERT INTO bank_transactions (
  id, restaurant_id, connected_bank_id, stripe_transaction_id,
  transaction_date, amount, description, status, is_categorized, is_transfer, is_reconciled, category_id, excluded_reason
) VALUES
  -- Test 1/2/9/10: the one row that must gain an entry, negative amount.
  ('00000000-0000-0000-0000-000000000901'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-eligible-1', CURRENT_DATE, -55.00, 'Categorized, entry-less', 'posted', true, false, false,
   '00000000-0000-0000-0000-000000000812'::uuid, NULL),
  -- Test 3: transfer row -> must gain nothing.
  ('00000000-0000-0000-0000-000000000902'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-transfer-1', CURRENT_DATE, -20.00, 'Transfer row', 'posted', true, true, false,
   '00000000-0000-0000-0000-000000000812'::uuid, NULL),
  -- Test 4: inside a closed fiscal period -> must gain nothing.
  ('00000000-0000-0000-0000-000000000903'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-closed-period-1', DATE '2020-01-15', -30.00, 'In a closed fiscal period', 'posted', true, false, false,
   '00000000-0000-0000-0000-000000000812'::uuid, NULL),
  -- Test 6: inactive category -> must gain nothing.
  ('00000000-0000-0000-0000-000000000904'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-inactive-cat-1', CURRENT_DATE, -40.00, 'Inactive category', 'posted', true, false, false,
   '00000000-0000-0000-0000-000000000813'::uuid, NULL),
  -- Test 5: restaurant with no cash account 1000 -> must gain nothing.
  ('00000000-0000-0000-0000-000000000905'::uuid, '00000000-0000-0000-0000-000000000820'::uuid, '00000000-0000-0000-0000-000000000825'::uuid,
   'txn-backfill-nocash-1', CURRENT_DATE, -25.00, 'No cash account restaurant', 'posted', true, false, false,
   '00000000-0000-0000-0000-000000000821'::uuid, NULL),
  -- Test 11: categorized AND marked excluded -> must gain nothing (codex
  -- review finding, same guard as the bulk RPC's; 0 rows in production
  -- currently combine both, but this function stays in the database for a
  -- later rerun).
  ('00000000-0000-0000-0000-000000000906'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-excluded-1', CURRENT_DATE, -12.00, 'Categorized but excluded', 'posted', true, false, false,
   '00000000-0000-0000-0000-000000000812'::uuid, 'duplicate'),
  -- Test 12: late on the closed period's last UTC day -> must gain nothing.
  -- A raw timestamptz-vs-date comparison casts period_end to midnight and
  -- lets this row through; the UTC-cast guard must catch it, because its
  -- entry_date (2020-01-31) is inside the closed period.
  ('00000000-0000-0000-0000-000000000907'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-closed-boundary-1', TIMESTAMPTZ '2020-01-31 23:30:00+00', -35.00, 'Last UTC day of a closed period', 'posted', true, false, false,
   '00000000-0000-0000-0000-000000000812'::uuid, NULL),
  -- Test 13: reconciled row -> must gain nothing (same guard as the bulk
  -- RPC: a reconciled row is settled and the backfill must not change its
  -- ledger).
  ('00000000-0000-0000-0000-000000000908'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-reconciled-1', CURRENT_DATE, -18.00, 'Categorized and reconciled', 'posted', true, false, true,
   '00000000-0000-0000-0000-000000000812'::uuid, NULL),
  -- Test 14: eligible row with a POSITIVE amount -> must gain an entry that
  -- debits cash and credits the category (the opposite sign branch of
  -- test 1).
  ('00000000-0000-0000-0000-000000000909'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-eligible-positive-1', CURRENT_DATE, 75.00, 'Categorized deposit, entry-less', 'posted', true, false, false,
   '00000000-0000-0000-0000-000000000812'::uuid, NULL),
  -- Local entry day: evening instant. 03:30Z on 2026-02-02 = 21:30 CST on
  -- 2026-02-01 (R_BF_MAIN timezone pinned to America/Chicago above).
  ('00000000-0000-0000-0000-000000000910'::uuid, '00000000-0000-0000-0000-000000000810'::uuid, '00000000-0000-0000-0000-000000000815'::uuid,
   'txn-backfill-evening-1', TIMESTAMPTZ '2026-02-02 03:30:00+00', -44.00, 'Evening instant, entry-less', 'posted', true, false, false,
   '00000000-0000-0000-0000-000000000812'::uuid, NULL)
ON CONFLICT (id) DO UPDATE SET
  is_categorized = EXCLUDED.is_categorized,
  is_transfer = EXCLUDED.is_transfer,
  is_reconciled = EXCLUDED.is_reconciled,
  category_id = EXCLUDED.category_id,
  excluded_reason = EXCLUDED.excluded_reason;

-- ---------------------------------------------------------------------------
-- First call: runs the backfill once against every fixture above.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.repair_all() RETURNS TABLE (restaurant_id uuid, action text, result text) LANGUAGE sql AS $$
  WITH fault AS (
    SELECT r.id, COALESCE((SELECT jsonb_agg(to_jsonb(c)) FROM get_ledger_check(r.id) c), '[]') AS rows
    FROM unnest(ARRAY['00000000-0000-0000-0000-000000000810', '00000000-0000-0000-0000-000000000820']::uuid[]) AS r(id))
  SELECT f.id, x.action, x.result FROM fault f
  CROSS JOIN LATERAL repair_ledger(f.id, f.rows, true, (SELECT max(p.preview_token) FROM repair_ledger(f.id, f.rows) p)) x $$;
CREATE TEMP TABLE backfill_call_1 AS SELECT * FROM pg_temp.repair_all();

-- ---------------------------------------------------------------------------
-- Test 7: the repair says what it did.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT string_agg(DISTINCT action, ',' ORDER BY action) FROM backfill_call_1),
  'closed_month,needs_person,post',
  'Result has the actions closed_month, needs_person and post'
);

SELECT is(
  (SELECT COUNT(*)::int FROM backfill_call_1 WHERE result = 'done'),
  3,
  'First call posts 3 entries (two negative and one positive eligible row)'
);

SELECT is(
  (SELECT COUNT(*)::int FROM journal_entry_lines jel JOIN journal_entries je ON je.id = jel.journal_entry_id
     WHERE je.restaurant_id = '00000000-0000-0000-0000-000000000810'::uuid),
  6,
  'First call posts 6 lines (three entries, two lines each)'
);

SELECT is(
  (SELECT COUNT(DISTINCT restaurant_id)::int FROM backfill_call_1 WHERE result = 'done'),
  1,
  'First call changes 1 restaurant (only R_BF_MAIN gained entries)'
);

-- ---------------------------------------------------------------------------
-- Test 1: the eligible row gains one entry and two lines, correct sign
-- convention (negative amount -> debit category, credit cash).
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000901'::uuid),
  1,
  'Eligible row gains exactly one journal entry'
);

SELECT is(
  (SELECT jel.debit_amount FROM journal_entry_lines jel
     JOIN journal_entries je ON je.id = jel.journal_entry_id
     WHERE je.reference_type = 'bank_transaction' AND je.reference_id = '00000000-0000-0000-0000-000000000901'::uuid
       AND jel.account_id = '00000000-0000-0000-0000-000000000812'::uuid),
  55.00::numeric,
  'Negative amount: category line is debited ABS(amount)'
);

SELECT is(
  (SELECT jel.credit_amount FROM journal_entry_lines jel
     JOIN journal_entries je ON je.id = jel.journal_entry_id
     WHERE je.reference_type = 'bank_transaction' AND je.reference_id = '00000000-0000-0000-0000-000000000901'::uuid
       AND jel.account_id = '00000000-0000-0000-0000-000000000811'::uuid),
  55.00::numeric,
  'Negative amount: cash line is credited ABS(amount)'
);

-- ---------------------------------------------------------------------------
-- Test 2: a second call creates nothing (idempotent).
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE backfill_call_2 AS SELECT * FROM pg_temp.repair_all();

SELECT is(
  (SELECT COUNT(*)::int FROM backfill_call_2 WHERE result = 'done'),
  0,
  'Second call posts 0 entries (idempotent)'
);

SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000901'::uuid),
  1,
  'Second call does not duplicate the entry for the already-backfilled row'
);

-- ---------------------------------------------------------------------------
-- Test 3: a transfer row gains nothing.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000902'::uuid),
  0,
  'Transfer row gains no journal entry'
);

-- ---------------------------------------------------------------------------
-- Test 4: a row inside a closed fiscal period gains nothing.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000903'::uuid),
  0,
  'Row inside a closed fiscal period gains no journal entry'
);

-- ---------------------------------------------------------------------------
-- Test 5: a restaurant without a cash account 1000 gains nothing.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000905'::uuid),
  0,
  'Restaurant without a cash account 1000 gains no journal entry'
);

-- ---------------------------------------------------------------------------
-- Test 6: a row with an inactive category gains nothing.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000904'::uuid),
  0,
  'Row with an inactive category gains no journal entry'
);

-- ---------------------------------------------------------------------------
-- Test 11: a row that is categorized AND marked excluded gains nothing.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000906'::uuid),
  0,
  'Row marked excluded gains no journal entry'
);

-- ---------------------------------------------------------------------------
-- Test 12: a row late on the closed period's last UTC day gains nothing.
-- The guard must compare on the UTC-cast date, not the raw timestamptz.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000907'::uuid),
  0,
  'Row at 23:30 UTC on the closed period''s last day gains no journal entry'
);

-- ---------------------------------------------------------------------------
-- Test 13: a reconciled row gains nothing.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000908'::uuid),
  0,
  'Reconciled row gains no journal entry'
);

-- ---------------------------------------------------------------------------
-- Test 14: the eligible positive-amount row gains one entry with the
-- opposite sign convention (debit cash, credit category).
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT COUNT(*)::int FROM journal_entries
     WHERE reference_type = 'bank_transaction' AND reference_id = '00000000-0000-0000-0000-000000000909'::uuid),
  1,
  'Eligible positive-amount row gains exactly one journal entry'
);

SELECT is(
  (SELECT jel.debit_amount FROM journal_entry_lines jel
     JOIN journal_entries je ON je.id = jel.journal_entry_id
     WHERE je.reference_type = 'bank_transaction' AND je.reference_id = '00000000-0000-0000-0000-000000000909'::uuid
       AND jel.account_id = '00000000-0000-0000-0000-000000000811'::uuid),
  75.00::numeric,
  'Positive amount: cash line is debited ABS(amount)'
);

SELECT is(
  (SELECT jel.credit_amount FROM journal_entry_lines jel
     JOIN journal_entries je ON je.id = jel.journal_entry_id
     WHERE je.reference_type = 'bank_transaction' AND je.reference_id = '00000000-0000-0000-0000-000000000909'::uuid
       AND jel.account_id = '00000000-0000-0000-0000-000000000812'::uuid),
  75.00::numeric,
  'Positive amount: category line is credited ABS(amount)'
);

-- ---------------------------------------------------------------------------
-- Local entry day: an evening instant writes the restaurant-local day, not
-- the UTC day.
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT entry_date FROM journal_entries
   WHERE reference_type = 'bank_transaction'
     AND reference_id = '00000000-0000-0000-0000-000000000910'::uuid),
  DATE '2026-02-01',
  'the repair writes the restaurant-local entry day');

SELECT * FROM finish();
ROLLBACK;
