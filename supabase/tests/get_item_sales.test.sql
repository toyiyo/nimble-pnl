-- Tests for public.get_item_sales (design D3, tests in design §6)
-- Migration: 20261210120100_get_item_sales.sql
--
-- The calls run as the `authenticated` role with JWT claims, so RLS and the
-- capability check apply as in production.
--
-- Fixture namespace: UUIDs that start with c5000000-...
-- Range: Monday 2026-11-02 to Sunday 2026-11-08.

BEGIN;
SELECT plan(46);

-- ============================================================================
-- Fixtures (inserted as superuser)
-- ============================================================================

INSERT INTO auth.users (id, email) VALUES
  ('c5000000-0000-0000-0000-000000000001', 'gis-owner@example.com'),
  ('c5000000-0000-0000-0000-000000000002', 'gis-staff@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.restaurants (id, name)
VALUES ('c5000000-0000-0000-0000-000000000099', 'Item Sales Test Restaurant')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_restaurants (user_id, restaurant_id, role) VALUES
  ('c5000000-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000099', 'owner'),
  ('c5000000-0000-0000-0000-000000000002', 'c5000000-0000-0000-0000-000000000099', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

-- Focus checks: C1 (Tue, open), C2 (Wed, voided), C3 (next Monday, open)
INSERT INTO public.focus_orders (restaurant_id, business_date, focus_check_id, is_voided) VALUES
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', false),
  ('c5000000-0000-0000-0000-000000000099', '2026-11-04', 'C2', true),
  ('c5000000-0000-0000-0000-000000000099', '2026-11-09', 'C3', false);

INSERT INTO public.focus_order_items
  (restaurant_id, business_date, focus_check_id, item_key, name, price,
   parent_key, is_modifier, discount_amount, pos_employee_id, pos_employee_name)
VALUES
  -- item with login E1 and a discount (Focus sends it negative)
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'i1', 'Lg Rnd Custom', 39.99, NULL, false, -5, 'E1', 'Alice'),
  -- priced modifier: parent_key set, is_modifier false (real feed shape)
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'm1', 'Waffle Bowl', 1.99, 'i1', false, 0, 'E1', 'Alice'),
  -- zero-price modifier: in, with its parent name
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'm2', 'Extra Sauce', 0, 'i1', false, 0, 'E1', 'Alice'),
  -- marker line: out
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'e1', 'End of item', NULL, 'i1', false, 0, 'E1', 'Alice'),
  -- fee item: out
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'f1', 'Dispatch Fee', 2.00, NULL, false, 0, 'E1', 'Alice'),
  -- zero-price item: out
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'z1', 'Water', 0, NULL, false, 0, 'E1', 'Alice'),
  -- same item with no login
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'i2', 'Lg Rnd Custom', 39.99, NULL, false, 0, NULL, NULL),
  -- modifier with is_modifier true and no parent_key, no login
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'm3', 'Sprinkles', 0.50, NULL, true, 0, NULL, NULL),
  -- a name with a literal %
  ('c5000000-0000-0000-0000-000000000099', '2026-11-03', 'C1', 'i3', '100% Juice', 3.00, NULL, false, 0, 'E2', 'Bob'),
  -- voided check: out
  ('c5000000-0000-0000-0000-000000000099', '2026-11-04', 'C2', 'i1', 'Lg Rnd Custom', 39.99, NULL, false, 0, 'E1', 'Alice'),
  -- next ISO week
  ('c5000000-0000-0000-0000-000000000099', '2026-11-09', 'C3', 'i1', 'Lg Rnd Custom', 10.00, NULL, false, 0, 'E1', 'Alice');

-- Other POS rows
INSERT INTO public.unified_sales
  (id, restaurant_id, pos_system, external_order_id, external_item_id, item_name,
   quantity, unit_price, total_price, sale_date, item_type, adjustment_type, parent_sale_id)
