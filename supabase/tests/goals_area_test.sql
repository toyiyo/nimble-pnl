-- ============================================================================
-- goals_area_test.sql
--
-- Coverage for 20261213120000_goals_area.sql: the `goals` area row, the
-- Main band renumber, the builtin grants, and the two goals capabilities in
-- public.user_has_capability (legacy role path and role_id path).
-- Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md section 6
-- ============================================================================
BEGIN;
SELECT plan(30);

-- ----------------------------------------------------------------------------
-- 1. The area row and the Main band order.
-- ----------------------------------------------------------------------------
SELECT is(
  (SELECT band FROM public.area_catalog WHERE area_key = 'goals'),
  'Main',
  'goals sits in the Main band'
);

SELECT is(
  (SELECT sort_order FROM public.area_catalog WHERE area_key = 'goals'),
  4,
  'goals sorts fourth in Main, after sales'
);

SELECT is(
  (SELECT max_level_collaborator FROM public.area_catalog WHERE area_key = 'goals'),
  'view',
  'a collaborator role can hold goals at view level only'
);

SELECT is(
  (SELECT array_agg(area_key || ':' || sort_order ORDER BY sort_order)
     FROM public.area_catalog WHERE band = 'Main'),
  ARRAY['dashboard:1', 'integrations:2', 'sales:3', 'goals:4',
        'reviews:6', 'returning_guests:7'],
  'the Main band order is dashboard, integrations, sales, goals, reviews, returning_guests'
);

-- ----------------------------------------------------------------------------
-- 2. Builtin grants.
-- ----------------------------------------------------------------------------
SELECT is(
  (SELECT array_agg(r.name || ':' || ra.level ORDER BY r.name)
     FROM public.role_areas ra
     JOIN public.roles r ON r.id = ra.role_id
    WHERE ra.area_key = 'goals' AND r.builtin),
  ARRAY['Chef:view', 'Manager:manage', 'Operations Manager:manage', 'Owner:manage'],
  'builtin goals grants: Owner, Manager, Operations Manager manage; Chef view'
);

SELECT is(
  (SELECT count(*)::int
     FROM public.role_areas ra
    WHERE ra.area_key = 'goals'
      AND ra.role_id IN (
        'b0000000-0000-0000-0000-000000000005',  -- Employee
        'b0000000-0000-0000-0000-000000000006',  -- Kiosk
        'b0000000-0000-0000-0000-000000000007',  -- Accountant
        'b0000000-0000-0000-0000-000000000008',  -- Inventory Helper
        'b0000000-0000-0000-0000-000000000009',  -- Recipe Consultant
        'b0000000-0000-0000-0000-00000000000a'   -- Operations Manager (Collaborator)
      )),
  0,
  'Employee, Kiosk, and the collaborator builtins hold no goals row'
);

-- ----------------------------------------------------------------------------
-- 3. Fixture: one restaurant, six legacy members (role_id NULL), three
--    role_id members.
-- ----------------------------------------------------------------------------
INSERT INTO public.restaurants (id, name, subscription_tier, subscription_status)
VALUES ('60a10000-0000-0000-0000-000000000099', 'Goals Area Test Restaurant', 'pro', 'active')
ON CONFLICT (id) DO UPDATE SET subscription_tier = 'pro', subscription_status = 'active';

