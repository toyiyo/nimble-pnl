-- mcp_swap_shifts and mcp_batch_update_shifts change all their shifts in one
-- transaction, or none. They must be SECURITY INVOKER, refuse a caller
-- without edit:scheduling, give PT409 on a stale updated_at, refuse a
-- duplicate id and more than 50 changes, roll back every change when one
-- change fails, refuse a shift or an employee of another restaurant, and
-- accept a change of time on a shift of an inactive employee.
BEGIN;
SELECT plan(23);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants      DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees        DISABLE ROW LEVEL SECURITY;
ALTER TABLE shifts           DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '66000000-0000-0000-0000-000000000001'::uuid AS rid,
  '66000000-0000-0000-0000-000000000011'::uuid AS emp_a,
  '66000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '66000000-0000-0000-0000-000000000013'::uuid AS emp_gone,
  '66000000-0000-0000-0000-000000000021'::uuid AS uid_owner,
  '66000000-0000-0000-0000-000000000022'::uuid AS uid_staff,
  '66000000-0000-0000-0000-0000000000a1'::uuid AS s1,
  '66000000-0000-0000-0000-0000000000a2'::uuid AS s2,
  '66000000-0000-0000-0000-0000000000a3'::uuid AS s3,
  '66000000-0000-0000-0000-0000000000a4'::uuid AS s4,
  '66000000-0000-0000-0000-000000000002'::uuid AS rid_b,
  '66000000-0000-0000-0000-000000000014'::uuid AS emp_x,
  '66000000-0000-0000-0000-0000000000b1'::uuid AS sx;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM shifts           WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM user_restaurants WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM employees        WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM restaurants      WHERE id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids), 'Batch A', 'America/Chicago'),
  ((SELECT rid_b FROM t_ids), 'Batch B', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ((SELECT emp_a FROM t_ids),    (SELECT rid FROM t_ids), 'Ana', 'Server', 'active',   true),
  ((SELECT emp_b FROM t_ids),    (SELECT rid FROM t_ids), 'Bo',  'Server', 'active',   true),
  ((SELECT emp_gone FROM t_ids), (SELECT rid FROM t_ids), 'Cy',  'Server', 'inactive', false),
  ((SELECT emp_x FROM t_ids),    (SELECT rid_b FROM t_ids), 'Xi', 'Server', 'active',  true);
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, break_duration, position, status, updated_at) VALUES
  ((SELECT s1 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), '2026-12-10 15:00+00', '2026-12-10 23:00+00', 30, 'Server', 'scheduled', '2026-12-01 10:00+00'),
  ((SELECT s2 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_b FROM t_ids), '2026-12-10 15:00+00', '2026-12-10 23:00+00', 30, 'Server', 'scheduled', '2026-12-01 10:00+00'),
  ((SELECT s3 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_b FROM t_ids), '2026-12-11 15:00+00', '2026-12-11 23:00+00', 0,  'Server', 'scheduled', '2026-12-01 10:00+00'),
  ((SELECT s4 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_gone FROM t_ids), '2026-12-12 15:00+00', '2026-12-12 23:00+00', 0, 'Server', 'scheduled', '2026-12-01 10:00+00'),
  ((SELECT sx FROM t_ids), (SELECT rid_b FROM t_ids), (SELECT emp_x FROM t_ids), '2026-12-12 15:00+00', '2026-12-12 23:00+00', 0, 'Server', 'scheduled', '2026-12-01 10:00+00');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_owner FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'batch-owner-66@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ((SELECT uid_staff FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'batch-staff-66@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_owner FROM t_ids), (SELECT rid FROM t_ids), 'owner'),
  ((SELECT uid_staff FROM t_ids), (SELECT rid FROM t_ids), 'staff');

-- 1-2
SELECT is(
  (SELECT bool_or(prosecdef) FROM pg_proc WHERE proname IN ('mcp_swap_shifts', 'mcp_batch_update_shifts')),
  false, 'both functions are SECURITY INVOKER');
SELECT ok(NOT has_function_privilege('anon', 'public.mcp_batch_update_shifts(uuid,jsonb)', 'EXECUTE'),
  'anon cannot execute mcp_batch_update_shifts');

ALTER TABLE restaurants      ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees        ENABLE ROW LEVEL SECURITY;
ALTER TABLE shifts           ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants ENABLE ROW LEVEL SECURITY;

