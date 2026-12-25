-- Tests for the income statement by brand: docs/accounting/packages/09-brand.md. Invented data only.
BEGIN;
SELECT plan(63);
SET LOCAL role TO postgres;

SELECT has_function('public', 'get_income_statement_by_segment', 'get_income_statement_by_segment exists');
SELECT has_function('public', 'get_segment_export', 'get_segment_export exists');
SELECT has_function('public', 'get_income_statement_accounts', 'package 3 gives the section and the sign of each account');

INSERT INTO auth.users (id, email) VALUES
  ('89100000-0000-0000-0000-000000000001', 'segment-owner@example.com'),
  ('89100000-0000-0000-0000-000000000002', 'segment-outsider@example.com'),
  ('89100000-0000-0000-0000-000000000003', 'segment-staff@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('89100000-0000-0000-0000-0000000000a1', 'Segment Test A'),
  ('89100000-0000-0000-0000-0000000000b1', 'Segment Test B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('89100000-0000-0000-0000-000000000001', '89100000-0000-0000-0000-0000000000a1', 'owner'),
  ('89100000-0000-0000-0000-000000000002', '89100000-0000-0000-0000-0000000000b1', 'owner'),
  ('89100000-0000-0000-0000-000000000003', '89100000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('89100000-0000-0000-0000-00000000ac01', '89100000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('89100000-0000-0000-0000-00000000ac02', '89100000-0000-0000-0000-0000000000a1', '4901', 'Test Sales', 'revenue', 'sales', 'credit'),
  ('89100000-0000-0000-0000-00000000ac03', '89100000-0000-0000-0000-0000000000a1', '5901', 'Test Food Cost', 'cogs', 'food_cost', 'debit'),
  ('89100000-0000-0000-0000-00000000ac04', '89100000-0000-0000-0000-0000000000a1', '6901', 'Test Labor', 'expense', 'labor', 'debit'),
  ('89100000-0000-0000-0000-00000000ac05', '89100000-0000-0000-0000-0000000000a1', '6902', 'Test Marketing', 'expense', 'marketing', 'debit'),
  ('89100000-0000-0000-0000-00000000ac06', '89100000-0000-0000-0000-0000000000a1', '6903', 'Test Rent', 'expense', 'rent', 'debit');
INSERT INTO ledger_segments (id, restaurant_id, name, sort_order) VALUES
  ('89100000-0000-0000-0000-0000000005e1', '89100000-0000-0000-0000-0000000000a1', 'Noodle Example', 1),
  ('89100000-0000-0000-0000-0000000005e2', '89100000-0000-0000-0000-0000000000a1', 'Taco Example', 2),
  ('89100000-0000-0000-0000-0000000005e3', '89100000-0000-0000-0000-0000000000a1', 'Salad Example', 3);

SELECT set_config('request.jwt.claims', '{"sub":"89100000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.rest() RETURNS uuid LANGUAGE sql AS $$ SELECT '89100000-0000-0000-0000-0000000000a1'::uuid $$;
CREATE FUNCTION pg_temp.a(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89100000-0000-0000-0000-00000000ac0' || n)::uuid $$;
CREATE FUNCTION pg_temp.s(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89100000-0000-0000-0000-0000000005e' || n)::uuid $$;
-- A positive amount increases the account in its normal direction.
CREATE FUNCTION pg_temp.post(d date, acct text, seg text, amt numeric) RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry(pg_temp.rest(), d, 'Test', jsonb_build_array(
    jsonb_build_object('account_id', pg_temp.a(acct), 'segment_id', pg_temp.s(seg),
      CASE WHEN (acct = '2') = (amt > 0) THEN 'credit' ELSE 'debit' END, abs(amt)),
    jsonb_build_object('account_id', pg_temp.a('1'),
      CASE WHEN (acct = '2') = (amt > 0) THEN 'debit' ELSE 'credit' END, abs(amt))), 'test') $$;
CREATE FUNCTION pg_temp.v(d1 date, d2 date, key text, col text) RETURNS numeric LANGUAGE sql AS $$
  SELECT amount FROM get_income_statement_by_segment(pg_temp.rest(), d1, d2)
  WHERE (line_key = key OR account_id::text = right('89100000-0000-0000-0000-00000000ac0' || key, 36))
    AND CASE WHEN col IN ('shared', 'total') THEN column_type = col ELSE segment_id = pg_temp.s(col) END $$;

SELECT count(pg_temp.post(d::date, acct, seg, amt)) FROM (VALUES
  -- March: 600 and 300 of sales
  ('2026-03-03', '2', '1', 600), ('2026-03-20', '2', '2', 300),
  ('2026-03-05', '3', '1', 150), ('2026-03-05', '4', NULL, 90),
  ('2026-03-08', '5', '1', 5), ('2026-03-08', '5', '2', -5),
  ('2026-03-01', '6', NULL, 100),
  -- April: three equal brands
  ('2026-04-03', '2', '1', 100), ('2026-04-03', '2', '2', 100), ('2026-04-03', '2', '3', 100),
  ('2026-04-01', '6', NULL, 100),
  -- May: no sales
  ('2026-05-01', '6', NULL, 100),
  -- June: more refunds than sales
  ('2026-06-02', '2', '1', -50), ('2026-06-01', '6', NULL, 100),
  -- July: one brand is negative, and the total is positive
  ('2026-07-02', '2', '1', 200), ('2026-07-02', '2', '2', -50), ('2026-07-01', '6', NULL, 100),
  -- August: all sales are Shared
  ('2026-08-02', '2', NULL, 80), ('2026-08-01', '6', NULL, 100)
) v(d, acct, seg, amt);

-- division and rounding
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', '6', '1'), 66.67, 'the brand with 2/3 of the sales gets 2/3 of the rent');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', '6', '2'), 33.33, 'the brand with 1/3 of the sales gets 1/3 of the rent');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', '6', 'shared'), 0.00, 'nothing stays in Shared');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', '6', 'total'), 100.00, 'the total is the ledger amount');
SELECT is(pg_temp.v('2026-04-01', '2026-04-30', '6', '1'), 33.34, 'rounding: the rest goes to the brand with the largest share, then to the first in the list');
SELECT is(pg_temp.v('2026-04-01', '2026-04-30', '6', '3'), 33.33, 'rounding: the other brands get the rounded amount');
SELECT is(pg_temp.v('2026-03-01', '2026-04-30', '6', '1'), 100.01, 'two months: the share is computed for each month');
SELECT is(pg_temp.v('2026-03-01', '2026-04-30', '6', '2'), 66.66, 'two months: the second brand');
SELECT is(pg_temp.v('2026-03-01', '2026-03-15', '6', '1'), 66.67, 'a part of a month uses the share of the full month');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', '5', 'total'), 0.00, 'a line that nets to zero in total still shows');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', '5', '2'), -5.00, 'and it keeps the amount of each brand');

