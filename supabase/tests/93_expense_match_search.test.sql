-- The search and the suggestions for the match of an expense to a bank line.
-- Design: docs/superpowers/specs/2026-12-26-manual-match-search-design.md. Invented data only.
BEGIN;
SELECT plan(55);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('93000000-0000-0000-0000-000000000001', 'match-owner@example.com'),
  ('93000000-0000-0000-0000-000000000002', 'match-outsider@example.com'),
  ('93000000-0000-0000-0000-000000000003', 'match-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('93000000-0000-0000-0000-0000000000a1', 'Match Test A', 'America/Chicago'),
  ('93000000-0000-0000-0000-0000000000b1', 'Match Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('93000000-0000-0000-0000-000000000001', '93000000-0000-0000-0000-0000000000a1', 'owner'),
  ('93000000-0000-0000-0000-000000000002', '93000000-0000-0000-0000-0000000000b1', 'owner'),
  ('93000000-0000-0000-0000-000000000003', '93000000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('93000000-0000-0000-0000-00000000ac00', '93000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('93000000-0000-0000-0000-00000000ac15', '93000000-0000-0000-0000-0000000000a1', '1590', 'Test Equipment', 'asset', 'fixed_assets', 'debit'),
  ('93000000-0000-0000-0000-00000000ac06', '93000000-0000-0000-0000-0000000000a1', '6900', 'Test Supplies', 'expense', 'operating_expenses', 'debit'),
  ('93000000-0000-0000-0000-00000000ac07', '93000000-0000-0000-0000-0000000000a1', '6901', 'Test Repairs', 'expense', 'operating_expenses', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status) VALUES
  ('93000000-0000-0000-0000-0000000000c1', '93000000-0000-0000-0000-0000000000a1', 'fa_93_1', 'Test Bank', 'connected'),
  ('93000000-0000-0000-0000-0000000000c2', '93000000-0000-0000-0000-0000000000b1', 'fa_93_2', 'Test Bank', 'connected');

CREATE FUNCTION pg_temp.id(p_n text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('93000000-0000-0000-0000-00000000' || lpad(p_n, 4, '0'))::uuid $$;
-- The time 12:00 UTC marks a date with no time.
CREATE FUNCTION pg_temp.line(p_n text, p_day date, p_amount numeric, p_description text, p_merchant text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, merchant_name, amount)
  VALUES (pg_temp.id(p_n), pg_temp.id('a1'), pg_temp.id('c1'), 'txn_93_' || p_n,
          (p_day::text || ' 12:00:00+00')::timestamptz, p_description, p_merchant, p_amount) $$;
CREATE FUNCTION pg_temp.expense(p_n text, p_vendor text, p_amount numeric, p_day date, p_category uuid DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date, status)
  VALUES (pg_temp.id(p_n), pg_temp.id('a1'), p_vendor, p_category, 'check', p_amount, p_day, 'pending') $$;
CREATE FUNCTION pg_temp.sign_in(p_user text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p_user), 'role', 'authenticated')::text, true) $$;
-- True when the search shows the line.
CREATE FUNCTION pg_temp.shows(p_n text, p_search text DEFAULT NULL) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM search_expense_match_lines(pg_temp.id('e1'), p_search, 500) s
                 WHERE s.bank_transaction_id = pg_temp.id(p_n)) $$;
CREATE FUNCTION pg_temp.suggests(p_n text, p_expense text) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM suggest_pending_outflow_matches(pg_temp.id('a1'), pg_temp.id(p_expense)) m
                 WHERE m.bank_transaction_id = pg_temp.id(p_n)) $$;

SELECT pg_temp.expense('e1', 'Harbor Fixtures', 250.00, '2026-03-10', pg_temp.id('ac07'));
SELECT pg_temp.expense('e9', 'Other Vendor', 71.00, '2026-03-10');

