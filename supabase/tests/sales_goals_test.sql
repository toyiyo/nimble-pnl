-- ============================================================================
-- sales_goals_test.sql
--
-- Coverage for 20261213120100_sales_goals.sql.
-- Part A: the table CHECKs, the sales_goals_guard trigger, and RLS.
-- Part B: get_sales_goal_progress and _sales_goal_local_today.
-- Part C: get_sales_goal_item_options.
-- Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md
-- sections 5.1, 5.2, 7.1, 8.2, and 11.
-- ============================================================================
BEGIN;
SELECT plan(121);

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
    WHERE schemaname = 'public' AND tablename = 'sales_goals' AND permissive = 'PERMISSIVE' AND cmd IN ('DELETE', 'ALL')),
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

-- Owner A creates a goal and tries to forge created_by and the timestamps.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT lives_ok(
  $$INSERT INTO public.sales_goals (id, restaurant_id, name, item_names, target_type, target_value, period, created_by,
                                    created_at, updated_at)
    VALUES ('5a1e0000-0000-0000-0000-00000000c001', '5a1e0000-0000-0000-0000-0000000000a1',
            'Wings', ARRAY['Wings 6pc', 'Wings 12pc'], 'units', 40, 'week',
            '5a1e0000-0000-0000-0000-000000000005',
            '2020-01-01 00:00:00+00', '2020-01-01 00:00:00+00')$$,
  'owner A inserts a goal'
);