-- totals
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', 'net_sales', '1'), 600.00, 'net sales of a brand');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', 'gross_profit', '1'), 450.00, 'gross profit of a brand');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', 'prime_cost', '1'), 210.00, 'prime cost of a brand holds its part of the Shared labor');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', 'net_income', '1'), 318.33, 'net income of a brand');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', 'net_income', 'total'), 560.00, 'net income of the restaurant');

-- months that cannot divide
SELECT is(pg_temp.v('2026-05-01', '2026-05-31', '6', 'shared'), 100.00, 'no sales: the amount stays in Shared');
SELECT is(pg_temp.v('2026-05-01', '2026-05-31', 'share:2026-05', 'shared'), 1.0, 'no sales: the share row says that the month is not divided');
SELECT is(pg_temp.v('2026-06-01', '2026-06-30', '6', 'shared'), 100.00, 'negative net sales: the amount stays in Shared');
SELECT is(pg_temp.v('2026-07-01', '2026-07-31', '6', '1'), 100.00, 'a brand with negative sales has no share');
SELECT is(pg_temp.v('2026-08-01', '2026-08-31', '6', 'shared'), 100.00, 'only Shared sales: there is no base, so the amount stays in Shared');
SELECT is(round(pg_temp.v('2026-03-01', '2026-03-31', 'share:2026-03', '1'), 4), 0.6667, 'the share row gives the percentage');

