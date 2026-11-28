-- ============================================================================
-- Tests: MCP availability write functions
--   availability_write_token, mcp_set_recurring_availability,
--   mcp_set_availability_exception
-- Design: docs/superpowers/specs/2026-11-28-mcp-availability-tools-design.md
--   sections 6, 7.1 and 10.
--
-- The tests run as the superuser and set request.jwt.claims to act as a user.
-- The functions are SECURITY DEFINER, so the role does not change the result.
-- Fixture namespace: UUIDs that start with 2811....
-- ============================================================================

BEGIN;
SELECT plan(36);

SET LOCAL client_min_messages TO WARNING;

CREATE TEMP TABLE t_ids AS SELECT
  '28110000-0000-0000-0000-000000000001'::uuid AS r1,
  '28110000-0000-0000-0000-000000000002'::uuid AS r2,
  '28110000-0000-0000-0000-000000000011'::uuid AS e1,
  '28110000-0000-0000-0000-000000000012'::uuid AS e2,
  '28110000-0000-0000-0000-000000000021'::uuid AS u_owner,
  '28110000-0000-0000-0000-000000000022'::uuid AS u_staff,
  '28110000-0000-0000-0000-000000000023'::uuid AS u_acct,
  '28110000-0000-0000-0000-000000000024'::uuid AS u_opsmgr,
  '28110000-0000-0000-0000-000000000025'::uuid AS u_other;
GRANT ALL ON t_ids TO PUBLIC;

CREATE TEMP TABLE t_tok (k text PRIMARY KEY, v text);
GRANT ALL ON t_tok TO PUBLIC;

CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

INSERT INTO auth.users (id, email) VALUES
  ((SELECT u_owner FROM t_ids), 'mcp-avail-owner@example.com'),
  ((SELECT u_staff FROM t_ids), 'mcp-avail-staff@example.com'),
  ((SELECT u_acct FROM t_ids), 'mcp-avail-acct@example.com'),
  ((SELECT u_opsmgr FROM t_ids), 'mcp-avail-opsmgr@example.com'),
  ((SELECT u_other FROM t_ids), 'mcp-avail-other@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT r1 FROM t_ids), 'MCP Avail Chicago', 'America/Chicago'),
  ((SELECT r2 FROM t_ids), 'MCP Avail Other', 'America/Chicago');

INSERT INTO employees (id, restaurant_id, name, position, status) VALUES
  ((SELECT e1 FROM t_ids), (SELECT r1 FROM t_ids), 'Ana', 'Server', 'active'),
  ((SELECT e2 FROM t_ids), (SELECT r2 FROM t_ids), 'Ben', 'Server', 'active');

INSERT INTO user_restaurants (user_id, restaurant_id, role, role_id) VALUES
  ((SELECT u_owner FROM t_ids), (SELECT r1 FROM t_ids), 'owner', NULL),
  ((SELECT u_staff FROM t_ids), (SELECT r1 FROM t_ids), 'staff', NULL),
  ((SELECT u_acct FROM t_ids), (SELECT r1 FROM t_ids), 'collaborator_accountant', NULL),
  ((SELECT u_opsmgr FROM t_ids), (SELECT r1 FROM t_ids), 'operations_manager', NULL),
  ((SELECT u_other FROM t_ids), (SELECT r2 FROM t_ids), 'owner', NULL)
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role, role_id = EXCLUDED.role_id;

-- ---------------------------------------------------------------------------
-- 1-3. The functions exist.
-- ---------------------------------------------------------------------------
SELECT has_function('public', 'availability_write_token',
  ARRAY['uuid','uuid','text','integer','date','boolean','time without time zone','time without time zone','text','time without time zone','time without time zone'],
  'availability_write_token exists');
SELECT has_function('public', 'mcp_set_recurring_availability',
  ARRAY['uuid','uuid','integer','boolean','time without time zone','time without time zone','text','text'],
  'mcp_set_recurring_availability exists');
SELECT has_function('public', 'mcp_set_availability_exception',
  ARRAY['uuid','uuid','date','boolean','time without time zone','time without time zone','time without time zone','time without time zone','text','text'],
  'mcp_set_availability_exception exists');

-- ---------------------------------------------------------------------------
-- 4-5. Grants: anon cannot execute, authenticated can.
-- ---------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon',
  'public.mcp_set_recurring_availability(uuid,uuid,integer,boolean,time,time,text,text)', 'execute'),
  'anon cannot execute mcp_set_recurring_availability');