VALUES
  ('c5000000-0000-0000-0000-000000000201', 'c5000000-0000-0000-0000-000000000099', 'square', 'o1', 'l1', 'Latte', 2, 4.5, 9, '2026-11-03', 'sale', NULL, NULL),
  -- split base row: keeps name, quantity, and total
  ('c5000000-0000-0000-0000-000000000202', 'c5000000-0000-0000-0000-000000000099', 'square', 'o2', 'l2', 'Latte', 1, 4.5, 4.5, '2026-11-03', 'sale', NULL, NULL),
  -- adjustment row: out
  ('c5000000-0000-0000-0000-000000000204', 'c5000000-0000-0000-0000-000000000099', 'square', 'o2', 'tax', 'Sales Tax', 1, 0.4, 0.4, '2026-11-03', 'tax', 'tax', NULL),
  -- Focus rows in unified_sales: out (the Focus part reads the Focus tables)
  ('c5000000-0000-0000-0000-000000000205', 'c5000000-0000-0000-0000-000000000099', 'focus', 'C1', 'i1', 'Lg Rnd Custom', 1, 39.99, 39.99, '2026-11-03', 'sale', NULL, NULL);

-- split children of the base row: out
INSERT INTO public.unified_sales
  (id, restaurant_id, pos_system, external_order_id, external_item_id, item_name,
   quantity, unit_price, total_price, sale_date, item_type, adjustment_type, parent_sale_id)
VALUES
  ('c5000000-0000-0000-0000-000000000206', 'c5000000-0000-0000-0000-000000000099', 'square', 'o2', 'l2-a', 'Latte - Food', 1, 2, 2, '2026-11-03', 'sale', NULL, 'c5000000-0000-0000-0000-000000000202'),
  ('c5000000-0000-0000-0000-000000000207', 'c5000000-0000-0000-0000-000000000099', 'square', 'o2', 'l2-b', 'Latte - Bev', 1, 2.5, 2.5, '2026-11-03', 'sale', NULL, 'c5000000-0000-0000-0000-000000000202');

-- Toast restaurant: four unified_sales rows (D4). A second restaurant keeps
-- the totals of the first one unchanged.
INSERT INTO public.restaurants (id, name)
VALUES ('c5000000-0000-0000-0000-000000000098', 'Item Sales Toast Restaurant')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.user_restaurants (user_id, restaurant_id, role)
VALUES ('c5000000-0000-0000-0000-000000000001', 'c5000000-0000-0000-0000-000000000098', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO public.toast_orders
  (toast_order_guid, restaurant_id, toast_restaurant_guid, order_date, order_time,
   total_amount, tax_amount, discount_amount, raw_json)
VALUES
  ('t-ord-a', 'c5000000-0000-0000-0000-000000000098', 'tr1', '2026-11-03', '12:00:00', 10, 0, 0, '{"server":{"guid":"g-1"}}'::jsonb),
  ('t-ord-b', 'c5000000-0000-0000-0000-000000000098', 'tr1', '2026-11-03', '12:05:00', 20, 0, 0, '{"server":{"guid":"g-2"}}'::jsonb),
  ('t-ord-c', 'c5000000-0000-0000-0000-000000000098', 'tr1', '2026-11-03', '12:10:00', 30, 0, 0, '{}'::jsonb);

INSERT INTO public.toast_employees (restaurant_id, toast_employee_guid, display_name)
VALUES ('c5000000-0000-0000-0000-000000000098', 'g-1', 'Ana Ruiz');

INSERT INTO public.unified_sales
  (id, restaurant_id, pos_system, external_order_id, external_item_id, item_name,
   quantity, unit_price, total_price, sale_date, item_type, adjustment_type, parent_sale_id)
VALUES
  ('c5000000-0000-0000-0000-000000000301', 'c5000000-0000-0000-0000-000000000098', 'toast', 't-ord-a', 'l1', 'Taco A', 1, 10, 10, '2026-11-03', 'sale', NULL, NULL),
  ('c5000000-0000-0000-0000-000000000302', 'c5000000-0000-0000-0000-000000000098', 'toast', 't-ord-b', 'l1', 'Taco B', 1, 20, 20, '2026-11-03', 'sale', NULL, NULL),
  ('c5000000-0000-0000-0000-000000000303', 'c5000000-0000-0000-0000-000000000098', 'toast', 't-ord-c', 'l1', 'Taco C', 1, 30, 30, '2026-11-03', 'sale', NULL, NULL),
  ('c5000000-0000-0000-0000-000000000304', 'c5000000-0000-0000-0000-000000000098', 'toast', 't-ord-missing', 'l1', 'Taco D', 1, 40, 40, '2026-11-03', 'sale', NULL, NULL);

-- ============================================================================
-- 1-3: function shape and grants
-- ============================================================================

SELECT has_function('public', 'get_item_sales',
  ARRAY['uuid', 'date', 'date', 'text[]', 'text', 'boolean', 'boolean', 'integer', 'integer'],
  'get_item_sales exists with the D3 signature');
SELECT ok(NOT has_function_privilege('anon',
  'public.get_item_sales(uuid, date, date, text[], text, boolean, boolean, integer, integer)', 'EXECUTE'),
  'anon cannot execute get_item_sales');
SELECT ok(has_function_privilege('authenticated',
  'public.get_item_sales(uuid, date, date, text[], text, boolean, boolean, integer, integer)', 'EXECUTE'),
  'authenticated can execute get_item_sales');

-- ============================================================================
-- Switch to the owner
-- ============================================================================

CREATE TEMP TABLE r (v jsonb);
GRANT ALL ON r TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"c5000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

INSERT INTO r
SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, 0, 1000) AS v;

