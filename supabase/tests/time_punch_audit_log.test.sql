-- The punch write functions of the connector write the punch and one audit
-- row in the same transaction. They must refuse a role other than owner or
-- manager, refuse a punch of another restaurant, give PT409 on a stale
-- updated_at, require a reason, give 'duplicate' for a replayed create, and
-- give 'deleted' (no new punch) for a replay after a delete. A manager of one
-- restaurant cannot write the punches of another restaurant. The audit table
-- must have no write path for authenticated, and its read policy must hide
-- the rows of another restaurant and hide all rows from staff.
BEGIN;
SELECT plan(36);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants      DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees        DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants DISABLE ROW LEVEL SECURITY;
ALTER TABLE time_punches     DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '65000000-0000-0000-0000-000000000001'::uuid AS rid,
  '65000000-0000-0000-0000-000000000002'::uuid AS rid_b,
  '65000000-0000-0000-0000-000000000011'::uuid AS emp,
  '65000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '65000000-0000-0000-0000-000000000021'::uuid AS uid_mgr,
  '65000000-0000-0000-0000-000000000022'::uuid AS uid_staff,
  '65000000-0000-0000-0000-0000000000a1'::uuid AS p1,
  '65000000-0000-0000-0000-0000000000a2'::uuid AS p2,
  '65000000-0000-0000-0000-0000000000b1'::uuid AS pb,
  '65000000-0000-0000-0000-0000000000a3'::uuid AS p3;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM time_punch_audit_log WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM time_punches     WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM user_restaurants WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM employees        WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM restaurants      WHERE id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids),   'Punch A', 'America/Chicago'),
  ((SELECT rid_b FROM t_ids), 'Punch B', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ((SELECT emp FROM t_ids),   (SELECT rid FROM t_ids),   'Ana', 'Server', 'active', true),
  ((SELECT emp_b FROM t_ids), (SELECT rid_b FROM t_ids), 'Bo',  'Cook',   'active', true);
INSERT INTO time_punches (id, restaurant_id, employee_id, punch_type, punch_time, updated_at) VALUES
  ((SELECT p2 FROM t_ids), (SELECT rid FROM t_ids),   (SELECT emp FROM t_ids),   'clock_out', '2026-12-05 23:00+00', '2026-12-05 23:00+00'),
  ((SELECT pb FROM t_ids), (SELECT rid_b FROM t_ids), (SELECT emp_b FROM t_ids), 'clock_in',  '2026-12-05 15:00+00', '2026-12-05 15:00+00');

INSERT INTO time_punch_audit_log (restaurant_id, punch_id, employee_id, action, after, reason, changed_by) VALUES
  ((SELECT rid_b FROM t_ids), (SELECT pb FROM t_ids), (SELECT emp_b FROM t_ids), 'create', '{}'::jsonb, 'seed B',
   '65000000-0000-0000-0000-000000000021');
INSERT INTO time_punch_audit_log (restaurant_id, punch_id, employee_id, action, after, reason, changed_by) VALUES
  ((SELECT rid FROM t_ids), (SELECT p2 FROM t_ids), (SELECT emp FROM t_ids), 'create', '{}'::jsonb, 'seed A',
   '65000000-0000-0000-0000-000000000021');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_mgr FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'punch-mgr-65@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ((SELECT uid_staff FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'punch-staff-65@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_mgr FROM t_ids),   (SELECT rid FROM t_ids), 'manager'),
  ((SELECT uid_staff FROM t_ids), (SELECT rid FROM t_ids), 'staff');

-- 1-3: the shape.
SELECT has_table('public', 'time_punch_audit_log', 'the audit table exists');
SELECT is(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.time_punch_audit_log'::regclass),
  true, 'the audit table has RLS on');
SELECT ok(
  (SELECT bool_and(prosecdef) FROM pg_proc
   WHERE proname IN ('mcp_create_time_punch', 'mcp_update_time_punch', 'mcp_delete_time_punch')),
  'the 3 punch functions are SECURITY DEFINER');
-- 4-6: the grants.
SELECT ok(NOT has_table_privilege('authenticated', 'public.time_punch_audit_log', 'INSERT'),
  'authenticated cannot INSERT into the audit table');
SELECT ok(NOT has_table_privilege('authenticated', 'public.time_punch_audit_log', 'DELETE'),
  'authenticated cannot DELETE from the audit table');