SELECT is(
  (SELECT created_by FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001'),
  '5a1e0000-0000-0000-0000-000000000001'::uuid,
  'insert: created_by is auth.uid(), not the value the client sent'
);

SELECT ok(
  (SELECT created_at = now() AND updated_at = now()
     FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001'),
  'insert: created_at and updated_at are now(), not the values the client sent'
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

-- ----------------------------------------------------------------------------
-- 4b. Author delete. The FK action ON DELETE SET NULL clears created_by.
--     A client cannot clear created_by while the author exists.
-- ----------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000001","role":"authenticated"}', true);

UPDATE public.sales_goals SET created_by = NULL
 WHERE id = '5a1e0000-0000-0000-0000-00000000c001';

SELECT is(
  (SELECT created_by FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000c001'),
  '5a1e0000-0000-0000-0000-000000000001'::uuid,
  'a client cannot clear created_by while the author exists'
);

RESET ROLE;

INSERT INTO auth.users (id, email) VALUES
  ('5a1e0000-0000-0000-0000-000000000006', 'sales-goals-gone-author@example.com')
ON CONFLICT (id) DO NOTHING;
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000006","role":"authenticated"}', true);

INSERT INTO public.sales_goals (id, restaurant_id, name, item_names, target_type, target_value, period, is_active)
VALUES
  ('5a1e0000-0000-0000-0000-00000000c0a1', '5a1e0000-0000-0000-0000-0000000000a1',
   'Gone author active', ARRAY['Soup'], 'units', 5, 'week', true),
  ('5a1e0000-0000-0000-0000-00000000c0a2', '5a1e0000-0000-0000-0000-0000000000a1',
   'Gone author archived', ARRAY['Soup'], 'units', 5, 'week', false);

SELECT is(
  (SELECT count(*)::int FROM public.sales_goals
    WHERE created_by = '5a1e0000-0000-0000-0000-000000000006'),
  2,
  'author delete fixture: two goals have the author'
);

DELETE FROM auth.users WHERE id = '5a1e0000-0000-0000-0000-000000000006';

SELECT is(
  (SELECT count(*)::int FROM public.sales_goals
    WHERE id IN ('5a1e0000-0000-0000-0000-00000000c0a1', '5a1e0000-0000-0000-0000-00000000c0a2')
      AND created_by IS NULL),
  2,
  'an author delete sets created_by to NULL on active and archived goals'
);

DELETE FROM public.sales_goals
 WHERE id IN ('5a1e0000-0000-0000-0000-00000000c0a1', '5a1e0000-0000-0000-0000-00000000c0a2');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);

-- ============================================================================
-- Part B: get_sales_goal_progress (design section 7.1).
-- Dates are relative to the restaurant "today" in America/Chicago:
--   sg_today() = today, sg_week() = the Monday of this ISO week,
--   sg_month() = the first day of this month.
-- ============================================================================
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);

CREATE FUNCTION public.sg_today() RETURNS date
LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'America/Chicago')::date $$;
CREATE FUNCTION public.sg_week() RETURNS date
LANGUAGE sql STABLE AS $$ SELECT date_trunc('week', public.sg_today()::timestamp)::date $$;
CREATE FUNCTION public.sg_month() RETURNS date
LANGUAGE sql STABLE AS $$ SELECT date_trunc('month', public.sg_today()::timestamp)::date $$;

-- The RPC results. Each call stores its result under a key.
CREATE TEMP TABLE sg_res (k text PRIMARY KEY, v jsonb);
GRANT ALL ON sg_res TO authenticated;

CREATE FUNCTION public.sg_goal(p_key text, p_name text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT g FROM sg_res r, jsonb_array_elements(r.v -> 'goals') g
   WHERE r.k = p_key AND g ->> 'name' = p_name
$$;

-- Start Part B with no goals in restaurants A and B.
DELETE FROM public.sales_goals
 WHERE restaurant_id IN ('5a1e0000-0000-0000-0000-0000000000a1', '5a1e0000-0000-0000-0000-0000000000b1');
UPDATE public.restaurants SET timezone = 'America/Chicago'
 WHERE id = '5a1e0000-0000-0000-0000-0000000000a1';

-- Goals of restaurant A. created_at sets the output order. The guard trigger
-- sets created_at to now() on INSERT, so it is off for this fixture.
ALTER TABLE public.sales_goals DISABLE TRIGGER sales_goals_guard;
INSERT INTO public.sales_goals
  (id, restaurant_id, name, item_names, pos_system, target_type, target_value, period, is_active, created_at)
VALUES
  ('5a1e0000-0000-0000-0000-00000000d001', '5a1e0000-0000-0000-0000-0000000000a1', 'Burger units',      ARRAY['Burger'],          NULL,     'units',   5,     'week',  true,  now() - interval '10 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d002', '5a1e0000-0000-0000-0000-0000000000a1', 'Burger units high', ARRAY['Burger'],          NULL,     'units',   5.01,  'week',  true,  now() - interval '9 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d003', '5a1e0000-0000-0000-0000-0000000000a1', 'Burger share',      ARRAY['Burger'],          'square', 'percent', 37.5,  'week',  true,  now() - interval '8 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d004', '5a1e0000-0000-0000-0000-0000000000a1', 'Burger share high', ARRAY['Burger'],          'square', 'percent', 37.51, 'week',  true,  now() - interval '7 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d005', '5a1e0000-0000-0000-0000-0000000000a1', 'Combo',             ARRAY['Burger', 'Fries', 'Burger'], NULL,     'units',   10,    'week',  true,  now() - interval '6 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d006', '5a1e0000-0000-0000-0000-0000000000a1', 'Toast burger',      ARRAY['Burger'],          'toast',  'units',   3,     'week',  true,  now() - interval '5 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d007', '5a1e0000-0000-0000-0000-0000000000a1', 'Water',             ARRAY['Water'],           NULL,     'units',   1,     'week',  true,  now() - interval '4 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d008', '5a1e0000-0000-0000-0000-0000000000a1', 'Clover share',      ARRAY['Burger'],          'clover', 'percent', 10,    'week',  true,  now() - interval '3 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d009', '5a1e0000-0000-0000-0000-0000000000a1', 'Pie month',         ARRAY['Pie'],             'revel',  'units',   4,     'month', true,  now() - interval '2 minutes'),
  ('5a1e0000-0000-0000-0000-00000000d010', '5a1e0000-0000-0000-0000-0000000000a1', 'Archived',          ARRAY['Burger'],          NULL,     'units',   1,     'week',  false, now() - interval '1 minute');
ALTER TABLE public.sales_goals ENABLE TRIGGER sales_goals_guard;

-- quantity is NOT NULL today. Drop the constraint in this transaction only,
-- so the test proves that SUM(COALESCE(quantity, 0)) gives 0 for NULL rows.
ALTER TABLE public.unified_sales ALTER COLUMN quantity DROP NOT NULL;

-- Sales of restaurant A.
-- Week goals use Burger, Fries, and Water on square and toast.
-- The month goal uses Pie and Cake on revel only, so the two sets do not mix.
INSERT INTO public.unified_sales
  (id, restaurant_id, pos_system, external_order_id, external_item_id, item_name,
   quantity, unit_price, total_price, sale_date, item_type, adjustment_type, parent_sale_id, is_split)
VALUES
  -- This week (Monday): square Burger 3 (a split base row: it counts).
  ('5a1e0000-0000-0000-0000-00000000e001', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o1', 'sg-l1',  'Burger', 3,    10, 30, public.sg_week(),     'sale',     NULL,       NULL, true),
  ('5a1e0000-0000-0000-0000-00000000e002', '5a1e0000-0000-0000-0000-0000000000a1', 'toast',  'sg-o2', 'sg-l2',  'Burger', 2,    10, 20, public.sg_week(),     'sale',     NULL,       NULL, false),
  ('5a1e0000-0000-0000-0000-00000000e003', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o3', 'sg-l3',  'Fries',  4,    3,  12, public.sg_week(),     'sale',     NULL,       NULL, false),
  -- NULL item_type: counted.
  ('5a1e0000-0000-0000-0000-00000000e004', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o4', 'sg-l4',  'Fries',  1,    3,  3,  public.sg_week(),     NULL,       NULL,       NULL, false),
  -- NULL quantity: counted as 0.
  ('5a1e0000-0000-0000-0000-00000000e005', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o5', 'sg-l5',  'Water',  NULL, 1,  1,  public.sg_week(),     'sale',     NULL,       NULL, false),
  ('5a1e0000-0000-0000-0000-00000000e006', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o6', 'sg-l6',  'Water',  NULL, 1,  1,  public.sg_week(),     'sale',     NULL,       NULL, false),
  -- Adjustment row: not counted.
  ('5a1e0000-0000-0000-0000-00000000e008', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o8', 'sg-l8',  'Burger', 50,   1,  50, public.sg_week(),     'sale',     'discount', NULL, false),
  -- tip row: not counted.
  ('5a1e0000-0000-0000-0000-00000000e009', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o9', 'sg-l9',  'Burger', 70,   1,  70, public.sg_week(),     'tip',      NULL,       NULL, false),
  -- Last week (Sunday): square Burger 7. ISO week: it is in the previous week.
  ('5a1e0000-0000-0000-0000-00000000e010', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o10', 'sg-l10', 'Burger', 7,   10, 70, public.sg_week() - 1, 'sale',     NULL,       NULL, false),
  -- Month rows on revel: first day of this month, and the last day of last month.
  ('5a1e0000-0000-0000-0000-00000000e011', '5a1e0000-0000-0000-0000-0000000000a1', 'revel',  'sg-o11', 'sg-l11', 'Pie',    4,   5,  20, public.sg_month(),     'sale',     NULL,       NULL, false),
  ('5a1e0000-0000-0000-0000-00000000e012', '5a1e0000-0000-0000-0000-0000000000a1', 'revel',  'sg-o12', 'sg-l12', 'Cake',   6,   5,  30, public.sg_month(),     'sale',     NULL,       NULL, false),
  ('5a1e0000-0000-0000-0000-00000000e013', '5a1e0000-0000-0000-0000-0000000000a1', 'revel',  'sg-o13', 'sg-l13', 'Pie',    9,   5,  45, public.sg_month() - 1, 'sale',     NULL,       NULL, false);

-- Split child of e001: not counted.
INSERT INTO public.unified_sales
  (id, restaurant_id, pos_system, external_order_id, external_item_id, item_name,
   quantity, unit_price, total_price, sale_date, item_type, adjustment_type, parent_sale_id, is_split)
VALUES
  ('5a1e0000-0000-0000-0000-00000000e007', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o1', 'sg-l1-a', 'Burger', 100, 1, 100, public.sg_week(), 'sale', NULL,
   '5a1e0000-0000-0000-0000-00000000e001', false);

-- ----------------------------------------------------------------------------
-- 6. Function shape and privileges.
-- ----------------------------------------------------------------------------
SELECT has_function('public', 'get_sales_goal_progress', ARRAY['uuid', 'integer'],
  'get_sales_goal_progress(uuid, integer) exists');

SELECT ok(
  NOT has_function_privilege('anon', 'public.get_sales_goal_progress(uuid, integer)', 'EXECUTE'),
  'anon has no EXECUTE on get_sales_goal_progress'
);

SELECT ok(
  has_function_privilege('authenticated', 'public.get_sales_goal_progress(uuid, integer)', 'EXECUTE'),
  'authenticated has EXECUTE on get_sales_goal_progress'
);

SELECT ok(
  NOT has_function_privilege('authenticated', 'public._sales_goal_local_today(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public._sales_goal_local_today(uuid)', 'EXECUTE'),
  'authenticated and anon have no EXECUTE on _sales_goal_local_today'
);

-- ----------------------------------------------------------------------------
-- 7. The calls.
-- ----------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000001","role":"authenticated"}', true);

INSERT INTO sg_res VALUES ('p6', public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1'));
INSERT INTO sg_res VALUES ('p3', public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1', 3));

SELECT throws_ok(
  $$SELECT public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000b1')$$,
  '42501', NULL, 'owner A cannot read the progress of restaurant B'
);

SELECT throws_ok(
  $$SELECT public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1', 0)$$,
  '22023', NULL, 'p_periods 0 raises 22023'
);

SELECT throws_ok(
  $$SELECT public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1', 13)$$,
  '22023', NULL, 'p_periods 13 raises 22023'
);

-- Chef A can read (view:goals).
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000003","role":"authenticated"}', true);
INSERT INTO sg_res VALUES ('chef', public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1'));

-- Staff A cannot read.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000004","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1')$$,
  '42501', NULL, 'staff A cannot read goal progress'
);

-- Owner B: restaurant B has no goals.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000005","role":"authenticated"}', true);
INSERT INTO sg_res VALUES ('empty', public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000b1'));

-- Time zone fallback: '' and an invalid zone use America/Chicago.
RESET ROLE;
UPDATE public.restaurants SET timezone = '' WHERE id = '5a1e0000-0000-0000-0000-0000000000a1';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000001","role":"authenticated"}', true);
INSERT INTO sg_res VALUES ('tz_empty', public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1', 1));

RESET ROLE;
UPDATE public.restaurants SET timezone = 'Not/AZone' WHERE id = '5a1e0000-0000-0000-0000-0000000000a1';
SET LOCAL ROLE authenticated;
INSERT INTO sg_res VALUES ('tz_bad', public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1', 1));

RESET ROLE;
UPDATE public.restaurants SET timezone = 'Pacific/Kiritimati' WHERE id = '5a1e0000-0000-0000-0000-0000000000a1';
SET LOCAL ROLE authenticated;
INSERT INTO sg_res VALUES ('tz_kiri', public.get_sales_goal_progress('5a1e0000-0000-0000-0000-0000000000a1', 1));

RESET ROLE;
UPDATE public.restaurants SET timezone = 'America/Chicago' WHERE id = '5a1e0000-0000-0000-0000-0000000000a1';

-- ----------------------------------------------------------------------------
-- 8. Result shape.
-- ----------------------------------------------------------------------------
SELECT is(
  (SELECT (v ->> 'today')::date FROM sg_res WHERE k = 'p6'),
  public.sg_today(),
  'today is the restaurant local date'
);

SELECT is(
  (SELECT array_agg(g ->> 'name' ORDER BY ord) FROM sg_res r,
     jsonb_array_elements(r.v -> 'goals') WITH ORDINALITY AS e(g, ord) WHERE r.k = 'p6'),
  ARRAY['Burger units', 'Burger units high', 'Burger share', 'Burger share high', 'Combo',
        'Toast burger', 'Water', 'Clover share', 'Pie month'],
  'active goals only, sorted by created_at; the archived goal is not returned'
);

SELECT is(
  (SELECT count(*)::int FROM sg_res r, jsonb_array_elements(r.v -> 'goals') g
    WHERE r.k = 'p6' AND (g ->> 'updated_at') IS NOT NULL AND (g ->> 'id') IS NOT NULL),
  9,
  'each goal has id and updated_at'
);

SELECT is(
  (SELECT (g ->> 'updated_at')::timestamptz FROM sg_res r, jsonb_array_elements(r.v -> 'goals') g
    WHERE r.k = 'p6' AND g ->> 'id' = '5a1e0000-0000-0000-0000-00000000d001'),
  (SELECT updated_at FROM public.sales_goals WHERE id = '5a1e0000-0000-0000-0000-00000000d001'),
  'updated_at is the exact stored value'
);

SELECT is(
  (SELECT count(*)::int FROM sg_res r, jsonb_array_elements(r.v -> 'goals') g
    WHERE r.k = 'p6' AND jsonb_array_length(g -> 'periods') = 6),
  9,
  'the default p_periods gives 6 periods for each goal'
);

SELECT is(
  (SELECT count(*)::int FROM sg_res r, jsonb_array_elements(r.v -> 'goals') g
    WHERE r.k = 'p3' AND jsonb_array_length(g -> 'periods') = 3),
  9,
  'p_periods 3 gives 3 periods for each goal'
);

SELECT ok(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'is_current')::boolean
  AND NOT (public.sg_goal('p6', 'Burger units') -> 'periods' -> 1 ->> 'is_current')::boolean,
  'periods[0] is the current period; periods[1] is not'
);

-- ----------------------------------------------------------------------------
-- 9. Week math.
-- ----------------------------------------------------------------------------
SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'start')::date,
  public.sg_week(),
  'a week period starts on Monday'
);

SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'end')::date,
  public.sg_week() + 6,
  'a week period ends on Sunday'
);

SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 1 ->> 'start')::date,
  public.sg_week() - 7,
  'periods[1] is the previous week'
);

SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'units')::numeric,
  5::numeric,
  'units goal: 3 square + 2 toast; the split child, adjustment, and tip rows do not count'
);

SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 1 ->> 'units')::numeric,
  7::numeric,
  'the Sunday sale counts in the previous ISO week, not the current one'
);

SELECT ok(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'met')::boolean,
  'units goal: units = target gives met = true'
);

SELECT ok(
  NOT (public.sg_goal('p6', 'Burger units high') -> 'periods' -> 0 ->> 'met')::boolean,
  'units goal: units 5 and target 5.01 gives met = false'
);

SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'target_units')::numeric,
  5::numeric,
  'units goal: target_units is target_value'
);

SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'days_elapsed')::int,
  public.sg_today() - public.sg_week(),
  'days_elapsed counts the days before today'
);

SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'days_total')::int,
  7,
  'a week has days_total 7'
);

SELECT is(
  (public.sg_goal('p6', 'Burger units') -> 'periods' -> 0 ->> 'expected_units')::numeric,
  round(5 * (public.sg_today() - public.sg_week())::numeric / 7, 1),
  'expected_units = target_value * days_elapsed / days_total'
);

SELECT is(
  (public.sg_goal('p6', 'Combo') -> 'periods' -> 0 ->> 'units')::numeric,
  10::numeric,
  'two items in one goal: Burger 5 + Fries 5 (the NULL item_type row counts; the repeated Burger counts one time)'
);

SELECT ok(
  (public.sg_goal('p6', 'Combo') -> 'periods' -> 0 ->> 'met')::boolean,
  'two items in one goal: met = true at 10 of 10'
);

SELECT is(
  (public.sg_goal('p6', 'Toast burger') -> 'periods' -> 0 ->> 'units')::numeric,
  2::numeric,
  'POS scope: only toast rows count'
);

SELECT is(
  (public.sg_goal('p6', 'Toast burger') -> 'periods' -> 0 ->> 'total_units')::numeric,
  2::numeric,
  'POS scope: total_units counts only toast rows'
);

SELECT is(
  (public.sg_goal('p6', 'Water') -> 'periods' -> 0 ->> 'units')::numeric,
  0::numeric,
  'all-NULL quantity gives 0 units'
);

