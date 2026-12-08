-- mcp_deactivate_employee (20261208160000, 20261208180000, 20261208190100,
-- 20261208190200): the set_employee_status connector tool cancels only the
-- shifts that the preview showed, and gives PT409 when a preview shift changed after the preview.
BEGIN;
SELECT plan(14);

SET LOCAL client_min_messages TO WARNING;
SET LOCAL role TO postgres;

CREATE TEMP TABLE t_ids AS SELECT
  '69000000-0000-0000-0000-000000000001'::uuid AS rid,
  '69000000-0000-0000-0000-000000000002'::uuid AS other_rid,
  '69000000-0000-0000-0000-000000000011'::uuid AS emp_a,
  '69000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '69000000-0000-0000-0000-000000000021'::uuid AS uid_owner,
  '69000000-0000-0000-0000-000000000022'::uuid AS uid_staff,
  '69000000-0000-0000-0000-0000000000a1'::uuid AS s1,
  '69000000-0000-0000-0000-0000000000a2'::uuid AS s_past,
  '69000000-0000-0000-0000-0000000000a3'::uuid AS s_b,
  '69000000-0000-0000-0000-0000000000a4'::uuid AS s_late;
GRANT SELECT ON t_ids TO PUBLIC;

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids), 'Deactivate A', 'America/Chicago'),
  ((SELECT other_rid FROM t_ids), 'Deactivate B', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active, compensation_type, hourly_rate) VALUES
  ((SELECT emp_a FROM t_ids), (SELECT rid FROM t_ids), 'Ana', 'Server', 'active', true, 'hourly', 1500),
  ((SELECT emp_b FROM t_ids), (SELECT rid FROM t_ids), 'Bo',  'Server', 'active', true, 'hourly', 1500);
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, break_duration, position, status, locked) VALUES
  ((SELECT s1 FROM t_ids),     (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), now() + interval '2 days', now() + interval '2 days 8 hours', 0, 'Server', 'scheduled', false),
  ((SELECT s_past FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), now() - interval '2 days', now() - interval '2 days' + interval '8 hours', 0, 'Server', 'scheduled', false),
  ((SELECT s_b FROM t_ids),    (SELECT rid FROM t_ids), (SELECT emp_b FROM t_ids), now() + interval '2 days', now() + interval '2 days 8 hours', 0, 'Server', 'scheduled', false);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_owner FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'deactivate-owner-69@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ((SELECT uid_staff FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'deactivate-staff-69@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_owner FROM t_ids), (SELECT rid FROM t_ids), 'owner'),
  ((SELECT uid_owner FROM t_ids), (SELECT other_rid FROM t_ids), 'owner'),
  ((SELECT uid_staff FROM t_ids), (SELECT rid FROM t_ids), 'staff');

-- A shift that another session adds while the function runs.
CREATE FUNCTION pg_temp.add_late_shift() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO public.shifts (id, restaurant_id, employee_id, start_time, end_time, break_duration, position, status, locked)
  VALUES ((SELECT s_late FROM t_ids), NEW.restaurant_id, NEW.id, now() + interval '3 days', now() + interval '3 days 8 hours', 0, 'Server', 'scheduled', false);
  RETURN NEW;
END $$;
CREATE TRIGGER zz_add_late_shift AFTER UPDATE ON employees
  FOR EACH ROW WHEN (NEW.id = '69000000-0000-0000-0000-000000000011' AND NEW.status = 'inactive')
  EXECUTE FUNCTION pg_temp.add_late_shift();

SELECT ok(
  (SELECT 'lock_timeout=5s' = ANY (proconfig) AND NOT prosecdef FROM pg_proc
   WHERE oid = to_regprocedure('public.mcp_deactivate_employee(uuid,uuid,text,date,jsonb)')),
  'mcp_deactivate_employee is SECURITY INVOKER with a lock_timeout');

SELECT ok(to_regprocedure('public.mcp_deactivate_employee(uuid,uuid,text,date,uuid[])') IS NULL,
  'the old uuid[] version is gone');

