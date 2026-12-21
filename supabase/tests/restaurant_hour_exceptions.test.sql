-- ============================================================================
-- Test: restaurant_hour_exceptions table, constraints, grants, and RLS
--
-- Design: docs/superpowers/specs/2026-11-28-restaurant-hour-exceptions-design.md
-- Migration under test: supabase/migrations/20261219130000_restaurant_hour_exceptions.sql
--
-- Fixture namespace: UUIDs that start with 7e000000-...
-- Dates are relative to current_date (lesson 2026-04-21).
--
-- Read access is view:scheduling. Write access is edit:scheduling.
-- Each RLS block sets request.jwt.claims, then SET LOCAL role authenticated,
-- so the real policies and the column grants apply.
-- ============================================================================

BEGIN;
SELECT plan(72);

-- ============================================================================
-- Setup (as postgres, RLS does not apply)
-- ============================================================================
SET LOCAL role TO postgres;

INSERT INTO restaurants (id, name) VALUES
  ('7e000000-0000-0000-0000-000000000001', 'Hour Exceptions R1'),
  ('7e000000-0000-0000-0000-000000000002', 'Hour Exceptions R2')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

-- 11 owner (R1, R2), 12 manager, 13 collaborator_operations_manager,
-- 14 chef, 15 staff, 16 kiosk, 17 custom role at scheduling manage,
-- 18 custom role at scheduling view, 19 no membership, 1a manager of R2 only.
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('7e000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-owner-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-manager-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-opsmgr-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-000000000014', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-chef-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-000000000015', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-staff-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-000000000016', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-kiosk-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-000000000017', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-custmanage-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-000000000018', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-custview-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-000000000019', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-nomember-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7e000000-0000-0000-0000-00000000001a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rhe-otherrest-7e@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.roles (id, restaurant_id, name, description, flavor, builtin) VALUES
  ('7e000000-0000-0000-0000-0000000000c1', '7e000000-0000-0000-0000-000000000001', 'Hours Manage Role', 'pgTAP fixture: scheduling manage', 'platform', false),
  ('7e000000-0000-0000-0000-0000000000c2', '7e000000-0000-0000-0000-000000000001', 'Hours View Role', 'pgTAP fixture: scheduling view', 'platform', false)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.role_areas (role_id, area_key, level) VALUES
  ('7e000000-0000-0000-0000-0000000000c1', 'scheduling', 'manage'),
  ('7e000000-0000-0000-0000-0000000000c2', 'scheduling', 'view')
ON CONFLICT (role_id, area_key) DO UPDATE SET level = EXCLUDED.level;

INSERT INTO user_restaurants (user_id, restaurant_id, role, role_id) VALUES
  ('7e000000-0000-0000-0000-000000000011', '7e000000-0000-0000-0000-000000000001', 'owner', NULL),
  ('7e000000-0000-0000-0000-000000000011', '7e000000-0000-0000-0000-000000000002', 'owner', NULL),
  ('7e000000-0000-0000-0000-000000000012', '7e000000-0000-0000-0000-000000000001', 'manager', NULL),
  ('7e000000-0000-0000-0000-000000000013', '7e000000-0000-0000-0000-000000000001', 'collaborator_operations_manager', NULL),
  ('7e000000-0000-0000-0000-000000000014', '7e000000-0000-0000-0000-000000000001', 'chef', NULL),
  ('7e000000-0000-0000-0000-000000000015', '7e000000-0000-0000-0000-000000000001', 'staff', NULL),
  ('7e000000-0000-0000-0000-000000000016', '7e000000-0000-0000-0000-000000000001', 'kiosk', NULL),
  ('7e000000-0000-0000-0000-000000000017', '7e000000-0000-0000-0000-000000000001', 'collaborator_custom', '7e000000-0000-0000-0000-0000000000c1'),
  ('7e000000-0000-0000-0000-000000000018', '7e000000-0000-0000-0000-000000000001', 'collaborator_custom', '7e000000-0000-0000-0000-0000000000c2'),
  ('7e000000-0000-0000-0000-00000000001a', '7e000000-0000-0000-0000-000000000002', 'manager', NULL)
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role, role_id = EXCLUDED.role_id;

-- Seed rows: A1 and A2 in R1, B1 in R2.
INSERT INTO restaurant_hour_exceptions (id, restaurant_id, exception_date, kind, open_time, close_time, label) VALUES
  ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000001', current_date + 1, 'closed', NULL, NULL, 'Holiday'),
  ('7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000001', current_date + 2, 'early_close', NULL, '15:00', NULL),
  ('7e000000-0000-0000-0000-000000000201', '7e000000-0000-0000-0000-000000000002', current_date + 1, 'closed', NULL, NULL, NULL);

-- ============================================================================
-- Constraints (assertions 1-11), as postgres
-- ============================================================================

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 40, 'closed', NULL, '15:00', NULL)$$,
  '23514', NULL,
  'closed with a time fails'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 41, 'early_close', NULL, NULL, NULL)$$,
  '23514', NULL,
  'early_close without close_time fails'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 42, 'early_close', '10:00', '15:00', NULL)$$,
  '23514', NULL,
  'early_close with open_time fails'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 43, 'late_open', NULL, NULL, NULL)$$,
  '23514', NULL,
  'late_open without open_time fails'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 44, 'early_close', NULL, '24:00', NULL)$$,
  '23514', NULL,
  'a 24:00 close_time fails'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 45, 'closed', NULL, NULL, '   ')$$,
  '23514', NULL,
  'a blank label fails'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 46, 'closed', NULL, NULL, repeat('x', 81))$$,
  '23514', NULL,
  'an 81-character label fails'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 1, 'closed', NULL, NULL, NULL)$$,
  '23505', NULL,
  'a second row for the same restaurant and date fails'
);