-- ----------------------------------------------------------------------------
-- 10. Percent math.
-- ----------------------------------------------------------------------------
SELECT is(
  (public.sg_goal('p6', 'Burger share') -> 'periods' -> 0 ->> 'units')::numeric,
  3::numeric,
  'percent goal: square Burger units are 3'
);

SELECT is(
  (public.sg_goal('p6', 'Burger share') -> 'periods' -> 0 ->> 'total_units')::numeric,
  8::numeric,
  'percent goal: square total_units are 8 (3 + 4 + 1 + NULL + NULL)'
);

SELECT is(
  (public.sg_goal('p6', 'Burger share') -> 'periods' -> 0 ->> 'share_pct')::numeric,
  37.5::numeric,
  'percent goal: share_pct is 37.5'
);

SELECT is(
  (public.sg_goal('p6', 'Burger share') -> 'periods' -> 0 ->> 'target_units')::numeric,
  3::numeric,
  'percent goal: target_units = ceil(total_units * target_value / 100)'
);

SELECT ok(
  (public.sg_goal('p6', 'Burger share') -> 'periods' -> 0 ->> 'met')::boolean,
  'percent goal: 37.5 percent of 37.5 gives met = true'
);

SELECT ok(
  NOT (public.sg_goal('p6', 'Burger share high') -> 'periods' -> 0 ->> 'met')::boolean,
  'percent goal: 37.5 percent of 37.51 gives met = false'
);

