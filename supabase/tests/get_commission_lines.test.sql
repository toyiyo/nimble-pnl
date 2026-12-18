-- ============================================================================
-- Tests for public.get_commission_lines (design D3, tests in design §6)
-- Migration: 20261215120100_get_commission_lines.sql
--
-- The calls run as the `authenticated` role with JWT claims, so RLS and the
-- capability check apply as in production.
--
-- Fixture namespace: UUIDs that start with e8000000-...
-- Range: Tuesday 2026-12-01 to Monday 2026-12-07.
--
-- Restaurant R1 has rules, links, and Focus lines.
-- Restaurant R2 has no rule. It shows the early exit and the preview.
-- ============================================================================

BEGIN;
SELECT plan(60);

-- ---------------------------------------------------------------------------
-- Fixtures (inserted as superuser)
-- ---------------------------------------------------------------------------
INSERT INTO auth.users (id, email) VALUES
  ('e8000000-0000-0000-0000-0000000000a1', 'gcl-owner@example.test'),
  ('e8000000-0000-0000-0000-0000000000a2', 'gcl-chef@example.test'),
  ('e8000000-0000-0000-0000-0000000000a3', 'gcl-other-owner@example.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.restaurants (id, name) VALUES
  ('e8000000-0000-0000-0000-000000000001', 'Commission Lines Restaurant'),
  ('e8000000-0000-0000-0000-000000000002', 'Commission Lines No Rules')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO public.user_restaurants (user_id, restaurant_id, role) VALUES
  ('e8000000-0000-0000-0000-0000000000a1', 'e8000000-0000-0000-0000-000000000001', 'owner'),
  ('e8000000-0000-0000-0000-0000000000a1', 'e8000000-0000-0000-0000-000000000002', 'owner'),
  ('e8000000-0000-0000-0000-0000000000a2', 'e8000000-0000-0000-0000-000000000001', 'chef'),
  ('e8000000-0000-0000-0000-0000000000a3', 'e8000000-0000-0000-0000-000000000002', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO public.employees (id, restaurant_id, name, position, status, compensation_type, hourly_rate)
VALUES
  ('e8000000-0000-0000-0000-000000000010', 'e8000000-0000-0000-0000-000000000001',
   'Ana Seller', 'Server', 'active', 'hourly', 1000),
  ('e8000000-0000-0000-0000-000000000011', 'e8000000-0000-0000-0000-000000000001',
   'Bea Seller', 'Server', 'active', 'hourly', 1000),
  ('e8000000-0000-0000-0000-000000000012', 'e8000000-0000-0000-0000-000000000001',
   'Cal Seller', 'Server', 'active', 'hourly', 1000);

-- Rules for R1:
-- - Sm Rnd Custom: flat 3.00.
-- - Lg Rnd Custom: percent 10, then flat 5.00 from 2026-12-04.
-- - Wings: flat 2.00, then off from 2026-12-05.
-- - Dispatch Fee and End of item: rules that must never match.
INSERT INTO public.commission_rules (restaurant_id, item_name, rate_type, rate, effective_from) VALUES
  ('e8000000-0000-0000-0000-000000000001', 'Sm Rnd Custom', 'flat',    3,  '2026-01-01'),
  ('e8000000-0000-0000-0000-000000000001', 'Lg Rnd Custom', 'percent', 10, '2026-01-01'),
  ('e8000000-0000-0000-0000-000000000001', 'Lg Rnd Custom', 'flat',    5,  '2026-12-04'),
  ('e8000000-0000-0000-0000-000000000001', 'Wings',         'flat',    2,  '2026-01-01'),
  ('e8000000-0000-0000-0000-000000000001', 'Wings',         'off',     0,  '2026-12-05'),
  ('e8000000-0000-0000-0000-000000000001', 'Dispatch Fee',  'flat',    1,  '2026-01-01'),
  ('e8000000-0000-0000-0000-000000000001', 'End of item',   'flat',    1,  '2026-01-01');

-- Links for R1:
-- - E1 (ANA): Ana, then Bea from 2026-12-04 (U9).
-- - E2 (BOB): a version with no employee.
-- - E3 (CAL): Cal, but earns_commission is false.
-- - E4 (DEE): no version.
INSERT INTO public.pos_employee_links
  (restaurant_id, pos_system, pos_employee_id, pos_employee_name, employee_id, earns_commission, effective_from)
VALUES
  ('e8000000-0000-0000-0000-000000000001', 'focus', 'E1', 'ANA', 'e8000000-0000-0000-0000-000000000010', true,  '-infinity'),
  ('e8000000-0000-0000-0000-000000000001', 'focus', 'E1', 'ANA', 'e8000000-0000-0000-0000-000000000011', true,  '2026-12-04'),
  ('e8000000-0000-0000-0000-000000000001', 'focus', 'E2', 'BOB', NULL,                                   true,  '-infinity'),
  ('e8000000-0000-0000-0000-000000000001', 'focus', 'E3', 'CAL', 'e8000000-0000-0000-0000-000000000012', false, '-infinity');

INSERT INTO public.focus_orders (restaurant_id, business_date, focus_check_id, is_voided) VALUES
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', false),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-02', 'C2', true),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-04', 'C3', false),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-05', 'C5', false),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-08', 'C6', false),
  ('e8000000-0000-0000-0000-000000000002', '2026-12-01', 'D1', false);