SELECT pg_temp.line('1', '2026-03-12', -250.00, 'CHECK 1204', 'Harbor Fixtures');
SELECT pg_temp.line('2', '2026-01-15', -250.00, 'ACH 100%_OFF PARTS');
SELECT pg_temp.line('3', '2026-03-10', -252.50, 'Near amount');
SELECT pg_temp.line('4', '2026-03-10', -1250.75, 'Far amount');
SELECT pg_temp.line('5', '2026-03-10', 250.00, 'Deposit line');
SELECT pg_temp.line('6', '2026-03-10', -250.00, 'Transfer line');
SELECT pg_temp.line('7', '2026-03-10', -250.00, 'Split line');
SELECT pg_temp.line('8', '2026-03-10', -250.00, 'Excluded line');
SELECT pg_temp.line('9', '2026-03-10', -250.00, 'Taken line');
UPDATE bank_transactions SET is_transfer = true WHERE id = pg_temp.id('6');
UPDATE bank_transactions SET is_split = true WHERE id = pg_temp.id('7');
UPDATE bank_transactions SET excluded_reason = 'personal' WHERE id = pg_temp.id('8');
UPDATE bank_transactions SET normalized_payee = 'Harbor Parts Co' WHERE id = pg_temp.id('3');
UPDATE pending_outflows SET status = 'cleared', linked_bank_transaction_id = pg_temp.id('9') WHERE id = pg_temp.id('e9');
-- A real instant: 03:30 UTC on March 21 is March 20 in Chicago.
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
VALUES (pg_temp.id('10'), pg_temp.id('a1'), pg_temp.id('c1'), 'txn_93_10', '2026-03-21 03:30:00+00', 'Late evening', -80.00),
       (pg_temp.id('11'), pg_temp.id('b1'), pg_temp.id('c2'), 'txn_93_11', '2026-03-10 12:00:00+00', 'Other restaurant', -250.00);
-- A rule gave this line a category first.
UPDATE bank_transactions SET category_id = pg_temp.id('ac06'), is_categorized = true WHERE id = pg_temp.id('1');

-- Two reconciled lines. The first has no category.
SELECT pg_temp.expense('e2', 'Quarry Tools', 640.00, '2026-02-10', pg_temp.id('ac07'));
SELECT pg_temp.expense('e3', 'Quarry Tools', 640.00, '2026-02-10');
SELECT pg_temp.line('12', '2026-02-10', -640.00, 'Reconciled, no category');
SELECT pg_temp.line('13', '2026-02-10', -640.00, 'Reconciled, with a category');
UPDATE bank_transactions SET is_reconciled = true WHERE id IN (pg_temp.id('12'), pg_temp.id('13'));
UPDATE bank_transactions SET category_id = pg_temp.id('ac06'), is_categorized = true WHERE id = pg_temp.id('13');

-- Rights -----------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.search_expense_match_lines(uuid, text, integer)', 'EXECUTE'),
  'anon cannot call the search');
SELECT ok(has_function_privilege('authenticated', 'public.search_expense_match_lines(uuid, text, integer)', 'EXECUTE'),
  'a signed-in user can call the search');
SELECT ok(NOT has_function_privilege('anon', 'public.suggest_pending_outflow_matches(uuid, uuid)', 'EXECUTE'),
  'anon cannot call the suggestions');
SELECT pg_temp.sign_in('2');
SELECT throws_ok($$ SELECT * FROM search_expense_match_lines(pg_temp.id('e1')) $$, '42501', NULL,
  'a user of a different restaurant cannot search');
SELECT throws_like($$ SELECT * FROM suggest_pending_outflow_matches(pg_temp.id('a1')) $$, '%Access denied%',
  'a user of a different restaurant gets no suggestions');
SELECT pg_temp.sign_in('3');
SELECT throws_ok($$ SELECT * FROM search_expense_match_lines(pg_temp.id('e1')) $$, '42501', NULL,
  'a staff member cannot search');
SELECT is((SELECT count(*) FROM suggest_pending_outflow_matches(pg_temp.id('a1'), pg_temp.id('e1'))), 0::bigint,
  'a staff member gets no suggestions');
SELECT pg_temp.sign_in('1');
SELECT throws_ok($$ SELECT * FROM search_expense_match_lines(gen_random_uuid()) $$, 'LG042', 'Expense not found',
  'an unknown expense gives an error');

-- The lines that can match --------------------------------------------------------
SELECT ok(pg_temp.shows('1'), 'a line with a category shows');
SELECT ok(pg_temp.shows('2'), 'a line two months before the expense shows');
SELECT ok(NOT pg_temp.shows('5'), 'a deposit does not show');
SELECT ok(NOT pg_temp.shows('6'), 'a transfer does not show');
SELECT ok(NOT pg_temp.shows('7'), 'a split line does not show');
SELECT ok(NOT pg_temp.shows('8'), 'an excluded line does not show');
SELECT ok(NOT pg_temp.shows('9'), 'a line with an expense does not show');
SELECT ok(NOT pg_temp.shows('11'), 'a line of a different restaurant does not show');
SELECT results_eq(
  $$ SELECT line_date, amount, payee, description, institution_name, category_id, category_name
     FROM search_expense_match_lines(pg_temp.id('e1')) WHERE bank_transaction_id = pg_temp.id('1') $$,
  $$ VALUES ('2026-03-12'::date, -250.00::numeric, 'Harbor Fixtures'::text, 'CHECK 1204'::text, 'Test Bank'::text,
             pg_temp.id('ac06'), 'Test Supplies'::text) $$,
  'the search returns the values of the line and its category');