-- columns add up on each line, before and after the division
SELECT is_empty($$
  SELECT line_key, account_id FROM get_income_statement_by_segment(pg_temp.rest(), '2026-03-01', '2026-08-31')
  WHERE line_type <> 'share' GROUP BY line_order, line_key, account_id
  HAVING sum(amount) FILTER (WHERE column_type <> 'total') IS DISTINCT FROM sum(amount) FILTER (WHERE column_type = 'total')
      OR sum(direct_amount) FILTER (WHERE column_type <> 'total') IS DISTINCT FROM sum(amount) FILTER (WHERE column_type = 'total')$$,
  'columns add up: the brands and Shared are equal to the total on each line');
SELECT is_empty($$SELECT 1 FROM get_income_statement_by_segment(pg_temp.rest(), '2026-03-01', '2026-08-31') WHERE amount <> direct_amount + shared_amount AND line_type <> 'share'$$,
  'the amount is the direct part plus the Shared part');
SELECT is_empty($$
  SELECT line_key, account_id, amount FROM get_income_statement(pg_temp.rest(), '2026-03-01', '2026-08-31')
  EXCEPT
  SELECT line_key, account_id, amount FROM get_income_statement_by_segment(pg_temp.rest(), '2026-03-01', '2026-08-31') WHERE column_type = 'total'$$,
  'parity: the total column is equal to get_income_statement on each line');