INSERT INTO public.focus_order_items
  (restaurant_id, business_date, focus_check_id, item_key, name, price,
   parent_key, is_modifier, discount_amount, pos_employee_id, pos_employee_name)
VALUES
  -- 2026-12-01, E1, Sm Rnd Custom: two sales and one full comp.
  -- Negative discount (Focus sign): net 32.99.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i1', 'Sm Rnd Custom', 37.99, NULL, false, -5, 'E1', 'ANA'),
  -- Positive discount, other case and spaces in the name: net 32.99.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i2', '  sm   RND custom ', 37.99, NULL, false, 5, 'E1', 'ANA'),
  -- Full comp: net 0, not a sale.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i3', 'Sm Rnd Custom', 37.99, NULL, false, -37.99, 'E1', 'ANA'),
  -- Negative price (a return): out.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i4', 'Sm Rnd Custom', -37.99, NULL, false, 0, 'E1', 'ANA'),
  -- Modifier lines with the rule name: out.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'm1', 'Sm Rnd Custom', 5.00, 'i1', false, 0, 'E1', 'ANA'),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'm2', 'Sm Rnd Custom', 5.00, NULL, true, 0, 'E1', 'ANA'),
  -- Fee item and marker with a rule: out.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'f1', 'Dispatch Fee', 2.00, NULL, false, 0, 'E1', 'ANA'),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'e1', 'End of item', 1.00, NULL, false, 0, 'E1', 'ANA'),
  -- No rule: out.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'w1', 'Water', 2.00, NULL, false, 0, 'E1', 'ANA'),
  -- 2026-12-01, E1, Lg Rnd Custom at percent 10: 5.00 + 2.00.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i5', 'Lg Rnd Custom', 50.00, NULL, false, 0, 'E1', 'ANA'),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i6', 'Lg Rnd Custom', 30.00, NULL, false, -10, 'E1', 'ANA'),
  -- One status for each login.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i7', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E2', 'BOB'),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i8', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E3', 'CAL'),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i9', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E4', 'DEE'),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i10', 'Sm Rnd Custom', 37.99, NULL, false, 0, NULL, NULL),
  -- Voided check: out.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-02', 'C2', 'i1', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E1', 'ANA'),
  -- 2026-12-04: Lg Rnd Custom is flat 5.00 now. E1 is Bea now. Wings pays.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-04', 'C3', 'i1', 'Lg Rnd Custom', 50.00, NULL, false, 0, 'E1', 'ANA'),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-04', 'C3', 'i2', 'Wings', 10.00, NULL, false, 0, 'E1', 'ANA'),
  -- 2026-12-05: Wings is off.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-05', 'C5', 'i1', 'Wings', 10.00, NULL, false, 0, 'E1', 'ANA'),
  ('e8000000-0000-0000-0000-000000000001', '2026-12-05', 'C5', 'i2', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E1', 'ANA'),
  -- Out of range.
  ('e8000000-0000-0000-0000-000000000001', '2026-12-08', 'C6', 'i1', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E1', 'ANA'),
  -- R2: one line with no link.
  ('e8000000-0000-0000-0000-000000000002', '2026-12-01', 'D1', 'i1', 'Pizza', 10.00, NULL, false, 0, 'X1', 'XAN');

INSERT INTO public.focus_connections (restaurant_id, store_id, username, password_encrypted, is_active, api_key)
VALUES ('e8000000-0000-0000-0000-000000000001', 'S1', 'gcl-user', 'enc', true, 'key');

-- ---------------------------------------------------------------------------
-- 1-4: function shape and grants
-- ---------------------------------------------------------------------------
SELECT has_function('public', 'get_commission_lines',
  ARRAY['uuid', 'date', 'date', 'jsonb'],
  'get_commission_lines exists with the D3 signature');
SELECT ok(NOT has_function_privilege('anon',
  'public.get_commission_lines(uuid, date, date, jsonb)', 'EXECUTE'),
  'anon cannot execute get_commission_lines');
SELECT ok(has_function_privilege('authenticated',
  'public.get_commission_lines(uuid, date, date, jsonb)', 'EXECUTE'),
  'authenticated can execute get_commission_lines');
SELECT ok(has_function_privilege('authenticated',
  'public._focus_is_fee_item(text)', 'EXECUTE'),
  'authenticated can execute _focus_is_fee_item (grant from get_item_sales)');

-- ---------------------------------------------------------------------------
-- Switch to the owner
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE r (v jsonb);
GRANT ALL ON r TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"e8000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);

INSERT INTO r
SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07') AS v;

CREATE TEMP VIEW l AS
SELECT x FROM r, jsonb_array_elements(r.v->'lines') x;

-- 5-8: flags and totals
SELECT is((SELECT (v->>'enabled')::boolean FROM r), true, 'enabled is true with a rule');
SELECT is((SELECT (v->>'focus_connected')::boolean FROM r), true,
  'focus_connected is true with an active Focus connection');
SELECT is((SELECT (v->>'focus_item_feed')::boolean FROM r), true,
  'focus_item_feed is true with an active connection that has an api_key');
SELECT is((SELECT v->'totals' FROM r),
  '{"paid_cents": 2300, "unmatched_cents": 600, "excluded_cents": 300, "unknown_login_cents": 300}'::jsonb,
  'totals add the cents of each status');

-- 9: one line for each (business_date, pos_employee_id, item_key)
SELECT is((SELECT count(*)::int FROM l), 9, 'nine groups have a line');

-- 10-11: flat amount, discount signs, full comp, negative price, modifiers
SELECT is((SELECT x FROM l
            WHERE x->>'business_date' = '2026-12-01' AND x->>'pos_employee_id' = 'E1'
              AND x->>'item_name' = 'Sm Rnd Custom'),
  '{"business_date": "2026-12-01", "pos_system": "focus", "pos_employee_id": "E1", "pos_employee_name": "ANA",
    "employee_id": "e8000000-0000-0000-0000-000000000010", "status": "paid",
    "item_name": "Sm Rnd Custom", "quantity": 2, "net_sales": 65.98, "commission_cents": 600}'::jsonb,
  'flat: both discount signs give net 32.99, a full comp pays 0, a return and modifiers are out');
SELECT is((SELECT count(*)::int FROM l WHERE x->>'item_name' = 'Sm Rnd Custom'
             AND x->>'business_date' = '2026-12-01' AND x->>'pos_employee_id' = 'E1'),
  1, 'names that differ in case and spaces share one line');

-- 12: percent amount
SELECT is((SELECT x FROM l
            WHERE x->>'business_date' = '2026-12-01' AND x->>'item_name' = 'Lg Rnd Custom'),
  '{"business_date": "2026-12-01", "pos_system": "focus", "pos_employee_id": "E1", "pos_employee_name": "ANA",
    "employee_id": "e8000000-0000-0000-0000-000000000010", "status": "paid",
    "item_name": "Lg Rnd Custom", "quantity": 2, "net_sales": 70.00, "commission_cents": 700}'::jsonb,
  'percent: 10% of the net sum');