SELECT ok(
  NOT (public.sg_goal('p6', 'Clover share') -> 'periods' -> 0 ->> 'met')::boolean
  AND (public.sg_goal('p6', 'Clover share') -> 'periods' -> 0 ->> 'total_units')::numeric = 0
  AND (public.sg_goal('p6', 'Clover share') -> 'periods' -> 0 -> 'share_pct') = 'null'::jsonb,
  'percent goal with no sales: total_units 0, share_pct null, met = false'
);

-- ----------------------------------------------------------------------------
-- 11. Month math.
-- ----------------------------------------------------------------------------
SELECT is(
  (public.sg_goal('p6', 'Pie month') -> 'periods' -> 0 ->> 'start')::date,
  public.sg_month(),
  'a month period starts on the first day'
);

SELECT is(
  (public.sg_goal('p6', 'Pie month') -> 'periods' -> 0 ->> 'end')::date,
  (public.sg_month() + interval '1 month' - interval '1 day')::date,
  'a month period ends on the last day'
);

SELECT is(
  (public.sg_goal('p6', 'Pie month') -> 'periods' -> 0 ->> 'days_total')::int,
  ((public.sg_month() + interval '1 month')::date - public.sg_month()),
  'days_total is the day count of the month'
);

SELECT is(
  (public.sg_goal('p6', 'Pie month') -> 'periods' -> 0 ->> 'days_elapsed')::int,
  public.sg_today() - public.sg_month(),
  'month days_elapsed counts the days before today'
);