-- export
SELECT is_empty($$
  (SELECT account_id, line_key, column_type, segment_id, amount, direct_amount FROM get_income_statement_by_segment(pg_temp.rest(), '2026-03-01', '2026-08-31')
   EXCEPT SELECT account_id, line_key, column_type, segment_id, amount, direct_amount FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-08-31') WHERE column_type IS NOT NULL)
  UNION ALL
  (SELECT account_id, line_key, column_type, segment_id, amount, direct_amount FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-08-31') WHERE column_type IS NOT NULL
   EXCEPT SELECT account_id, line_key, column_type, segment_id, amount, direct_amount FROM get_income_statement_by_segment(pg_temp.rest(), '2026-03-01', '2026-08-31'))$$,
  'export: the default layout has the same rows and totals as the report');
SELECT is((SELECT jsonb_array_length(get_segment_export_json(pg_temp.rest(), '2026-03-01', '2026-08-31'))), (SELECT count(*)::int FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-08-31')), 'export: the JSON value has all rows');
SELECT is((SELECT jsonb_array_length(get_income_statement_by_segment_json(pg_temp.rest(), '2026-03-01', '2026-08-31'))), (SELECT count(*)::int FROM get_income_statement_by_segment(pg_temp.rest(), '2026-03-01', '2026-08-31')), 'report: the JSON value has all rows');
INSERT INTO ledger_export_layouts (id, restaurant_id, name, definition) VALUES
  ('89100000-0000-0000-0000-0000000000f1', pg_temp.rest(), 'Test layout', jsonb_build_object('version', 1, 'rows', jsonb_build_array(
    jsonb_build_object('type', 'accounts', 'label', 'Labor and marketing', 'code', '20', 'account_ids', jsonb_build_array(pg_temp.a('4'), pg_temp.a('5'))),
    jsonb_build_object('type', 'accounts', 'label', 'Food', 'negate', true, 'account_ids', jsonb_build_array(pg_temp.a('3'))),
    jsonb_build_object('type', 'section', 'section', 'sales'),
    jsonb_build_object('type', 'total', 'label', 'Profit', 'line_key', 'net_income'))));
SELECT is((SELECT amount FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', '89100000-0000-0000-0000-0000000000f1') WHERE label = 'Labor and marketing' AND segment_id = pg_temp.s('1')), 65.00, 'export: one row adds two accounts');
SELECT is((SELECT amount FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', '89100000-0000-0000-0000-0000000000f1') WHERE label = 'Food' AND column_type = 'total'), -150.00, 'export: a row can change its sign');
SELECT is((SELECT row_type || ' ' || label FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', '89100000-0000-0000-0000-0000000000f1') WHERE column_type = 'total' AND row_type NOT IN ('share', 'reconciliation') ORDER BY row_order DESC LIMIT 1), 'not_in_layout Test Rent', 'not in the layout: the account shows at the end');
INSERT INTO ledger_export_layouts (id, restaurant_id, name, definition) VALUES ('89100000-0000-0000-0000-0000000000f2', pg_temp.rest(), 'Totals',
  '{"version":1,"rows":[{"type":"total","label":"Net sales","line_key":"net_sales"},{"type":"total","label":"Rent and more","line_key":"total_non_controllable"}]}');
SELECT is((SELECT array_agg(label ORDER BY row_order) FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', '89100000-0000-0000-0000-0000000000f2') WHERE column_type = 'total' AND row_type = 'not_in_layout'), ARRAY['Test Food Cost', 'Test Labor', 'Test Marketing'], 'not in the layout: a section total holds the accounts of its section');
SELECT throws_ok($$INSERT INTO ledger_export_layouts (restaurant_id, name, definition) VALUES (pg_temp.rest(), 'Bad', '{"version":1,"rows":[{"type":"total","label":"x","line_key":"nothing"}]}')$$, '23514', NULL, 'export: a layout with an unknown line is refused');
SELECT throws_ok($$INSERT INTO ledger_export_layouts (restaurant_id, name, definition) VALUES (pg_temp.rest(), 'Twice', jsonb_build_object('version', 1, 'rows', jsonb_build_array(
    jsonb_build_object('type', 'accounts', 'label', 'a', 'account_ids', jsonb_build_array(pg_temp.a('4'))),
    jsonb_build_object('type', 'accounts', 'label', 'b', 'account_ids', jsonb_build_array(pg_temp.a('4'))))))$$, '23514', NULL, 'export: a layout that uses one account two times is refused');

SELECT is((SELECT count(*)::int FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', '89100000-0000-0000-0000-0000000000f2') WHERE row_type = 'share' AND column_type = 'total'), 1, 'export: a layout with no share row still gives the percentages');

-- a Shared amount that goes to one brand
UPDATE chart_of_accounts SET shared_segment_id = pg_temp.s('2') WHERE id = pg_temp.a('6');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', '6', '2'), 100.00, 'direct: all Shared rent goes to the brand of the account');
SELECT is(pg_temp.v('2026-05-01', '2026-05-31', '6', '2'), 100.00, 'direct: this does not need net sales');
SELECT is(pg_temp.v('2026-03-01', '2026-03-31', '4', '1'), 60.00, 'direct: the other accounts still use the share of net sales');
UPDATE chart_of_accounts SET shared_segment_id = NULL WHERE id = pg_temp.a('6');

-- one chart of lines for each brand
INSERT INTO ledger_export_layouts (id, restaurant_id, name, segment_id, definition) VALUES
  ('89100000-0000-0000-0000-0000000000f3', pg_temp.rest(), 'Noodle lines', pg_temp.s('1'), jsonb_build_object('version', 1,
    'not_captured', jsonb_build_array(pg_temp.a('6')), 'rows', jsonb_build_array(
    jsonb_build_object('type', 'heading', 'label', 'Income'),
    jsonb_build_object('type', 'accounts', 'label', 'Revenue', 'code', 'N1', 'account_ids', jsonb_build_array(pg_temp.a('2'))),
    jsonb_build_object('type', 'heading', 'label', 'Costs'),
    jsonb_build_object('type', 'accounts', 'label', 'Ingredients', 'code', 'N2', 'account_ids', jsonb_build_array(pg_temp.a('3'))),
    jsonb_build_object('type', 'accounts', 'label', 'Crew', 'code', 'N3', 'account_ids', jsonb_build_array(pg_temp.a('4'))),
    jsonb_build_object('type', 'subtotal', 'label', 'All costs'),
    jsonb_build_object('type', 'result', 'label', 'Result')))),
  ('89100000-0000-0000-0000-0000000000f4', pg_temp.rest(), 'Taco lines', pg_temp.s('2'), jsonb_build_object('version', 1, 'rows', jsonb_build_array(
    jsonb_build_object('type', 'accounts', 'label', 'Sales and labor', 'code', 'T1', 'account_ids', jsonb_build_array(pg_temp.a('2'))),
    jsonb_build_object('type', 'accounts', 'label', 'Rent and labor', 'code', 'T2', 'account_ids', jsonb_build_array(pg_temp.a('4'), pg_temp.a('6'))))));
CREATE FUNCTION pg_temp.x(layout text, lbl text) RETURNS numeric LANGUAGE sql AS $$
  SELECT amount FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', ('89100000-0000-0000-0000-0000000000' || layout)::uuid) WHERE label = lbl $$;
SELECT is((SELECT array_agg(DISTINCT segment_name) FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', '89100000-0000-0000-0000-0000000000f3') WHERE column_type IS NOT NULL), ARRAY['Noodle Example'], 'brand layout: only the column of its brand');
SELECT is(ARRAY[pg_temp.x('f3', 'Crew'), pg_temp.x('f4', 'Rent and labor')], ARRAY[60.00, 63.33], 'brand layout: one account has a different line for each brand');
SELECT is(pg_temp.x('f3', 'All costs'), 210.00, 'brand layout: a subtotal adds the account rows since the last title');
SELECT is(pg_temp.x('f3', 'Result'), 390.00, 'brand layout: the result holds only the captured accounts');
SELECT results_eq($$SELECT line_key, label, amount FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', '89100000-0000-0000-0000-0000000000f3') WHERE row_type = 'reconciliation' ORDER BY row_order$$,
  $$VALUES ('book_net_income'::text, 'Net income in the books'::text, 318.33), ('not_captured', 'Test Rent', 66.67), ('not_in_layout', 'Test Marketing', 5.00), ('franchise_result', 'Result in the franchise report', 390.00)$$, 'reconciliation: from the books to the franchise result, one row for each account that is left out');
SELECT is_empty($$SELECT l FROM unnest(ARRAY['f1', 'f2', 'f3', 'f4']) l
  CROSS JOIN LATERAL get_segment_export(pg_temp.rest(), '2026-03-01', '2026-08-31', ('89100000-0000-0000-0000-0000000000' || l)::uuid) e
  WHERE e.row_type = 'reconciliation' GROUP BY l, e.column_order
  HAVING sum(e.amount) FILTER (WHERE e.line_key <> 'franchise_result') IS DISTINCT FROM sum(e.amount) FILTER (WHERE e.line_key = 'franchise_result')$$, 'reconciliation: it ties for each layout and column');
SELECT is((SELECT label FROM get_segment_export(pg_temp.rest(), '2026-05-01', '2026-05-31', '89100000-0000-0000-0000-0000000000f3') WHERE row_type = 'share'), 'Share of net sales 2026-05 (not divided)', 'brand layout: it names a month that is not divided');

-- a layout total holds only the accounts of the layout
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.a('7'), pg_temp.rest(), '6904', 'Test Insurance', 'expense', 'insurance', 'debit');
SAVEPOINT layout_total;
SELECT pg_temp.post('2026-03-02', '7', NULL, 40);
INSERT INTO ledger_export_layouts (id, restaurant_id, name, definition)
SELECT ('89100000-0000-0000-0000-0000000000' || x.id)::uuid, pg_temp.rest(), x.id, jsonb_build_object('version', 1, 'not_captured', x.nc, 'rows', jsonb_build_array(
    jsonb_build_object('type', 'accounts', 'label', 'Rent row', 'account_ids', jsonb_build_array(pg_temp.a('6'))),
    jsonb_build_object('type', 'total', 'label', 'Section total', 'line_key', 'total_non_controllable'),
    jsonb_build_object('type', 'total', 'label', 'Profit', 'line_key', 'net_income')))
FROM (VALUES ('f5', jsonb_build_array(pg_temp.a('7'))), ('f6', '[]'::jsonb)) x(id, nc);
CREATE FUNCTION pg_temp.tot(layout text, lbl text) RETURNS numeric LANGUAGE sql AS $$
  SELECT amount FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', ('89100000-0000-0000-0000-0000000000' || layout)::uuid)
  WHERE label = lbl AND column_type = 'total' AND row_type <> 'reconciliation' $$;
SELECT is(ARRAY[pg_temp.tot('f5', 'Rent row'), pg_temp.tot('f5', 'Section total')], ARRAY[100.00, 100.00], 'layout total: it is equal to its rows when an account is not captured');
SELECT is(pg_temp.tot('f5', 'Profit'), 560.00, 'layout total: the net income also leaves out the account that is not captured');
SELECT is(ARRAY[pg_temp.tot('f6', 'Section total'), pg_temp.tot('f6', 'Test Insurance')], ARRAY[100.00, 40.00], 'layout total: an account that the owner forgot shows at the end, and not only inside the total');
SELECT is_empty($$SELECT l FROM unnest(ARRAY['f5', 'f6']) l
  CROSS JOIN LATERAL get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31', ('89100000-0000-0000-0000-0000000000' || l)::uuid) e
  WHERE e.row_type = 'reconciliation' GROUP BY l, e.column_order
  HAVING sum(e.amount) FILTER (WHERE e.line_key <> 'franchise_result') IS DISTINCT FROM sum(e.amount) FILTER (WHERE e.line_key = 'franchise_result')$$, 'layout total: the reconciliation still ties');
ROLLBACK TO layout_total;
SELECT is((SELECT array_agg((r->>'amount')::numeric ORDER BY (r->>'column_order')::int) FROM jsonb_array_elements(get_franchise_export(pg_temp.rest(), '2026-03-01', '2026-03-31') -> 'reconciliation') r WHERE r->>'line_key' = 'franchise_result'),
  ARRAY[390.00, 236.67, 0, 0, 626.67], 'franchise export: the summary gives the result of each brand, Shared and the total');
SELECT is((SELECT jsonb_agg(l->>'name') FROM jsonb_array_elements(get_franchise_export(pg_temp.rest(), '2026-03-01', '2026-03-31') -> 'layouts') l), '["Noodle lines", "Taco lines"]'::jsonb, 'franchise export: one part for each brand layout');
SELECT throws_ok($$INSERT INTO ledger_export_layouts (restaurant_id, name, segment_id, definition) VALUES (pg_temp.rest(), 'Second', pg_temp.s('1'), '{"version":1,"rows":[{"type":"blank"}]}')$$, '23505', NULL, 'a brand has one layout');
SELECT throws_ok($$INSERT INTO ledger_export_layouts (restaurant_id, name, definition) VALUES (pg_temp.rest(), 'Both', jsonb_build_object('version', 1, 'not_captured', jsonb_build_array(pg_temp.a('4')), 'rows', jsonb_build_array(
    jsonb_build_object('type', 'accounts', 'label', 'a', 'account_ids', jsonb_build_array(pg_temp.a('4'))))))$$, '23514', NULL, 'an account cannot be in a row and also be not captured');
SELECT throws_ok($$SELECT * FROM get_income_statement_by_segment(pg_temp.rest(), '2000-01-01', '2026-03-31')$$, '22023', NULL, 'the period has a maximum of 5 years');

-- access
SELECT set_config('request.jwt.claims', '{"sub":"89100000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT * FROM get_income_statement_by_segment(pg_temp.rest(), '2026-03-01', '2026-03-31')$$, '42501', NULL, 'access: a user of a different restaurant gets no report');
SELECT throws_ok($$SELECT * FROM get_segment_export(pg_temp.rest(), '2026-03-01', '2026-03-31')$$, '42501', NULL, 'access: a user of a different restaurant gets no export');
SELECT throws_ok($$SELECT get_franchise_export(pg_temp.rest(), '2026-03-01', '2026-03-31')$$, '42501', NULL, 'access: a user of a different restaurant gets no franchise export');
SELECT set_config('request.jwt.claims', '{"sub":"89100000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT * FROM get_income_statement_by_segment(pg_temp.rest(), '2026-03-01', '2026-03-31')$$, '42501', NULL, 'access: a staff member gets no report');
SELECT throws_ok($$SELECT get_segment_export_json(pg_temp.rest(), '2026-03-01', '2026-03-31')$$, '42501', NULL, 'access: a staff member gets no JSON export');
SELECT ok(NOT has_function_privilege('anon', 'get_income_statement_by_segment(uuid,date,date)', 'execute')
  AND NOT has_function_privilege('anon', 'get_segment_export_json(uuid,date,date,uuid)', 'execute')
  AND NOT has_function_privilege('anon', 'get_income_statement_by_segment_json(uuid,date,date)', 'execute')
  AND NOT has_function_privilege('anon', 'get_segment_export(uuid,date,date,uuid)', 'execute'), 'access: an anonymous caller has no report function');

SELECT * FROM finish();
ROLLBACK;
