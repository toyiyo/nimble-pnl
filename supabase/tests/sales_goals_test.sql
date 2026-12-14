-- ============================================================================
-- sales_goals_test.sql
--
-- Coverage for 20261213120100_sales_goals.sql.
-- Part A: the table CHECKs, the sales_goals_guard trigger, and RLS.
-- Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md
-- sections 5.1, 5.2, 8.2, and 11.
-- ============================================================================
BEGIN;
SELECT plan(46);

-- ----------------------------------------------------------------------------
-- Fixture: restaurant A with a legacy owner, manager, chef, and staff.
-- Restaurant B with its own owner. Legacy roles (role_id NULL).
-- ----------------------------------------------------------------------------
INSERT INTO public.restaurants (id, name, subscription_tier, subscription_status) VALUES
  ('5a1e0000-0000-0000-0000-0000000000a1', 'Sales Goals Test A', 'pro', 'active'),
  ('5a1e0000-0000-0000-0000-0000000000b1', 'Sales Goals Test B', 'pro', 'active')
ON CONFLICT (id) DO UPDATE SET subscription_tier = 'pro', subscription_status = 'active';

INSERT INTO auth.users (id, email) VALUES
  ('5a1e0000-0000-0000-0000-000000000001', 'sales-goals-owner-a@example.com'),
  ('5a1e0000-0000-0000-0000-000000000002', 'sales-goals-manager-a@example.com'),
  ('5a1e0000-0000-0000-0000-000000000003', 'sales-goals-chef-a@example.com'),
  ('5a1e0000-0000-0000-0000-000000000004', 'sales-goals-staff-a@example.com'),
  ('5a1e0000-0000-0000-0000-000000000005', 'sales-goals-owner-b@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_restaurants (user_id, restaurant_id, role, role_id) VALUES
  ('5a1e0000-0000-0000-0000-000000000001', '5a1e0000-0000-0000-0000-0000000000a1', 'owner', NULL),
  ('5a1e0000-0000-0000-0000-000000000002', '5a1e0000-0000-0000-0000-0000000000a1', 'manager', NULL),
  ('5a1e0000-0000-0000-0000-000000000003', '5a1e0000-0000-0000-0000-0000000000a1', 'chef', NULL),
  ('5a1e0000-0000-0000-0000-000000000004', '5a1e0000-0000-0000-0000-0000000000a1', 'staff', NULL),
  ('5a1e0000-0000-0000-0000-000000000005', '5a1e0000-0000-0000-0000-0000000000b1', 'owner', NULL)
ON CONFLICT (user_id, restaurant_id) DO UPDATE
  SET role = EXCLUDED.role, role_id = EXCLUDED.role_id;

-- ----------------------------------------------------------------------------
-- 1. Table shape: RLS is on, no DELETE policy, anon has no grants.
-- ----------------------------------------------------------------------------
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.sales_goals'::regclass),
  'RLS is enabled on public.sales_goals'
);

SELECT is(
  (SELECT count(*)::int FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'sales_goals' AND cmd IN ('DELETE', 'ALL')),
  0,
  'sales_goals has no DELETE policy and no ALL policy'
);

SELECT ok(
  NOT has_table_privilege('anon', 'public.sales_goals', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.sales_goals', 'INSERT')
  AND NOT has_table_privilege('anon', 'public.sales_goals', 'UPDATE')
  AND NOT has_table_privilege('anon', 'public.sales_goals', 'DELETE'),
  'anon has no privilege on sales_goals'
);

-- ----------------------------------------------------------------------------
-- 2. CHECK constraints (as postgres, so RLS does not apply).
-- ----------------------------------------------------------------------------
SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', '   ', ARRAY['Burger'], 'units', 10, 'week')$$,
  '23514', NULL, 'a blank name is rejected'
);

