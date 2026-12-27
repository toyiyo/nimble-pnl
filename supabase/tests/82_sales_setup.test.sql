-- Tests for the setup of sales posting: what the owner sees before the start.
-- Design: docs/superpowers/specs/2026-12-26-sales-posting-clarity-design.md. Invented data only.
BEGIN;
SELECT plan(53);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('82e00000-0000-0000-0000-000000000001', 'setup-owner@example.com'),
  ('82e00000-0000-0000-0000-000000000002', 'setup-outsider@example.com'),
  ('82e00000-0000-0000-0000-000000000003', 'setup-staff@example.com'),
  ('82e00000-0000-0000-0000-000000000004', 'setup-tax@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82e00000-0000-0000-0000-0000000000a1', 'Setup Test A', 'America/Chicago'),
  ('82e00000-0000-0000-0000-0000000000b1', 'Setup Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82e00000-0000-0000-0000-000000000001', '82e00000-0000-0000-0000-0000000000a1', 'owner'),
  ('82e00000-0000-0000-0000-000000000002', '82e00000-0000-0000-0000-0000000000b1', 'owner'),
  ('82e00000-0000-0000-0000-000000000003', '82e00000-0000-0000-0000-0000000000a1', 'staff'),
  ('82e00000-0000-0000-0000-000000000004', '82e00000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82e00000-0000-0000-0000-0000000000a1', '82e00000-0000-0000-0000-0000000000b1');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82e00000-0000-0000-0000-000000000010', '82e00000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82e00000-0000-0000-0000-000000000022', '82e00000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82e00000-0000-0000-0000-000000000040', '82e00000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82e00000-0000-0000-0000-000000000045', '82e00000-0000-0000-0000-0000000000a1', 'R45', 'Interest Income', 'revenue', 'other_income', 'credit'),
  ('82e00000-0000-0000-0000-0000000000f0', '82e00000-0000-0000-0000-0000000000b1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit');

CREATE FUNCTION pg_temp.act(u text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', format('{"sub":"82e00000-0000-0000-0000-00000000000%s","role":"authenticated"}', u), true) $$;
CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, poscat text, src text DEFAULT 'toast', adj text DEFAULT NULL, typ text DEFAULT 'sale')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, pos_category)
  VALUES ('82e00000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, 5, 5, d, typ, adj, poscat) $$;
CREATE FUNCTION pg_temp.dep(n text, d date, amt numeric, cat uuid DEFAULT NULL, rest text DEFAULT 'a1') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82e00000-0000-0000-0000-0000000000' || rest)::uuid, CASE rest WHEN 'a1' THEN '82e00000-0000-0000-0000-0000000000c1'::uuid ELSE '82e00000-0000-0000-0000-0000000000c2'::uuid END,
    'txn_setup_' || n, d + time '18:00', 'TEST DEP ' || n, amt, cat, cat IS NOT NULL) RETURNING id $$;
CREATE FUNCTION pg_temp.src() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(concat_ws(':', pos_source, COALESCE(is_on::text, '-'), days, shared_days), ',' ORDER BY pos_source)
  FROM get_sales_posting_sources('82e00000-0000-0000-0000-0000000000a1') $$;
CREATE FUNCTION pg_temp.role(r text, q text DEFAULT '') RETURNS TABLE (is_required boolean, is_ready boolean, example_items text[]) LANGUAGE sql AS $$
  SELECT s.is_required, s.is_ready, s.example_items FROM suggest_sales_posting_accounts('82e00000-0000-0000-0000-0000000000a1') s
  WHERE s.role = r AND s.qualifier = q $$;

-- Two registers share one day. One category has only a number, one only a GUID.
SELECT pg_temp.sale(CURRENT_DATE - 60, 'a' || n, 'Pretzel', '12') FROM generate_series(1, 4) n;
SELECT pg_temp.sale(CURRENT_DATE - 60, 'b' || n, 'Lemonade', '12') FROM generate_series(1, 3) n;
SELECT pg_temp.sale(CURRENT_DATE - 60, 'c' || n, 'Combo', '12') FROM generate_series(1, 2) n;
SELECT pg_temp.sale(CURRENT_DATE - 60, 'd1', 'Sticker', '12');
SELECT pg_temp.sale(CURRENT_DATE - 59, 'e1', 'Iced Tea', '{"guid": "00000000-0000-4000-8000-000000000001", "entityType": "SalesCategory"}');
SELECT pg_temp.sale(CURRENT_DATE - 60, 'f1', 'Card sale', NULL, 'shift4');
SELECT pg_temp.sale(CURRENT_DATE - 120, 'g1', 'Old sale', 'Old', 'square');

-- 1. The registers before the start
SELECT pg_temp.act('1');
SELECT is(pg_temp.src(), 'shift4:-:1:1,toast:-:2:1', 'before the start, the owner sees the registers of the last 90 days');

