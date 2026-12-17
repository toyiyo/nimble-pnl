-- apply_week_template_plan runs the operations of a week template dry run.
-- It has no plan logic. It checks that the state did not change (PT409),
-- checks the operations (22023), writes them, does a post-check, and writes
-- an apply record. Design: docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md
-- (3.2 and 6).
BEGIN;
SELECT plan(42);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants                    DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees                      DISABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                         DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants               DISABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates        DISABLE ROW LEVEL SECURITY;
ALTER TABLE time_off_requests              DISABLE ROW LEVEL SECURITY;
ALTER TABLE time_punches                   DISABLE ROW LEVEL SECURITY;
ALTER TABLE shift_trades                   DISABLE ROW LEVEL SECURITY;

-- Restaurant A is in America/Chicago. The week 2026-12-14 is
-- [2026-12-14 06:00Z, 2026-12-21 06:00Z). The read range is the week +/- 1 day.
INSERT INTO restaurants (id, name, timezone) VALUES
  ('68000000-0000-0000-0000-000000000001', 'Plan A', 'America/Chicago'),
  ('68000000-0000-0000-0000-000000000002', 'Plan B', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ('68000000-0000-0000-0000-000000000011', '68000000-0000-0000-0000-000000000001', 'Ana', 'Server', 'active',   true),
  ('68000000-0000-0000-0000-000000000012', '68000000-0000-0000-0000-000000000001', 'Bo',  'Server', 'active',   true),
  ('68000000-0000-0000-0000-000000000013', '68000000-0000-0000-0000-000000000001', 'Cy',  'Server', 'active',   true),
  ('68000000-0000-0000-0000-000000000014', '68000000-0000-0000-0000-000000000001', 'Di',  'Server', 'inactive', false),
  ('68000000-0000-0000-0000-000000000015', '68000000-0000-0000-0000-000000000002', 'Xi',  'Server', 'active',   true);
-- a1 equal (stays), a2 change, a3 delete, a4 locked, a5 punched, a6 traded,
-- a7 cancelled, a8 in the read range but before the week. b1 is restaurant B.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, break_duration, position, status, locked, updated_at) VALUES
  ('68000000-0000-0000-0000-0000000000a1', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000011', '2026-12-15 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000a2', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000012', '2026-12-15 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000a3', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000013', '2026-12-15 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000a4', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000011', '2026-12-16 15:00+00', '2026-12-16 23:00+00', 0, 'Server', 'scheduled', true,  '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000a5', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000012', '2026-12-16 15:00+00', '2026-12-16 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000a6', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000013', '2026-12-16 15:00+00', '2026-12-16 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000a7', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000011', '2026-12-17 15:00+00', '2026-12-17 23:00+00', 0, 'Server', 'cancelled', false, '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000a8', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000011', '2026-12-13 12:00+00', '2026-12-13 18:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00'),
  ('68000000-0000-0000-0000-0000000000b1', '68000000-0000-0000-0000-000000000002', '68000000-0000-0000-0000-000000000015', '2026-12-15 15:00+00', '2026-12-15 23:00+00', 0, 'Server', 'scheduled', false, '2026-12-01 10:00+00');
INSERT INTO time_punches (restaurant_id, employee_id, shift_id, punch_type, punch_time) VALUES
  ('68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000012', '68000000-0000-0000-0000-0000000000a5', 'clock_in', '2026-12-16 15:00+00');
INSERT INTO shift_trades (restaurant_id, offered_shift_id, offered_by_employee_id, status) VALUES
  ('68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-0000000000a6', '68000000-0000-0000-0000-000000000013', 'open');
INSERT INTO time_off_requests (id, restaurant_id, employee_id, start_date, end_date, status, updated_at) VALUES
  ('68000000-0000-0000-0000-0000000000d1', '68000000-0000-0000-0000-000000000001', '68000000-0000-0000-0000-000000000013', '2026-12-18', '2026-12-18', 'approved', '2026-12-01 10:00+00');
