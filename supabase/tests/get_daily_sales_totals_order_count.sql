-- get_daily_sales_totals: order_count, line_item_count and net sales.

BEGIN;
SELECT plan(14);

SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-000000000d00', 'order-count-test@example.com'),
  ('00000000-0000-0000-0000-000000000d0f', 'order-count-other@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('00000000-0000-0000-0000-000000000d01', 'Order Count Test Restaurant');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('00000000-0000-0000-0000-000000000d00', '00000000-0000-0000-0000-000000000d01', 'owner');

INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, total_price, sale_date, item_type, adjustment_type, parent_sale_id) VALUES
  -- 2024-05-01: one order with three items. One line has a quantity of 2.
  ('00000000-0000-0000-0000-000000000d10', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-a', 'a1', 'Burger', 2, 20.00, '2024-05-01', 'sale', NULL, NULL),
  ('00000000-0000-0000-0000-000000000d11', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-a', 'a2', 'Fries',  1,  4.00, '2024-05-01', 'sale', NULL, NULL),
  ('00000000-0000-0000-0000-000000000d12', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-a', 'a3', 'Soda',   1,  2.00, '2024-05-01', 'sale', NULL, NULL),
  -- 2024-05-02: a split sale (one order, one line), and the id oc-b in two POS systems (two orders).
  ('00000000-0000-0000-0000-000000000d14', '00000000-0000-0000-0000-000000000d01', 'toast',  'oc-c', 'c1',   'Combo',        1, 20.00, '2024-05-02', 'sale', NULL, NULL),
  ('00000000-0000-0000-0000-000000000d15', '00000000-0000-0000-0000-000000000d01', 'toast',  'oc-c', 'c1_1', 'Combo part 1', 1, 12.00, '2024-05-02', 'sale', NULL, '00000000-0000-0000-0000-000000000d14'),
  ('00000000-0000-0000-0000-000000000d16', '00000000-0000-0000-0000-000000000d01', 'toast',  'oc-c', 'c1_2', 'Combo part 2', 1,  8.00, '2024-05-02', 'sale', NULL, '00000000-0000-0000-0000-000000000d14'),
  ('00000000-0000-0000-0000-000000000d17', '00000000-0000-0000-0000-000000000d01', 'toast',  'oc-b', 'b1',   'Salad',        1,  9.00, '2024-05-02', 'sale', NULL, NULL),
  ('00000000-0000-0000-0000-000000000d18', '00000000-0000-0000-0000-000000000d01', 'square', 'oc-b', 'b1',   'Tea',          1,  3.00, '2024-05-02', 'sale', NULL, NULL),
  -- Rows that are not sales have their own order ids. They must not count.
  ('00000000-0000-0000-0000-000000000d19', '00000000-0000-0000-0000-000000000d01', 'toast',  'oc-d', 'd1',   'Tax',          1,  1.50, '2024-05-02', 'sale', 'tax', NULL),
  ('00000000-0000-0000-0000-000000000d1a', '00000000-0000-0000-0000-000000000d01', 'toast',  'oc-e', 'e1',   'POS Tip',      1,  3.00, '2024-05-02', 'tip',  NULL, NULL),
  -- 2024-05-03: one sale and one discount in a different order id. The counts use sale rows only.
  ('00000000-0000-0000-0000-000000000d20', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-f', 'f1', 'Steak', 1, 50.00, '2024-05-03', 'sale', NULL, NULL),
  ('00000000-0000-0000-0000-000000000d21', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-g', 'g1', 'Promo', 1, -5.00, '2024-05-03', 'discount', 'discount', NULL),
  -- 2024-05-04: a discount only.
  ('00000000-0000-0000-0000-000000000d22', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-h', 'h1', 'Comp', 1, -7.00, '2024-05-04', 'discount', 'discount', NULL),
  -- 2024-05-05: a manual discount row with a positive sign.
  ('00000000-0000-0000-0000-000000000d23', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-i', 'i1', 'Pasta', 1, 20.00, '2024-05-05', 'sale', NULL, NULL),
  ('00000000-0000-0000-0000-000000000d24', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-i', 'i2', 'Manual discount', 1, 2.00, '2024-05-05', 'discount', 'discount', NULL),
  -- 2024-05-06: a void and a tip stay excluded.
  ('00000000-0000-0000-0000-000000000d25', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-j', 'j1', 'Pizza', 1, 30.00, '2024-05-06', 'sale', NULL, NULL),
  ('00000000-0000-0000-0000-000000000d26', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-j', 'j2', 'Void', 1, -10.00, '2024-05-06', 'sale', 'void', NULL),
  ('00000000-0000-0000-0000-000000000d27', '00000000-0000-0000-0000-000000000d01', 'toast', 'oc-j', 'j3', 'Tip', 1, 4.00, '2024-05-06', 'tip', 'tip', NULL);

SET LOCAL role TO authenticated;
SET LOCAL "request.jwt.claims" TO '{"sub": "00000000-0000-0000-0000-000000000d00", "role": "authenticated"}';

SELECT results_eq(
  $$ SELECT order_count, line_item_count, transaction_count, total_revenue::numeric
     FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-01', '2024-05-01') $$,
  $$ VALUES (1::bigint, 3::bigint, 3::bigint, 26.00::numeric) $$,
  'one order with three items counts as one order'
);
SELECT is(
  (SELECT order_count FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-02', '2024-05-02')),
  3::bigint, 'a split sale is one order, and the same id in two POS systems is two orders'
);
SELECT is(
  (SELECT line_item_count FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-02', '2024-05-02')),
  3::bigint, 'a split sale is one line'
);
SELECT is(
  (SELECT transaction_count FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-02', '2024-05-02')),
  4::bigint, 'transaction_count stays the number of sale rows'
);
SELECT is(
  (SELECT total_revenue::numeric FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-02', '2024-05-02')),
  32.00::numeric, 'total_revenue does not change'
);
SELECT is(
  (SELECT SUM(order_count)::bigint FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-01', '2024-05-02')),
  (SELECT SUM((d->>'orders')::int)::bigint
     FROM jsonb_array_elements(get_sales_trends('00000000-0000-0000-0000-000000000d01', '2024-05-01', '2024-05-02')->'by_day') d),
  'the order count is the same as the Sales Trends panel'
);

SELECT results_eq(
  $$ SELECT total_revenue::numeric, transaction_count, order_count, line_item_count
     FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-03', '2024-05-03') $$,
  $$ VALUES (45.00::numeric, 1::bigint, 1::bigint, 1::bigint) $$,
  'a discount decreases total_revenue and does not change the counts'
);
SELECT results_eq(
  $$ SELECT total_revenue::numeric, transaction_count, order_count, line_item_count
     FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-04', '2024-05-04') $$,
  $$ VALUES (-7.00::numeric, 0::bigint, 0::bigint, 0::bigint) $$,
  'a day with discounts only has negative revenue and zero counts'
);
SELECT results_eq(
  $$ SELECT total_revenue::numeric, transaction_count, order_count, line_item_count
     FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-05', '2024-05-05') $$,
  $$ VALUES (18.00::numeric, 1::bigint, 1::bigint, 1::bigint) $$,
  'a discount row with a positive sign also subtracts'
);
SELECT results_eq(
  $$ SELECT total_revenue::numeric, transaction_count, order_count, line_item_count
     FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-06', '2024-05-06') $$,
  $$ VALUES (30.00::numeric, 1::bigint, 1::bigint, 1::bigint) $$,
  'a void and a tip stay excluded'
);
SELECT is(
  (SELECT SUM(total_revenue)::numeric FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-03', '2024-05-06')),
  86.00::numeric, 'the period total is net of all discounts'
);

SET LOCAL "request.jwt.claims" TO '{"sub": "00000000-0000-0000-0000-000000000d0f", "role": "authenticated"}';
SELECT is_empty(
  $$ SELECT * FROM get_daily_sales_totals('00000000-0000-0000-0000-000000000d01', '2024-05-01', '2024-05-02') $$,
  'a user of a different restaurant gets no row'
);

SET LOCAL role TO postgres;
SELECT ok(
  has_function_privilege('authenticated', 'public.get_daily_sales_totals(uuid, date, date)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.get_daily_sales_totals(uuid, date, date)', 'EXECUTE'),
  'authenticated can call the function, and anon cannot'
);
SELECT ok(
  (SELECT NOT p.prosecdef AND p.proconfig IS NULL
     FROM pg_proc p WHERE p.oid = 'public.get_daily_sales_totals(uuid, date, date)'::regprocedure),
  'the function is SECURITY INVOKER, and the planner can inline it'
);

SELECT * FROM finish();
ROLLBACK;