SELECT lives_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 31, 'early_close', NULL, '15:00', NULL)$$,
  'early_close with close_time only succeeds'
);

SELECT lives_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 32, 'late_open', '11:00', NULL, NULL)$$,
  'late_open with open_time only succeeds'
);

SELECT lives_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 33, 'closed', NULL, NULL, repeat('x', 80))$$,
  'an 80-character label succeeds'
);

-- ============================================================================
-- RLS, legacy role path (assertions 12-39)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- owner of R1 and R2
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000011","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  3,
  'owner of R1 and R2: reads the seed rows'
);

SELECT lives_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 11, 'closed', NULL, NULL, NULL)$$,
  'owner of R1 and R2: inserts a row'
);

SELECT isnt_empty(
  $$UPDATE restaurant_hour_exceptions SET label = 'Changed' WHERE id = '7e000000-0000-0000-0000-000000000102' RETURNING id$$,
  'owner of R1 and R2: updates a row'
);

SELECT isnt_empty(
  $$DELETE FROM restaurant_hour_exceptions WHERE restaurant_id = '7e000000-0000-0000-0000-000000000001' AND exception_date = current_date + 11 RETURNING id$$,
  'owner of R1 and R2: deletes a row'
);

-- ----------------------------------------------------------------------------
-- manager of R1
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000012","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  2,
  'manager of R1: reads the seed rows'
);

SELECT lives_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 12, 'closed', NULL, NULL, NULL)$$,
  'manager of R1: inserts a row'
);

SELECT isnt_empty(
  $$UPDATE restaurant_hour_exceptions SET label = 'Changed' WHERE id = '7e000000-0000-0000-0000-000000000102' RETURNING id$$,
  'manager of R1: updates a row'
);

SELECT isnt_empty(
  $$DELETE FROM restaurant_hour_exceptions WHERE restaurant_id = '7e000000-0000-0000-0000-000000000001' AND exception_date = current_date + 12 RETURNING id$$,
  'manager of R1: deletes a row'
);

-- ----------------------------------------------------------------------------
-- collaborator_operations_manager of R1
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000013","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  2,
  'collaborator_operations_manager of R1: reads the seed rows'
);