-- 13-17: lines that are out
SELECT is((SELECT count(*)::int FROM l WHERE x->>'business_date' = '2026-12-02'), 0,
  'a voided check is out');
SELECT is((SELECT count(*)::int FROM l WHERE x->>'item_name' = 'Dispatch Fee'), 0,
  'a fee item is out, also with a rule');
SELECT is((SELECT count(*)::int FROM l WHERE x->>'item_name' = 'End of item'), 0,
  'the End of item marker is out, also with a rule');
SELECT is((SELECT count(*)::int FROM l WHERE x->>'item_name' = 'Water'), 0,
  'an item with no rule is out');
SELECT is((SELECT count(*)::int FROM l WHERE x->>'business_date' = '2026-12-08'), 0,
  'a line after p_end is out');

-- 18-19: rate version by date, link version by date (U9)
SELECT is((SELECT x FROM l
            WHERE x->>'business_date' = '2026-12-04' AND x->>'item_name' = 'Lg Rnd Custom'),
  '{"business_date": "2026-12-04", "pos_system": "focus", "pos_employee_id": "E1", "pos_employee_name": "ANA",
    "employee_id": "e8000000-0000-0000-0000-000000000011", "status": "paid",
    "item_name": "Lg Rnd Custom", "quantity": 1, "net_sales": 50.00, "commission_cents": 500}'::jsonb,
  'the flat version from 2026-12-04 applies, and the E1 link version from 2026-12-04 pays Bea');