SELECT is((SELECT array_agg(right(s.bank_transaction_id::text, 2) ORDER BY 1) FROM search_expense_match_lines(pg_temp.id('e2'), 'reconciled') s),
  ARRAY['13'], 'a reconciled line with no category does not show for an expense with a category');
SELECT is((SELECT count(*) FROM search_expense_match_lines(pg_temp.id('e3'), 'reconciled')), 2::bigint,
  'the two reconciled lines show for an expense with no category');
SELECT ok(pg_temp.suggests('13', 'e2') AND NOT pg_temp.suggests('12', 'e2') AND pg_temp.suggests('12', 'e3'),
  'the suggestions use the same rule for reconciled lines');
SELECT throws_ok($$ SELECT confirm_pending_outflow_match(pg_temp.id('e2'), pg_temp.id('12')) $$, 'LG042',
  'Cannot categorize a reconciled transaction', 'the match function refuses the line that does not show');

-- The search and the match function must have the same rule. This tries each match and then undoes it.
CREATE FUNCTION pg_temp.can_match(p_line uuid) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM confirm_pending_outflow_match(pg_temp.id('e2'), p_line, true);
  RAISE EXCEPTION 'undo' USING ERRCODE = 'ZZ001';
EXCEPTION
  WHEN SQLSTATE 'ZZ001' THEN RETURN true;
  WHEN SQLSTATE 'LG042' THEN RETURN false;
END $$;
SELECT is(
  (SELECT array_agg(s.bank_transaction_id ORDER BY s.bank_transaction_id) FROM search_expense_match_lines(pg_temp.id('e2')) s),
  (SELECT array_agg(b.id ORDER BY b.id) FROM bank_transactions b
   WHERE b.id BETWEEN pg_temp.id('1') AND pg_temp.id('13') AND pg_temp.can_match(b.id)),
  'the search shows the lines that the match function accepts, and no other line');

-- The order ----------------------------------------------------------------------
SELECT results_eq(
  $$ SELECT s.bank_transaction_id FROM search_expense_match_lines(pg_temp.id('e1')) s $$,
  $$ VALUES (pg_temp.id('1')), (pg_temp.id('2')), (pg_temp.id('3')), (pg_temp.id('10')), (pg_temp.id('13')), (pg_temp.id('4')) $$,
  'exact amounts come first, then the nearest amount and date');

-- The search fields ---------------------------------------------------------------
SELECT ok(pg_temp.shows('1', 'harbor fix'), 'the search reads the merchant name');
SELECT ok(pg_temp.shows('3', 'HARBOR PARTS'), 'the search reads the clean payee name, in each letter case');
SELECT ok(pg_temp.shows('1', 'check 1204'), 'the search reads the description');
SELECT ok(NOT pg_temp.shows('4', 'harbor'), 'the search leaves out the other lines');
SELECT ok(pg_temp.shows('4', '$1,250.75'), 'the search reads an amount with $ and a comma');
SELECT ok(pg_temp.shows('4', '1250'), 'the search reads a part of an amount');
SELECT ok(pg_temp.shows('4', '-1250.75'), 'the search reads a negative amount');
SELECT ok(pg_temp.shows('2', 'Jan 15'), 'the search reads a short month');
SELECT ok(pg_temp.shows('2', 'January 15, 2026'), 'the search reads a full month');
SELECT ok(pg_temp.shows('2', '2026-01-15'), 'the search reads an ISO date');
SELECT ok(pg_temp.shows('2', '1/15/2026'), 'the search reads a US date');
SELECT ok(pg_temp.shows('2', '01/15/2026'), 'the search reads a US date with zeros');
SELECT ok(pg_temp.shows('10', 'Mar 20') AND NOT pg_temp.shows('10', '2026-03-21'), 'the search uses the day of the restaurant');
SELECT ok(pg_temp.shows('1', 'harbor 250.00'), 'the search joins a payee and an amount');
SELECT ok(pg_temp.shows('2', '100%_off') AND NOT pg_temp.shows('4', '%'), 'a wildcard is a normal character');
SELECT is((SELECT count(*) FROM search_expense_match_lines(pg_temp.id('e1'), '   ')), 6::bigint, 'spaces are no search');
SELECT is((SELECT s.bank_transaction_id FROM search_expense_match_lines(pg_temp.id('e1'), '1250.75', 1) s), pg_temp.id('4'),
  'the full search text comes first');