-- The staff block.
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000022","role":"authenticated"}', true);
-- 3
SELECT throws_ok(
  $$SELECT mcp_swap_shifts('66000000-0000-0000-0000-000000000001',
      '66000000-0000-0000-0000-0000000000a1', '2026-12-01 10:00+00',
      '66000000-0000-0000-0000-0000000000a2', '2026-12-01 10:00+00')$$,
  '42501', NULL, 'staff cannot swap shifts');

-- The owner block.
SELECT set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000021","role":"authenticated"}', true);
-- 4
SELECT throws_ok(
  $$SELECT mcp_swap_shifts('66000000-0000-0000-0000-000000000001',
      '66000000-0000-0000-0000-0000000000a1', '2026-11-01 10:00+00',
      '66000000-0000-0000-0000-0000000000a2', '2026-12-01 10:00+00')$$,
  'PT409', NULL, 'a stale updated_at raises PT409');
-- 5
SELECT throws_ok(
  $$SELECT mcp_swap_shifts('66000000-0000-0000-0000-000000000001',
      '66000000-0000-0000-0000-0000000000a2', '2026-12-01 10:00+00',
      '66000000-0000-0000-0000-0000000000a3', '2026-12-01 10:00+00')$$,
  '22023', NULL, 'two shifts of the same employee cannot be swapped');
-- 6
SELECT lives_ok(
  $$SELECT mcp_swap_shifts('66000000-0000-0000-0000-000000000001',
      '66000000-0000-0000-0000-0000000000a1', '2026-12-01 10:00+00',
      '66000000-0000-0000-0000-0000000000a2', '2026-12-01 10:00+00')$$,
  'two shifts at the same time swap with no overlap error');
-- 7
SELECT results_eq(
  $$SELECT id, employee_id FROM shifts WHERE id IN ('66000000-0000-0000-0000-0000000000a1', '66000000-0000-0000-0000-0000000000a2') ORDER BY id$$,
  $$VALUES ('66000000-0000-0000-0000-0000000000a1'::uuid, '66000000-0000-0000-0000-000000000012'::uuid),
           ('66000000-0000-0000-0000-0000000000a2'::uuid, '66000000-0000-0000-0000-000000000011'::uuid)$$,
  'the employees are swapped');

-- Reset the stamps for the batch tests.
SET LOCAL role TO postgres;
ALTER TABLE shifts DISABLE TRIGGER USER;
UPDATE shifts SET updated_at = '2026-12-02 10:00+00' WHERE restaurant_id = (SELECT rid FROM t_ids);
ALTER TABLE shifts ENABLE TRIGGER USER;
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000021","role":"authenticated"}', true);

-- 8
SELECT throws_ok(
  $$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[]')$$,
  '22023', NULL, 'an empty batch raises 22023');
-- 9
SELECT throws_ok(
  format('SELECT mcp_batch_update_shifts(%L, %L)', '66000000-0000-0000-0000-000000000001',
    (SELECT jsonb_agg(jsonb_build_object('id', gen_random_uuid())) FROM generate_series(1, 51))),
  '22023', NULL, '51 changes raise 22023');
-- 10
SELECT throws_ok(
  $$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000a1","expected_updated_at":"2026-12-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000011","start_time":"2026-12-10 16:00+00","end_time":"2026-12-10 23:00+00","break_duration":0,"position":"Server"},
      {"id":"66000000-0000-0000-0000-0000000000a1","expected_updated_at":"2026-12-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000011","start_time":"2026-12-10 17:00+00","end_time":"2026-12-10 23:00+00","break_duration":0,"position":"Server"}]')$$,
  '22023', NULL, 'a duplicate id raises 22023');
-- 11
SELECT throws_ok(
  $$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000a1","expected_updated_at":"2026-12-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000012","start_time":"2026-12-10 16:00+00","end_time":"2026-12-10 23:00+00","break_duration":0,"position":"Host"},
      {"id":"66000000-0000-0000-0000-0000000000a3","expected_updated_at":"2026-11-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000012","start_time":"2026-12-11 16:00+00","end_time":"2026-12-11 23:00+00","break_duration":0,"position":"Server"}]')$$,
  'PT409', NULL, 'a stale second change raises PT409');
-- 12
SELECT is(
  (SELECT position FROM shifts WHERE id = '66000000-0000-0000-0000-0000000000a1'),
  'Server', 'the failed batch rolled back the first change');