SELECT throws_ok(
  format($$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', %L, ARRAY['Burger'], 'units', 10, 'week')$$,
    repeat('x', 81)),
  '23514', NULL, 'a name of 81 characters is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Empty list', ARRAY[]::text[], 'units', 10, 'week')$$,
  '23514', NULL, 'an empty item list is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Too many',
            (SELECT array_agg('Item ' || g) FROM generate_series(1, 51) g), 'units', 10, 'week')$$,
  '23514', NULL, 'an item list of 51 names is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Null item', ARRAY['Burger', NULL], 'units', 10, 'week')$$,
  '23514', NULL, 'a NULL item name is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Zero', ARRAY['Burger'], 'units', 0, 'week')$$,
  '23514', NULL, 'a target of 0 is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Negative', ARRAY['Burger'], 'units', -5, 'week')$$,
  '23514', NULL, 'a negative target is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Over 100', ARRAY['Burger'], 'percent', 100.01, 'week')$$,
  '23514', NULL, 'a percent target above 100 is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Bad type', ARRAY['Burger'], 'dollars', 10, 'week')$$,
  '23514', NULL, 'an unknown target_type is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Bad period', ARRAY['Burger'], 'units', 10, 'day')$$,
  '23514', NULL, 'an unknown period is rejected'
);

SELECT lives_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Percent 100', ARRAY['Burger'], 'percent', 100, 'month')$$,
  'a percent target of exactly 100 is accepted'
);

SELECT lives_ok(
  format($$INSERT INTO public.sales_goals (restaurant_id, name, item_names, pos_system, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', %L,
            (SELECT array_agg('Item ' || g) FROM generate_series(1, 50) g), 'some_new_pos', 'units', 1000000, 'week')$$,
    repeat('y', 80)),
  'a name of 80 characters, 50 items, and any pos_system text are accepted'
);

-- ----------------------------------------------------------------------------
-- 3. Guard trigger and RLS, as authenticated users.
-- ----------------------------------------------------------------------------
SET LOCAL ROLE authenticated;

-- Owner A creates a goal and tries to forge created_by.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT lives_ok(
  $$INSERT INTO public.sales_goals (id, restaurant_id, name, item_names, target_type, target_value, period, created_by)
    VALUES ('5a1e0000-0000-0000-0000-00000000c001', '5a1e0000-0000-0000-0000-0000000000a1',
            'Wings', ARRAY['Wings 6pc', 'Wings 12pc'], 'units', 40, 'week',
            '5a1e0000-0000-0000-0000-000000000005')$$,
  'owner A inserts a goal'
);