SELECT lives_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 13, 'closed', NULL, NULL, NULL)$$,
  'collaborator_operations_manager of R1: inserts a row'
);

SELECT isnt_empty(
  $$UPDATE restaurant_hour_exceptions SET label = 'Changed' WHERE id = '7e000000-0000-0000-0000-000000000102' RETURNING id$$,
  'collaborator_operations_manager of R1: updates a row'
);

SELECT isnt_empty(
  $$DELETE FROM restaurant_hour_exceptions WHERE restaurant_id = '7e000000-0000-0000-0000-000000000001' AND exception_date = current_date + 13 RETURNING id$$,
  'collaborator_operations_manager of R1: deletes a row'
);

-- ----------------------------------------------------------------------------
-- chef of R1 (read, no write)
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000014","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  2,
  'chef: reads the R1 seed rows'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 14, 'closed', NULL, NULL, NULL)$$,
  '42501', NULL,
  'chef: insert is denied'
);

SELECT is_empty(
  $$UPDATE restaurant_hour_exceptions SET label = 'Changed' WHERE id = '7e000000-0000-0000-0000-000000000102' RETURNING id$$,
  'chef: update changes no rows'
);

SELECT is_empty(
  $$DELETE FROM restaurant_hour_exceptions WHERE id = '7e000000-0000-0000-0000-000000000101' RETURNING id$$,
  'chef: delete changes no rows'
);

-- ----------------------------------------------------------------------------
-- staff of R1 (no read)
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000015","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  0,
  'staff: reads no rows'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 15, 'closed', NULL, NULL, NULL)$$,
  '42501', NULL,
  'staff: insert is denied'
);

-- ----------------------------------------------------------------------------
-- kiosk of R1 (no read)
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000016","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  0,
  'kiosk: reads no rows'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 16, 'closed', NULL, NULL, NULL)$$,
  '42501', NULL,
  'kiosk: insert is denied'
);

-- ----------------------------------------------------------------------------
-- anon (no table grant)
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL role anon;

SELECT throws_ok(
  $$SELECT count(*) FROM restaurant_hour_exceptions$$,
  '42501', NULL,
  'anon: select is denied'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 18, 'closed', NULL, NULL, NULL)$$,
  '42501', NULL,
  'anon: insert is denied'
);

-- ----------------------------------------------------------------------------
-- manager of R2 only (different restaurant)
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-00000000001a","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE restaurant_id = '7e000000-0000-0000-0000-000000000001'),
  0,
  'other restaurant user: reads no R1 rows'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 19, 'closed', NULL, NULL, NULL)$$,
  '42501', NULL,
  'other restaurant user: insert into R1 is denied'
);

SELECT is_empty(
  $$UPDATE restaurant_hour_exceptions SET label = 'Changed' WHERE id = '7e000000-0000-0000-0000-000000000102' RETURNING id$$,
  'other restaurant user: update of an R1 row changes no rows'
);

SELECT is_empty(
  $$DELETE FROM restaurant_hour_exceptions WHERE id = '7e000000-0000-0000-0000-000000000101' RETURNING id$$,
  'other restaurant user: delete of an R1 row changes no rows'
);

-- ----------------------------------------------------------------------------
-- user with no membership
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000019","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  0,
  'no membership: reads no rows'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 20, 'closed', NULL, NULL, NULL)$$,
  '42501', NULL,
  'no membership: insert is denied'
);

-- ============================================================================
-- RLS, role_id path (assertions 40-47)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- custom role at scheduling manage
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000017","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  2,
  'custom manage role: reads the R1 seed rows'
);

SELECT lives_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 17, 'closed', NULL, NULL, NULL)$$,
  'custom manage role: inserts a row'
);

SELECT isnt_empty(
  $$UPDATE restaurant_hour_exceptions SET label = 'Changed' WHERE id = '7e000000-0000-0000-0000-000000000102' RETURNING id$$,
  'custom manage role: updates a row'
);

