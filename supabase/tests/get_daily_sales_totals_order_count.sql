-- Tests for get_daily_sales_totals order_count (distinct orders per day)

BEGIN;
SELECT plan(8);

SET LOCAL role TO postgres;
SET LOCAL "request.jwt.claims" TO '{"sub": "00000000-0000-0000-0000-000000000d00"}';

ALTER TABLE restaurants DISABLE ROW LEVEL SECURITY;
ALTER TABLE unified_sales DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants DISABLE ROW LEVEL SECURITY;

INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-000000000d00'::uuid, 'order-count-test@example.com')
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;

INSERT INTO restaurants (id, name, address, phone) VALUES
  ('00000000-0000-0000-0000-000000000d01'::uuid, 'Order Count Test Restaurant', '1 Test St', '555-0001')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('00000000-0000-0000-0000-000000000d00'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

-- Order A: 3 sale rows
INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type) VALUES
  ('00000000-0000-0000-0000-000000000d10'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-a', 'Burger', 1, 10.00, '2024-05-01', 'sale'),
  ('00000000-0000-0000-0000-000000000d11'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-a', 'Fries', 1, 4.00, '2024-05-01', 'sale'),
  ('00000000-0000-0000-0000-000000000d12'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-a', 'Soda', 1, 2.00, '2024-05-01', 'sale');

-- Order B: 1 sale row
INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type) VALUES
  ('00000000-0000-0000-0000-000000000d13'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-b', 'Salad', 1, 9.00, '2024-05-01', 'sale');

-- Order C: split sale (parent + 2 children with the same external_order_id)
INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type) VALUES
  ('00000000-0000-0000-0000-000000000d14'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-c', 'Combo', 1, 20.00, '2024-05-01', 'sale');
INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type, parent_sale_id) VALUES
  ('00000000-0000-0000-0000-000000000d15'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-c', 'Combo part 1', 1, 12.00, '2024-05-01', 'sale', '00000000-0000-0000-0000-000000000d14'::uuid),
  ('00000000-0000-0000-0000-000000000d16'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-c', 'Combo part 2', 1, 8.00, '2024-05-01', 'sale', '00000000-0000-0000-0000-000000000d14'::uuid);

-- Adjustment row (excluded)
INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type, adjustment_type) VALUES
  ('00000000-0000-0000-0000-000000000d17'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-d', 'Tax', 1, 1.50, '2024-05-01', 'sale', 'tax');

-- Non-sale row (excluded)
INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type) VALUES
  ('00000000-0000-0000-0000-000000000d18'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'toast', 'oc-order-e', 'POS Tip', 1, 3.00, '2024-05-01', 'tip');

-- Order F (2024-05-02): split sale with no order id (parent + 2 children)
INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type) VALUES
  ('00000000-0000-0000-0000-000000000d19'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'manual', NULL, 'Platter', 1, 30.00, '2024-05-02', 'sale');
INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type, parent_sale_id) VALUES
  ('00000000-0000-0000-0000-000000000d1a'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'manual', NULL, 'Platter part 1', 1, 18.00, '2024-05-02', 'sale', '00000000-0000-0000-0000-000000000d19'::uuid),
  ('00000000-0000-0000-0000-000000000d1b'::uuid, '00000000-0000-0000-0000-000000000d01'::uuid, 'manual', NULL, 'Platter part 2', 1, 12.00, '2024-05-02', 'sale', '00000000-0000-0000-0000-000000000d19'::uuid);

-- Test 1: order_count counts distinct orders, not rows
SELECT is(
  (SELECT order_count FROM get_daily_sales_totals(
    '00000000-0000-0000-0000-000000000d01'::uuid, '2024-05-01'::DATE, '2024-05-01'::DATE
  ) WHERE sale_date = '2024-05-01'),
  3::BIGINT,
  'order_count is 3: orders A, B and C (split children share one order)'
);

-- Test 2: transaction_count keeps the old row count (3 + 1 + 2 children)
SELECT is(
  (SELECT transaction_count FROM get_daily_sales_totals(
    '00000000-0000-0000-0000-000000000d01'::uuid, '2024-05-01'::DATE, '2024-05-01'::DATE
  ) WHERE sale_date = '2024-05-01'),
  6::BIGINT,
  'transaction_count keeps the row count of 6'
);

-- Test 3: total_revenue does not change (10+4+2+9+12+8)
SELECT is(
  (SELECT total_revenue FROM get_daily_sales_totals(
    '00000000-0000-0000-0000-000000000d01'::uuid, '2024-05-01'::DATE, '2024-05-01'::DATE
  ) WHERE sale_date = '2024-05-01'),
  45.00::DECIMAL,
  'total_revenue is 45.00'
);

-- Test 4: a split sale with no order id is 1 order
SELECT is(
  (SELECT order_count FROM get_daily_sales_totals(
    '00000000-0000-0000-0000-000000000d01'::uuid, '2024-05-02'::DATE, '2024-05-02'::DATE
  ) WHERE sale_date = '2024-05-02'),
  1::BIGINT,
  'order_count is 1 for a split sale with no order id'
);

-- Test 5: SECURITY INVOKER (not SECURITY DEFINER)
SELECT is(
  (SELECT p.prosecdef FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_daily_sales_totals'),
  false,
  'get_daily_sales_totals is SECURITY INVOKER'
);

-- Test 6: authenticated has EXECUTE
SELECT ok(
  has_function_privilege('authenticated', 'public.get_daily_sales_totals(uuid, date, date)', 'EXECUTE'),
  'authenticated has EXECUTE on get_daily_sales_totals'
);

-- Test 7: anon has no EXECUTE
SELECT ok(
  NOT has_function_privilege('anon', 'public.get_daily_sales_totals(uuid, date, date)', 'EXECUTE'),
  'anon has no EXECUTE on get_daily_sales_totals'
);

-- Test 8: search_path is pinned to public
SELECT ok(
  (SELECT 'search_path=public' = ANY(p.proconfig) FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_daily_sales_totals'),
  'get_daily_sales_totals sets search_path = public'
);

SELECT * FROM finish();
ROLLBACK;
