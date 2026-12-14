-- mcp_apply_week_template (20261208170000, 20261208190000): a merge must not
-- report a create of the preview as a skip, and the read of the preview and
-- of the RPC includes each shift that overlaps the read range.
--
-- s_out starts 2 days before the week and ends on Tuesday, so it overlaps a
-- Tuesday entry. Its start is before the read range. The RPC reads it
-- because its time range overlaps the read range.
--
-- One session cannot add a shift between two statements of the RPC, so this
-- file does not reach the insert-count PT409. The freshness check gives
-- PT409 for a shift that is not in the preview.
BEGIN;
SELECT plan(5);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants             DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees               DISABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                  DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        DISABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates DISABLE ROW LEVEL SECURITY;

DELETE FROM shifts                  WHERE restaurant_id = '68000000-0000-0000-0000-000000000001';
DELETE FROM schedule_plan_templates WHERE restaurant_id = '68000000-0000-0000-0000-000000000001';
DELETE FROM user_restaurants        WHERE restaurant_id = '68000000-0000-0000-0000-000000000001';
DELETE FROM employees               WHERE restaurant_id = '68000000-0000-0000-0000-000000000001';
DELETE FROM restaurants             WHERE id = '68000000-0000-0000-0000-000000000001';

INSERT INTO restaurants (id, name, timezone) VALUES
  ('68000000-0000-0000-0000-000000000001', 'Count A', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ('68000000-0000-0000-0000-000000000011', '68000000-0000-0000-0000-000000000001', 'Ana', 'Server', 'active', true),
  ('68000000-0000-0000-0000-000000000012', '68000000-0000-0000-0000-000000000001', 'Bo',  'Server', 'active', true);
-- s_in: in the read range of the preview, overlaps the entry of Bo.
-- s_out: starts before the read range (target start less 1 day), overlaps the entry of Ana.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, break_duration, position, status, locked, updated_at) VALUES
  ('68000000-0000-0000-0000-0000000000a1', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000012',
   '2026-12-16 15:00+00', '2026-12-16 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000a2', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000011',
   '2026-12-12 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00');
INSERT INTO schedule_plan_templates (id, restaurant_id, name, shifts, shift_count, updated_at) VALUES
  ('68000000-0000-0000-0000-0000000000c1', '68000000-0000-0000-0000-000000000001', 'Base week', '[]', 0, '2026-12-01 10:00+00');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('68000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'count-owner-68@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('68000000-0000-0000-0000-000000000021', '68000000-0000-0000-0000-000000000001', 'owner');

-- A merge apply with the given entries and expected shifts.
CREATE FUNCTION pg_temp.merge(p_shifts jsonb, p_expected jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.mcp_apply_week_template(
    '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00',
    '2026-12-14 06:00+00', '2026-12-21 05:59:59.999+00',
    p_shifts, 'merge', p_expected)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.merge(jsonb, jsonb) TO PUBLIC;
-- The preview of 20261208170000 (s_in only) and the preview now (in_and_out).
CREATE TEMP TABLE t_exp AS SELECT
  '[{"id":"68000000-0000-0000-0000-0000000000a1","updated_at":"2026-12-01 10:00+00"}]'::jsonb AS in_only,
  '[{"id":"68000000-0000-0000-0000-0000000000a1","updated_at":"2026-12-01 10:00+00"},
    {"id":"68000000-0000-0000-0000-0000000000a2","updated_at":"2026-12-01 10:00+00"}]'::jsonb AS in_and_out;
GRANT SELECT ON t_exp TO PUBLIC;

ALTER TABLE restaurants             ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees               ENABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates ENABLE ROW LEVEL SECURITY;

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"68000000-0000-0000-0000-000000000021","role":"authenticated"}', true);

-- 1
SELECT throws_ok(
  $$SELECT pg_temp.merge('[{"employee_id":"68000000-0000-0000-0000-000000000011","start_time":"2026-12-15 16:00+00","end_time":"2026-12-15 22:00+00","break_duration":0,"position":"Server","notes":null}]', (SELECT in_only FROM t_exp))$$,
  'PT409', NULL, 'a long shift that starts before the read range and is not in the preview gives PT409');
-- 2
SELECT is((SELECT count(*)::int FROM shifts WHERE restaurant_id = '68000000-0000-0000-0000-000000000001'), 2,
  'the failed merge adds no shift');
-- 3
SELECT is(
  pg_temp.merge('[{"employee_id":"68000000-0000-0000-0000-000000000011","start_time":"2026-12-15 16:00+00","end_time":"2026-12-15 22:00+00","break_duration":0,"position":"Server","notes":null}]', (SELECT in_and_out FROM t_exp)),
  '{"inserted_count": 0, "skipped_count": 1, "deleted_count": 0}'::jsonb,
  'the merge skips an entry that overlaps a long preview shift, with no PT409');
-- 4
SELECT is(
  pg_temp.merge('[{"employee_id":"68000000-0000-0000-0000-000000000012","start_time":"2026-12-16 16:00+00","end_time":"2026-12-16 22:00+00","break_duration":0,"position":"Server","notes":null}]', (SELECT in_and_out FROM t_exp)),
  '{"inserted_count": 0, "skipped_count": 1, "deleted_count": 0}'::jsonb,
  'a skip that the preview showed (an overlap with a preview shift) still succeeds');
-- 5
SELECT is(
  pg_temp.merge('[{"employee_id":"68000000-0000-0000-0000-000000000012","start_time":"2026-12-17 16:00+00","end_time":"2026-12-17 22:00+00","break_duration":0,"position":"Server","notes":null}]', (SELECT in_and_out FROM t_exp)),
  '{"inserted_count": 1, "skipped_count": 0, "deleted_count": 0}'::jsonb,
  'a merge with no overlap adds the shift');

SELECT * FROM finish();
ROLLBACK;