SELECT is((SELECT x->>'employee_id' FROM l
            WHERE x->>'business_date' = '2026-12-05' AND x->>'item_name' = 'Sm Rnd Custom'),
  'e8000000-0000-0000-0000-000000000011',
  'a later sale uses the later link version');

-- 20-21: off version
SELECT is((SELECT (x->>'commission_cents')::int FROM l
            WHERE x->>'business_date' = '2026-12-04' AND x->>'item_name' = 'Wings'),
  200, 'Wings pays before its off version');
SELECT is((SELECT count(*)::int FROM l
            WHERE x->>'business_date' = '2026-12-05' AND x->>'item_name' = 'Wings'),
  0, 'the off version ends the rule');

-- 22-25: each status
SELECT is((SELECT x->>'status' || '|' || COALESCE(x->>'employee_id', 'null') FROM l
            WHERE x->>'pos_employee_id' = 'E2'),
  'unmatched|null', 'a version with no employee is unmatched');
SELECT is((SELECT x->>'status' || '|' || COALESCE(x->>'employee_id', 'null') FROM l
            WHERE x->>'pos_employee_id' = 'E4'),
  'unmatched|null', 'a login with no version is unmatched');
SELECT is((SELECT x->>'status' || '|' || COALESCE(x->>'employee_id', 'null') FROM l
            WHERE x->>'pos_employee_id' = 'E3'),
  'excluded|e8000000-0000-0000-0000-000000000012', 'earns_commission false is excluded');
SELECT is((SELECT x->>'status' || '|' || (x->>'commission_cents') FROM l
            WHERE x->'pos_employee_id' = 'null'::jsonb),
  'unknown_login|300', 'a line with no login is unknown_login');

-- ---------------------------------------------------------------------------
-- 26-29: p_preview_rules
-- ---------------------------------------------------------------------------
TRUNCATE r;
INSERT INTO r
SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07',
  '[{"item_name": "wings", "rate_type": "flat", "rate": 1}]'::jsonb);

SELECT is((SELECT count(*)::int FROM l), 2,
  'preview: only the preview rules apply, with no date limit (the off version is not read)');
SELECT is((SELECT v->'totals' FROM r),
  '{"paid_cents": 200, "unmatched_cents": 0, "excluded_cents": 0, "unknown_login_cents": 0}'::jsonb,
  'preview: totals use the preview rate');
SELECT is((SELECT DISTINCT x->>'item_name' FROM l), 'wings',
  'preview: item_name is the preview name');
SELECT is((SELECT (v->>'enabled')::boolean FROM r), true,
  'preview: enabled is the table check (true for R1)');

-- ---------------------------------------------------------------------------
-- 30-33: early exit and the preview on a restaurant with no rule
-- ---------------------------------------------------------------------------
SELECT is(public.get_commission_lines('e8000000-0000-0000-0000-000000000002',
  '2026-12-01', '2026-12-07'),
  '{"enabled": false, "focus_connected": false, "focus_item_feed": false, "toast_connected": false, "lines": [],
    "totals": {"paid_cents": 0, "unmatched_cents": 0, "excluded_cents": 0, "unknown_login_cents": 0}}'::jsonb,
  'early exit: no rule gives the empty result');