-- 2. The categories and the accounts
SELECT is((SELECT example_items FROM pg_temp.role('sales', '12')), ARRAY['Pretzel', 'Lemonade', 'Combo'], 'a category gives its 3 most sold items');
SELECT is((SELECT example_items FROM pg_temp.role('sales', '{"guid": "00000000-0000-4000-8000-000000000001", "entityType": "SalesCategory"}')), ARRAY['Iced Tea'], 'a category with no name gives its item');
SELECT is((SELECT example_items FROM pg_temp.role('sales')), NULL, 'a main account has no example item');
SELECT is((SELECT is_required FROM pg_temp.role('sales', '12')), false, 'a category does not need its own account');
SELECT is((SELECT count(*)::int FROM suggest_sales_posting_accounts('82e00000-0000-0000-0000-0000000000a1') s WHERE s.is_required), 13, 'the 13 main accounts are required');
SELECT is((SELECT is_required FROM pg_temp.role('sales', 'fee')), false, 'with no delivery fee on the register, its account is not required');
SELECT pg_temp.sale(CURRENT_DATE - 60, 'h1', 'Driver Tip', NULL, 'toast', 'fee', 'other');
SELECT is((SELECT is_required FROM pg_temp.role('sales', 'fee')), false, 'a driver tip is not a delivery fee');
SELECT pg_temp.sale(CURRENT_DATE - 60, 'h2', 'Dispatch Fee', NULL, 'toast', 'fee', 'other');
SELECT is((SELECT is_required FROM pg_temp.role('sales', 'fee')), true, 'with a delivery fee on the register, its account is required');
SELECT is((SELECT is_ready FROM pg_temp.role('sales')), false, 'an account with no choice is not ready');
SELECT save_sales_posting_account('82e00000-0000-0000-0000-0000000000a1', 'sales', '', '82e00000-0000-0000-0000-000000000040');
SELECT is((SELECT is_ready FROM pg_temp.role('sales')), true, 'an account with a choice is ready');
SELECT is((SELECT is_ready FROM pg_temp.role('sales', 'fee')), false, 'the sales account does not cover the delivery fees');
SELECT is((SELECT is_ready FROM pg_temp.role('sales', 'service_charge')), true, 'the sales account covers the service charges');
UPDATE chart_of_accounts SET is_active = false WHERE id = '82e00000-0000-0000-0000-000000000040';
SELECT is((SELECT is_ready FROM pg_temp.role('sales')), false, 'an account that is not active is not ready');
UPDATE chart_of_accounts SET is_active = true WHERE id = '82e00000-0000-0000-0000-000000000040';

-- 3. The deposits that are in a sales account
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status) VALUES
  ('82e00000-0000-0000-0000-0000000000c1', '82e00000-0000-0000-0000-0000000000a1', 'fa_setup_1', 'Test Bank', 'connected'),
  ('82e00000-0000-0000-0000-0000000000c2', '82e00000-0000-0000-0000-0000000000b1', 'fa_setup_2', 'Test Bank', 'connected');
SELECT pg_temp.dep('1', '2026-04-01', 100, '82e00000-0000-0000-0000-000000000040');
SELECT pg_temp.dep('2', '2026-04-02', 50, '82e00000-0000-0000-0000-000000000040');
SELECT pg_temp.dep('3', '2026-03-31', 900, '82e00000-0000-0000-0000-000000000040');
SELECT pg_temp.dep('4', '2026-04-03', 700, '82e00000-0000-0000-0000-000000000045');
SELECT pg_temp.dep('5', '2026-04-03', 800);
SELECT pg_temp.dep('6', '2026-04-03', 600, '82e00000-0000-0000-0000-0000000000f0', 'b1');
SELECT pg_temp.dep('7', '2026-04-04', 30) AS split_id \gset
INSERT INTO bank_transaction_splits (transaction_id, category_id, amount) VALUES
  (:'split_id', '82e00000-0000-0000-0000-000000000040', 10), (:'split_id', '82e00000-0000-0000-0000-000000000040', 20);
UPDATE bank_transactions SET is_split = true WHERE id = :'split_id';
SELECT results_eq($$SELECT deposit_count::int, deposit_total FROM count_deposits_in_sales_accounts('82e00000-0000-0000-0000-0000000000a1', '2026-04-01')$$,
  $$VALUES (3, 180.00::numeric)$$, 'the count has the deposits from the date, and a split deposit counts one time');
SELECT results_eq($$SELECT deposit_count::int, deposit_total FROM count_deposits_in_sales_accounts('82e00000-0000-0000-0000-0000000000a1', '2026-05-01')$$,
  $$VALUES (0, 0::numeric)$$, 'with no deposit, the count and the total are zero');