-- 4-6: total_rows, sources, totals over all groups
SELECT is((SELECT (v->>'total_rows')::int FROM r), 7,
  'total_rows counts all groups (6 Focus + 1 Square)');
SELECT is((SELECT v->'sources' FROM r), '["focus", "square"]'::jsonb,
  'sources lists the sources with lines in the range');
SELECT is((SELECT v->'totals' FROM r),
  '{"quantity": 9, "sales": 98.97, "discounts": -5, "unknown_employee_lines": 2, "unnamed_employee_lines": 0, "unmatched_order_lines": 0}'::jsonb,
  'totals cover all groups');

-- 7-10: lines that are out
SELECT is((SELECT count(*)::int FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'period_start' = '2026-11-04'), 0, 'a voided check is out');
SELECT is((SELECT count(*)::int FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Dispatch Fee'), 0, 'a fee item is out');
SELECT is((SELECT count(*)::int FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'End of item'), 0, 'the End of item marker is out');
SELECT is((SELECT count(*)::int FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Water'), 0, 'a zero-price item is out');

-- 11-13: modifiers
SELECT is((SELECT x - 'period_start' FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Extra Sauce'),
  '{"source": "focus", "line_type": "modifier", "item_name": "Extra Sauce",
    "parent_item_name": "Lg Rnd Custom", "pos_employee_id": "E1",
    "pos_employee_name": "Alice", "quantity": 1, "sales": 0, "discounts": 0}'::jsonb,
  'a zero-price modifier is in, with its parent name');
SELECT is((SELECT x->>'line_type' FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Waffle Bowl'), 'modifier',
  'a line with parent_key and is_modifier = false is a modifier');
SELECT is((SELECT x->>'line_type' || '|' || coalesce(x->>'parent_item_name', 'NULL')
           FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Sprinkles'), 'modifier|NULL',
  'a line with is_modifier = true and no parent_key is a modifier with no parent');

-- 14: sort order
SELECT is((SELECT array_agg(x->>'item_name' || '/' || coalesce(x->>'pos_employee_name', '-') ORDER BY o)
           FROM r, jsonb_array_elements(v->'rows') WITH ORDINALITY AS t(x, o)),
  ARRAY['100% Juice/Bob', 'Lg Rnd Custom/-', 'Lg Rnd Custom/Alice',
        'Extra Sauce/Alice', 'Sprinkles/-', 'Waffle Bowl/Alice', 'Latte/-'],
  'rows sort by period, source, line type, name, parent, employee, NULLS FIRST');

-- 15-16: employee split and NULL employee
SELECT is((SELECT count(*)::int FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Lg Rnd Custom'), 2,
  'the employee splits an item into one row for each login');
SELECT is((SELECT x->'sales' FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Lg Rnd Custom' AND x->'pos_employee_id' = 'null'::jsonb),
  '39.99'::jsonb, 'a line with no login has a NULL employee');

-- 17-19: other POS and split sales
SELECT is((SELECT x - 'period_start' FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'source' = 'square'),
  '{"source": "square", "line_type": "item", "item_name": "Latte",
    "parent_item_name": null, "pos_employee_id": null,
    "pos_employee_name": null, "quantity": 3, "sales": 13.5, "discounts": 0}'::jsonb,
  'other-POS rows: a split sale gives the same name, quantity, and sales');
SELECT is((SELECT count(*)::int FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' LIKE 'Latte - %'), 0, 'split children are out');
SELECT is((SELECT count(*)::int FROM r, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Sales Tax'), 0, 'adjustment rows are out');

-- 20-21: modifiers off
SELECT is((SELECT (public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', false, true, 0, 1000)->>'total_rows')::int), 4,
  'modifiers off: only item lines');
SELECT is((SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', false, true, 0, 1000)->'totals'->'sales'),
  '96.48'::jsonb, 'modifiers off: totals have no modifier sales');

-- 22-23: employee off
SELECT is((SELECT x->'quantity' FROM jsonb_array_elements(
             public.get_item_sales('c5000000-0000-0000-0000-000000000099',
               '2026-11-02', '2026-11-08', NULL, 'day', false, false, 0, 1000)->'rows') x
           WHERE x->>'item_name' = 'Lg Rnd Custom'),
  '2'::jsonb, 'employee off: one row for the item with both lines');
SELECT is((SELECT count(*)::int FROM jsonb_array_elements(
             public.get_item_sales('c5000000-0000-0000-0000-000000000099',
               '2026-11-02', '2026-11-08', NULL, 'day', false, false, 0, 1000)->'rows') x
           WHERE x->'pos_employee_id' <> 'null'::jsonb OR x->'pos_employee_name' <> 'null'::jsonb),
  0, 'employee off: the employee columns are NULL');

-- 24-27: filters
SELECT is((SELECT jsonb_path_query_array(public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', ARRAY['lATTE'], 'day', true, true, 0, 1000), '$.rows[*].item_name')),
  '["Latte"]'::jsonb, 'a filter matches a substring with no case');
SELECT is((SELECT jsonb_path_query_array(public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', ARRAY['%'], 'day', true, true, 0, 1000), '$.rows[*].item_name')),
  '["100% Juice"]'::jsonb, 'a % in a filter is a plain character');
SELECT is((SELECT jsonb_path_query_array(public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', ARRAY['rnd'], 'day', true, true, 0, 1000), '$.rows[*].line_type')),
  '["item", "item"]'::jsonb, 'a modifier does not match on its parent name');
SELECT is((SELECT (public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', ARRAY['waffle', 'latte'], 'day', true, true, 0, 1000)->>'total_rows')::int),
  2, 'a line matches when it matches one filter of the list');

-- 28-29: week bucket on Monday
SELECT is((SELECT jsonb_path_query_array(public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-03', '2026-11-09', ARRAY['Lg Rnd'], 'week', false, false, 0, 1000), '$.rows[*].period_start')),
  '["2026-11-02", "2026-11-09"]'::jsonb, 'week groups start on the Monday of the ISO week');
SELECT is((SELECT jsonb_path_query_array(public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-03', '2026-11-09', ARRAY['Lg Rnd'], 'week', false, false, 0, 1000), '$.rows[*].quantity')),
  '[2, 1]'::jsonb, 'week groups add the lines of all days in the week');

-- 30-32: offset and limit
SELECT is((SELECT jsonb_path_query_array(public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, 1, 2), '$.rows[*].item_name')),
  '["Lg Rnd Custom", "Lg Rnd Custom"]'::jsonb, 'offset and limit select one page of groups');
SELECT is((SELECT (public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, 1, 2)->>'total_rows')::int), 7,
  'total_rows covers all groups on each page');
SELECT is((SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, 6, 2)->'totals'), (SELECT v->'totals' FROM r),
  'totals cover all groups on each page');

-- 33-37: arg checks (22023)
SELECT throws_ok($$ SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'month', true, true, 0, 10) $$, '22023', NULL,
  'a bad group_by raises 22023');
SELECT throws_ok($$ SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-08-01', '2026-11-02', NULL, 'day', true, true, 0, 10) $$, '22023', NULL,
  'a span over 93 days raises 22023');
SELECT throws_ok($$ SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-08', '2026-11-02', NULL, 'day', true, true, 0, 10) $$, '22023', NULL,
  'an end date before the start date raises 22023');
SELECT throws_ok($$ SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, -1, 10) $$, '22023', NULL,
  'a negative offset raises 22023');
SELECT throws_ok($$ SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, 0, 1001) $$, '22023', NULL,
  'a limit over 1000 raises 22023');

-- 38-39: daily_report_focus
SELECT is((SELECT (public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, 0, 10)->>'daily_report_focus')::boolean),
  false, 'daily_report_focus is false with no daily-report Focus connection');

-- 41-46: Toast employee and three counts (D4)
CREATE TEMP TABLE r2 (v jsonb);
GRANT ALL ON r2 TO authenticated;
INSERT INTO r2
SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000098',
  '2026-11-02', '2026-11-08', NULL, 'day', false, true, 0, 1000);

SELECT is((SELECT x->>'pos_employee_id' || '/' || (x->>'pos_employee_name')
           FROM r2, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Taco A'),
  'g-1/Ana Ruiz', 'Toast: a server with a name gives the id and the name');
SELECT is((SELECT x->>'pos_employee_id' || '/' || coalesce(x->>'pos_employee_name', 'NULL')
           FROM r2, jsonb_array_elements(v->'rows') x
           WHERE x->>'item_name' = 'Taco B'),
  'g-2/NULL', 'Toast: a server with no name gives the id and a NULL name');
SELECT is((SELECT (v->'totals'->>'unknown_employee_lines')::int
           FROM r2), 1,
  'Toast: unknown_employee_lines counts the order with no server');
SELECT is((SELECT (v->'totals'->>'unnamed_employee_lines')::int
           FROM r2), 1,
  'Toast: unnamed_employee_lines counts a GUID with no name');
SELECT is((SELECT (v->'totals'->>'unmatched_order_lines')::int
           FROM r2), 1,
  'Toast: unmatched_order_lines counts a line with no toast_orders row');
SELECT is((SELECT v->'totals'->'sales' FROM r2),
  '100'::jsonb, 'Toast: sales totals include all four rows');

RESET ROLE;
INSERT INTO public.focus_connections (restaurant_id, store_id, username, password_encrypted, is_active, api_key)
VALUES ('c5000000-0000-0000-0000-000000000099', 'S1', 'gis-user', 'enc', true, NULL);
SET LOCAL ROLE authenticated;

SELECT is((SELECT (public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, 0, 10)->>'daily_report_focus')::boolean),
  true, 'daily_report_focus is true with an active Focus connection that has no api_key');

-- ============================================================================
-- 40: a user without view:pos_sales gets 42501
-- ============================================================================

SELECT set_config('request.jwt.claims',
  '{"sub":"c5000000-0000-0000-0000-000000000002","role":"authenticated"}', true);

SELECT throws_ok($$ SELECT public.get_item_sales('c5000000-0000-0000-0000-000000000099',
  '2026-11-02', '2026-11-08', NULL, 'day', true, true, 0, 10) $$, '42501', NULL,
  'a staff user without view:pos_sales gets 42501');

SELECT * FROM finish();
ROLLBACK;