SELECT is(
  (SELECT created_by FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001'),
  '5a1e0000-0000-0000-0000-000000000001'::uuid,
  'insert: created_by is auth.uid(), not the value the client sent'
);

-- Owner A tries to move the goal and rewrite its history.
UPDATE public.sales_goals
   SET restaurant_id = '5a1e0000-0000-0000-0000-0000000000b1',
       created_by    = '5a1e0000-0000-0000-0000-000000000005',
       created_at    = '2020-01-01 00:00:00+00',
       name          = 'Wings renamed'
 WHERE id = '5a1e0000-0000-0000-0000-00000000c001';

SELECT is(
  (SELECT restaurant_id || '|' || created_by || '|' || name
     FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001'),
  '5a1e0000-0000-0000-0000-0000000000a1|5a1e0000-0000-0000-0000-000000000001|Wings renamed',
  'update: restaurant_id and created_by stay, the name changes'
);

SELECT ok(
  (SELECT created_at <> '2020-01-01 00:00:00+00'::timestamptz
     FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001'),
  'update: created_at stays'
);

-- updated_at moves on an edit. Set an old value with the trigger off first,
-- because now() does not change inside one transaction.
RESET ROLE;
ALTER TABLE public.sales_goals DISABLE TRIGGER sales_goals_guard;
UPDATE public.sales_goals SET updated_at = '2020-01-01 00:00:00+00'
 WHERE id = '5a1e0000-0000-0000-0000-00000000c001';
ALTER TABLE public.sales_goals ENABLE TRIGGER sales_goals_guard;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- A stale version check (TLA+ guard) changes 0 rows.
WITH u AS (
  UPDATE public.sales_goals SET target_value = 41
   WHERE id = '5a1e0000-0000-0000-0000-00000000c001'
     AND is_active
     AND updated_at = '2019-06-01 00:00:00+00'
  RETURNING 1
)
SELECT is(count(*)::int, 0, 'an UPDATE with a stale updated_at in WHERE changes 0 rows') FROM u;

-- The current version check changes 1 row.
WITH u AS (
  UPDATE public.sales_goals SET target_value = 42
   WHERE id = '5a1e0000-0000-0000-0000-00000000c001'
     AND is_active
     AND updated_at = '2020-01-01 00:00:00+00'
  RETURNING 1
)
SELECT is(count(*)::int, 1, 'an UPDATE with the current updated_at in WHERE changes 1 row') FROM u;

SELECT is(
  (SELECT updated_at FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001'),
  now(),
  'an edit moves updated_at to now()'
);

-- The same version again is now stale.
WITH u AS (
  UPDATE public.sales_goals SET target_value = 43
   WHERE id = '5a1e0000-0000-0000-0000-00000000c001'
     AND is_active
     AND updated_at = '2020-01-01 00:00:00+00'
  RETURNING 1
)
SELECT is(count(*)::int, 0, 'a second save with the old updated_at changes 0 rows') FROM u;

-- An archive moves updated_at too.
INSERT INTO public.sales_goals (id, restaurant_id, name, item_names, target_type, target_value, period)
VALUES ('5a1e0000-0000-0000-0000-00000000c002', '5a1e0000-0000-0000-0000-0000000000a1',
        'Fries share', ARRAY['Fries'], 'percent', 30, 'month');

RESET ROLE;
ALTER TABLE public.sales_goals DISABLE TRIGGER sales_goals_guard;
UPDATE public.sales_goals SET updated_at = '2020-01-01 00:00:00+00'
 WHERE id = '5a1e0000-0000-0000-0000-00000000c002';
ALTER TABLE public.sales_goals ENABLE TRIGGER sales_goals_guard;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000001","role":"authenticated"}', true);

UPDATE public.sales_goals SET is_active = false
 WHERE id = '5a1e0000-0000-0000-0000-00000000c002';

SELECT is(
  (SELECT updated_at FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c002'),
  now(),
  'an archive moves updated_at to now()'
);

-- An edit of an archived goal with the is_active guard changes 0 rows.
WITH u AS (
  UPDATE public.sales_goals SET target_value = 35
   WHERE id = '5a1e0000-0000-0000-0000-00000000c002'
     AND is_active
     AND updated_at = now()
  RETURNING 1
)
SELECT is(count(*)::int, 0, 'an edit of an archived goal with the is_active guard changes 0 rows') FROM u;

-- ----------------------------------------------------------------------------
-- 4. RLS per role.
-- ----------------------------------------------------------------------------
-- Owner A: sees all 4 goals of restaurant A (2 rows from part 2, c001, archived c002).
SELECT is(
  (SELECT count(*)::int FROM public.sales_goals
    WHERE restaurant_id = '5a1e0000-0000-0000-0000-0000000000a1'),
  4,
  'owner A sees the goals of restaurant A'
);

-- Owner A: no DELETE.
WITH d AS (
  DELETE FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001' RETURNING 1
)
SELECT is(count(*)::int, 0, 'owner A cannot delete a goal') FROM d;

-- Manager A: insert and update.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000002","role":"authenticated"}', true);

SELECT lives_ok(
  $$INSERT INTO public.sales_goals (id, restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-00000000c003', '5a1e0000-0000-0000-0000-0000000000a1',
            'Desserts', ARRAY['Cheesecake'], 'units', 20, 'week')$$,
  'manager A inserts a goal'
);

WITH u AS (
  UPDATE public.sales_goals SET target_value = 25
   WHERE id = '5a1e0000-0000-0000-0000-00000000c001'
  RETURNING 1
)
SELECT is(count(*)::int, 1, 'manager A updates a goal') FROM u;

WITH d AS (
  DELETE FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c003' RETURNING 1
)
SELECT is(count(*)::int, 0, 'manager A cannot delete a goal') FROM d;

-- Chef A: select only.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000003","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.sales_goals
    WHERE restaurant_id = '5a1e0000-0000-0000-0000-0000000000a1'),
  5,
  'chef A sees the goals of restaurant A'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Chef goal', ARRAY['Soup'], 'units', 5, 'week')$$,
  '42501', NULL, 'chef A cannot insert a goal'
);

WITH u AS (
  UPDATE public.sales_goals SET target_value = 99
   WHERE id = '5a1e0000-0000-0000-0000-00000000c001'
  RETURNING 1
)
SELECT is(count(*)::int, 0, 'chef A cannot update a goal') FROM u;

WITH d AS (
  DELETE FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001' RETURNING 1
)
SELECT is(count(*)::int, 0, 'chef A cannot delete a goal') FROM d;

-- Staff A: nothing.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000004","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.sales_goals
    WHERE restaurant_id = '5a1e0000-0000-0000-0000-0000000000a1'),
  0,
  'staff A sees no goals'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Staff goal', ARRAY['Soup'], 'units', 5, 'week')$$,
  '42501', NULL, 'staff A cannot insert a goal'
);

WITH u AS (
  UPDATE public.sales_goals SET target_value = 99
   WHERE id = '5a1e0000-0000-0000-0000-00000000c001'
  RETURNING 1
)
SELECT is(count(*)::int, 0, 'staff A cannot update a goal') FROM u;

-- Owner B: nothing in restaurant A.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000005","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.sales_goals
    WHERE restaurant_id = '5a1e0000-0000-0000-0000-0000000000a1'),
  0,
  'owner B sees no goals of restaurant A'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Cross goal', ARRAY['Soup'], 'units', 5, 'week')$$,
  '42501', NULL, 'owner B cannot insert a goal into restaurant A'
);