SELECT ok(has_function_privilege('authenticated',
  'public.mcp_set_availability_exception(uuid,uuid,date,boolean,time,time,time,time,text,text)', 'execute'),
  'authenticated can execute mcp_set_availability_exception');

-- ---------------------------------------------------------------------------
-- 6-10. Recurring write stores the local input. The trigger fills legacy.
-- ---------------------------------------------------------------------------
SELECT pg_temp.as_user((SELECT u_owner FROM t_ids));

-- A UI exception that the recurring write must not touch.
INSERT INTO availability_exceptions (restaurant_id, employee_id, date, is_available, reason)
VALUES ((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), '2027-01-08', false, 'ui exception');

-- Two UI windows on Friday. The write replaces both.
INSERT INTO employee_availability (restaurant_id, employee_id, day_of_week, is_available, start_time_local, end_time_local)
VALUES ((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 5, true, '06:00', '09:00'),
       ((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 5, true, '19:00', '21:00');

INSERT INTO t_tok VALUES ('rec1', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '10:00', '18:00', 'mcp note'));

CREATE TEMP TABLE t_rec1 AS SELECT * FROM mcp_set_recurring_availability(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 5, true, '10:00', '18:00', 'mcp note',
  (SELECT v FROM t_tok WHERE k = 'rec1'));

SELECT is(
  (SELECT (start_time_local, end_time_local, is_available, notes)::text FROM t_rec1),
  ('10:00:00'::time, '18:00:00'::time, true, 'mcp note'::text)::text,
  'recurring write returns the stored local row');
SELECT is(
  (SELECT start_time FROM employee_availability WHERE id = (SELECT id FROM t_rec1)),
  public.availability_shift_time('10:00'::time, -public.availability_noon_offset(now(), 'America/Chicago')),
  'trigger fills the legacy start');
SELECT is(
  (SELECT end_time FROM employee_availability WHERE id = (SELECT id FROM t_rec1)),
  public.availability_shift_time('18:00'::time, -public.availability_noon_offset(now(), 'America/Chicago')),
  'trigger fills the legacy end');
SELECT is(
  (SELECT count(*)::int FROM employee_availability WHERE employee_id = (SELECT e1 FROM t_ids) AND day_of_week = 5),
  1, 'recurring write replaces every row of the day');
SELECT is(
  (SELECT count(*)::int FROM availability_exceptions WHERE employee_id = (SELECT e1 FROM t_ids)),
  1, 'recurring write does not touch exceptions');

-- ---------------------------------------------------------------------------
-- 11-13. A UI update makes the token stale. A stale token changes no row.
-- ---------------------------------------------------------------------------
INSERT INTO t_tok VALUES ('rec2', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL));
UPDATE employee_availability SET notes = 'ui edit' WHERE id = (SELECT id FROM t_rec1);
SELECT isnt(
  availability_write_token((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL),
  (SELECT v FROM t_tok WHERE k = 'rec2'),
  'token changes after a UI update');
SELECT throws_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 5, true, '09:00', '17:00', NULL, %L)$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), (SELECT v FROM t_tok WHERE k = 'rec2')),
  'PT409', 'STALE_PREVIEW', 'a stale token raises PT409');
SELECT is(
  (SELECT (start_time_local, notes)::text FROM employee_availability WHERE id = (SELECT id FROM t_rec1)),
  ('10:00:00'::time, 'ui edit'::text)::text,
  'a stale token changes no row');