SELECT isnt_empty(
  $$DELETE FROM restaurant_hour_exceptions WHERE restaurant_id = '7e000000-0000-0000-0000-000000000001' AND exception_date = current_date + 17 RETURNING id$$,
  'custom manage role: deletes a row'
);

-- ----------------------------------------------------------------------------
-- custom role at scheduling view (read, no write)
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000018","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE id IN ('7e000000-0000-0000-0000-000000000101', '7e000000-0000-0000-0000-000000000102', '7e000000-0000-0000-0000-000000000201')),
  2,
  'custom view role: reads the R1 seed rows'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 21, 'closed', NULL, NULL, NULL)$$,
  '42501', NULL,
  'custom view role: insert is denied'
);

SELECT is_empty(
  $$UPDATE restaurant_hour_exceptions SET label = 'Changed' WHERE id = '7e000000-0000-0000-0000-000000000102' RETURNING id$$,
  'custom view role: update changes no rows'
);

SELECT is_empty(
  $$DELETE FROM restaurant_hour_exceptions WHERE id = '7e000000-0000-0000-0000-000000000101' RETURNING id$$,
  'custom view role: delete changes no rows'
);

-- ============================================================================
-- Column grant and created_by (assertions 48-50)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- owner of R1 and R2: column grant and created_by
-- ----------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000011","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT throws_ok(
  $$UPDATE restaurant_hour_exceptions SET restaurant_id = '7e000000-0000-0000-0000-000000000002' WHERE id = '7e000000-0000-0000-0000-000000000102'$$,
  '42501', NULL,
  'owner of both restaurants: an UPDATE of restaurant_id is denied'
);

SELECT throws_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, created_by) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 22, 'closed', '7e000000-0000-0000-0000-000000000012')$$,
  '42501', NULL,
  'owner: an INSERT with a different created_by is denied'
);

SELECT lives_ok(
  $$INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time, label) VALUES ('7e000000-0000-0000-0000-000000000001', current_date + 23, 'closed', NULL, NULL, NULL)$$,
  'owner: an INSERT without created_by succeeds'
);

-- ============================================================================
-- Final state (assertions 51-52), as postgres
-- ============================================================================
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT is(
  (SELECT created_by FROM restaurant_hour_exceptions WHERE restaurant_id = '7e000000-0000-0000-0000-000000000001' AND exception_date = current_date + 23),
  '7e000000-0000-0000-0000-000000000011'::uuid,
  'created_by defaults to auth.uid()'
);

SELECT is(
  (SELECT count(*)::int FROM restaurant_hour_exceptions WHERE (id = '7e000000-0000-0000-0000-000000000101' AND restaurant_id = '7e000000-0000-0000-0000-000000000001')
      OR (id = '7e000000-0000-0000-0000-000000000102' AND restaurant_id = '7e000000-0000-0000-0000-000000000001')
      OR (id = '7e000000-0000-0000-0000-000000000201' AND restaurant_id = '7e000000-0000-0000-0000-000000000002')),
  3,
  'the denied writes did not delete or move a seed row'
);

-- ============================================================================
-- Helper hour_exception_shift_flag (assertions 53-72)
-- ============================================================================
-- Setup as postgres. R1 is America/Chicago. R3 is America/Los_Angeles.
-- R4 has a NULL zone. R5 has an invalid zone. R6 (Chicago) holds the DST row.
-- Dates are relative to current_date. The DST date is the second Sunday of
-- March next year, which is always in the future.
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

UPDATE restaurants SET timezone = 'America/Chicago' WHERE id = '7e000000-0000-0000-0000-000000000001';

INSERT INTO restaurants (id, name, timezone) VALUES
  ('7e000000-0000-0000-0000-000000000003', 'Hour Exceptions R3 LA', 'America/Los_Angeles'),
  ('7e000000-0000-0000-0000-000000000004', 'Hour Exceptions R4 null tz', NULL),
  ('7e000000-0000-0000-0000-000000000005', 'Hour Exceptions R5 bad tz', 'Not/AZone'),
  ('7e000000-0000-0000-0000-000000000006', 'Hour Exceptions R6 DST', 'America/Chicago')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone;