SELECT throws_ok($$SELECT * FROM count_deposits_in_sales_accounts('82e00000-0000-0000-0000-0000000000a1', NULL)$$, 'P0001', NULL, 'the count needs a date');

-- 4. Access
SELECT pg_temp.act('4');
SELECT is((SELECT example_items FROM pg_temp.role('sales', '12')), NULL, 'a tax preparer cannot read the items');
SELECT throws_ok($$SELECT start_sales_posting('82e00000-0000-0000-0000-0000000000a1', '2026-04-01', 5, '{}')$$, '42501', NULL, 'a tax preparer cannot start');
SELECT pg_temp.act('2');
SELECT throws_ok($$SELECT * FROM count_deposits_in_sales_accounts('82e00000-0000-0000-0000-0000000000a1', '2026-04-01')$$, '42501', NULL, 'an outsider cannot count the deposits');
SELECT throws_ok($$SELECT start_sales_posting('82e00000-0000-0000-0000-0000000000a1', '2026-04-01', 5, '{}')$$, '42501', NULL, 'an outsider cannot start');
SELECT pg_temp.act('3');
SELECT throws_ok($$SELECT * FROM count_deposits_in_sales_accounts('82e00000-0000-0000-0000-0000000000a1', '2026-04-01')$$, '42501', NULL, 'a staff member cannot count the deposits');
SELECT throws_ok($$SELECT start_sales_posting('82e00000-0000-0000-0000-0000000000a1', '2026-04-01', 5, '{}')$$, '42501', NULL, 'a staff member cannot start');
SELECT ok(NOT has_function_privilege('authenticated', '_deposits_in_sales_accounts(uuid, date)', 'EXECUTE'), 'a signed-in user cannot call the internal function');
SELECT ok(NOT has_function_privilege('anon', 'start_sales_posting(uuid, date, numeric, jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'count_deposits_in_sales_accounts(uuid, date)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'suggest_sales_posting_accounts(uuid)', 'EXECUTE'), 'a person with no account cannot call the functions');
SELECT ok(has_function_privilege('authenticated', 'start_sales_posting(uuid, date, numeric, jsonb)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'count_deposits_in_sales_accounts(uuid, date)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'suggest_sales_posting_accounts(uuid)', 'EXECUTE'), 'a signed-in user can call them');