-- The activity lock comes before the shift row locks, in the order of
-- mcp_swap_shifts, so a swap and a deactivation cannot deadlock.
SELECT ok(
  (SELECT strpos(d, 'employee_activity_lock_key') > 0
      AND strpos(d, 'employee_activity_lock_key') < strpos(d, 's.start_time > now()')
   FROM (SELECT pg_get_functiondef('public.mcp_deactivate_employee(uuid,uuid,text,date,jsonb)'::regprocedure) AS d) f),
  'the activity lock comes before the shift locks');

-- The employee row lock is FOR NO KEY UPDATE. A swap holds the activity lock,
-- and its foreign-key check takes KEY SHARE on the employee row. FOR UPDATE
-- conflicts with KEY SHARE and gives a deadlock. FOR NO KEY UPDATE does not.
SELECT ok(
  (SELECT d ~ 'FROM public\.employees e\s+WHERE e\.id = p_employee_id AND e\.restaurant_id = p_restaurant_id\s+FOR NO KEY UPDATE;'
   FROM (SELECT pg_get_functiondef('public.mcp_deactivate_employee(uuid,uuid,text,date,jsonb)'::regprocedure) AS d) f),
  'the employee row lock is FOR NO KEY UPDATE, so the foreign-key check of a swap does not wait for it');

-- The (id, updated_at) pairs of the preview: s1 with its stamp now, and s1
-- with an old stamp (a shift that changed after the preview).
CREATE TEMP TABLE t_expected AS SELECT
  (SELECT jsonb_build_array(jsonb_build_object('id', s.id, 'updated_at', s.updated_at)) FROM shifts s WHERE s.id = (SELECT s1 FROM t_ids)) AS fresh,
  jsonb_build_array(jsonb_build_object('id', (SELECT s1 FROM t_ids), 'updated_at', '2000-01-01T00:00:00Z')) AS stale;
GRANT SELECT ON t_expected TO PUBLIC;

SET LOCAL role TO authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT uid_staff FROM t_ids), 'role', 'authenticated')::text, true);
SELECT throws_ok(
  format('SELECT mcp_deactivate_employee(%L, %L, NULL, current_date, %L::jsonb)',
    (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), (SELECT fresh FROM t_expected)),
  '42501', NULL, 'staff cannot deactivate');

SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT uid_owner FROM t_ids), 'role', 'authenticated')::text, true);
SELECT throws_ok(
  format('SELECT mcp_deactivate_employee(%L, %L, NULL, current_date, %L::jsonb)',
    (SELECT other_rid FROM t_ids), (SELECT emp_a FROM t_ids), (SELECT fresh FROM t_expected)),
  'P0002', NULL, 'an employee of another restaurant is not found');
SELECT throws_ok(
  format('SELECT mcp_deactivate_employee(%L, %L, NULL, current_date, %L::jsonb)',
    (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), '[]'),
  'PT409', NULL, 'a shift that the preview did not show gives PT409');
SELECT throws_ok(
  format('SELECT mcp_deactivate_employee(%L, %L, NULL, current_date, %L::jsonb)',
    (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), (SELECT stale FROM t_expected)),
  'PT409', NULL, 'a preview shift that changed after the preview gives PT409');
SELECT is((SELECT status FROM employees WHERE id = (SELECT emp_a FROM t_ids)), 'active', 'the employee stays active after PT409');

SELECT is(
  mcp_deactivate_employee((SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), 'moved', current_date, (SELECT fresh FROM t_expected))->>'cancelled_count',
  '1', 'the function cancels one shift');
SELECT is((SELECT status FROM employees WHERE id = (SELECT emp_a FROM t_ids)), 'inactive', 'the employee is inactive');
SELECT is((SELECT status FROM shifts WHERE id = (SELECT s1 FROM t_ids)), 'cancelled', 'the preview shift is cancelled');
SELECT is((SELECT status FROM shifts WHERE id = (SELECT s_late FROM t_ids)), 'scheduled', 'a shift added during the call is not cancelled');
SELECT is(
  (SELECT count(*)::int FROM shifts WHERE id IN ((SELECT s_past FROM t_ids), (SELECT s_b FROM t_ids)) AND status = 'scheduled'),
  2, 'the past shift and the shift of another employee stay');

SELECT * FROM finish();
ROLLBACK;