INSERT INTO user_restaurants (user_id, restaurant_id, role, role_id) VALUES
  ('7e000000-0000-0000-0000-000000000011', '7e000000-0000-0000-0000-000000000003', 'owner', NULL),
  ('7e000000-0000-0000-0000-000000000011', '7e000000-0000-0000-0000-000000000004', 'owner', NULL),
  ('7e000000-0000-0000-0000-000000000011', '7e000000-0000-0000-0000-000000000005', 'owner', NULL),
  ('7e000000-0000-0000-0000-000000000011', '7e000000-0000-0000-0000-000000000006', 'owner', NULL)
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role, role_id = EXCLUDED.role_id;

CREATE TEMP TABLE rhe_dst ON COMMIT DROP AS
SELECT (d + ((7 - extract(dow FROM d)::int) % 7) + 7)::date AS dst_date
FROM (SELECT make_date(extract(year FROM current_date)::int + 1, 3, 1) AS d) s;
GRANT SELECT ON rhe_dst TO authenticated;

INSERT INTO restaurant_hour_exceptions (restaurant_id, exception_date, kind, open_time, close_time) VALUES
  ('7e000000-0000-0000-0000-000000000001', current_date + 40, 'closed', NULL, NULL),
  ('7e000000-0000-0000-0000-000000000001', current_date + 41, 'early_close', NULL, '15:00'),
  ('7e000000-0000-0000-0000-000000000001', current_date + 42, 'late_open', '14:00', NULL),
  ('7e000000-0000-0000-0000-000000000002', current_date + 44, 'closed', NULL, NULL),
  ('7e000000-0000-0000-0000-000000000003', current_date + 45, 'closed', NULL, NULL),
  ('7e000000-0000-0000-0000-000000000004', current_date + 46, 'late_open', '14:00', NULL),
  ('7e000000-0000-0000-0000-000000000005', current_date + 46, 'late_open', '14:00', NULL),
  ('7e000000-0000-0000-0000-000000000006', (SELECT dst_date FROM rhe_dst), 'early_close', NULL, '15:00');

-- Owner of R1-R6 (authenticated, RLS applies).
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000011","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 40 + time '10:00') AT TIME ZONE 'America/Chicago',
    (current_date + 40 + time '14:00') AT TIME ZONE 'America/Chicago'),
  'closed',
  'helper: a shift on a closed day returns closed'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 41 + time '10:00') AT TIME ZONE 'America/Chicago',
    (current_date + 41 + time '16:00') AT TIME ZONE 'America/Chicago'),
  'after_early_close',
  'helper: early close, the shift ends after the close time'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 41 + time '10:00') AT TIME ZONE 'America/Chicago',
    (current_date + 41 + time '15:00') AT TIME ZONE 'America/Chicago'),
  NULL,
  'helper: early close, the shift ends at the close time'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 41 + time '16:00') AT TIME ZONE 'America/Chicago',
    (current_date + 41 + time '18:00') AT TIME ZONE 'America/Chicago'),
  'after_early_close',
  'helper: early close, the shift starts after the close time'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 42 + time '13:00') AT TIME ZONE 'America/Chicago',
    (current_date + 42 + time '18:00') AT TIME ZONE 'America/Chicago'),
  'before_late_open',
  'helper: late open, the shift starts before the open time'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 42 + time '14:00') AT TIME ZONE 'America/Chicago',
    (current_date + 42 + time '18:00') AT TIME ZONE 'America/Chicago'),
  NULL,
  'helper: late open, the shift starts at the open time'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 43 + time '10:00') AT TIME ZONE 'America/Chicago',
    (current_date + 43 + time '14:00') AT TIME ZONE 'America/Chicago'),
  NULL,
  'helper: a day with no row returns NULL'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 40 + time '14:00') AT TIME ZONE 'America/Chicago',
    (current_date + 40 + time '10:00') AT TIME ZONE 'America/Chicago'),
  NULL,
  'helper: p_end before p_start returns NULL'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 40 + time '10:00') AT TIME ZONE 'America/Chicago',
    (current_date + 40 + time '10:00') AT TIME ZONE 'America/Chicago'),
  NULL,
  'helper: p_end equal to p_start returns NULL'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    NULL,
    (current_date + 40 + time '14:00') AT TIME ZONE 'America/Chicago'),
  NULL,
  'helper: a NULL input returns NULL'
);