-- 13
SELECT throws_ok(
  $$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000a1","expected_updated_at":"2026-12-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000013","start_time":"2026-12-10 16:00+00","end_time":"2026-12-10 23:00+00","break_duration":0,"position":"Server"}]')$$,
  'P0002', NULL, 'an inactive employee raises P0002');
-- 14
SELECT throws_ok(
  $$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000a1","expected_updated_at":"2026-12-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000011","start_time":"2026-12-10 16:00+00","end_time":"2026-12-10 16:00+00","break_duration":0,"position":"Server"}]')$$,
  '22023', NULL, 'an empty interval raises 22023');
-- 15
SELECT lives_ok(
  $$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000a1","expected_updated_at":"2026-12-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000011","start_time":"2026-12-10 16:00+00","end_time":"2026-12-10 22:00+00","break_duration":15,"position":"Host","notes":"open"},
      {"id":"66000000-0000-0000-0000-0000000000a3","expected_updated_at":"2026-12-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000011","start_time":"2026-12-11 16:00+00","end_time":"2026-12-11 23:00+00","break_duration":0,"position":"Server"}]')$$,
  'a valid batch of 2 changes runs');
-- 16
SELECT results_eq(
  $$SELECT employee_id, start_time, end_time, break_duration, position, notes
    FROM shifts WHERE id = '66000000-0000-0000-0000-0000000000a1'$$,
  $$VALUES ('66000000-0000-0000-0000-000000000011'::uuid, '2026-12-10 16:00+00'::timestamptz,
            '2026-12-10 22:00+00'::timestamptz, 15, 'Host'::text, 'open'::text)$$,
  'the first change is saved');
-- 17
SELECT is(
  (SELECT employee_id FROM shifts WHERE id = '66000000-0000-0000-0000-0000000000a3'),
  '66000000-0000-0000-0000-000000000011'::uuid, 'the second change is saved');
-- 18
SELECT throws_ok(
  $$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000ff","expected_updated_at":"2026-12-02 10:00+00","employee_id":"66000000-0000-0000-0000-000000000011","start_time":"2026-12-10 16:00+00","end_time":"2026-12-10 22:00+00","break_duration":0,"position":"Server"}]')$$,
  'P0002', NULL, 'an unknown shift raises P0002');
-- 19
SELECT throws_ok(
  format($f$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000b1","expected_updated_at":"%s","employee_id":"66000000-0000-0000-0000-000000000011","start_time":"2026-12-12 16:00+00","end_time":"2026-12-12 22:00+00","break_duration":0,"position":"Server"}]')$f$,
    '2026-12-01 10:00+00'),
  'P0002', NULL, 'a shift of another restaurant raises P0002');
-- 20
SELECT throws_ok(
  format($f$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000a2","expected_updated_at":"%s","employee_id":"66000000-0000-0000-0000-000000000014","start_time":"2026-12-10 15:00+00","end_time":"2026-12-10 23:00+00","break_duration":0,"position":"Server"}]')$f$,
    (SELECT updated_at FROM shifts WHERE id = '66000000-0000-0000-0000-0000000000a2')),
  'P0002', NULL, 'an employee of another restaurant raises P0002');
-- 21
SELECT lives_ok(
  format($f$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000a4","expected_updated_at":"%s","employee_id":"66000000-0000-0000-0000-000000000013","start_time":"2026-12-12 16:00+00","end_time":"2026-12-12 23:00+00","break_duration":0,"position":"Server"}]')$f$,
    (SELECT updated_at FROM shifts WHERE id = '66000000-0000-0000-0000-0000000000a4')),
  'a change of time on a shift of an inactive employee runs when the employee stays');
-- 22
SELECT is(
  (SELECT start_time FROM shifts WHERE id = '66000000-0000-0000-0000-0000000000a4'),
  '2026-12-12 16:00+00'::timestamptz, 'the new start time of the inactive employee shift is saved');

SELECT set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000022","role":"authenticated"}', true);
-- 23
SELECT throws_ok(
  $$SELECT mcp_batch_update_shifts('66000000-0000-0000-0000-000000000001', '[
      {"id":"66000000-0000-0000-0000-0000000000a2","expected_updated_at":"2026-12-01 10:00+00","employee_id":"66000000-0000-0000-0000-000000000012","start_time":"2026-12-10 15:00+00","end_time":"2026-12-10 22:00+00","break_duration":0,"position":"Server"}]')$$,
  '42501', NULL, 'staff cannot run a batch update');

SELECT * FROM finish();
ROLLBACK;
