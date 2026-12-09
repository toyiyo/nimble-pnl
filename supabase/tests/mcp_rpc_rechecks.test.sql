-- The rechecks of 20261208130000_mcp_rpc_rechecks.sql:
--   * mcp_update_employee refuses contractor pay with no payment interval,
--     also with an explicit null interval (20261208150000).
--   * mcp_swap_shifts refuses an inactive new holder.
--   * mcp_apply_week_template gives PT409, and deletes nothing, when an
--     employee of the sent entries is inactive now.
--   * mcp_update_time_punch refuses an explicit null punch_type with 22023.
--   * Each connector RPC has its own lock_timeout.
BEGIN;
SELECT plan(16);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants             DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees               DISABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                  DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        DISABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates DISABLE ROW LEVEL SECURITY;
ALTER TABLE time_punches            DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '68000000-0000-0000-0000-000000000001'::uuid AS rid,
  '68000000-0000-0000-0000-000000000011'::uuid AS emp_a,
  '68000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '68000000-0000-0000-0000-000000000013'::uuid AS emp_gone,
  '68000000-0000-0000-0000-000000000021'::uuid AS uid_owner,
  '68000000-0000-0000-0000-0000000000a1'::uuid AS s1,
  '68000000-0000-0000-0000-0000000000a2'::uuid AS s2,
  '68000000-0000-0000-0000-0000000000a3'::uuid AS s3,
  '68000000-0000-0000-0000-0000000000c1'::uuid AS tpl,
  '68000000-0000-0000-0000-0000000000d1'::uuid AS p1;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM time_punches            WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM shifts                  WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM schedule_plan_templates WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM user_restaurants        WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM employees               WHERE restaurant_id IN (SELECT rid FROM t_ids);
DELETE FROM restaurants             WHERE id IN (SELECT rid FROM t_ids);

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids), 'Recheck A', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active, compensation_type, hourly_rate, updated_at) VALUES
  ((SELECT emp_a FROM t_ids),    (SELECT rid FROM t_ids), 'Ana', 'Server', 'active',   true,  'hourly', 1500, '2026-12-01 10:00+00'),
  ((SELECT emp_b FROM t_ids),    (SELECT rid FROM t_ids), 'Bo',  'Server', 'active',   true,  'hourly', 1500, '2026-12-01 10:00+00'),
  ((SELECT emp_gone FROM t_ids), (SELECT rid FROM t_ids), 'Cy',  'Server', 'inactive', false, 'hourly', 1500, '2026-12-01 10:00+00');
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, break_duration, position, status, locked, updated_at) VALUES
  ((SELECT s1 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids),    '2026-12-15 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ((SELECT s2 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_gone FROM t_ids), '2026-12-16 15:00+00', '2026-12-16 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ((SELECT s3 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_b FROM t_ids),    '2026-12-17 15:00+00', '2026-12-17 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00');
INSERT INTO schedule_plan_templates (id, restaurant_id, name, shifts, shift_count, updated_at) VALUES
  ((SELECT tpl FROM t_ids), (SELECT rid FROM t_ids), 'Base week', '[]', 0, '2026-12-01 10:00+00');
INSERT INTO time_punches (id, restaurant_id, employee_id, punch_type, punch_time, updated_at) VALUES
  ((SELECT p1 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp_a FROM t_ids), 'clock_in', '2026-12-05 15:00+00', '2026-12-05 15:00+00');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_owner FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'recheck-owner-68@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_owner FROM t_ids), (SELECT rid FROM t_ids), 'owner');

-- 1-5: each connector RPC sets its own lock_timeout.
SELECT ok(
  (SELECT 'lock_timeout=5s' = ANY (proconfig) FROM pg_proc WHERE oid = 'public.mcp_update_employee(uuid,uuid,timestamptz,jsonb,date)'::regprocedure),
  'mcp_update_employee sets lock_timeout');
SELECT ok(
  (SELECT 'lock_timeout=5s' = ANY (proconfig) FROM pg_proc WHERE oid = 'public.mcp_swap_shifts(uuid,uuid,timestamptz,uuid,timestamptz)'::regprocedure),
  'mcp_swap_shifts sets lock_timeout');
SELECT ok(
  (SELECT 'lock_timeout=5s' = ANY (proconfig) FROM pg_proc WHERE oid = 'public.mcp_batch_update_shifts(uuid,jsonb)'::regprocedure),
  'mcp_batch_update_shifts sets lock_timeout');
SELECT ok(
  (SELECT 'lock_timeout=5s' = ANY (proconfig) FROM pg_proc
   WHERE oid = 'public.mcp_apply_week_template(uuid,uuid,timestamptz,timestamptz,timestamptz,jsonb,text,jsonb)'::regprocedure),
  'mcp_apply_week_template sets lock_timeout');
SELECT ok(
  (SELECT 'lock_timeout=5s' = ANY (proconfig) FROM pg_proc WHERE oid = 'public.mcp_update_time_punch(uuid,uuid,timestamptz,jsonb,text)'::regprocedure),
  'mcp_update_time_punch sets lock_timeout');

ALTER TABLE restaurants             ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees               ENABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants        ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_punches            ENABLE ROW LEVEL SECURITY;

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"68000000-0000-0000-0000-000000000021","role":"authenticated"}', true);