SELECT is(
  (public.sg_goal('p6', 'Pie month') -> 'periods' -> 0 ->> 'units')::numeric,
  4::numeric,
  'month boundary: the first day counts in the current month'
);

SELECT is(
  (public.sg_goal('p6', 'Pie month') -> 'periods' -> 0 ->> 'total_units')::numeric,
  10::numeric,
  'month total_units: revel Pie 4 + Cake 6'
);

SELECT is(
  (public.sg_goal('p6', 'Pie month') -> 'periods' -> 1 ->> 'start')::date,
  (public.sg_month() - interval '1 month')::date,
  'periods[1] is the previous month'
);

SELECT is(
  (public.sg_goal('p6', 'Pie month') -> 'periods' -> 1 ->> 'units')::numeric,
  9::numeric,
  'month boundary: the last day of last month counts in the previous month'
);

-- ----------------------------------------------------------------------------
-- 12. Roles, empty list, and time zone.
-- ----------------------------------------------------------------------------
SELECT is(
  (SELECT jsonb_array_length(v -> 'goals') FROM sg_res WHERE k = 'chef'),
  9,
  'chef A can read goal progress'
);

SELECT is(
  (SELECT v -> 'goals' FROM sg_res WHERE k = 'empty'),
  '[]'::jsonb,
  'a restaurant with no active goals returns goals: []'
);

SELECT is(
  (SELECT (v ->> 'today')::date FROM sg_res WHERE k = 'empty'),
  public.sg_today(),
  'the empty result also has today'
);