SELECT ok(NOT has_function_privilege('anon',
  'public.mcp_create_time_punch(uuid,uuid,uuid,text,timestamptz,text,text)', 'EXECUTE'),
  'anon cannot execute mcp_create_time_punch');

ALTER TABLE restaurants      ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees        ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_punches     ENABLE ROW LEVEL SECURITY;

-- The staff block.
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"65000000-0000-0000-0000-000000000022","role":"authenticated"}', true);
-- 7
SELECT throws_ok(
  $$SELECT mcp_create_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a1',
      '65000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 15:00+00', NULL, 'missed punch')$$,
  '42501', NULL, 'staff cannot create a punch');
-- 8
SELECT throws_ok(
  $$SELECT mcp_delete_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a2',
      '2026-12-05 23:00+00', 'wrong')$$,
  '42501', NULL, 'staff cannot delete a punch');

-- The manager block.
SELECT set_config('request.jwt.claims', '{"sub":"65000000-0000-0000-0000-000000000021","role":"authenticated"}', true);
-- 9
SELECT throws_ok(
  $$SELECT mcp_create_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a1',
      '65000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 15:00+00', NULL, '  ')$$,
  '22023', NULL, 'an empty reason raises 22023');
-- 10
SELECT throws_ok(
  $$SELECT mcp_create_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a1',
      '65000000-0000-0000-0000-000000000012', 'clock_in', '2026-12-05 15:00+00', NULL, 'missed punch')$$,
  'P0002', NULL, 'an employee of another restaurant is not found');
-- 11
SELECT is(
  mcp_create_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a1',
    '65000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 15:00+00', 'badge broke', 'missed punch')->>'status',
  'created', 'a manager creates a punch');
-- 12
SELECT is(
  mcp_create_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a1',
    '65000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 15:00+00', 'badge broke', 'missed punch')->>'status',
  'duplicate', 'a replay of the same id gives duplicate');
-- 13
SELECT results_eq(
  $$SELECT action, reason, changed_by, before IS NULL, after->>'punch_type'
    FROM time_punch_audit_log WHERE punch_id = '65000000-0000-0000-0000-0000000000a1'$$,
  $$VALUES ('create'::text, 'missed punch'::text, '65000000-0000-0000-0000-000000000021'::uuid, true, 'clock_in'::text)$$,
  'the create writes one audit row with the reason and the user');
-- 14
SELECT is(
  (SELECT created_by FROM time_punches WHERE id = '65000000-0000-0000-0000-0000000000a1'),
  '65000000-0000-0000-0000-000000000021'::uuid, 'the new punch holds created_by');
-- 15
SELECT throws_ok(
  $$SELECT mcp_update_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a2',
      '2026-12-01 00:00+00', '{"punch_time":"2026-12-05T23:30:00Z"}', 'left late')$$,
  'PT409', NULL, 'a stale updated_at raises PT409');
-- 16
SELECT throws_ok(
  $$SELECT mcp_update_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000b1',
      '2026-12-05 15:00+00', '{"punch_time":"2026-12-05T16:00:00Z"}', 'other')$$,
  'P0002', NULL, 'a punch of another restaurant is not found');
-- 17
SELECT throws_ok(
  $$SELECT mcp_update_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a2',
      '2026-12-05 23:00+00', '{"employee_id":"65000000-0000-0000-0000-000000000011"}', 'move')$$,
  '22023', NULL, 'an unknown field raises 22023');
-- 18
SELECT is(
  mcp_update_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a2',
    '2026-12-05 23:00+00', '{"punch_time":"2026-12-05T23:30:00Z"}', 'left late')->>'status',
  'updated', 'a manager updates a punch');
-- 19
SELECT results_eq(
  $$SELECT punch_time, modified_by FROM time_punches WHERE id = '65000000-0000-0000-0000-0000000000a2'$$,
  $$VALUES ('2026-12-05 23:30+00'::timestamptz, '65000000-0000-0000-0000-000000000021'::uuid)$$,
  'the update is saved with modified_by');
-- 20
SELECT results_eq(
  $$SELECT action, (before->>'punch_time')::timestamptz, (after->>'punch_time')::timestamptz
    FROM time_punch_audit_log WHERE punch_id = '65000000-0000-0000-0000-0000000000a2' AND action = 'update'$$,
  $$VALUES ('update'::text, '2026-12-05 23:00+00'::timestamptz, '2026-12-05 23:30+00'::timestamptz)$$,
  'the update audit row holds before and after');