TRUNCATE r;
INSERT INTO r
SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000002',
  '2026-12-01', '2026-12-07',
  '[{"item_name": "Pizza", "rate_type": "percent", "rate": 10}]'::jsonb);

SELECT is((SELECT (v->>'enabled')::boolean FROM r), false,
  'preview: enabled is false with no rule row');
SELECT is((SELECT x - 'business_date' FROM l),
  '{"pos_system": "focus", "pos_employee_id": "X1", "pos_employee_name": "XAN", "employee_id": null,
    "status": "unmatched", "item_name": "Pizza", "quantity": 1, "net_sales": 10.00,
    "commission_cents": 100}'::jsonb,
  'preview: no early exit, the lines are calculated');

-- focus_connected true, focus_item_feed false (daily-report path)
RESET ROLE;
INSERT INTO public.focus_connections (restaurant_id, store_id, username, password_encrypted, is_active, api_key)
VALUES ('e8000000-0000-0000-0000-000000000002', 'S2', 'gcl-user2', 'enc', true, NULL);
SET LOCAL ROLE authenticated;

SELECT is((SELECT jsonb_build_object('c', v->'focus_connected', 'f', v->'focus_item_feed')
             FROM (SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000002',
                     '2026-12-01', '2026-12-07') AS v) s),
  '{"c": true, "f": false}'::jsonb,
  'early exit keeps focus_connected true and focus_item_feed false for a daily-report connection');

RESET ROLE;
UPDATE public.focus_connections SET is_active = false
 WHERE restaurant_id = 'e8000000-0000-0000-0000-000000000001';
SET LOCAL ROLE authenticated;

SELECT is((SELECT jsonb_build_object('c', v->'focus_connected', 'f', v->'focus_item_feed')
             FROM (SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
                     '2026-12-01', '2026-12-07') AS v) s),
  '{"c": false, "f": false}'::jsonb,
  'an inactive connection gives focus_connected false and focus_item_feed false');

-- ---------------------------------------------------------------------------
-- 35-37: the span rule
-- ---------------------------------------------------------------------------
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-07', '2026-12-01') $$, '22023', NULL, 'p_end before p_start gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-09-01', '2026-12-03') $$, '22023', NULL, 'a span of 93 + 1 days gives 22023');
SELECT lives_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-09-01', '2026-12-02') $$, 'a span of 93 days is accepted');

-- ---------------------------------------------------------------------------
-- 38-48: p_preview_rules limits
-- ---------------------------------------------------------------------------
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07', '{"item_name": "Wings", "rate_type": "flat", "rate": 1}') $$,
  '22023', NULL, 'preview: an object (not an array) gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07', '[]') $$,
  '22023', NULL, 'preview: an empty array gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07',
  (SELECT jsonb_agg(jsonb_build_object('item_name', 'Item ' || g, 'rate_type', 'flat', 'rate', 1))
     FROM generate_series(1, 501) g)) $$,
  '22023', NULL, 'preview: 501 entries give 22023');
SELECT lives_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07',
  (SELECT jsonb_agg(jsonb_build_object('item_name', 'Item ' || g, 'rate_type', 'flat', 'rate', 1))
     FROM generate_series(1, 500) g)) $$,
  'preview: 500 entries are accepted');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07', '[{"rate_type": "flat", "rate": 1}]') $$,
  '22023', NULL, 'preview: a missing item_name gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07', '[{"item_name": "   ", "rate_type": "flat", "rate": 1}]') $$,
  '22023', NULL, 'preview: a blank item_name gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07', '[{"item_name": "Wings", "rate_type": "off", "rate": 0}]') $$,
  '22023', NULL, 'preview: rate_type off gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07', '[{"item_name": "Wings", "rate_type": "percent", "rate": 100.5}]') $$,
  '22023', NULL, 'preview: a percent over 100 gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07', '[{"item_name": "Wings", "rate_type": "flat", "rate": 0}]') $$,
  '22023', NULL, 'preview: a flat rate of 0 gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07', '[{"item_name": "Wings", "rate_type": "flat", "rate": "5"}]') $$,
  '22023', NULL, 'preview: a rate that is not a number gives 22023');
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07',
  '[{"item_name": "Wings", "rate_type": "flat", "rate": 1}, {"item_name": " wings ", "rate_type": "flat", "rate": 2}]') $$,
  '22023', NULL, 'preview: two entries with the same item key give 22023');