INSERT INTO schedule_plan_templates (id, restaurant_id, name, shifts, shift_count, updated_at) VALUES
  ('68000000-0000-0000-0000-0000000000c1', '68000000-0000-0000-0000-000000000001', 'Base week', '[]', 0, '2026-12-01 10:00+00');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('68000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'plan-owner-68@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('68000000-0000-0000-0000-000000000022', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'plan-staff-68@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('68000000-0000-0000-0000-000000000021', '68000000-0000-0000-0000-000000000001', 'owner'),
  ('68000000-0000-0000-0000-000000000022', '68000000-0000-0000-0000-000000000001', 'staff');

-- The expected state of the dry run. Employees are in id order:
-- 0 = Ana, 1 = Bo, 2 = Cy, 3 = Di (inactive).
CREATE TEMP TABLE t_state AS SELECT jsonb_build_object(
  'shifts', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'updated_at', s.updated_at) ORDER BY s.id)
             FROM shifts s WHERE s.restaurant_id = '68000000-0000-0000-0000-000000000001'),
  'time_off', (SELECT jsonb_agg(jsonb_build_object('id', t.id, 'updated_at', t.updated_at))
               FROM time_off_requests t WHERE t.restaurant_id = '68000000-0000-0000-0000-000000000001'),
  'employees', (SELECT jsonb_agg(jsonb_build_object('id', e.id, 'is_active', e.is_active) ORDER BY e.id)
                FROM employees e WHERE e.restaurant_id = '68000000-0000-0000-0000-000000000001')
) AS expected;
GRANT SELECT ON t_state TO PUBLIC;

-- The valid operations of the dry run.
CREATE TEMP TABLE t_ops AS SELECT jsonb_build_object(
  'delete', '["68000000-0000-0000-0000-0000000000a3"]'::jsonb,
  'change', '[{"id":"68000000-0000-0000-0000-0000000000a2","start_time":"2026-12-15 16:00+00","end_time":"2026-12-15 22:00+00","break_duration":30,"position":"Host","notes":"new"}]'::jsonb,
  'insert', '[{"employee_id":"68000000-0000-0000-0000-000000000011","start_time":"2026-12-17 15:00+00","end_time":"2026-12-17 23:00+00","break_duration":0,"position":"Server","notes":null},
              {"employee_id":"68000000-0000-0000-0000-000000000012","start_time":"2026-12-18 15:00+00","end_time":"2026-12-18 23:00+00","break_duration":0,"position":"Server","notes":null,"post_for_trade":true}]'::jsonb
) AS ops;
GRANT SELECT ON t_ops TO PUBLIC;

CREATE FUNCTION pg_temp.run(p_ops jsonb, p_expected jsonb, p_mode text DEFAULT 'replace',
                            p_rid uuid DEFAULT '68000000-0000-0000-0000-000000000001')
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.apply_week_template_plan(p_rid, '68000000-0000-0000-0000-0000000000c1',
    '2026-12-14', p_mode, p_ops, p_expected)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.run(jsonb, jsonb, text, uuid) TO PUBLIC;

-- A test trigger: an insert with the note 'sneak' adds one more shift. It acts
-- as a write of another session after the checks of step 4.
CREATE FUNCTION pg_temp.sneak() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.notes = 'sneak' THEN
    INSERT INTO public.shifts (restaurant_id, employee_id, start_time, end_time, position, notes)
    VALUES (NEW.restaurant_id, '68000000-0000-0000-0000-000000000013', '2026-12-19 15:00+00', '2026-12-19 23:00+00', 'Server', 'other');
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER zz_test_sneak AFTER INSERT ON public.shifts FOR EACH ROW EXECUTE FUNCTION pg_temp.sneak();

-- 1-6: function shape, grants, deprecation comments.
SELECT is((SELECT prosecdef FROM pg_proc WHERE proname = 'apply_week_template_plan'), false,
  'apply_week_template_plan is SECURITY INVOKER');