-- ---------------------------------------------------------------------------
-- 14. A UI insert makes the token stale.
-- ---------------------------------------------------------------------------
INSERT INTO t_tok VALUES ('rec3', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL));
INSERT INTO employee_availability (restaurant_id, employee_id, day_of_week, is_available, start_time_local, end_time_local)
VALUES ((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 5, true, '20:00', '22:00');
SELECT isnt(
  availability_write_token((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL),
  (SELECT v FROM t_tok WHERE k = 'rec3'),
  'token changes after a UI insert');

-- ---------------------------------------------------------------------------
-- 15. A time zone change makes the token stale.
-- ---------------------------------------------------------------------------
INSERT INTO t_tok VALUES ('rec4', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL));
UPDATE restaurants SET timezone = 'America/New_York' WHERE id = (SELECT r1 FROM t_ids);
SELECT isnt(
  availability_write_token((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL),
  (SELECT v FROM t_tok WHERE k = 'rec4'),
  'token changes after a time zone change');
UPDATE restaurants SET timezone = 'America/Chicago' WHERE id = (SELECT r1 FROM t_ids);

-- ---------------------------------------------------------------------------
-- 16-17. Other input gives another token. The same input gives the same one.
-- ---------------------------------------------------------------------------
SELECT is(
  availability_write_token((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL),
  availability_write_token((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL),
  'the same state and input give the same token');
SELECT isnt(
  availability_write_token((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:30', NULL),
  availability_write_token((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 5, NULL, true, '09:00', '17:00', NULL),
  'other input gives another token');

-- ---------------------------------------------------------------------------
-- 18. A closed day stores the placeholder 00:00 to 23:59.
-- ---------------------------------------------------------------------------
INSERT INTO t_tok VALUES ('rec5', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 0, NULL, false, NULL, NULL, NULL));
SELECT is(
  (SELECT (is_available, start_time_local, end_time_local)::text FROM mcp_set_recurring_availability(
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 0, false, NULL, NULL, NULL,
    (SELECT v FROM t_tok WHERE k = 'rec5'))),
  (false, '00:00:00'::time, '23:59:00'::time)::text,
  'closed day stores the placeholder times');

-- ---------------------------------------------------------------------------
-- 19-21. The exception write stores the UTC values that it gets.
-- ---------------------------------------------------------------------------
INSERT INTO availability_exceptions (restaurant_id, employee_id, date, is_available, start_time, end_time, reason)
VALUES ((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), '2027-03-14', true, '15:00', '16:00', 'ui a'),
       ((SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), '2027-03-14', false, NULL, NULL, 'ui b');

INSERT INTO t_tok VALUES ('exc1', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'exception', NULL, '2027-03-14', true, '20:00', '00:00', 'late',
  '01:00', '05:00'));
SELECT is(
  (SELECT (start_time, end_time, is_available, reason)::text FROM mcp_set_availability_exception(
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), '2027-03-14', true, '20:00', '00:00', '01:00', '05:00', 'late',
    (SELECT v FROM t_tok WHERE k = 'exc1'))),
  ('01:00:00'::time, '05:00:00'::time, true, 'late'::text)::text,
  'exception write stores the UTC values that it gets');
SELECT is(
  (SELECT count(*)::int FROM availability_exceptions WHERE employee_id = (SELECT e1 FROM t_ids) AND date = '2027-03-14'),
  1, 'exception write replaces every exception of the date');

INSERT INTO t_tok VALUES ('exc2', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'exception', NULL, '2027-03-15', false, NULL, NULL, NULL));
SELECT is(
  (SELECT (start_time IS NULL AND end_time IS NULL AND NOT is_available) FROM mcp_set_availability_exception(
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), '2027-03-15', false, NULL, NULL, NULL, NULL, NULL,
    (SELECT v FROM t_tok WHERE k = 'exc2'))),
  true, 'unavailable exception stores NULL times');

-- ---------------------------------------------------------------------------
-- 22. A UI change to the exception makes the token stale.
-- ---------------------------------------------------------------------------
INSERT INTO t_tok VALUES ('exc3', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'exception', NULL, '2027-03-15', true, '10:00', '12:00', NULL,
  '15:00', '17:00'));
UPDATE availability_exceptions SET reason = 'ui edit'
WHERE employee_id = (SELECT e1 FROM t_ids) AND date = '2027-03-15';
SELECT throws_ok(
  format($$SELECT mcp_set_availability_exception(%L, %L, '2027-03-15', true, '10:00', '12:00', '15:00', '17:00', NULL, %L)$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), (SELECT v FROM t_tok WHERE k = 'exc3')),
  'PT409', 'STALE_PREVIEW', 'a stale exception token raises PT409');