-- 21
SELECT is(
  mcp_delete_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a2',
    (SELECT COALESCE(updated_at, created_at) FROM time_punches WHERE id = '65000000-0000-0000-0000-0000000000a2'),
    'duplicate punch')->>'status',
  'deleted', 'a manager deletes a punch');
-- 22
SELECT is(
  (SELECT count(*)::int FROM time_punches WHERE id = '65000000-0000-0000-0000-0000000000a2'),
  0, 'the punch is gone');
-- 23
SELECT results_eq(
  $$SELECT action, after IS NULL, reason FROM time_punch_audit_log
    WHERE punch_id = '65000000-0000-0000-0000-0000000000a2' AND action = 'delete'$$,
  $$VALUES ('delete'::text, true, 'duplicate punch'::text)$$,
  'the delete audit row stays after the punch is gone');
-- 24
SELECT throws_ok(
  $$INSERT INTO time_punch_audit_log (restaurant_id, punch_id, employee_id, action, reason, changed_by)
    VALUES ('65000000-0000-0000-0000-000000000001', gen_random_uuid(), '65000000-0000-0000-0000-000000000011',
            'create', 'forged', '65000000-0000-0000-0000-000000000021')$$,
  '42501', NULL, 'a manager cannot write the audit table directly');
-- 25
SELECT throws_ok(
  $$SELECT mcp_delete_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a1',
      '2000-01-01 00:00+00', 'wrong')$$,
  'PT409', NULL, 'a stale updated_at on a delete raises PT409');
-- 26
SELECT throws_ok(
  $$SELECT mcp_delete_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000b1',
      '2026-12-05 15:00+00', 'other')$$,
  'P0002', NULL, 'a delete of a punch of another restaurant is not found');
-- 27
SELECT throws_ok(
  $$SELECT mcp_create_time_punch('65000000-0000-0000-0000-000000000002', gen_random_uuid(),
      '65000000-0000-0000-0000-000000000012', 'clock_in', '2026-12-05 15:00+00', NULL, 'other place')$$,
  '42501', NULL, 'a manager of A cannot create a punch in B');
-- 28
SELECT throws_ok(
  $$SELECT mcp_update_time_punch('65000000-0000-0000-0000-000000000002', '65000000-0000-0000-0000-0000000000b1',
      '2026-12-05 15:00+00', '{"punch_time":"2026-12-05T16:00:00Z"}', 'other place')$$,
  '42501', NULL, 'a manager of A cannot update a punch in B');
-- 29
SELECT throws_ok(
  $$SELECT mcp_delete_time_punch('65000000-0000-0000-0000-000000000002', '65000000-0000-0000-0000-0000000000b1',
      '2026-12-05 15:00+00', 'other place')$$,
  '42501', NULL, 'a manager of A cannot delete a punch in B');
-- 30
SELECT is(
  (SELECT count(*)::int FROM time_punch_audit_log WHERE restaurant_id = '65000000-0000-0000-0000-000000000002'),
  0, 'a manager of A cannot read the audit rows of B');
-- 31
SELECT is(
  mcp_create_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a3',
    '65000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-06 15:00+00', NULL, 'missed punch')->>'status',
  'created', 'a manager creates a second punch');
-- 32
SELECT is(
  mcp_delete_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a3',
    (SELECT COALESCE(updated_at, created_at) FROM time_punches WHERE id = '65000000-0000-0000-0000-0000000000a3'),
    'double clock-in')->>'status',
  'deleted', 'the manager deletes that punch');
-- 33
SELECT is(
  mcp_create_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a3',
    '65000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-06 15:00+00', NULL, 'missed punch')->>'status',
  'deleted', 'a replay of the create after the delete gives deleted');
-- 34
SELECT is(
  (SELECT count(*)::int FROM time_punches WHERE id = '65000000-0000-0000-0000-0000000000a3'),
  0, 'the replay does not add the deleted punch again');

-- The staff block again.
SELECT set_config('request.jwt.claims', '{"sub":"65000000-0000-0000-0000-000000000022","role":"authenticated"}', true);
-- 35
SELECT throws_ok(
  $$SELECT mcp_update_time_punch('65000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a1',
      '2026-12-05 15:00+00', '{"notes":"x"}', 'wrong')$$,
  '42501', NULL, 'staff cannot update a punch');
-- 36
SELECT is(
  (SELECT count(*)::int FROM time_punch_audit_log),
  0, 'staff cannot read any audit row');

SELECT * FROM finish();
ROLLBACK;