SELECT is(
  (SELECT (v ->> 'today')::date FROM sg_res WHERE k = 'tz_empty'),
  public.sg_today(),
  'time zone '''' falls back to America/Chicago'
);

SELECT is(
  (SELECT (v ->> 'today')::date FROM sg_res WHERE k = 'tz_bad'),
  public.sg_today(),
  'time zone Not/AZone falls back to America/Chicago'
);

SELECT is(
  (SELECT (v ->> 'today')::date FROM sg_res WHERE k = 'tz_kiri'),
  (now() AT TIME ZONE 'Pacific/Kiritimati')::date,
  'a valid restaurant time zone sets today'
);

-- ============================================================================
-- Part C: get_sales_goal_item_options (design section 7.2).
-- It reuses the Part B sales of restaurant A and adds rows at the edges of
-- the 90-day window. Expected units per (item_name, pos_system):
--   square Old In 20 (day -89), revel Pie 13, square Burger 10,
--   square Apple 6, revel Cake 6, square Fries 5, toast Burger 2,
--   square Water 0. Not returned: clover Old Out (day -90), shift4 Future
--   (day +1), and the adjustment, tip, and split child rows of Part B.
-- ============================================================================
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);

INSERT INTO public.unified_sales
  (id, restaurant_id, pos_system, external_order_id, external_item_id, item_name,
   quantity, unit_price, total_price, sale_date, item_type, adjustment_type, parent_sale_id, is_split)
VALUES
  ('5a1e0000-0000-0000-0000-00000000f001', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o21', 'sg-l21', 'Old In',  20, 1, 20, public.sg_today() - 89, 'sale', NULL, NULL, false),
  ('5a1e0000-0000-0000-0000-00000000f002', '5a1e0000-0000-0000-0000-0000000000a1', 'clover', 'sg-o22', 'sg-l22', 'Old Out', 30, 1, 30, public.sg_today() - 90, 'sale', NULL, NULL, false),
  ('5a1e0000-0000-0000-0000-00000000f003', '5a1e0000-0000-0000-0000-0000000000a1', 'shift4', 'sg-o23', 'sg-l23', 'Future',  40, 1, 40, public.sg_today() + 1,  'sale', NULL, NULL, false),
  ('5a1e0000-0000-0000-0000-00000000f004', '5a1e0000-0000-0000-0000-0000000000b1', 'clover', 'sg-o24', 'sg-l24', 'Burger',  99, 1, 99, public.sg_today(),      'sale', NULL, NULL, false),
  ('5a1e0000-0000-0000-0000-00000000f005', '5a1e0000-0000-0000-0000-0000000000a1', 'square', 'sg-o25', 'sg-l25', 'Apple',   6,  1, 6,  public.sg_today(),      'sale', NULL, NULL, false);

-- ----------------------------------------------------------------------------
-- 13. Function shape and privileges.
-- ----------------------------------------------------------------------------
SELECT has_function('public', 'get_sales_goal_item_options', ARRAY['uuid'],
  'get_sales_goal_item_options(uuid) exists');

SELECT ok(
  NOT has_function_privilege('anon', 'public.get_sales_goal_item_options(uuid)', 'EXECUTE'),
  'anon has no EXECUTE on get_sales_goal_item_options'
);

SELECT ok(
  has_function_privilege('authenticated', 'public.get_sales_goal_item_options(uuid)', 'EXECUTE'),
  'authenticated has EXECUTE on get_sales_goal_item_options'
);

-- ----------------------------------------------------------------------------
-- 14. The calls. The check is manage:goals.
-- ----------------------------------------------------------------------------
SET LOCAL ROLE authenticated;

-- Chef A has view:goals but not manage:goals.
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.get_sales_goal_item_options('5a1e0000-0000-0000-0000-0000000000a1')$$,
  '42501', NULL, 'chef A cannot read the item options'
);

SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000004","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.get_sales_goal_item_options('5a1e0000-0000-0000-0000-0000000000a1')$$,
  '42501', NULL, 'staff A cannot read the item options'
);

SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000005","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.get_sales_goal_item_options('5a1e0000-0000-0000-0000-0000000000a1')$$,
  '42501', NULL, 'owner B cannot read the item options of restaurant A'
);
INSERT INTO sg_res VALUES ('opt_b', public.get_sales_goal_item_options('5a1e0000-0000-0000-0000-0000000000b1'));

SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000002","role":"authenticated"}', true);
INSERT INTO sg_res VALUES ('opt_mgr', public.get_sales_goal_item_options('5a1e0000-0000-0000-0000-0000000000a1'));

SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000001","role":"authenticated"}', true);
INSERT INTO sg_res VALUES ('opt_own', public.get_sales_goal_item_options('5a1e0000-0000-0000-0000-0000000000a1'));

-- Restaurant B with no sales: the empty result.
RESET ROLE;
DELETE FROM public.unified_sales WHERE id = '5a1e0000-0000-0000-0000-00000000f004';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"5a1e0000-0000-0000-0000-000000000005","role":"authenticated"}', true);
INSERT INTO sg_res VALUES ('opt_empty', public.get_sales_goal_item_options('5a1e0000-0000-0000-0000-0000000000b1'));

RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);

-- ----------------------------------------------------------------------------
-- 15. Result content.
-- ----------------------------------------------------------------------------
SELECT is(
  (SELECT array_agg((i ->> 'item_name') || '|' || (i ->> 'pos_system') || '|' || ((i ->> 'units')::numeric)::text
                    ORDER BY ord)
     FROM sg_res r, jsonb_array_elements(r.v -> 'items') WITH ORDINALITY AS e(i, ord)
    WHERE r.k = 'opt_mgr'),
  ARRAY['Old In|square|20', 'Pie|revel|13', 'Burger|square|10', 'Apple|square|6',
        'Cake|revel|6', 'Fries|square|5', 'Burger|toast|2', 'Water|square|0'],
  'manager A gets the items sorted by units DESC, then item_name'
);

SELECT ok(
  EXISTS (SELECT 1 FROM sg_res r, jsonb_array_elements(r.v -> 'items') i
           WHERE r.k = 'opt_mgr' AND i ->> 'item_name' = 'Old In'),
  'day -89 is in the 90-day window'
);

SELECT ok(
  NOT EXISTS (SELECT 1 FROM sg_res r, jsonb_array_elements(r.v -> 'items') i
               WHERE r.k = 'opt_mgr' AND i ->> 'item_name' = 'Old Out'),
  'day -90 is not in the 90-day window'
);

SELECT ok(
  NOT EXISTS (SELECT 1 FROM sg_res r, jsonb_array_elements(r.v -> 'items') i
               WHERE r.k = 'opt_mgr' AND i ->> 'item_name' = 'Future'),
  'a sale after today is not returned'
);

SELECT is(
  (SELECT (i ->> 'units')::numeric FROM sg_res r, jsonb_array_elements(r.v -> 'items') i
    WHERE r.k = 'opt_mgr' AND i ->> 'item_name' = 'Burger' AND i ->> 'pos_system' = 'square'),
  10::numeric,
  'square Burger is 10: adjustment, tip, and split child rows do not count'
);

SELECT is(
  (SELECT (i ->> 'units')::numeric FROM sg_res r, jsonb_array_elements(r.v -> 'items') i
    WHERE r.k = 'opt_mgr' AND i ->> 'item_name' = 'Water'),
  0::numeric,
  'a NULL quantity counts as 0'
);

SELECT is(
  (SELECT v -> 'pos_systems' FROM sg_res WHERE k = 'opt_mgr'),
  '["revel", "square", "toast"]'::jsonb,
  'pos_systems is the sorted distinct list from the same rows'
);

SELECT is(
  (SELECT v FROM sg_res WHERE k = 'opt_own'),
  (SELECT v FROM sg_res WHERE k = 'opt_mgr'),
  'owner A gets the same result as manager A'
);

SELECT is(
  (SELECT v FROM sg_res WHERE k = 'opt_b'),
  '{"items": [{"item_name": "Burger", "pos_system": "clover", "units": 99}], "pos_systems": ["clover"]}'::jsonb,
  'owner B gets only the sales of restaurant B'
);

SELECT is(
  (SELECT v FROM sg_res WHERE k = 'opt_empty'),
  '{"items": [], "pos_systems": []}'::jsonb,
  'a restaurant with no sales returns empty arrays'
);

-- ============================================================
-- Part D: the partial covering index (design 5.3, task 5)
-- ============================================================

SELECT ok(
  to_regclass('public.idx_unified_sales_goal_units') IS NOT NULL,
  'idx_unified_sales_goal_units exists'
);

SELECT ok(
  (SELECT i.indisvalid AND i.indisready
     FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.idx_unified_sales_goal_units')),
  'idx_unified_sales_goal_units is valid and ready'
);

SELECT is(
  pg_get_indexdef(to_regclass('public.idx_unified_sales_goal_units')),
  'CREATE INDEX idx_unified_sales_goal_units ON public.unified_sales '
  'USING btree (restaurant_id, sale_date) INCLUDE (pos_system, item_name, quantity) '
  'WHERE ((adjustment_type IS NULL) AND (parent_sale_id IS NULL) '
  'AND (COALESCE(item_type, ''sale''::text) = ''sale''::text))',
  'idx_unified_sales_goal_units has the expected keys, INCLUDE list and predicate'
);

SELECT * FROM finish();
ROLLBACK;