SELECT is(
  ((current_date + 45 + time '18:00') AT TIME ZONE 'America/Los_Angeles' AT TIME ZONE 'UTC')::date,
  current_date + 46,
  'fixture: the Los Angeles evening shift starts on the next UTC day'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000003',
    (current_date + 45 + time '18:00') AT TIME ZONE 'America/Los_Angeles',
    (current_date + 45 + time '23:00') AT TIME ZONE 'America/Los_Angeles'),
  'closed',
  'helper: America/Los_Angeles evening shift uses the restaurant day, not the UTC day'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000004',
    (current_date + 46 + time '13:00') AT TIME ZONE 'America/Chicago',
    (current_date + 46 + time '18:00') AT TIME ZONE 'America/Chicago'),
  'before_late_open',
  'helper: a NULL zone falls back to America/Chicago'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000005',
    (current_date + 46 + time '13:00') AT TIME ZONE 'America/Chicago',
    (current_date + 46 + time '18:00') AT TIME ZONE 'America/Chicago'),
  'before_late_open',
  'helper: an invalid zone (Not/AZone) falls back to America/Chicago'
);

-- DST: on the spring transition day, 15:00 CDT is 20:00 UTC (not 21:00 UTC).
SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000006',
    ((SELECT dst_date FROM rhe_dst) + time '18:00') AT TIME ZONE 'UTC',
    ((SELECT dst_date FROM rhe_dst) + time '20:00') AT TIME ZONE 'UTC'),
  NULL,
  'helper: DST transition day, a shift that ends at 15:00 CDT is not flagged'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000006',
    ((SELECT dst_date FROM rhe_dst) + time '18:00') AT TIME ZONE 'UTC',
    ((SELECT dst_date FROM rhe_dst) + time '20:30') AT TIME ZONE 'UTC'),
  'after_early_close',
  'helper: DST transition day, a shift that ends at 15:30 CDT is flagged'
);

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 44 + time '10:00') AT TIME ZONE 'America/Chicago',
    (current_date + 44 + time '14:00') AT TIME ZONE 'America/Chicago'),
  NULL,
  'helper: a row of a different restaurant does not leak'
);

-- Staff of R1: no view:scheduling, RLS hides the row.
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000015","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 40 + time '10:00') AT TIME ZONE 'America/Chicago',
    (current_date + 40 + time '14:00') AT TIME ZONE 'America/Chicago'),
  NULL,
  'helper: a staff caller gets NULL'
);

-- Custom role at scheduling view: reads the row.
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"7e000000-0000-0000-0000-000000000018","role":"authenticated"}', true);
SET LOCAL role authenticated;

SELECT is(
  hour_exception_shift_flag('7e000000-0000-0000-0000-000000000001',
    (current_date + 40 + time '10:00') AT TIME ZONE 'America/Chicago',
    (current_date + 40 + time '14:00') AT TIME ZONE 'America/Chicago'),
  'closed',
  'helper: a custom role at scheduling view gets closed'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);

SELECT ok(
  NOT has_function_privilege('anon', 'public.hour_exception_shift_flag(uuid, timestamptz, timestamptz)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.hour_exception_shift_flag(uuid, timestamptz, timestamptz)', 'EXECUTE'),
  'helper: authenticated can execute, anon cannot'
);

SELECT * FROM finish();
ROLLBACK;