-- ---------------------------------------------------------------------------
-- Toast as a second POS. Restaurant R3 has Focus and Toast.
-- ---------------------------------------------------------------------------
RESET ROLE;
INSERT INTO public.restaurants (id, name) VALUES
  ('e8000000-0000-0000-0000-000000000003', 'Commission Lines Toast')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
INSERT INTO public.user_restaurants (user_id, restaurant_id, role) VALUES
  ('e8000000-0000-0000-0000-0000000000a1', 'e8000000-0000-0000-0000-000000000003', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO public.employees (id, restaurant_id, name, position, status, compensation_type, hourly_rate)
VALUES
  ('e8000000-0000-0000-0000-000000000023', 'e8000000-0000-0000-0000-000000000003', 'Dana Focus', 'Server', 'active', 'hourly', 1000),
  ('e8000000-0000-0000-0000-000000000024', 'e8000000-0000-0000-0000-000000000003', 'Eli Toast',  'Server', 'active', 'hourly', 1000);
INSERT INTO public.commission_rules (restaurant_id, item_name, rate_type, rate, effective_from) VALUES
  ('e8000000-0000-0000-0000-000000000003', 'Pie',  'flat',    4,  '2026-01-01'),
  ('e8000000-0000-0000-0000-000000000003', 'Cake', 'percent', 10, '2026-01-01'),
  ('e8000000-0000-0000-0000-000000000003', 'Tart', 'flat',    1,  '2026-01-01');
INSERT INTO public.pos_employee_links
  (restaurant_id, pos_system, pos_employee_id, pos_employee_name, employee_id, earns_commission, effective_from)
VALUES
  ('e8000000-0000-0000-0000-000000000003', 'focus', '17', 'FOCUS 17', 'e8000000-0000-0000-0000-000000000023', true, '-infinity'),
  ('e8000000-0000-0000-0000-000000000003', 'toast', '17', 'Toast 17', 'e8000000-0000-0000-0000-000000000024', true, '-infinity');
INSERT INTO public.focus_orders (restaurant_id, business_date, focus_check_id, is_voided) VALUES
  ('e8000000-0000-0000-0000-000000000003', '2026-12-01', 'F1', false);
INSERT INTO public.focus_order_items
  (restaurant_id, business_date, focus_check_id, item_key, name, price,
   parent_key, is_modifier, discount_amount, pos_employee_id, pos_employee_name)
VALUES
  ('e8000000-0000-0000-0000-000000000003', '2026-12-01', 'F1', 'i1', 'Pie', 10.00, NULL, false, 0, '17', 'FOCUS 17');
INSERT INTO public.toast_employees (restaurant_id, toast_employee_guid, display_name) VALUES
  ('e8000000-0000-0000-0000-000000000003', '17', 'Toast Seventeen');
INSERT INTO public.toast_orders
  (id, restaurant_id, toast_order_guid, toast_restaurant_guid, order_date, raw_json) VALUES
  ('e8000000-0000-0000-0000-0000000000d1', 'e8000000-0000-0000-0000-000000000003', 'T1', 'tr', '2026-12-01', '{"server": {"guid": "17"}}'),
  ('e8000000-0000-0000-0000-0000000000d2', 'e8000000-0000-0000-0000-000000000003', 'T2', 'tr', '2026-12-01', '{"server": {"guid": "17"}, "voided": true}'),
  ('e8000000-0000-0000-0000-0000000000d3', 'e8000000-0000-0000-0000-000000000003', 'T3', 'tr', '2026-12-01', '{}');
INSERT INTO public.toast_order_items
  (restaurant_id, toast_order_id, toast_order_guid, toast_item_guid, item_name, quantity, total_price, is_voided, discount_amount) VALUES
  -- Quantity 3, flat 4: 12.
  ('e8000000-0000-0000-0000-000000000003', 'e8000000-0000-0000-0000-0000000000d1', 'T1', 'g1', 'Pie',  3, 30.00, false, 0),
  -- Toast stores total_price net of the discount: net 15, percent 10: 1.50.
  ('e8000000-0000-0000-0000-000000000003', 'e8000000-0000-0000-0000-0000000000d1', 'T1', 'g2', 'Cake', 1, 15.00, false, 5),
  -- Voided item: out.
  ('e8000000-0000-0000-0000-000000000003', 'e8000000-0000-0000-0000-0000000000d1', 'T1', 'g3', 'Tart', 1, 10.00, true, 0),
  -- Voided order: out.
  ('e8000000-0000-0000-0000-000000000003', 'e8000000-0000-0000-0000-0000000000d2', 'T2', 'g1', 'Tart', 1, 10.00, false, 0),
  -- Order with no server: online, earns 0.
  ('e8000000-0000-0000-0000-000000000003', 'e8000000-0000-0000-0000-0000000000d3', 'T3', 'g1', 'Pie',  1, 10.00, false, 0);
INSERT INTO public.toast_connections
  (restaurant_id, client_id, client_secret_encrypted, toast_restaurant_guid, is_active)
VALUES ('e8000000-0000-0000-0000-000000000003', 'cid', 'enc', 'tr', true);

SET LOCAL ROLE authenticated;
CREATE TEMP TABLE r3 (v jsonb);
GRANT ALL ON r3 TO authenticated;
INSERT INTO r3 SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000003', '2026-12-01', '2026-12-07');
CREATE TEMP VIEW l3 AS SELECT x FROM r3, jsonb_array_elements(r3.v->'lines') x;

SELECT is((SELECT (v->>'toast_connected')::boolean FROM r3), true, 'toast_connected is true with an active Toast connection');
SELECT is((SELECT (v->>'toast_connected')::boolean FROM r), false, 'toast_connected is false with no Toast connection');
SELECT is((SELECT count(*)::int FROM l3 WHERE x->>'item_name' = 'Pie' AND x->>'pos_employee_id' = '17'), 2,
  'Focus 17 and Toast 17 give two Pie rows');
SELECT is((SELECT x->>'employee_id' FROM l3 WHERE x->>'pos_system' = 'focus'),
  'e8000000-0000-0000-0000-000000000023', 'the Focus row goes to its own employee');
SELECT is((SELECT x->>'employee_id' FROM l3 WHERE x->>'pos_system' = 'toast' AND x->>'item_name' = 'Pie' AND x->>'pos_employee_id' = '17'),
  'e8000000-0000-0000-0000-000000000024', 'the Toast row goes to its own employee');
SELECT is((SELECT (x->>'commission_cents')::int FROM l3 WHERE x->>'pos_system' = 'toast' AND x->>'item_name' = 'Pie' AND x->>'pos_employee_id' = '17'),
  1200, 'a Toast item with quantity 3 and a flat rate of 4 earns 12');
SELECT is((SELECT (x->>'commission_cents')::int FROM l3 WHERE x->>'item_name' = 'Cake'),
  150, 'a Toast item with a discount and a percent rule earns 1.50');
SELECT is((SELECT count(*)::int FROM l3 WHERE x->>'item_name' = 'Tart'), 0,
  'a voided Toast item and an item on a voided order give no row');
SELECT is((SELECT jsonb_build_object('s', x->'status', 'c', x->'commission_cents')
             FROM l3 WHERE x->>'pos_system' = 'toast' AND x->'pos_employee_id' = 'null'::jsonb),
  '{"s": "online", "c": 0}'::jsonb, 'a Toast line with no server has status online and earns 0');
SELECT is((SELECT v->'totals'->>'unknown_login_cents' FROM r3), '0',
  'an online line is not in unknown_login_cents');

-- ---------------------------------------------------------------------------
-- 49-50: 42501 (checked before the span rule)
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claims',
  '{"sub":"e8000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-07', '2026-12-01') $$, '42501', NULL,
  'a chef without view:payroll gets 42501, before the span check');

SELECT set_config('request.jwt.claims',
  '{"sub":"e8000000-0000-0000-0000-0000000000a3","role":"authenticated"}', true);
SELECT throws_ok($$ SELECT public.get_commission_lines('e8000000-0000-0000-0000-000000000001',
  '2026-12-01', '2026-12-07') $$, '42501', NULL,
  'an owner of another restaurant gets 42501');

SELECT * FROM finish();
ROLLBACK;
