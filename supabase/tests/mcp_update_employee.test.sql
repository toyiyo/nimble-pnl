-- mcp_update_employee updates one employee and upserts the compensation
-- history row of a pay change in one transaction. It must be SECURITY
-- INVOKER, refuse a role other than owner or manager, give PT409 on a stale
-- updated_at, give P0002 for an employee of another restaurant, write no
-- history row for a plain change, and roll back the employee change when the
-- history write fails.
BEGIN;
SELECT plan(18);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants      DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees        DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '64000000-0000-0000-0000-000000000001'::uuid AS rid,
  '64000000-0000-0000-0000-000000000002'::uuid AS rid_b,
  '64000000-0000-0000-0000-000000000011'::uuid AS emp,
  '64000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '64000000-0000-0000-0000-000000000021'::uuid AS uid_owner,
  '64000000-0000-0000-0000-000000000022'::uuid AS uid_chef;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM employee_compensation_history WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM user_restaurants WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM employees        WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM restaurants      WHERE id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids),   'Emp A', 'America/Chicago'),
  ((SELECT rid_b FROM t_ids), 'Emp B', 'America/Chicago');

INSERT INTO employees (id, restaurant_id, name, position, status, is_active, compensation_type, hourly_rate, updated_at) VALUES
  ((SELECT emp FROM t_ids),   (SELECT rid FROM t_ids),   'Ana', 'Server', 'active', true, 'hourly', 1500, '2026-12-01 10:00+00'),
  ((SELECT emp_b FROM t_ids), (SELECT rid_b FROM t_ids), 'Bo',  'Cook',   'active', true, 'hourly', 1600, '2026-12-01 10:00+00');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_owner FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'emp-owner-64@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ((SELECT uid_chef FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'emp-chef-64@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_owner FROM t_ids), (SELECT rid FROM t_ids), 'owner'),
  ((SELECT uid_chef FROM t_ids),  (SELECT rid FROM t_ids), 'chef');

-- 1
SELECT has_function('public', 'mcp_update_employee',
  ARRAY['uuid','uuid','timestamp with time zone','jsonb','date']);
-- 2
SELECT is(
  (SELECT prosecdef FROM pg_proc WHERE proname = 'mcp_update_employee'),
  false, 'mcp_update_employee is SECURITY INVOKER');
-- 3
SELECT ok(NOT has_function_privilege('anon',
  'public.mcp_update_employee(uuid,uuid,timestamptz,jsonb,date)', 'EXECUTE'),
  'anon cannot execute mcp_update_employee');

ALTER TABLE employees        ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurants      ENABLE ROW LEVEL SECURITY;

-- The chef block.
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"64000000-0000-0000-0000-000000000022","role":"authenticated"}', true);
-- 4
SELECT throws_ok(
  $$SELECT mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000011',
      '2026-12-01 10:00+00', '{"position":"Host"}', NULL)$$,
  '42501', NULL, 'a chef cannot change an employee');

-- The owner block.
SELECT set_config('request.jwt.claims', '{"sub":"64000000-0000-0000-0000-000000000021","role":"authenticated"}', true);
-- 5
SELECT throws_ok(
  $$SELECT mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000011',
      '2026-11-30 10:00+00', '{"position":"Host"}', NULL)$$,
  'PT409', NULL, 'a stale updated_at raises PT409');
-- 6
SELECT throws_ok(
  $$SELECT mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000012',
      '2026-12-01 10:00+00', '{"position":"Host"}', NULL)$$,
  'P0002', NULL, 'an employee of another restaurant is not found');
-- 7
SELECT throws_ok(
  $$SELECT mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000011',
      '2026-12-01 10:00+00', '{"is_active":false}', NULL)$$,
  '22023', NULL, 'an unknown field raises 22023');
-- 8
SELECT is(
  mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000011',
    '2026-12-01 10:00+00', '{"position":"Host","tip_eligible":false}', NULL)->>'history_written',
  'false', 'a plain change writes no history row');
-- 9
SELECT results_eq(
  $$SELECT position, tip_eligible FROM employees WHERE id = '64000000-0000-0000-0000-000000000011'$$,
  $$VALUES ('Host'::text, false)$$,
  'the plain change is saved');
-- 10
SELECT is(
  (SELECT count(*)::int FROM employee_compensation_history WHERE employee_id = (SELECT emp FROM t_ids)),
  0, 'no history row exists after the plain change');
-- 11
SELECT is(
  mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000011',
    (SELECT updated_at FROM employees WHERE id = '64000000-0000-0000-0000-000000000011'),
    '{"hourly_rate":1750}', '2026-12-07')->>'history_written',
  'true', 'a rate change writes the history row');
-- 12
SELECT results_eq(
  $$SELECT compensation_type, amount_cents, effective_date FROM employee_compensation_history
    WHERE employee_id = '64000000-0000-0000-0000-000000000011'$$,
  $$VALUES ('hourly'::text, 1750, '2026-12-07'::date)$$,
  'the history row holds the new rate and the effective date');
-- 13
SELECT is(
  (SELECT hourly_rate FROM employees_secure WHERE id = '64000000-0000-0000-0000-000000000011'),
  1750, 'the employee holds the new rate');
-- 14
SELECT lives_ok(
  $$SELECT mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000011',
      (SELECT updated_at FROM employees WHERE id = '64000000-0000-0000-0000-000000000011'),
      '{"hourly_rate":1800}', '2026-12-07')$$,
  'a second change on the same effective date upserts the row');
-- 15
SELECT is(
  (SELECT amount_cents FROM employee_compensation_history
   WHERE employee_id = '64000000-0000-0000-0000-000000000011' AND effective_date = '2026-12-07'),
  1800, 'the upsert keeps one row with the latest rate');
-- 16
SELECT throws_ok(
  $$SELECT mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000011',
      (SELECT updated_at FROM employees WHERE id = '64000000-0000-0000-0000-000000000011'),
      '{"compensation_type":"salary","position":"Lead"}', '2026-12-08')$$,
  '22023', NULL, 'a type change without the amount raises 22023 and changes nothing');

-- A valid pay change whose history write fails rolls back the employee too.
SET LOCAL role TO postgres;
CREATE FUNCTION pg_temp.fail_history() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'forced history failure' USING ERRCODE = 'XX001';
END;
$f$;
CREATE TRIGGER t_fail_history BEFORE INSERT ON employee_compensation_history
  FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_history();
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"64000000-0000-0000-0000-000000000021","role":"authenticated"}', true);
-- 17
SELECT throws_ok(
  $$SELECT mcp_update_employee('64000000-0000-0000-0000-000000000001', '64000000-0000-0000-0000-000000000011',
      (SELECT updated_at FROM employees WHERE id = '64000000-0000-0000-0000-000000000011'),
      '{"hourly_rate":1900,"position":"Shift Lead"}', '2026-12-09')$$,
  'XX001', 'forced history failure', 'a failed history write raises the error');
SET LOCAL role TO postgres;
DROP TRIGGER t_fail_history ON employee_compensation_history;
-- 18
SELECT results_eq(
  $$SELECT e.position, e.hourly_rate,
      (SELECT count(*)::int FROM employee_compensation_history h WHERE h.employee_id = e.id)
    FROM employees e WHERE e.id = '64000000-0000-0000-0000-000000000011'$$,
  $$VALUES ('Host'::text, 1800, 1)$$,
  'the failed history write leaves the employee and the history unchanged');

SELECT * FROM finish();
ROLLBACK;
