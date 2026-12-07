-- mcp_apply_week_template applies a week template under an advisory lock for
-- the restaurant and week. It must be SECURITY INVOKER, refuse a caller
-- without edit:scheduling, give PT409 when the template or the shifts near
-- the week changed after the preview, give PT409 on a second apply of the
-- same preview, keep a locked shift, skip an inactive employee, and not
-- touch a template or a shift of another restaurant.
BEGIN;
SELECT plan(14);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants             DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees               DISABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                  DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        DISABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '67000000-0000-0000-0000-000000000001'::uuid AS rid,
  '67000000-0000-0000-0000-000000000002'::uuid AS rid_b,
  '67000000-0000-0000-0000-000000000011'::uuid AS emp_a,
  '67000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '67000000-0000-0000-0000-000000000013'::uuid AS emp_gone,
  '67000000-0000-0000-0000-000000000014'::uuid AS emp_x,
  '67000000-0000-0000-0000-000000000021'::uuid AS uid_owner,
  '67000000-0000-0000-0000-000000000022'::uuid AS uid_staff,
  '67000000-0000-0000-0000-0000000000a1'::uuid AS s1,
  '67000000-0000-0000-0000-0000000000a2'::uuid AS s2,
  '67000000-0000-0000-0000-0000000000b1'::uuid AS sx,
  '67000000-0000-0000-0000-0000000000c1'::uuid AS tpl,
  '67000000-0000-0000-0000-0000000000c2'::uuid AS tpl_b;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM shifts                  WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM schedule_plan_templates WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM user_restaurants        WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM employees               WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM restaurants             WHERE id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids), 'Week A', 'America/Chicago'),
  ((SELECT rid_b FROM t_ids), 'Week B', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ((SELECT emp_a FROM t_ids),    (SELECT rid FROM t_ids),   'Ana', 'Server', 'active',   true),
  ((SELECT emp_b FROM t_ids),    (SELECT rid FROM t_ids),   'Bo',  'Server', 'active',   true),
  ((SELECT emp_gone FROM t_ids), (SELECT rid FROM t_ids),   'Cy',  'Server', 'inactive', false),
  ((SELECT emp_x FROM t_ids),    (SELECT rid_b FROM t_ids), 'Xi',  'Server', 'active',   true);
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, break_duration, position, status, locked, updated_at) VALUES
  ((SELECT s1 FROM t_ids), (SELECT rid FROM t_ids),   (SELECT emp_a FROM t_ids), '2026-12-15 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ((SELECT s2 FROM t_ids), (SELECT rid FROM t_ids),   (SELECT emp_b FROM t_ids), '2026-12-16 15:00+00', '2026-12-16 23:00+00', 0, 'Server', 'scheduled', true,  '2026-12-01 10:00+00'),
  ((SELECT sx FROM t_ids), (SELECT rid_b FROM t_ids), (SELECT emp_x FROM t_ids), '2026-12-15 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00');
INSERT INTO schedule_plan_templates (id, restaurant_id, name, shifts, shift_count, updated_at) VALUES
  ((SELECT tpl FROM t_ids),   (SELECT rid FROM t_ids),   'Base week', '[]', 0, '2026-12-01 10:00+00'),
  ((SELECT tpl_b FROM t_ids), (SELECT rid_b FROM t_ids), 'Other week', '[]', 0, '2026-12-01 10:00+00');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_owner FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'week-owner-67@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ((SELECT uid_staff FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'week-staff-67@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_owner FROM t_ids), (SELECT rid FROM t_ids), 'owner'),
  ((SELECT uid_staff FROM t_ids), (SELECT rid FROM t_ids), 'staff');

-- The call with a template id, a template stamp, a mode, and the expected shifts.
CREATE FUNCTION pg_temp.apply(p_tpl uuid, p_stamp timestamptz, p_mode text, p_expected jsonb)
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.mcp_apply_week_template(
    '67000000-0000-0000-0000-000000000001', p_tpl, p_stamp,
    '2026-12-14 06:00+00', '2026-12-21 05:59:59.999+00',
    '[{"employee_id":"67000000-0000-0000-0000-000000000011","start_time":"2026-12-15 16:00+00","end_time":"2026-12-15 22:00+00","break_duration":0,"position":"Server","notes":null},
      {"employee_id":"67000000-0000-0000-0000-000000000013","start_time":"2026-12-17 16:00+00","end_time":"2026-12-17 22:00+00","break_duration":0,"position":"Server","notes":null}]',
    p_mode, p_expected)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.apply(uuid, timestamptz, text, jsonb) TO PUBLIC;