-- 5. The start
SELECT pg_temp.act('1');
SELECT throws_ok($$SELECT start_sales_posting('82e00000-0000-0000-0000-0000000000a1', CURRENT_DATE + 20, 5, '{"toast": "yes"}')$$, 'P0001', NULL, 'a register choice must be true or false');
SELECT throws_ok($$SELECT start_sales_posting('82e00000-0000-0000-0000-0000000000a1', CURRENT_DATE + 20, 5, '[]')$$, 'P0001', NULL, 'the register choices must be an object');
SELECT is((SELECT count(*)::int FROM sales_posting_settings WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'), 0, 'a refused start saves nothing');
SELECT lives_ok($$SELECT start_sales_posting('82e00000-0000-0000-0000-0000000000a1', CURRENT_DATE + 20, 7, '{"toast": true, "shift4": false}')$$, 'the owner starts');
SELECT is((SELECT difference_limit FROM sales_posting_settings WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'), 7.00, 'the start saves the limit');
SELECT is((SELECT sources FROM sales_posting_settings WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'), '{"toast": true, "shift4": false}'::jsonb, 'the start saves the register choices');
SELECT is(pg_temp.src(), 'shift4:false:1:1,toast:true:2:1', 'with a future start date, the owner sees the registers of the last 90 days');
SELECT throws_ok($$SELECT start_sales_posting('82e00000-0000-0000-0000-0000000000a1', CURRENT_DATE, 5, '{}')$$, 'P0001', NULL, 'a second start is refused');
SELECT is((SELECT start_date FROM sales_posting_settings WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'), CURRENT_DATE + 20, 'the second start changes nothing');
SELECT save_sales_posting_settings('82e00000-0000-0000-0000-0000000000a1', CURRENT_DATE - 130, 5);
SELECT is(pg_temp.src(), 'shift4:false:1:1,square:-:1:0,toast:true:2:1', 'an earlier start date also shows its older registers');
SELECT save_sales_posting_settings('82e00000-0000-0000-0000-0000000000a1', '2026-04-01', 5);
SELECT is((SELECT count(*)::int FROM get_deposits_categorized_as_sales('82e00000-0000-0000-0000-0000000000a1')), 4, 'the list has one row for each part of a split deposit');
SELECT is((SELECT sum(amount) FROM get_deposits_categorized_as_sales('82e00000-0000-0000-0000-0000000000a1')),
  (SELECT deposit_total FROM count_deposits_in_sales_accounts('82e00000-0000-0000-0000-0000000000a1', '2026-04-01')), 'the count and the list use one rule');
-- 6. All categories back in the main sales account
CREATE FUNCTION pg_temp.saved() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(qualifier, ',' ORDER BY qualifier COLLATE "C") FROM ledger_account_roles
  WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1' AND role = 'sales' $$;
CREATE FUNCTION pg_temp.shown(q text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(s.sort_order::text, ',' ORDER BY s.sort_order) FROM suggest_sales_posting_accounts('82e00000-0000-0000-0000-0000000000a1') s
  WHERE s.role = 'sales' AND s.qualifier = q $$;
-- The full list that the page confirms: each category row with its account.
CREATE FUNCTION pg_temp.choices() RETURNS jsonb LANGUAGE sql AS $$
  SELECT COALESCE(jsonb_object_agg(s.qualifier, s.account_id), '{}') FROM suggest_sales_posting_accounts('82e00000-0000-0000-0000-0000000000a1') s
  WHERE s.sort_order = 100 AND s.account_id IS NOT NULL $$;
SELECT save_sales_posting_account('82e00000-0000-0000-0000-0000000000a1', 'sales', q, '82e00000-0000-0000-0000-000000000040')
FROM unnest(ARRAY['12', 'Winter', 'fee', 'service_charge', 'delivery_markup']) q;
SELECT is(pg_temp.shown('Winter'), '100', 'a saved category with no sale in 90 days shows');
SELECT pg_temp.sale(CURRENT_DATE - 60, 'k1', 'Catering drop', 'fee');
SELECT is(pg_temp.shown('fee'), '3', 'a register category named fee does not make a second row for the delivery fees');
UPDATE unified_sales SET item_name = 'Driver Tip' WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1' AND external_item_id = 'h2';
SELECT is((SELECT is_required FROM pg_temp.role('sales', 'fee')), true, 'the sales of a register category named fee also need the fee account');
SELECT is((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(pg_temp.choices()) k), ARRAY['12', 'Winter'], 'the list has the recent and the older categories, and no main account');
SELECT throws_ok($$SELECT reset_sales_category_accounts('82e00000-0000-0000-0000-0000000000a1', '{"12": "82e00000-0000-0000-0000-000000000040"}')$$,
  'LG043', NULL, 'a list without a saved category is refused');
SELECT throws_ok($$SELECT reset_sales_category_accounts('82e00000-0000-0000-0000-0000000000a1', pg_temp.choices() || '{"12": "82e00000-0000-0000-0000-000000000045"}')$$,
  'LG043', NULL, 'a list with an old account is refused');
SELECT throws_ok($$SELECT reset_sales_category_accounts('82e00000-0000-0000-0000-0000000000a1', NULL)$$, 'LG043', NULL, 'the reset needs the list');
SELECT is(pg_temp.saved(), ',12,Winter,delivery_markup,fee,service_charge', 'a refused reset deletes nothing');
SELECT pg_temp.act('4');
SELECT throws_ok($$SELECT reset_sales_category_accounts('82e00000-0000-0000-0000-0000000000a1', '{}')$$, '42501', NULL, 'a tax preparer cannot reset the categories');
SELECT pg_temp.act('2');
SELECT throws_ok($$SELECT reset_sales_category_accounts('82e00000-0000-0000-0000-0000000000a1', '{}')$$, '42501', NULL, 'an outsider cannot reset the categories');
SELECT ok(NOT has_function_privilege('anon', 'reset_sales_category_accounts(uuid, jsonb)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'reset_sales_category_accounts(uuid, jsonb)', 'EXECUTE'), 'only a signed-in user can call the reset');
SELECT pg_temp.act('1');
UPDATE chart_of_accounts SET is_active = false WHERE id = '82e00000-0000-0000-0000-000000000040';
SELECT throws_ok($$SELECT reset_sales_category_accounts('82e00000-0000-0000-0000-0000000000a1', pg_temp.choices())$$, 'P0001', NULL, 'the reset needs a main sales account');
UPDATE chart_of_accounts SET is_active = true WHERE id = '82e00000-0000-0000-0000-000000000040';
SELECT lives_ok($$SELECT reset_sales_category_accounts('82e00000-0000-0000-0000-0000000000a1', pg_temp.choices())$$, 'the owner resets the categories');
SELECT is(pg_temp.saved(), ',delivery_markup,fee,service_charge', 'the reset deletes each category choice, and keeps the 4 main ones');
SELECT is(sales_role_account('82e00000-0000-0000-0000-0000000000a1', 'sales', 'Winter'), '82e00000-0000-0000-0000-000000000040'::uuid, 'a later Winter sale uses the main account');
SELECT * FROM finish();
ROLLBACK;
