-- get_slot_conflicts returns one row for each active employee of one
-- restaurant, with the time-off and availability conflicts for one proposed
-- slot. It must reuse check_timeoff_conflict and check_availability_conflict,
-- skip inactive employees, raise on a bad window, and respect RLS and the
-- anon revoke.
BEGIN;
SELECT plan(16);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants             DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees               DISABLE ROW LEVEL SECURITY;
ALTER TABLE time_off_requests       DISABLE ROW LEVEL SECURITY;
ALTER TABLE employee_availability   DISABLE ROW LEVEL SECURITY;
ALTER TABLE availability_exceptions DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '62000000-0000-0000-0000-000000000001'::uuid AS rid,
  '62000000-0000-0000-0000-000000000002'::uuid AS rid_b,
  '62000000-0000-0000-0000-000000000011'::uuid AS e_approved,
  '62000000-0000-0000-0000-000000000012'::uuid AS e_pending,
  '62000000-0000-0000-0000-000000000013'::uuid AS e_unavail,
  '62000000-0000-0000-0000-000000000014'::uuid AS e_window,
  '62000000-0000-0000-0000-000000000015'::uuid AS e_free,
  '62000000-0000-0000-0000-000000000016'::uuid AS e_noavail,
  '62000000-0000-0000-0000-000000000017'::uuid AS e_inactive,
  '62000000-0000-0000-0000-000000000018'::uuid AS e_other,
  '62000000-0000-0000-0000-000000000021'::uuid AS uid_a;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM time_off_requests       WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM employee_availability   WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM availability_exceptions WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM user_restaurants        WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM employees               WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM restaurants             WHERE id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids),   'Slot A', 'America/Chicago'),
  ((SELECT rid_b FROM t_ids), 'Slot B', 'America/Chicago');

INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ((SELECT e_approved FROM t_ids), (SELECT rid FROM t_ids),   'Approved Off', 'Server', 'active', true),
  ((SELECT e_pending FROM t_ids),  (SELECT rid FROM t_ids),   'Pending Off',  'Server', 'active', true),
  ((SELECT e_unavail FROM t_ids),  (SELECT rid FROM t_ids),   'Unavailable',  'Server', 'active', true),
  ((SELECT e_window FROM t_ids),   (SELECT rid FROM t_ids),   'Morning Only', 'Server', 'active', true),
  ((SELECT e_free FROM t_ids),     (SELECT rid FROM t_ids),   'Free',         'Server', 'active', true),
  ((SELECT e_noavail FROM t_ids),  (SELECT rid FROM t_ids),   'No Avail',     'Server', 'active', true),
  ((SELECT e_inactive FROM t_ids), (SELECT rid FROM t_ids),   'Inactive',     'Server', 'inactive', false),
  ((SELECT e_other FROM t_ids),    (SELECT rid_b FROM t_ids), 'Other Place',  'Server', 'active', true);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES ((SELECT uid_a FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'slot-a-62@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role)
VALUES ((SELECT uid_a FROM t_ids), (SELECT rid FROM t_ids), 'owner');

-- The slot: Tuesday 2026-09-01, 16:00-22:00 America/Chicago.
INSERT INTO time_off_requests (restaurant_id, employee_id, start_date, end_date, status) VALUES
  ((SELECT rid FROM t_ids), (SELECT e_approved FROM t_ids), '2026-09-01', '2026-09-01', 'approved'),
  ((SELECT rid FROM t_ids), (SELECT e_pending FROM t_ids),  '2026-08-31', '2026-09-02', 'pending'),
  ((SELECT rid FROM t_ids), (SELECT e_free FROM t_ids),     '2026-09-01', '2026-09-01', 'rejected'),
  ((SELECT rid_b FROM t_ids), (SELECT e_other FROM t_ids),  '2026-09-01', '2026-09-01', 'approved');

-- Tuesday is day_of_week 2.
INSERT INTO employee_availability (restaurant_id, employee_id, day_of_week, is_available, start_time_local, end_time_local) VALUES
  ((SELECT rid FROM t_ids), (SELECT e_approved FROM t_ids), 2, true,  '00:00:00', '23:59:59'),
  ((SELECT rid FROM t_ids), (SELECT e_pending FROM t_ids),  2, true,  '00:00:00', '23:59:59'),
  ((SELECT rid FROM t_ids), (SELECT e_unavail FROM t_ids),  2, false, '00:00:00', '23:59:59'),
  ((SELECT rid FROM t_ids), (SELECT e_window FROM t_ids),   2, true,  '06:00:00', '12:00:00'),
  ((SELECT rid FROM t_ids), (SELECT e_free FROM t_ids),     2, true,  '00:00:00', '23:59:59');

CREATE TEMP TABLE r AS
SELECT * FROM get_slot_conflicts((SELECT rid FROM t_ids),
  '2026-09-01 16:00'::timestamp AT TIME ZONE 'America/Chicago',
  '2026-09-01 22:00'::timestamp AT TIME ZONE 'America/Chicago');
GRANT SELECT ON r TO PUBLIC;

-- 1
SELECT has_function('public', 'get_slot_conflicts', ARRAY['uuid','timestamp with time zone','timestamp with time zone']);
-- 2
SELECT is((SELECT count(*)::int FROM r), 6, 'one row for each active employee of the restaurant');
-- 3
SELECT results_eq(
  $$SELECT c->>'type', c->>'status' FROM r, jsonb_array_elements(r.conflicts) c
    WHERE r.employee_id = '62000000-0000-0000-0000-000000000011'$$,
  $$VALUES ('time_off'::text, 'approved'::text)$$,
  'approved time off gives one time_off conflict');
-- 4
SELECT results_eq(
  $$SELECT c->>'type', c->>'status', c->>'start_date', c->>'end_date' FROM r, jsonb_array_elements(r.conflicts) c
    WHERE r.employee_id = '62000000-0000-0000-0000-000000000012'$$,
  $$VALUES ('time_off'::text, 'pending'::text, '2026-08-31'::text, '2026-09-02'::text)$$,
  'pending time off gives one time_off conflict with its dates');
-- 5
SELECT results_eq(
  $$SELECT c->>'type', c->>'source' FROM r, jsonb_array_elements(r.conflicts) c
    WHERE r.employee_id = '62000000-0000-0000-0000-000000000013'$$,
  $$VALUES ('availability'::text, 'recurring'::text)$$,
  'recurring unavailable day gives availability/recurring');
-- 6
SELECT results_eq(
  $$SELECT c->>'type', c->>'source' FROM r, jsonb_array_elements(r.conflicts) c
    WHERE r.employee_id = '62000000-0000-0000-0000-000000000014'$$,
  $$VALUES ('availability'::text, 'recurring'::text)$$,
  'slot outside the availability window gives availability/recurring');
-- 7
SELECT is((SELECT conflicts FROM r WHERE employee_id = '62000000-0000-0000-0000-000000000015'), '[]'::jsonb,
  'available employee with a rejected request has an empty conflict array');
-- 8
SELECT is((SELECT has_recurring_availability FROM r WHERE employee_id = '62000000-0000-0000-0000-000000000015'), true,
  'has_recurring_availability is true when rows exist');
-- 9
SELECT is((SELECT has_recurring_availability FROM r WHERE employee_id = '62000000-0000-0000-0000-000000000016'), false,
  'has_recurring_availability is false when no rows exist');
-- 10
SELECT is_empty($$SELECT * FROM r WHERE employee_id = '62000000-0000-0000-0000-000000000017'$$,
  'inactive employee is skipped');
-- 11
SELECT is_empty($$SELECT * FROM r WHERE employee_id = '62000000-0000-0000-0000-000000000018'$$,
  'employee of another restaurant is skipped');
-- 12
SELECT throws_ok(
  $$SELECT * FROM get_slot_conflicts('62000000-0000-0000-0000-000000000001', '2026-09-01 22:00+00', '2026-09-01 22:00+00')$$,
  '22023', NULL, 'an empty window raises 22023');
-- 13
SELECT throws_ok(
  $$SELECT * FROM get_slot_conflicts('62000000-0000-0000-0000-000000000001', '2026-09-01 00:00+00', '2026-09-02 02:00+00')$$,
  '22023', NULL, 'a 26 h window raises 22023');
-- 14
SELECT lives_ok(
  $$SELECT * FROM get_slot_conflicts('62000000-0000-0000-0000-000000000001', '2026-11-01 05:00+00', '2026-11-02 06:00+00')$$,
  'a 25 h window (fall-back night) is allowed');
-- 15
SELECT ok(NOT has_function_privilege('anon', 'public.get_slot_conflicts(uuid,timestamptz,timestamptz)', 'EXECUTE'),
  'anon cannot execute get_slot_conflicts');

-- RLS block: a member of restaurant A reads A, not B.
ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_off_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE availability_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurants ENABLE ROW LEVEL SECURITY;

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"62000000-0000-0000-0000-000000000021","role":"authenticated"}', true);

-- 16
SELECT results_eq(
  $$SELECT
      (SELECT count(*)::int FROM get_slot_conflicts((SELECT rid FROM t_ids), '2026-09-01 21:00+00', '2026-09-02 03:00+00')),
      (SELECT count(*)::int FROM get_slot_conflicts((SELECT rid_b FROM t_ids), '2026-09-01 21:00+00', '2026-09-02 03:00+00'))$$,
  $$VALUES (6, 0)$$,
  'RLS: member of A sees the A employees and no B employees');

SELECT * FROM finish();
ROLLBACK;