-- The suggestions -----------------------------------------------------------------
SELECT ok(pg_temp.suggests('1', 'e1'), 'one expense: a line with a category is a suggestion');
SELECT results_eq(
  $$ SELECT line_date, line_amount, line_description, category_id, category_name
     FROM suggest_pending_outflow_matches(pg_temp.id('a1'), pg_temp.id('e1')) WHERE bank_transaction_id = pg_temp.id('1') $$,
  $$ VALUES ('2026-03-12'::date, -250.00::numeric, 'CHECK 1204'::text, pg_temp.id('ac06'), 'Test Supplies'::text) $$,
  'a suggestion holds the values of the line and its category');
SELECT ok(NOT EXISTS (SELECT 1 FROM suggest_pending_outflow_matches(pg_temp.id('a1')) m WHERE m.bank_transaction_id = pg_temp.id('1')),
  'full restaurant: a line with a category is not a suggestion');
SELECT ok(EXISTS (SELECT 1 FROM suggest_pending_outflow_matches(pg_temp.id('a1')) m WHERE m.bank_transaction_id = pg_temp.id('3')),
  'full restaurant: a line with no category is a suggestion');
SELECT is((SELECT count(*) FROM suggest_pending_outflow_matches(pg_temp.id('a1'), pg_temp.id('e1')) m
           WHERE m.bank_transaction_id IN (pg_temp.id('6'), pg_temp.id('7'), pg_temp.id('8'), pg_temp.id('9'))), 0::bigint,
  'the suggestions leave out transfers, split lines, excluded lines and taken lines');

SELECT pg_temp.expense('e5', 'Late Vendor', 80.00, '2026-03-20');
SELECT is((SELECT row(m.line_date, m.date_delta)::text FROM suggest_pending_outflow_matches(pg_temp.id('a1'), pg_temp.id('e5')) m),
  '(2026-03-20,0)', 'the day and the difference in days use the day of the restaurant');

-- More than 1,000 newer lines -------------------------------------------------------
INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
SELECT pg_temp.id('a1'), pg_temp.id('c1'), 'txn_93_new_' || i, '2026-04-01 12:00:00+00'::timestamptz + (i % 28) * interval '1 day',
       'Automatic payment ' || i, -(10 + i % 90)
FROM generate_series(1, 1200) i;

SELECT is((SELECT s.bank_transaction_id FROM search_expense_match_lines(pg_temp.id('e1'), NULL, 1) s), pg_temp.id('1'),
  'with 1,200 newer lines, the matching line comes first');
SELECT ok(pg_temp.shows('2', 'parts'), 'with 1,200 newer lines, the search finds an old line');
SELECT is((SELECT count(*) FROM search_expense_match_lines(pg_temp.id('e1'))), 50::bigint, 'the default limit is 50 lines');
SELECT is((SELECT max(total_count) FROM search_expense_match_lines(pg_temp.id('e1'))), 1206::bigint, 'the total counts all the lines');
SELECT is((SELECT count(*) FROM search_expense_match_lines(pg_temp.id('e1'), NULL, 9999)), 500::bigint, 'the largest limit is 500 lines');
SELECT is((SELECT count(*) FROM search_expense_match_lines(pg_temp.id('e1'), NULL, 0)), 1::bigint, 'the smallest limit is 1 line');

-- A line that pays for an asset ------------------------------------------------------
SELECT pg_temp.expense('e4', 'Oven Maker', 3300.00, '2026-02-20', pg_temp.id('ac07'));
SELECT pg_temp.line('14', '2026-02-20', -3300.00, 'Oven Maker');
SELECT ledger_set_bank_category(pg_temp.id('14'), pg_temp.id('ac15'), NULL, 'user', false);
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, useful_life_months)
VALUES (pg_temp.id('a5'), pg_temp.id('a1'), 'Test Oven', 'Kitchen Equipment', '2026-02-20', 3300, 1, 60);
INSERT INTO asset_purchases (asset_id, restaurant_id, bank_transaction_id, account_id, amount)
VALUES (pg_temp.id('a5'), pg_temp.id('a1'), pg_temp.id('14'), pg_temp.id('ac15'), 3300);
SELECT is((SELECT has_loan_or_asset FROM search_expense_match_lines(pg_temp.id('e4'), NULL, 1)), true,
  'the search marks a line that pays for an asset');
SELECT ok(NOT pg_temp.suggests('14', 'e4'), 'a line that pays for an asset is not a suggestion');

-- The match -----------------------------------------------------------------------
SELECT is(confirm_pending_outflow_match(pg_temp.id('e1'), pg_temp.id('3'), true) ->> 'action', 'matched',
  'the match function accepts a line from the search');

SELECT * FROM finish();
ROLLBACK;