WITH u AS (
  UPDATE public.sales_goals SET target_value = 99
   WHERE id = '5a1e0000-0000-0000-0000-00000000c001'
  RETURNING 1
)
SELECT is(count(*)::int, 0, 'owner B cannot update a goal of restaurant A') FROM u;

SELECT lives_ok(
  $$INSERT INTO public.sales_goals (id, restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-00000000c004', '5a1e0000-0000-0000-0000-0000000000b1',
            'B goal', ARRAY['Tacos'], 'units', 15, 'week')$$,
  'owner B inserts a goal into restaurant B'
);

-- Owner B cannot move a B goal into restaurant A (the trigger keeps restaurant_id).
UPDATE public.sales_goals SET restaurant_id = '5a1e0000-0000-0000-0000-0000000000a1'
 WHERE id = '5a1e0000-0000-0000-0000-00000000c004';

RESET ROLE;

SELECT is(
  (SELECT restaurant_id FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c004'),
  '5a1e0000-0000-0000-0000-0000000000b1'::uuid,
  'owner B cannot move a goal into restaurant A'
);

SELECT is(
  (SELECT target_value FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001'),
  25.00::numeric,
  'goal c001 holds the manager value; chef, staff, and owner B changed nothing'
);

SELECT is(
  (SELECT count(*)::int FROM public.sales_goals
    WHERE id IN ('5a1e0000-0000-0000-0000-00000000c001', '5a1e0000-0000-0000-0000-00000000c003')),
  2,
  'no DELETE attempt removed a goal'
);

-- Anon: nothing.
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);

SELECT throws_ok(
  $$SELECT count(*) FROM public.sales_goals$$,
  '42501', NULL, 'anon cannot select sales_goals'
);

SELECT throws_ok(
  $$INSERT INTO public.sales_goals (restaurant_id, name, item_names, target_type, target_value, period)
    VALUES ('5a1e0000-0000-0000-0000-0000000000a1', 'Anon goal', ARRAY['Soup'], 'units', 5, 'week')$$,
  '42501', NULL, 'anon cannot insert a goal'
);

RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