INSERT INTO auth.users (id, email) VALUES
  ('60a10000-0000-0000-0000-000000000001', 'goals-legacy-owner@example.com'),
  ('60a10000-0000-0000-0000-000000000002', 'goals-legacy-manager@example.com'),
  ('60a10000-0000-0000-0000-000000000003', 'goals-legacy-opsmgr@example.com'),
  ('60a10000-0000-0000-0000-000000000004', 'goals-legacy-chef@example.com'),
  ('60a10000-0000-0000-0000-000000000005', 'goals-legacy-staff@example.com'),
  ('60a10000-0000-0000-0000-000000000006', 'goals-legacy-collabopsmgr@example.com'),
  ('60a10000-0000-0000-0000-000000000011', 'goals-roleid-owner@example.com'),
  ('60a10000-0000-0000-0000-000000000014', 'goals-roleid-chef@example.com'),
  ('60a10000-0000-0000-0000-000000000015', 'goals-roleid-employee@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_restaurants (user_id, restaurant_id, role, role_id) VALUES
  ('60a10000-0000-0000-0000-000000000001', '60a10000-0000-0000-0000-000000000099', 'owner', NULL),
  ('60a10000-0000-0000-0000-000000000002', '60a10000-0000-0000-0000-000000000099', 'manager', NULL),
  ('60a10000-0000-0000-0000-000000000003', '60a10000-0000-0000-0000-000000000099', 'operations_manager', NULL),
  ('60a10000-0000-0000-0000-000000000004', '60a10000-0000-0000-0000-000000000099', 'chef', NULL),
  ('60a10000-0000-0000-0000-000000000005', '60a10000-0000-0000-0000-000000000099', 'staff', NULL),
  ('60a10000-0000-0000-0000-000000000006', '60a10000-0000-0000-0000-000000000099', 'collaborator_operations_manager', NULL),
  ('60a10000-0000-0000-0000-000000000011', '60a10000-0000-0000-0000-000000000099', 'owner', 'b0000000-0000-0000-0000-000000000001'),
  ('60a10000-0000-0000-0000-000000000014', '60a10000-0000-0000-0000-000000000099', 'chef', 'b0000000-0000-0000-0000-000000000004'),
  ('60a10000-0000-0000-0000-000000000015', '60a10000-0000-0000-0000-000000000099', 'staff', 'b0000000-0000-0000-0000-000000000005')
ON CONFLICT (user_id, restaurant_id) DO UPDATE
  SET role = EXCLUDED.role, role_id = EXCLUDED.role_id;

-- Answer one capability as one user. set_config and the call are separate
-- statements, so auth.uid() reads the new claims.
CREATE FUNCTION pg_temp.cap_as(p_user uuid, p_capability text)
RETURNS boolean
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  RETURN public.user_has_capability('60a10000-0000-0000-0000-000000000099'::uuid, p_capability);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Legacy role path (role_id IS NULL).
-- ----------------------------------------------------------------------------
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000001', 'view:goals'), TRUE,
  'legacy owner: view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000001', 'manage:goals'), TRUE,
  'legacy owner: manage:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000002', 'view:goals'), TRUE,
  'legacy manager: view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000002', 'manage:goals'), TRUE,
  'legacy manager: manage:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000003', 'view:goals'), TRUE,
  'legacy operations_manager: view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000003', 'manage:goals'), TRUE,
  'legacy operations_manager: manage:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000004', 'view:goals'), TRUE,
  'legacy chef: view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000004', 'manage:goals'), FALSE,
  'legacy chef: no manage:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000005', 'view:goals'), FALSE,
  'legacy staff: no view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000005', 'manage:goals'), FALSE,
  'legacy staff: no manage:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000006', 'view:goals'), FALSE,
  'legacy collaborator_operations_manager: no view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000006', 'manage:goals'), FALSE,
  'legacy collaborator_operations_manager: no manage:goals');

-- ----------------------------------------------------------------------------
-- 5. role_id path (builtin Owner, Chef, Employee).
-- ----------------------------------------------------------------------------
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000011', 'view:goals'), TRUE,
  'role_id Owner: view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000011', 'manage:goals'), TRUE,
  'role_id Owner: manage:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000014', 'view:goals'), TRUE,
  'role_id Chef: view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000014', 'manage:goals'), FALSE,
  'role_id Chef: no manage:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000015', 'view:goals'), FALSE,
  'role_id Employee: no view:goals');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000015', 'manage:goals'), FALSE,
  'role_id Employee: no manage:goals');

-- ----------------------------------------------------------------------------
-- 6. Regression: view:pos_sales answers as before on both paths.
-- ----------------------------------------------------------------------------
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000004', 'view:pos_sales'), TRUE,
  'legacy chef: view:pos_sales still granted');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000005', 'view:pos_sales'), FALSE,
  'legacy staff: view:pos_sales still denied');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000011', 'view:pos_sales'), TRUE,
  'role_id Owner: view:pos_sales still granted');
SELECT is(pg_temp.cap_as('60a10000-0000-0000-0000-000000000015', 'view:pos_sales'), FALSE,
  'role_id Employee: view:pos_sales still denied');

-- ----------------------------------------------------------------------------
-- 7. The rewrite keeps the ACL and adds each goals capability once per map.
-- ----------------------------------------------------------------------------
SELECT ok(
  has_function_privilege('authenticated', 'public.user_has_capability(uuid,text)', 'EXECUTE'),
  'authenticated keeps EXECUTE on user_has_capability after the rewrite'
);

SELECT is(
  (SELECT (length(d) - length(replace(d, '''view:goals''', ''))) / length('''view:goals''')
     FROM pg_get_functiondef('public.user_has_capability(uuid,text)'::regprocedure) AS d),
  2,
  'the body names view:goals twice: once in the legacy CASE, once in the VALUES map'
);

SELECT * FROM finish();
ROLLBACK;