-- The (id, updated_at) pairs of the shifts of restaurant A now.
CREATE FUNCTION pg_temp.now_state() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'updated_at', s.updated_at)), '[]')
  FROM public.shifts s WHERE s.restaurant_id = '67000000-0000-0000-0000-000000000001'
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.now_state() TO PUBLIC;

-- 1-2
SELECT is((SELECT prosecdef FROM pg_proc WHERE proname = 'mcp_apply_week_template'), false,
  'mcp_apply_week_template is SECURITY INVOKER');
SELECT ok(NOT has_function_privilege('anon',
  'public.mcp_apply_week_template(uuid,uuid,timestamptz,timestamptz,timestamptz,jsonb,text,jsonb)', 'EXECUTE'),
  'anon cannot execute mcp_apply_week_template');

-- Save the expected state before RLS is on.
CREATE TEMP TABLE t_state AS SELECT pg_temp.now_state() AS expected;
GRANT SELECT ON t_state TO PUBLIC;

ALTER TABLE restaurants             ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees               ENABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates ENABLE ROW LEVEL SECURITY;

-- The staff block.
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"67000000-0000-0000-0000-000000000022","role":"authenticated"}', true);
-- 3
SELECT throws_ok(
  $$SELECT pg_temp.apply('67000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00', 'replace', (SELECT expected FROM t_state))$$,
  '42501', NULL, 'staff cannot apply a week template');

-- The owner block.
SELECT set_config('request.jwt.claims', '{"sub":"67000000-0000-0000-0000-000000000021","role":"authenticated"}', true);
-- 4
SELECT throws_ok(
  $$SELECT pg_temp.apply('67000000-0000-0000-0000-0000000000c1', '2026-11-01 10:00+00', 'replace', (SELECT expected FROM t_state))$$,
  'PT409', NULL, 'a stale template stamp raises PT409');
-- 5
SELECT throws_ok(
  $$SELECT pg_temp.apply('67000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00', 'replace',
      '[{"id":"67000000-0000-0000-0000-0000000000a2","updated_at":"2026-12-01 10:00+00"}]')$$,
  'PT409', NULL, 'a shift that the preview did not see raises PT409');
-- 6
SELECT throws_ok(
  $$SELECT pg_temp.apply('67000000-0000-0000-0000-0000000000c2', '2026-12-01 10:00+00', 'replace', (SELECT expected FROM t_state))$$,
  'P0002', NULL, 'a template of another restaurant raises P0002');
-- 7
SELECT is(
  pg_temp.apply('67000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00', 'replace', (SELECT expected FROM t_state)),
  '{"inserted_count": 1, "skipped_count": 1, "deleted_count": 1}'::jsonb,
  'replace deletes the unlocked shift, adds 1 shift, and skips the inactive employee');
-- 8
SELECT is((SELECT count(*)::int FROM shifts WHERE id = '67000000-0000-0000-0000-0000000000a1'), 0,
  'the unlocked shift of the preview is deleted');
-- 9
SELECT is((SELECT count(*)::int FROM shifts WHERE id = '67000000-0000-0000-0000-0000000000a2'), 1,
  'the locked shift is kept');
-- 10
SELECT is((SELECT count(*)::int FROM shifts WHERE employee_id = '67000000-0000-0000-0000-000000000013'), 0,
  'no shift is added for the inactive employee');
-- 11
SELECT throws_ok(
  $$SELECT pg_temp.apply('67000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00', 'replace', (SELECT expected FROM t_state))$$,
  'PT409', NULL, 'a second apply of the same preview raises PT409');
-- 12
SELECT is((SELECT count(*)::int FROM shifts WHERE employee_id = '67000000-0000-0000-0000-000000000011'), 1,
  'the template is in the week one time');
-- 13
SELECT is(
  pg_temp.apply('67000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00', 'merge', pg_temp.now_state()),
  '{"inserted_count": 0, "skipped_count": 2, "deleted_count": 0}'::jsonb,
  'merge with a fresh state skips the overlap and the inactive employee');

SET LOCAL role TO postgres;
-- 14
SELECT is((SELECT count(*)::int FROM shifts WHERE id = '67000000-0000-0000-0000-0000000000b1'), 1,
  'the shift of another restaurant is not touched');

SELECT * FROM finish();
ROLLBACK;
