-- get_daily_sales_totals: order_count and line_item_count.

BEGIN;
SELECT plan(9);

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
  ('00000000-0000-0000-0000-000000000d1a', '00000000-0000-0000-0000-000000000d01', 'toast',  'oc-e', 'e1',   'POS Tip',      1,  3.00, '2024-05-02', 'tip',  NULL, NULL);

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
  (SELECT NOT p.prosecdef AND 'search_path=public' = ANY(p.proconfig)
     FROM pg_proc p WHERE p.oid = 'public.get_daily_sales_totals(uuid, date, date)'::regprocedure),
  'the function is SECURITY INVOKER with a fixed search_path'
);

SELECT * FROM finish();
ROLLBACK;