SELECT ok(NOT has_function_privilege('anon',
  'public.apply_week_template_plan(uuid,uuid,date,text,jsonb,jsonb)', 'EXECUTE'),
  'anon cannot execute apply_week_template_plan');
SELECT ok(has_function_privilege('authenticated',
  'public.apply_week_template_plan(uuid,uuid,date,text,jsonb,jsonb)', 'EXECUTE'),
  'authenticated can execute apply_week_template_plan');
SELECT ok((SELECT proconfig @> ARRAY['lock_timeout=5s'] FROM pg_proc WHERE proname = 'apply_week_template_plan'),
  'lock_timeout is a function clause');
SELECT matches(obj_description('public.apply_schedule_plan_template(uuid,timestamptz,timestamptz,jsonb,text)'::regprocedure, 'pg_proc'),
  '^DEPRECATED', 'apply_schedule_plan_template is marked DEPRECATED');
SELECT matches(obj_description('public.mcp_apply_week_template(uuid,uuid,timestamptz,timestamptz,timestamptz,jsonb,text,jsonb)'::regprocedure, 'pg_proc'),
  '^DEPRECATED', 'mcp_apply_week_template is marked DEPRECATED');

ALTER TABLE restaurants                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE shifts                         ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants               ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_plan_templates        ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_off_requests              ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_punches                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE shift_trades                   ENABLE ROW LEVEL SECURITY;

-- The staff block.
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"68000000-0000-0000-0000-000000000022","role":"authenticated"}', true);
-- 7
SELECT throws_ok($$SELECT pg_temp.run((SELECT ops FROM t_ops), (SELECT expected FROM t_state))$$,
  '42501', NULL, 'role denial: staff cannot apply');

-- The owner block.
SELECT set_config('request.jwt.claims', '{"sub":"68000000-0000-0000-0000-000000000021","role":"authenticated"}', true);
-- 8
SELECT throws_ok($$SELECT pg_temp.run('{"delete":[],"change":[],"insert":[]}', '{"shifts":[],"time_off":[],"employees":[]}',
    'replace', '68000000-0000-0000-0000-000000000002')$$,
  '42501', NULL, 'tenant isolation: the owner of A cannot apply in B');

-- 9-12: the state changed after the dry run.
SELECT throws_ok($$SELECT pg_temp.run((SELECT ops FROM t_ops),
    jsonb_set((SELECT expected FROM t_state), '{shifts,0,updated_at}', '"2026-11-01T10:00:00+00:00"'))$$,
  'PT409', NULL, 'a shift change gives PT409');
SELECT throws_ok($$SELECT pg_temp.run((SELECT ops FROM t_ops),
    jsonb_set((SELECT expected FROM t_state), '{time_off}', '[]'))$$,
  'PT409', NULL, 'a time off change gives PT409');
SELECT throws_ok($$SELECT pg_temp.run((SELECT ops FROM t_ops),
    jsonb_set((SELECT expected FROM t_state), '{employees,3,is_active}', 'true'))$$,
  'PT409', NULL, 'a deactivation gives PT409');
SELECT throws_ok($$SELECT pg_temp.run((SELECT ops FROM t_ops),
    jsonb_set((SELECT expected FROM t_state), '{employees,0,is_active}', 'false'))$$,
  'PT409', NULL, 'a reactivation gives PT409');

