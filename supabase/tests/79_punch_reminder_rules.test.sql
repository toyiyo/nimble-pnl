-- Tests for the punch reminder tables and the rule function.
-- Migration: 20261224120000_punch_reminders.sql
-- Spec: docs/superpowers/specs/2026-12-24-punch-reminders-design.md, sections 4 and 6.1.
--
-- Each scenario has its own employee, so scenarios do not change each other.
-- p_now is a fixed value in each assertion. 2026-07-15 15:00 UTC is 10:00 in
-- America/Chicago.
BEGIN;
SELECT plan(91);

SET LOCAL role TO postgres;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change) VALUES
  ('79000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'punch-worker@example.test', crypt('x', gen_salt('bf')), now(), now(), now(), '', '', '', '');

INSERT INTO restaurants (id, name, timezone) VALUES
  ('79000000-0000-0000-0000-000000000001', 'Punch Chicago', 'America/Chicago'),
  ('79000000-0000-0000-0000-000000000002', 'Punch No Zone', NULL),
  ('79000000-0000-0000-0000-000000000003', 'Punch Bad Zone', 'Not/AZone');

CREATE FUNCTION pg_temp.emp(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('79000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.shf(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('79000000-0000-0000-0002-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.rst(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('79000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;

CREATE FUNCTION pg_temp.add_emp(n int, p_restaurant int DEFAULT 1, p_active boolean DEFAULT true) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO employees (id, restaurant_id, name, email, position, is_active, status)
  VALUES (pg_temp.emp(n), pg_temp.rst(p_restaurant), 'Worker ' || n, 'w' || n || '@example.test', 'Server',
          p_active, CASE WHEN p_active THEN 'active' ELSE 'inactive' END);
$$;

-- Adds a shift. The shift number is separate from the employee number.
CREATE FUNCTION pg_temp.add_shift(
  p_shift int, p_emp int, p_start timestamptz, p_end timestamptz,
  p_published boolean DEFAULT true, p_status text DEFAULT 'scheduled'
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, status, is_published)
  SELECT pg_temp.shf(p_shift), e.restaurant_id, e.id, p_start, p_end, 'Server', p_status, p_published
  FROM employees e WHERE e.id = pg_temp.emp(p_emp);
$$;

-- One employee with one shift from 10:00 to 18:00 Chicago time.
CREATE FUNCTION pg_temp.day_shift(n int) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.add_emp(n);
  SELECT pg_temp.add_shift(n, n, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
$$;

CREATE FUNCTION pg_temp.punch(p_emp int, p_type text, p_at timestamptz, p_created timestamptz DEFAULT NULL) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO time_punches (restaurant_id, employee_id, punch_type, punch_time, created_at)
  SELECT e.restaurant_id, e.id, p_type, p_at, COALESCE(p_created, p_at)
  FROM employees e WHERE e.id = pg_temp.emp(p_emp);
$$;

CREATE FUNCTION pg_temp.time_off(p_emp int, p_day date, p_status text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO time_off_requests (restaurant_id, employee_id, start_date, end_date, status)
  SELECT e.restaurant_id, e.id, p_day, p_day, p_status FROM employees e WHERE e.id = pg_temp.emp(p_emp);
$$;

-- The kinds that are due for one employee. A duplicate kind shows two times.
CREATE FUNCTION pg_temp.kinds(p_emp int, p_now timestamptz) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  RETURN (SELECT COALESCE(string_agg(d.kind, ',' ORDER BY d.kind), '')
          FROM public.punch_reminder_due(p_now) d WHERE d.employee_id = pg_temp.emp(p_emp));
END $$;

-- The kinds that are due for one shift.
CREATE FUNCTION pg_temp.shift_kinds(p_shift int, p_now timestamptz) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  RETURN (SELECT COALESCE(string_agg(d.kind, ',' ORDER BY d.kind), '')
          FROM public.punch_reminder_due(p_now, pg_temp.shf(p_shift)) d);
END $$;

-- ---------------------------------------------------------------------------
-- Tables, grants and functions
-- ---------------------------------------------------------------------------
SELECT has_table('public', 'punch_reminders', 'punch_reminders exists');
SELECT has_table('public', 'feature_releases', 'feature_releases exists');
SELECT columns_are('public', 'punch_reminders',
  ARRAY['id','restaurant_id','shift_id','employee_id','kind','mode','due_at','claimed_at','outcome','finished_at'],
  'punch_reminders has the columns of spec 6.1');
SELECT columns_are('public', 'feature_releases',
  ARRAY['feature_key','restaurant_id','mode','updated_at','stopped_by_product'], 'feature_releases has its columns');
SELECT is(
  (SELECT count(*)::int FROM pg_class WHERE oid IN ('public.punch_reminders'::regclass, 'public.feature_releases'::regclass) AND relrowsecurity),
  2, 'both tables have RLS');
SELECT is(
  (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('punch_reminders', 'feature_releases')),
  0, 'the tables have no policy');
SELECT ok(
  NOT has_table_privilege('authenticated', 'public.punch_reminders', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.punch_reminders', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.feature_releases', 'INSERT')
  AND NOT has_table_privilege('anon', 'public.feature_releases', 'SELECT'),
  'anon and authenticated have no table privilege');
SELECT ok(
  has_table_privilege('service_role', 'public.punch_reminders', 'INSERT')
  AND has_table_privilege('service_role', 'public.feature_releases', 'UPDATE'),
  'service_role can write the tables');
SELECT ok(
  NOT has_function_privilege('anon', 'public.punch_reminder_due(timestamptz,uuid,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.punch_reminder_due(timestamptz,uuid,timestamptz)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.punch_reminder_due(timestamptz,uuid,timestamptz)', 'EXECUTE'),
  'only service_role runs punch_reminder_due');
SELECT ok(
  NOT has_function_privilege('anon', 'public.feature_release_mode(text,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.feature_release_mode(text,uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.feature_release_mode(text,uuid)', 'EXECUTE'),
  'only service_role runs feature_release_mode');
SELECT is(
  (SELECT count(*)::int FROM pg_proc
   WHERE oid IN ('public.punch_reminder_due(timestamptz,uuid,timestamptz)'::regprocedure, 'public.feature_release_mode(text,uuid)'::regprocedure)
     AND proconfig::text LIKE '%search_path=public, pg_temp%' AND NOT prosecdef AND provolatile = 's'),
  2, 'both functions are stable, security invoker, with a fixed search_path');

-- ---------------------------------------------------------------------------
-- Release mode
-- ---------------------------------------------------------------------------
SELECT is(public.feature_release_mode('t79', pg_temp.rst(1)), 'off', 'no row means off');
INSERT INTO feature_releases (feature_key, restaurant_id, mode) VALUES ('t79', NULL, 'record');
SELECT is(public.feature_release_mode('t79', pg_temp.rst(1)), 'record', 'the row for all restaurants applies');
INSERT INTO feature_releases (feature_key, restaurant_id, mode) VALUES ('t79', pg_temp.rst(1), 'on');
SELECT is(public.feature_release_mode('t79', pg_temp.rst(1)), 'on', 'the restaurant row wins');
SELECT is(public.feature_release_mode('t79', pg_temp.rst(2)), 'record', 'another restaurant keeps the common row');
UPDATE feature_releases SET mode = 'off' WHERE feature_key = 't79' AND restaurant_id = pg_temp.rst(1);
SELECT is(public.feature_release_mode('t79', pg_temp.rst(1)), 'off', 'an off row of a restaurant wins');
SELECT throws_ok($$ INSERT INTO feature_releases (feature_key, restaurant_id, mode) VALUES ('t79', NULL, 'on') $$,
  '23505', NULL, 'one row for all restaurants for each key');
SELECT throws_ok($$ INSERT INTO feature_releases (feature_key, restaurant_id, mode) VALUES ('t79', '79000000-0000-0000-0000-000000000001', 'on') $$,
  '23505', NULL, 'one row for each key and restaurant');
SELECT throws_ok($$ INSERT INTO feature_releases (feature_key, restaurant_id, mode) VALUES ('t79b', NULL, 'maybe') $$,
  '23514', NULL, 'an unknown mode is refused');

-- ---------------------------------------------------------------------------
-- Clock-in times. Shift 15:00 to 23:00 UTC.
-- ---------------------------------------------------------------------------
SELECT pg_temp.day_shift(1);
SELECT is(pg_temp.kinds(1, '2026-07-15 15:04+00'), '', 'start + 4 min: no row');
SELECT is(pg_temp.kinds(1, '2026-07-15 15:05+00'), 'clock_in_employee', 'start + 5 min: the employee reminder only');
SELECT is(pg_temp.kinds(1, '2026-07-15 15:15+00'), 'clock_in_employee,clock_in_manager', 'start + 15 min: also the manager reminder');
SELECT is(pg_temp.kinds(1, '2026-07-15 16:05+00'), 'clock_in_employee,clock_in_manager', '60 min late: still due');
SELECT is(pg_temp.kinds(1, '2026-07-15 16:06+00'), 'clock_in_manager', 'start + 66 min: no employee reminder');
SELECT is(pg_temp.kinds(1, '2026-07-15 16:16+00'), '', 'start + 76 min: no row');

SELECT results_eq(
  $$ SELECT shift_id, restaurant_id, restaurant_name, employee_id, employee_name, employee_user_id, employee_email,
            kind, due_at, start_time, end_time, timezone, has_old_open_punch
     FROM public.punch_reminder_due('2026-07-15 15:05+00', '79000000-0000-0000-0002-000000000001') $$,
  $$ VALUES (pg_temp.shf(1), pg_temp.rst(1), 'Punch Chicago'::text, pg_temp.emp(1), 'Worker 1'::text, NULL::uuid,
             'w1@example.test'::text, 'clock_in_employee'::text, '2026-07-15 15:05+00'::timestamptz,
             '2026-07-15 15:00+00'::timestamptz, '2026-07-15 23:00+00'::timestamptz, 'America/Chicago'::text, false) $$,
  'the row has all the columns');

SELECT pg_temp.add_emp(2);
UPDATE employees SET user_id = '79000000-0000-0000-0000-00000000a001' WHERE id = pg_temp.emp(2);
SELECT pg_temp.add_shift(2, 2, '2026-07-15 15:00+00', '2026-07-15 23:00+00', true, 'confirmed');
SELECT is(
  (SELECT employee_user_id FROM public.punch_reminder_due('2026-07-15 15:05+00', pg_temp.shf(2))),
  '79000000-0000-0000-0000-00000000a001'::uuid, 'a confirmed shift gives a row with the user id');
SELECT is(
  (SELECT count(DISTINCT shift_id)::int FROM public.punch_reminder_due('2026-07-15 15:05+00', pg_temp.shf(2))),
  1, 'p_shift_id limits the rows to one shift');

-- A shift shorter than the delay
SELECT pg_temp.add_emp(3);
SELECT pg_temp.add_shift(3, 3, '2026-07-15 15:00+00', '2026-07-15 15:10+00');
SELECT is(pg_temp.kinds(3, '2026-07-15 15:15+00'), '', 'no clock-in reminder after the shift end');

-- ---------------------------------------------------------------------------
-- Punches before the clock-in reminder
-- ---------------------------------------------------------------------------
SELECT pg_temp.day_shift(10);
SELECT pg_temp.punch(10, 'clock_in', '2026-07-15 13:01+00');
SELECT is(pg_temp.kinds(10, '2026-07-15 15:15+00'), '', 'clock_in at start - 119 min: none');

SELECT pg_temp.day_shift(11);
SELECT pg_temp.punch(11, 'clock_in', '2026-07-15 15:00+00');
SELECT pg_temp.punch(11, 'clock_out', '2026-07-15 15:10+00');
SELECT is(pg_temp.kinds(11, '2026-07-15 15:20+00'), '', 'clocked in and left early: none');

SELECT pg_temp.day_shift(12);
SELECT pg_temp.punch(12, 'clock_in', '2026-07-15 12:59+00');
SELECT pg_temp.punch(12, 'clock_out', '2026-07-15 14:00+00');
SELECT is(pg_temp.kinds(12, '2026-07-15 15:05+00'), 'clock_in_employee', 'a closed punch before the 2 h window does not count');

SELECT pg_temp.day_shift(13);
SELECT pg_temp.punch(13, 'clock_in', '2026-07-15 15:00+00', '2026-07-15 17:00+00');
SELECT is(pg_temp.kinds(13, '2026-07-15 15:05+00'), 'clock_in_employee', 'a punch with created_at after p_now is ignored');

-- ---------------------------------------------------------------------------
-- Conditions for all kinds
-- ---------------------------------------------------------------------------
SELECT pg_temp.add_emp(20);
SELECT pg_temp.add_shift(20, 20, '2026-07-15 15:00+00', '2026-07-15 23:00+00', false);
SELECT is(pg_temp.kinds(20, '2026-07-15 15:15+00'), '', 'draft shift: none');

SELECT pg_temp.add_emp(21);
SELECT pg_temp.add_shift(21, 21, '2026-07-15 15:00+00', '2026-07-15 23:00+00', true, 'cancelled');
SELECT is(pg_temp.kinds(21, '2026-07-15 15:15+00'), '', 'cancelled shift: none');

SELECT pg_temp.add_emp(22, 1, false);
SELECT pg_temp.add_shift(22, 22, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
SELECT is(pg_temp.kinds(22, '2026-07-15 15:15+00'), '', 'inactive employee: none');

SELECT pg_temp.day_shift(23);
SELECT pg_temp.time_off(23, '2026-07-15', 'approved');
SELECT is(pg_temp.kinds(23, '2026-07-15 15:15+00'), '', 'approved time off: none');

SELECT pg_temp.day_shift(24);
SELECT pg_temp.time_off(24, '2026-07-15', 'pending');
SELECT is(pg_temp.kinds(24, '2026-07-15 15:15+00'), 'clock_in_employee,clock_in_manager', 'pending time off: a row');

-- 8 PM in Chicago on 2026-07-15 is 01:00 UTC on 2026-07-16.
SELECT pg_temp.add_emp(25);
SELECT pg_temp.add_shift(25, 25, '2026-07-16 01:00+00', '2026-07-16 05:00+00');
SELECT pg_temp.time_off(25, '2026-07-16', 'approved');
SELECT is(pg_temp.kinds(25, '2026-07-16 01:05+00'), 'clock_in_employee', 'time off on the UTC date only: a row');

SELECT pg_temp.add_emp(26);
SELECT pg_temp.add_shift(26, 26, '2026-07-16 01:00+00', '2026-07-16 05:00+00');
SELECT pg_temp.time_off(26, '2026-07-15', 'approved');
SELECT is(pg_temp.kinds(26, '2026-07-16 01:05+00'), '', 'time off on the local date: none');

-- ---------------------------------------------------------------------------
-- Clock-out
-- ---------------------------------------------------------------------------
SELECT pg_temp.day_shift(30);
SELECT pg_temp.punch(30, 'clock_in', '2026-07-15 15:00+00');
SELECT is(pg_temp.kinds(30, '2026-07-15 23:09+00'), '', 'end + 9 min: none');
SELECT is(pg_temp.kinds(30, '2026-07-15 23:10+00'), 'clock_out_employee', 'end + 10 min: the clock-out reminder');
SELECT is(pg_temp.kinds(30, '2026-07-16 00:10+00'), 'clock_out_employee', 'clock-out 60 min late: still due');
SELECT is(pg_temp.kinds(30, '2026-07-16 00:11+00'), '', 'clock-out 61 min late: none');

SELECT pg_temp.day_shift(31);
SELECT pg_temp.punch(31, 'clock_in', '2026-07-15 15:00+00');
SELECT pg_temp.punch(31, 'break_start', '2026-07-15 19:00+00');
SELECT is(pg_temp.kinds(31, '2026-07-15 23:10+00'), 'clock_out_employee', 'last punch break_start: a row');

-- A 15 h shift, so that the clock-in can be 16 h old while the reminder is due.
SELECT pg_temp.add_emp(32);
SELECT pg_temp.add_shift(32, 32, '2026-07-15 08:00+00', '2026-07-15 23:00+00');
SELECT pg_temp.punch(32, 'clock_in', '2026-07-15 08:00+00');
SELECT is(pg_temp.kinds(32, '2026-07-16 00:00+00'), '', 'clock_in 16 h old: none');
SELECT is(pg_temp.kinds(32, '2026-07-15 23:59+00'), 'clock_out_employee', 'clock_in less than 16 h old: a row');

SELECT pg_temp.day_shift(33);
SELECT pg_temp.punch(33, 'clock_in', '2026-07-15 23:05+00');
SELECT is(pg_temp.kinds(33, '2026-07-15 23:10+00'), '', 'clock_in after the shift end: none');

-- 6 PM to 1 AM in Chicago.
SELECT pg_temp.add_emp(34);
SELECT pg_temp.add_shift(34, 34, '2026-07-15 23:00+00', '2026-07-16 06:00+00');
SELECT pg_temp.punch(34, 'clock_in', '2026-07-15 23:00+00');
SELECT is(pg_temp.kinds(34, '2026-07-16 06:10+00'), 'clock_out_employee', 'shift past midnight: a row at 1:10 AM');

-- ---------------------------------------------------------------------------
-- Back-to-back shifts
-- ---------------------------------------------------------------------------
-- The next shift starts 59 min after the end of the first shift.
SELECT pg_temp.add_emp(40);
SELECT pg_temp.add_shift(40, 40, '2026-07-15 13:00+00', '2026-07-15 17:00+00');
SELECT pg_temp.add_shift(41, 40, '2026-07-15 17:59+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(40, 'clock_in', '2026-07-15 13:00+00');
SELECT is(pg_temp.kinds(40, '2026-07-15 17:10+00'), '', 'next shift 59 min after: no reminder for the first shift');
SELECT is(
  (SELECT string_agg(shift_id::text || ' ' || kind, ',') FROM public.punch_reminder_due('2026-07-15 22:10+00')
   WHERE employee_id = pg_temp.emp(40)),
  pg_temp.shf(41)::text || ' clock_out_employee', 'one reminder, for the last shift');

SELECT pg_temp.add_emp(42);
SELECT pg_temp.add_shift(42, 42, '2026-07-15 13:00+00', '2026-07-15 17:00+00');
SELECT pg_temp.add_shift(43, 42, '2026-07-15 18:00+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(42, 'clock_in', '2026-07-15 13:00+00');
SELECT is(pg_temp.kinds(42, '2026-07-15 17:10+00'), 'clock_out_employee', 'next shift 60 min after: a row for the first shift');

-- A next shift that the employee cannot see does not stop the reminder.
SELECT pg_temp.add_emp(44);
SELECT pg_temp.add_shift(44, 44, '2026-07-15 13:00+00', '2026-07-15 17:00+00');
SELECT pg_temp.add_shift(45, 44, '2026-07-15 17:00+00', '2026-07-15 22:00+00', false);
SELECT pg_temp.punch(44, 'clock_in', '2026-07-15 13:00+00');
SELECT is(pg_temp.kinds(44, '2026-07-15 17:10+00'), 'clock_out_employee', 'a draft next shift does not count');

-- Four shifts in a row. One clock-in covers all of them.
SELECT pg_temp.add_emp(46);
SELECT pg_temp.add_shift(46, 46, '2026-07-15 13:00+00', '2026-07-15 15:00+00');
SELECT pg_temp.add_shift(47, 46, '2026-07-15 15:00+00', '2026-07-15 17:00+00');
SELECT pg_temp.add_shift(48, 46, '2026-07-15 17:00+00', '2026-07-15 19:00+00');
SELECT pg_temp.add_shift(49, 46, '2026-07-15 19:00+00', '2026-07-15 21:00+00');
SELECT pg_temp.punch(46, 'clock_in', '2026-07-15 13:00+00');
SELECT is(pg_temp.kinds(46, '2026-07-15 19:15+00'), '', 'an open punch stays current through shifts in a row');

-- ---------------------------------------------------------------------------
-- Old open punch. This shift starts at 15:00 UTC.
-- ---------------------------------------------------------------------------
SELECT pg_temp.day_shift(50);
SELECT pg_temp.add_shift(51, 50, '2026-07-15 10:00+00', '2026-07-15 13:59+00');
SELECT pg_temp.punch(50, 'clock_in', '2026-07-15 10:00+00');
SELECT results_eq(
  $$ SELECT kind, has_old_open_punch FROM public.punch_reminder_due('2026-07-15 15:05+00', pg_temp.shf(50)) $$,
  $$ VALUES ('clock_in_employee'::text, true) $$,
  'open punch, its shift ended 61 min before: a reminder with the open punch flag');

SELECT pg_temp.day_shift(52);
SELECT pg_temp.add_shift(53, 52, '2026-07-15 10:00+00', '2026-07-15 14:00+00');
SELECT pg_temp.punch(52, 'clock_in', '2026-07-15 10:00+00');
SELECT is(pg_temp.shift_kinds(52, '2026-07-15 15:05+00'), '', 'its shift ended 60 min before: none');
SELECT is(pg_temp.shift_kinds(53, '2026-07-15 15:05+00'), 'clock_out_employee', 'the earlier shift keeps its clock-out reminder');

-- The old clock-in is in the 2 h window of this shift. It does not count.
SELECT pg_temp.day_shift(54);
SELECT pg_temp.add_shift(55, 54, '2026-07-15 12:00+00', '2026-07-15 13:59+00');
SELECT pg_temp.punch(54, 'clock_in', '2026-07-15 13:30+00');
SELECT is(pg_temp.shift_kinds(54, '2026-07-15 15:05+00'), 'clock_in_employee', 'an old open punch in the 2 h window does not count');

-- Yesterday's forgotten punch is more than 16 h old.
SELECT pg_temp.day_shift(56);
SELECT pg_temp.add_shift(57, 56, '2026-07-14 15:00+00', '2026-07-14 20:00+00');
SELECT pg_temp.punch(56, 'clock_in', '2026-07-14 15:00+00');
SELECT is(
  (SELECT has_old_open_punch FROM public.punch_reminder_due('2026-07-15 15:05+00', pg_temp.shf(56))),
  true, 'an open punch of yesterday gives the open punch flag');

-- An old open punch is not a clock-in for the clock-out reminder.
SELECT is(pg_temp.kinds(50, '2026-07-15 23:10+00'), '', 'old open punch: no clock-out reminder for this shift');

-- ---------------------------------------------------------------------------
-- Two shifts with equal times give one row for each kind.
-- ---------------------------------------------------------------------------
SELECT pg_temp.day_shift(60);
SELECT pg_temp.add_shift(61, 60, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
SELECT is(pg_temp.kinds(60, '2026-07-15 15:15+00'), 'clock_in_employee,clock_in_manager', 'equal shifts: one clock-in row for each kind');
SELECT is(
  (SELECT DISTINCT shift_id FROM public.punch_reminder_due('2026-07-15 15:15+00') WHERE employee_id = pg_temp.emp(60)),
  pg_temp.shf(61), 'equal shifts: the higher id wins');
SELECT pg_temp.punch(60, 'clock_in', '2026-07-15 15:20+00');
SELECT is(pg_temp.kinds(60, '2026-07-15 23:10+00'), 'clock_out_employee', 'equal shifts: one clock-out row');

-- ---------------------------------------------------------------------------
-- The punch of an earlier shift does not count for the next shift.
-- ---------------------------------------------------------------------------
SELECT pg_temp.add_emp(81);
SELECT pg_temp.add_shift(81, 81, '2026-07-15 14:00+00', '2026-07-15 15:00+00');
SELECT pg_temp.add_shift(82, 81, '2026-07-15 16:00+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(81, 'clock_in', '2026-07-15 14:00+00');
SELECT pg_temp.punch(81, 'clock_out', '2026-07-15 15:00+00');
SELECT is(pg_temp.shift_kinds(82, '2026-07-15 16:15+00'), 'clock_in_employee,clock_in_manager',
  'a closed punch of the earlier shift: reminders for the next shift');

SELECT pg_temp.add_emp(83);
SELECT pg_temp.add_shift(83, 83, '2026-07-15 14:00+00', '2026-07-15 15:00+00');
SELECT pg_temp.add_shift(84, 83, '2026-07-15 16:00+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(83, 'clock_in', '2026-07-15 14:00+00');
SELECT pg_temp.punch(83, 'clock_out', '2026-07-15 14:20+00');
SELECT pg_temp.punch(83, 'clock_in', '2026-07-15 14:30+00');
SELECT pg_temp.punch(83, 'clock_out', '2026-07-15 14:55+00');
SELECT is(pg_temp.shift_kinds(84, '2026-07-15 16:15+00'), 'clock_in_employee,clock_in_manager',
  'two punch pairs in the earlier shift: reminders for the next shift');

SELECT pg_temp.add_emp(85);
SELECT pg_temp.add_shift(85, 85, '2026-07-15 14:00+00', '2026-07-15 15:00+00');
SELECT pg_temp.add_shift(86, 85, '2026-07-15 16:00+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(85, 'clock_in', '2026-07-15 14:50+00');
SELECT is(pg_temp.shift_kinds(86, '2026-07-15 16:15+00'), '', 'early clock-in, still open: no reminder');

SELECT pg_temp.add_emp(87);
SELECT pg_temp.add_shift(87, 87, '2026-07-15 14:00+00', '2026-07-15 15:00+00');
SELECT pg_temp.add_shift(88, 87, '2026-07-15 16:00+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(87, 'clock_in', '2026-07-15 15:10+00');
SELECT pg_temp.punch(87, 'clock_out', '2026-07-15 15:40+00');
SELECT is(pg_temp.shift_kinds(88, '2026-07-15 16:15+00'), '',
  'a clock-in after the earlier shift ended counts');

SELECT pg_temp.add_emp(89);
SELECT pg_temp.add_shift(89, 89, '2026-07-15 14:00+00', '2026-07-15 16:00+00');
SELECT pg_temp.add_shift(90, 89, '2026-07-15 16:00+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(89, 'clock_in', '2026-07-15 14:00+00');
SELECT pg_temp.punch(89, 'clock_out', '2026-07-15 16:10+00');
SELECT is(pg_temp.shift_kinds(90, '2026-07-15 16:15+00'), '',
  'clocked in at the start of the next shift and left early: no reminder');

-- ---------------------------------------------------------------------------
-- A clock-in in the last 15 minutes of a shift is for a later shift.
-- ---------------------------------------------------------------------------
SELECT pg_temp.add_emp(91);
SELECT pg_temp.add_shift(91, 91, '2026-07-15 04:00+00', '2026-07-15 08:00+00');
SELECT pg_temp.add_shift(92, 91, '2026-07-15 10:05+00', '2026-07-15 18:00+00');
SELECT pg_temp.punch(91, 'clock_in', '2026-07-15 04:00+00');
SELECT pg_temp.punch(91, 'clock_out', '2026-07-15 07:50+00');
SELECT pg_temp.punch(91, 'clock_in', '2026-07-15 07:55+00');
SELECT is(pg_temp.shift_kinds(91, '2026-07-15 08:10+00'), '',
  'no clock-out reminder for the shift that the person just left');
SELECT is(pg_temp.shift_kinds(92, '2026-07-15 10:20+00'), '', 'very early clock-in, still open: no reminder');
SELECT is(pg_temp.shift_kinds(92, '2026-07-15 18:10+00'), 'clock_out_employee',
  'very early clock-in: the clock-out reminder');

-- ---------------------------------------------------------------------------
-- A shift of a different restaurant changes nothing.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.other_shift(p_shift int, p_emp int, p_start timestamptz, p_end timestamptz)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, status, is_published)
  VALUES (pg_temp.shf(p_shift), pg_temp.rst(2), pg_temp.emp(p_emp), p_start, p_end, 'Server', 'scheduled', true);
$$;

SELECT pg_temp.add_emp(93);
SELECT pg_temp.add_shift(93, 93, '2026-07-15 13:00+00', '2026-07-15 17:00+00');
SELECT pg_temp.other_shift(94, 93, '2026-07-15 17:00+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(93, 'clock_in', '2026-07-15 13:00+00');
SELECT is(pg_temp.shift_kinds(93, '2026-07-15 17:10+00'), 'clock_out_employee',
  'a next shift of a different restaurant does not stop the clock-out reminder');

SELECT pg_temp.day_shift(95);
SELECT pg_temp.other_shift(96, 95, '2026-07-15 15:00+00', '2026-07-15 23:30+00');
SELECT is(pg_temp.shift_kinds(95, '2026-07-15 15:15+00'), 'clock_in_employee,clock_in_manager',
  'an equal start in a different restaurant does not stop the clock-in reminder');

SELECT pg_temp.day_shift(97);
SELECT pg_temp.other_shift(98, 97, '2026-07-15 10:00+00', '2026-07-15 13:00+00');
SELECT pg_temp.punch(97, 'clock_in', '2026-07-15 10:00+00');
SELECT is(pg_temp.shift_kinds(97, '2026-07-15 15:15+00'), '',
  'a shift of a different restaurant does not make an open punch old');

SELECT pg_temp.day_shift(99);
SELECT pg_temp.add_shift(100, 99, '2026-07-15 10:00+00', '2026-07-15 13:00+00');
SELECT pg_temp.other_shift(75, 99, '2026-07-15 13:30+00', '2026-07-15 14:30+00');
SELECT pg_temp.punch(99, 'clock_in', '2026-07-15 10:00+00');
SELECT is(pg_temp.shift_kinds(99, '2026-07-15 15:15+00'), 'clock_in_employee,clock_in_manager',
  'a later shift of a different restaurant does not keep an old punch current');

SELECT pg_temp.add_emp(76);
SELECT pg_temp.other_shift(76, 76, '2026-07-15 14:00+00', '2026-07-15 15:00+00');
SELECT pg_temp.add_shift(77, 76, '2026-07-15 16:00+00', '2026-07-15 22:00+00');
SELECT pg_temp.punch(76, 'clock_in', '2026-07-15 14:30+00');
SELECT pg_temp.punch(76, 'clock_out', '2026-07-15 14:50+00');
SELECT is(pg_temp.shift_kinds(77, '2026-07-15 16:15+00'), '',
  'an earlier shift of a different restaurant does not remove a clock-in');

SELECT has_index('public', 'time_punches', 'idx_time_punches_employee_restaurant_type_time',
  'time_punches has the index for the last clock-in');

-- ---------------------------------------------------------------------------
-- Time zone values that are not valid
-- ---------------------------------------------------------------------------
SELECT pg_temp.add_emp(70, 2);
SELECT pg_temp.add_shift(70, 70, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
SELECT pg_temp.add_emp(71, 3);
SELECT pg_temp.add_shift(71, 71, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
SELECT is((SELECT timezone FROM public.punch_reminder_due('2026-07-15 15:05+00', pg_temp.shf(70))),
  'America/Chicago', 'null time zone: a row with a valid zone');
SELECT is((SELECT timezone FROM public.punch_reminder_due('2026-07-15 15:05+00', pg_temp.shf(71))),
  'America/Chicago', 'bad time zone: a row with a valid zone');

-- ---------------------------------------------------------------------------
-- The ledger takes one row for each shift, employee and kind.
-- ---------------------------------------------------------------------------
INSERT INTO punch_reminders (restaurant_id, shift_id, employee_id, kind, mode, due_at)
VALUES (pg_temp.rst(1), pg_temp.shf(1), pg_temp.emp(1), 'clock_in_employee', 'on', now());
SELECT throws_ok(
  $$ INSERT INTO punch_reminders (restaurant_id, shift_id, employee_id, kind, mode, due_at)
     VALUES (pg_temp.rst(1), pg_temp.shf(1), pg_temp.emp(1), 'clock_in_employee', 'record', now()) $$,
  '23505', NULL, 'one message for each shift, employee and kind');
SELECT is((SELECT outcome FROM punch_reminders WHERE shift_id = pg_temp.shf(1)), 'claimed', 'a new row has the outcome claimed');

-- ---------------------------------------------------------------------------
-- Shared case table.
-- tests/unit/punchReminderMatchShifts.test.ts reads the block between the
-- $cases$ markers. Keep the block as valid JSON.
-- The answers are about `shift`:
--   no_show            a clock_in_manager row is due at `now`.
--   missing_clock_out  a clock_out_employee row is due at `now`. In matchShifts
--                      this is a pair with checkOut and a worked shift that has
--                      no clock-out (`open` or `missing_clock_out`).
-- `next_shift` is optional. It is a second shift of the same employee.
-- All times are in UTC. No punch is after `now`.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE punch_cases ON COMMIT DROP AS
SELECT (100 + c.ord)::int AS n, c.body
FROM jsonb_array_elements($cases$
[
  {"name": "on time",
   "shift": {"start": "2026-07-15T15:00:00Z", "end": "2026-07-15T23:00:00Z"},
   "punches": [{"type": "clock_in", "at": "2026-07-15T14:58:00Z"}, {"type": "clock_out", "at": "2026-07-15T23:02:00Z"}],
   "now": "2026-07-15T23:20:00Z", "no_show": false, "missing_clock_out": false},
  {"name": "no punch",
   "shift": {"start": "2026-07-15T15:00:00Z", "end": "2026-07-15T23:00:00Z"},
   "punches": [],
   "now": "2026-07-15T15:30:00Z", "no_show": true, "missing_clock_out": false},
  {"name": "no clock-out",
   "shift": {"start": "2026-07-15T15:00:00Z", "end": "2026-07-15T23:00:00Z"},
   "punches": [{"type": "clock_in", "at": "2026-07-15T15:00:00Z"}],
   "now": "2026-07-15T23:20:00Z", "no_show": false, "missing_clock_out": true},
  {"name": "clock-in 30 min late",
   "shift": {"start": "2026-07-15T15:00:00Z", "end": "2026-07-15T23:00:00Z"},
   "punches": [{"type": "clock_in", "at": "2026-07-15T15:30:00Z"}],
   "now": "2026-07-15T15:45:00Z", "no_show": false, "missing_clock_out": false},
  {"name": "back-to-back",
   "shift": {"start": "2026-07-15T15:00:00Z", "end": "2026-07-15T19:00:00Z"},
   "next_shift": {"start": "2026-07-15T19:00:00Z", "end": "2026-07-15T23:00:00Z"},
   "punches": [{"type": "clock_in", "at": "2026-07-15T15:00:00Z"}],
   "now": "2026-07-15T19:20:00Z", "no_show": false, "missing_clock_out": false}
]
$cases$::jsonb) WITH ORDINALITY AS c(body, ord);

SELECT pg_temp.add_emp(n) FROM punch_cases;
SELECT pg_temp.add_shift(n, n, (body->'shift'->>'start')::timestamptz, (body->'shift'->>'end')::timestamptz) FROM punch_cases;
SELECT pg_temp.add_shift(n + 100, n, (body->'next_shift'->>'start')::timestamptz, (body->'next_shift'->>'end')::timestamptz)
FROM punch_cases WHERE body ? 'next_shift';
SELECT pg_temp.punch(c.n, p->>'type', (p->>'at')::timestamptz)
FROM punch_cases c, jsonb_array_elements(c.body->'punches') p;

SELECT is(
  EXISTS (SELECT 1 FROM public.punch_reminder_due((c.body->>'now')::timestamptz, pg_temp.shf(c.n)) d WHERE d.kind = 'clock_in_manager'),
  (c.body->>'no_show')::boolean,
  'case ' || (c.body->>'name') || ': no_show')
FROM punch_cases c ORDER BY c.n;

SELECT is(
  EXISTS (SELECT 1 FROM public.punch_reminder_due((c.body->>'now')::timestamptz, pg_temp.shf(c.n)) d WHERE d.kind = 'clock_out_employee'),
  (c.body->>'missing_clock_out')::boolean,
  'case ' || (c.body->>'name') || ': missing_clock_out')
FROM punch_cases c ORDER BY c.n;

SELECT * FROM finish();
ROLLBACK;
