-- The activity lock of 20261208140000_mcp_swap_activity_lock.sql:
--   * A change of is_active or status takes the advisory lock of the employee.
--   * Other employee updates take no lock.
--   * mcp_swap_shifts takes the locks of both holders.
--   * mcp_apply_week_template takes the locks of the employees of its entries.
-- The locks are transaction locks, so each check reads pg_locks of this
-- backend for one key.
BEGIN;
SELECT plan(7);

SET LOCAL client_min_messages TO WARNING;

CREATE OR REPLACE FUNCTION pg_temp.holds_activity_lock(p_employee_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_locks l
    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted
      AND ((l.classid::bigint << 32) | l.objid::bigint) = public.employee_activity_lock_key(p_employee_id));
$$;

SET LOCAL role TO postgres;
ALTER TABLE restaurants             DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees               DISABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                  DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        DISABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '69000000-0000-0000-0000-000000000001'::uuid AS rid,
  '69000000-0000-0000-0000-000000000011'::uuid AS emp_a,
  '69000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '69000000-0000-0000-0000-000000000013'::uuid AS emp_c,
  '69000000-0000-0000-0000-000000000014'::uuid AS emp_d,
  '69000000-0000-0000-0000-000000000015'::uuid AS emp_e,
  '69000000-0000-0000-0000-000000000021'::uuid AS uid_owner,
  '69000000-0000-0000-0000-0000000000a1'::uuid AS s1,
  '69000000-0000-0000-0000-0000000000a2'::uuid AS s2,
  '69000000-0000-0000-0000-0000000000c1'::uuid AS tpl;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM shifts                  WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM schedule_plan_templates WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM user_restaurants        WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM employees               WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM restaurants             WHERE id IN (SELECT rid FROM t_ids);

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids), 'Activity lock', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active, compensation_type, hourly_rate, updated_at) VALUES
  ((SELECT emp_a FROM t_ids), (SELECT rid FROM t_ids), 'Ana', 'Server', 'active', true, 'hourly', 1500, '2026-12-01 10:00+00'),
  ((SELECT emp_b FROM t_ids), (SELECT rid FROM t_ids), 'Bo',  'Server', 'active', true, 'hourly', 1500, '2026-12-01 10:00+00'),
  ((SELECT emp_c FROM t_ids), (SELECT rid FROM t_ids), 'Cy',  'Server', 'active', true, 'hourly', 1500, '2026-12-01 10:00+00'),
  ((SELECT emp_d FROM t_ids), (SELECT rid FROM t_ids), 'Di',  'Server', 'active', true, 'hourly', 1500, '2026-12-01 10:00+00'),
  ((SELECT emp_e FROM t_ids), (SELECT rid FROM t_ids), 'Ed',  'Server', 'active', true, 'hourly', 1500, '2026-12-01 10:00+00');
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, break_duration, position, status, locked, updated_at) VALUES
  ((SELECT s1 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), '2026-12-15 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ((SELECT s2 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_b FROM t_ids), '2026-12-16 15:00+00', '2026-12-16 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00');
INSERT INTO schedule_plan_templates (id, restaurant_id, name, shifts, shift_count, updated_at) VALUES
  ((SELECT tpl FROM t_ids), (SELECT rid FROM t_ids), 'Base week', '[]', 0, '2026-12-01 10:00+00');
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_owner FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'activity-lock-owner-69@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_owner FROM t_ids), (SELECT rid FROM t_ids), 'owner');

-- 1: the trigger exists.
SELECT has_trigger('public', 'employees', 'employees_lock_activity_change', 'employees has the activity lock trigger');

-- 2-3: an update of the name takes no lock; a deactivation takes the lock.
UPDATE employees SET name = 'Cy Two' WHERE id = (SELECT emp_c FROM t_ids);
SELECT ok(NOT pg_temp.holds_activity_lock((SELECT emp_c FROM t_ids)), 'a name change takes no activity lock');
UPDATE employees SET is_active = false, status = 'inactive' WHERE id = (SELECT emp_c FROM t_ids);
SELECT ok(pg_temp.holds_activity_lock((SELECT emp_c FROM t_ids)), 'a deactivation takes the activity lock');

ALTER TABLE restaurants             ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees               ENABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates ENABLE ROW LEVEL SECURITY;

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"69000000-0000-0000-0000-000000000021","role":"authenticated"}', true);

-- 4-5: a swap takes the locks of both holders.
SELECT is(
  jsonb_array_length(mcp_swap_shifts('69000000-0000-0000-0000-000000000001',
    '69000000-0000-0000-0000-0000000000a1', '2026-12-01 10:00+00',
    '69000000-0000-0000-0000-0000000000a2', '2026-12-01 10:00+00')->'shifts'),
  2, 'the swap saves');
SELECT ok(
  pg_temp.holds_activity_lock('69000000-0000-0000-0000-000000000011')
  AND pg_temp.holds_activity_lock('69000000-0000-0000-0000-000000000012'),
  'the swap takes the activity locks of both holders');

-- 6-7: a template apply takes the lock of the employee of its entry only.
SELECT is(
  (mcp_apply_week_template(
      '69000000-0000-0000-0000-000000000001', '69000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00',
      '2026-12-14 06:00+00', '2026-12-21 05:59:59.999+00',
      '[{"employee_id":"69000000-0000-0000-0000-000000000014","start_time":"2026-12-18 16:00+00","end_time":"2026-12-18 22:00+00","break_duration":0,"position":"Server","notes":null}]',
      'merge',
      (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'updated_at', s.updated_at)) FROM shifts s
       WHERE s.restaurant_id = '69000000-0000-0000-0000-000000000001')))->>'inserted_count',
  '1', 'the apply inserts the shift');
SELECT ok(
  pg_temp.holds_activity_lock('69000000-0000-0000-0000-000000000014')
  AND NOT pg_temp.holds_activity_lock('69000000-0000-0000-0000-000000000015'),
  'the apply takes the activity lock of its entry employee only');

SELECT * FROM finish();
ROLLBACK;