-- ---------------------------------------------------------------------------
-- 23-27. Bad input raises PT422.
-- ---------------------------------------------------------------------------
SELECT throws_ok(
  format($$SELECT availability_write_token(%L, %L, 'recurring', 5, NULL, true, '10:00', NULL, NULL)$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  'PT422', NULL, 'token: an incomplete time pair raises PT422');
SELECT throws_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 5, true, NULL, '18:00', NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  'PT422', NULL, 'recurring: an incomplete time pair raises PT422');
SELECT throws_ok(
  format($$SELECT mcp_set_availability_exception(%L, %L, '2027-03-16', true, '10:00', '12:00', '15:00', NULL, NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  'PT422', NULL, 'exception: an incomplete UTC pair raises PT422');
SELECT throws_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 5, true, '10:00', '10:00', NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  'PT422', NULL, 'recurring: equal start and end raise PT422');
SELECT throws_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 7, true, '10:00', '18:00', NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  'PT422', NULL, 'recurring: a day out of range raises PT422');

-- ---------------------------------------------------------------------------
-- 28. An employee of another restaurant gives 23503.
-- ---------------------------------------------------------------------------
SELECT throws_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 5, true, '10:00', '18:00', NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e2 FROM t_ids)),
  '23503', NULL, 'an employee of another restaurant gives 23503');

-- ---------------------------------------------------------------------------
-- 29-34. Roles. Staff, collaborator_accountant, and another tenant get 42501.
-- ---------------------------------------------------------------------------
SELECT pg_temp.as_user((SELECT u_staff FROM t_ids));
SELECT throws_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 5, true, '10:00', '18:00', NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  '42501', NULL, 'staff cannot write recurring availability');
SELECT throws_ok(
  format($$SELECT availability_write_token(%L, %L, 'recurring', 5, NULL, true, '10:00', '18:00', NULL)$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  '42501', NULL, 'staff cannot compute a token');

SELECT pg_temp.as_user((SELECT u_acct FROM t_ids));
SELECT throws_ok(
  format($$SELECT mcp_set_availability_exception(%L, %L, '2027-03-16', false, NULL, NULL, NULL, NULL, NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  '42501', NULL, 'collaborator_accountant cannot write an exception');

SELECT pg_temp.as_user((SELECT u_other FROM t_ids));
SELECT throws_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 5, true, '10:00', '18:00', NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  '42501', NULL, 'a user of another restaurant cannot write');

SELECT pg_temp.as_user((SELECT u_opsmgr FROM t_ids));
INSERT INTO t_tok VALUES ('ops1', availability_write_token(
  (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), 'recurring', 2, NULL, true, '11:00', '15:00', NULL));
SELECT lives_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 2, true, '11:00', '15:00', NULL, %L)$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids), (SELECT v FROM t_tok WHERE k = 'ops1')),
  'operations_manager can write');
SELECT is(
  (SELECT start_time_local FROM employee_availability WHERE employee_id = (SELECT e1 FROM t_ids) AND day_of_week = 2),
  '11:00:00'::time, 'operations_manager write is stored');

-- ---------------------------------------------------------------------------
-- 35-36. No caller (no JWT) gets 42501.
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claims', '', true);
SELECT throws_ok(
  format($$SELECT mcp_set_recurring_availability(%L, %L, 5, true, '10:00', '18:00', NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  '42501', NULL, 'no caller cannot write recurring availability');
SELECT throws_ok(
  format($$SELECT mcp_set_availability_exception(%L, %L, '2027-03-16', false, NULL, NULL, NULL, NULL, NULL, 'x')$$,
    (SELECT r1 FROM t_ids), (SELECT e1 FROM t_ids)),
  '42501', NULL, 'no caller cannot write an exception');

SELECT * FROM finish();
ROLLBACK;