-- 6-7: contractor pay needs an interval.
SELECT throws_ok(
  $$SELECT mcp_update_employee('68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000011',
      '2026-12-01 10:00+00', '{"compensation_type":"contractor","contractor_payment_amount":50000}', '2026-12-07')$$,
  '22023', 'A contractor employee needs contractor_payment_interval.',
  'contractor pay with no interval raises 22023');
SELECT is(
  mcp_update_employee('68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000011',
    '2026-12-01 10:00+00',
    '{"compensation_type":"contractor","contractor_payment_amount":50000,"contractor_payment_interval":"weekly"}',
    '2026-12-07')->>'history_written',
  'true', 'contractor pay with an interval saves');

-- 8-9: an explicit null interval cannot clear the interval of a contractor.
SELECT throws_ok(
  $$SELECT mcp_update_employee('68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000011',
      (SELECT updated_at FROM employees WHERE id = '68000000-0000-0000-0000-000000000011'),
      '{"contractor_payment_amount":60000,"contractor_payment_interval":null}', '2026-12-08')$$,
  '22023', 'A contractor employee needs contractor_payment_interval.',
  'an explicit null interval for a contractor raises 22023');
SELECT is(
  (SELECT contractor_payment_interval FROM employees WHERE id = '68000000-0000-0000-0000-000000000011'),
  'weekly', 'the refused change keeps the interval');

-- 10-11: a swap with an inactive new holder.
SELECT throws_ok(
  $$SELECT mcp_swap_shifts('68000000-0000-0000-0000-000000000001',
      '68000000-0000-0000-0000-0000000000a1', '2026-12-01 10:00+00',
      '68000000-0000-0000-0000-0000000000a2', '2026-12-01 10:00+00')$$,
  'P0002', 'An employee of the swap is not active.',
  'a swap that gives a shift to an inactive employee raises P0002');
SELECT is(
  (SELECT employee_id FROM shifts WHERE id = '68000000-0000-0000-0000-0000000000a1'),
  '68000000-0000-0000-0000-000000000011'::uuid, 'the refused swap changes no shift');

-- 12-14: a template apply with an employee who is inactive now.
SELECT throws_ok(
  $$SELECT mcp_apply_week_template(
      '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00',
      '2026-12-14 06:00+00', '2026-12-21 05:59:59.999+00',
      '[{"employee_id":"68000000-0000-0000-0000-000000000013","start_time":"2026-12-15 16:00+00","end_time":"2026-12-15 22:00+00","break_duration":0,"position":"Server","notes":null}]',
      'replace',
      (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'updated_at', s.updated_at)) FROM shifts s
       WHERE s.restaurant_id = '68000000-0000-0000-0000-000000000001'))$$,
  'PT409', 'An employee of the template is not active now.',
  'an inactive employee in the sent entries raises PT409');
SELECT is(
  (SELECT count(*)::int FROM shifts WHERE restaurant_id = '68000000-0000-0000-0000-000000000001'),
  3, 'the refused apply deletes no shift');
SELECT is(
  (mcp_apply_week_template(
      '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-0000000000c1', '2026-12-01 10:00+00',
      '2026-12-14 06:00+00', '2026-12-21 05:59:59.999+00',
      '[{"employee_id":"68000000-0000-0000-0000-000000000012","start_time":"2026-12-18 16:00+00","end_time":"2026-12-18 22:00+00","break_duration":0,"position":"Server","notes":null}]',
      'merge',
      (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'updated_at', s.updated_at)) FROM shifts s
       WHERE s.restaurant_id = '68000000-0000-0000-0000-000000000001')))->>'inserted_count',
  '1', 'an apply with active employees only inserts the shift');

-- 15-16: an explicit null punch_type.
SELECT throws_ok(
  $$SELECT mcp_update_time_punch('68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-0000000000d1',
      '2026-12-05 15:00+00', '{"punch_type":null}', 'fix type')$$,
  '22023', NULL, 'an explicit null punch_type raises 22023');
SELECT is(
  mcp_update_time_punch('68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-0000000000d1',
    '2026-12-05 15:00+00', '{"notes":"badge late"}', 'add a note')->>'status',
  'updated', 'a notes-only update with no punch_type key still saves');

SELECT * FROM finish();
ROLLBACK;