-- 13-27: the operations are not valid.
SELECT throws_ok($$SELECT pg_temp.run('{"delete":["68000000-0000-0000-0000-0000000000b1"],"change":[],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'an op id not in expected gives 22023');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":["68000000-0000-0000-0000-0000000000a4"],"change":[],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a locked shift is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":["68000000-0000-0000-0000-0000000000a5"],"change":[],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a punched shift is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":[],"change":[{"id":"68000000-0000-0000-0000-0000000000a6","notes":"x"}],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a traded shift is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":["68000000-0000-0000-0000-0000000000a7"],"change":[],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a cancelled shift is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":["68000000-0000-0000-0000-0000000000a8"],"change":[],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a shift that starts before the week is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":["68000000-0000-0000-0000-0000000000a3"],"change":[{"id":"68000000-0000-0000-0000-0000000000a3","notes":"x"}],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'an id in the delete list and the change list is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":["68000000-0000-0000-0000-0000000000a3","68000000-0000-0000-0000-0000000000a3"],"change":[],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a duplicate id is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":[],"change":[{"id":"68000000-0000-0000-0000-0000000000a2","start_time":"2026-12-22 15:00+00","end_time":"2026-12-22 23:00+00"}],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a change with a new start out of the week is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":[],"change":[{"id":"68000000-0000-0000-0000-0000000000a2","employee_id":"68000000-0000-0000-0000-000000000011"}],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a change of the employee is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":[],"change":[{"id":"68000000-0000-0000-0000-0000000000a2","break_duration":-5}],"insert":[]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'a change with a negative break is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":[],"change":[],"insert":[{"employee_id":"68000000-0000-0000-0000-000000000015","start_time":"2026-12-17 15:00+00","end_time":"2026-12-17 23:00+00","break_duration":0,"position":"Server"}]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'an insert for an employee of another restaurant is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":[],"change":[],"insert":[{"employee_id":"68000000-0000-0000-0000-000000000011","start_time":"2026-12-21 06:00+00","end_time":"2026-12-21 12:00+00","break_duration":0,"position":"Server"}]}', (SELECT expected FROM t_state))$$,
  '22023', NULL, 'an insert that starts at the week end is refused');
SELECT throws_ok($$SELECT pg_temp.run(jsonb_build_object('delete', '[]'::jsonb, 'change', '[]'::jsonb, 'insert',
      (SELECT jsonb_agg('{"employee_id":"68000000-0000-0000-0000-000000000011","start_time":"2026-12-17 15:00+00","end_time":"2026-12-17 16:00+00","break_duration":0,"position":"Server"}'::jsonb)
       FROM generate_series(1, 501))), (SELECT expected FROM t_state))$$,
  '22023', NULL, 'more than 500 inserts is refused');
SELECT throws_ok($$SELECT pg_temp.run('{"delete":["68000000-0000-0000-0000-0000000000a3"],"change":[],"insert":[]}', (SELECT expected FROM t_state), 'fill_gaps')$$,
  '22023', NULL, 'fill_gaps refuses a delete');

-- 28: post-check. The test trigger adds a shift after the checks.
SELECT throws_ok($$SELECT pg_temp.run('{"delete":[],"change":[],"insert":[{"employee_id":"68000000-0000-0000-0000-000000000011","start_time":"2026-12-17 15:00+00","end_time":"2026-12-17 23:00+00","break_duration":0,"position":"Server","notes":"sneak"}]}', (SELECT expected FROM t_state))$$,
  'PT409', NULL, 'post-check: an insert after the checks gives PT409');

-- 29: the apply.
CREATE TEMP TABLE t_result AS SELECT pg_temp.run((SELECT ops FROM t_ops), (SELECT expected FROM t_state)) AS r;
SELECT is((SELECT jsonb_build_object('deleted', r->'deleted_count', 'changed', r->'changed_count',
                                     'inserted', r->'inserted_count', 'traded', r->'trade_count') FROM t_result),
  '{"deleted": 1, "changed": 1, "inserted": 2, "traded": 1}'::jsonb,
  'the apply returns the counts');
-- 30-32
SELECT is((SELECT count(*)::int FROM shifts WHERE id = '68000000-0000-0000-0000-0000000000a3'), 0,
  'the delete op deletes the shift');
SELECT is((SELECT jsonb_build_object('start', start_time = '2026-12-15 16:00+00', 'break', break_duration,
                                     'position', position, 'notes', notes)
           FROM shifts WHERE id = '68000000-0000-0000-0000-0000000000a2'),
  '{"start": true, "break": 30, "position": "Host", "notes": "new"}'::jsonb,
  'change keeps the id and sets the new values');
SELECT is((SELECT updated_at FROM shifts WHERE id = '68000000-0000-0000-0000-0000000000a1'), '2026-12-01 10:00+00'::timestamptz,
  'an equal shift stays');
-- 33
SELECT is((SELECT status FROM shifts WHERE id = '68000000-0000-0000-0000-0000000000a7'), 'cancelled',
  'a cancelled shift stays');
-- 34-35
SELECT is((SELECT count(*)::int FROM shifts
           WHERE id IN (SELECT jsonb_array_elements_text(r->'inserted_ids')::uuid FROM t_result)
             AND source = 'template' AND status = 'scheduled' AND is_published = false AND locked = false), 2,
  'inserts have source template, status scheduled, not published, not locked');
SELECT is((SELECT count(*)::int FROM shift_trades st JOIN shifts s ON s.id = st.offered_shift_id
           WHERE s.employee_id = '68000000-0000-0000-0000-000000000012'
             AND s.start_time = '2026-12-18 15:00+00' AND st.status = 'open'), 1,
  'a post_for_trade insert gets an open trade');
-- 36-38: the apply record.
SELECT is((SELECT jsonb_build_object('mode', mode, 'week', week_start, 'by', applied_by, 'tpl', template_id)
           FROM schedule_template_applications WHERE id = (SELECT (r->>'application_id')::uuid FROM t_result)),
  '{"mode": "replace", "week": "2026-12-14", "by": "68000000-0000-0000-0000-000000000021", "tpl": "68000000-0000-0000-0000-0000000000c1"}'::jsonb,
  'the apply writes an apply record');
SELECT ok((SELECT slots @> ARRAY['68000000-0000-0000-0000-000000000011:2026-12-17',
                                 '68000000-0000-0000-0000-000000000012:2026-12-15',
                                 '68000000-0000-0000-0000-000000000012:2026-12-18']
           FROM schedule_template_applications WHERE id = (SELECT (r->>'application_id')::uuid FROM t_result)),
  'the apply record lists the written slots');
SELECT is((SELECT applied_at FROM schedule_template_applications WHERE id = (SELECT (r->>'application_id')::uuid FROM t_result)),
          (SELECT updated_at FROM shifts WHERE id = '68000000-0000-0000-0000-0000000000a2'),
  'applied_at equals updated_at of the changed shift');
-- 39
SELECT throws_ok($$INSERT INTO schedule_template_applications (restaurant_id, week_start, mode, applied_by, slots)
    VALUES ('68000000-0000-0000-0000-000000000001', '2026-12-14', 'replace', '68000000-0000-0000-0000-000000000022', '{}')$$,
  '42501', NULL, 'RLS refuses a direct insert with another applied_by');
-- 40
SELECT throws_ok($$SELECT pg_temp.run((SELECT ops FROM t_ops), (SELECT expected FROM t_state))$$,
  'PT409', NULL, 'a second apply of the same dry run gives PT409');
-- 41: a fresh dry run with no operations is valid and changes nothing.
SET LOCAL role TO postgres;
CREATE TEMP TABLE t_state2 AS SELECT jsonb_build_object(
  'shifts', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'updated_at', s.updated_at))
             FROM shifts s WHERE s.restaurant_id = '68000000-0000-0000-0000-000000000001'),
  'time_off', (SELECT expected->'time_off' FROM t_state),
  'employees', (SELECT expected->'employees' FROM t_state)) AS expected;
GRANT SELECT ON t_state2 TO PUBLIC;
SET LOCAL role = 'authenticated';
SELECT is((SELECT r->'inserted_count' FROM (SELECT pg_temp.run('{"delete":[],"change":[],"insert":[]}', (SELECT expected FROM t_state2), 'fill_gaps') AS r) x),
  '0'::jsonb, 'fill_gaps with no operations writes nothing');

SET LOCAL role TO postgres;
-- 42
SELECT is((SELECT updated_at FROM shifts WHERE id = '68000000-0000-0000-0000-0000000000b1'), '2026-12-01 10:00+00'::timestamptz,
  'tenant isolation: the shift of restaurant B is not touched');

SELECT * FROM finish();
ROLLBACK;
