-- mcp_create_time_punch is SECURITY DEFINER. Its id checks must read only
-- the rows of p_restaurant_id. A manager of restaurant A who sends the punch
-- id of restaurant B must not get 'duplicate' (the punch exists in B) or
-- 'deleted' (the audit log of B holds the id). An id that a punch of B holds
-- raises 22023. The replay answers of A stay the same.
BEGIN;
SELECT plan(8);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants      DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees        DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants DISABLE ROW LEVEL SECURITY;
ALTER TABLE time_punches     DISABLE ROW LEVEL SECURITY;

-- rid, rid_b: restaurants A and B. pb: a punch of B. pdb: a deleted punch
-- of B (audit row only). pa: a new punch of A. pda: a deleted punch of A.
CREATE TEMP TABLE t_ids AS SELECT
  '66000000-0000-0000-0000-000000000001'::uuid AS rid,
  '66000000-0000-0000-0000-000000000002'::uuid AS rid_b,
  '66000000-0000-0000-0000-000000000011'::uuid AS emp,
  '66000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '66000000-0000-0000-0000-000000000021'::uuid AS uid_mgr,
  '66000000-0000-0000-0000-0000000000b1'::uuid AS pb,
  '66000000-0000-0000-0000-0000000000b2'::uuid AS pdb,
  '66000000-0000-0000-0000-0000000000a1'::uuid AS pa,
  '66000000-0000-0000-0000-0000000000a2'::uuid AS pda;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM time_punch_audit_log WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM time_punches     WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM user_restaurants WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM employees        WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM restaurants      WHERE id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids),   'Scope A', 'America/Chicago'),
  ((SELECT rid_b FROM t_ids), 'Scope B', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ((SELECT emp FROM t_ids),   (SELECT rid FROM t_ids),   'Ana', 'Server', 'active', true),
  ((SELECT emp_b FROM t_ids), (SELECT rid_b FROM t_ids), 'Bo',  'Cook',   'active', true);
INSERT INTO time_punches (id, restaurant_id, employee_id, punch_type, punch_time, updated_at) VALUES
  ((SELECT pb FROM t_ids), (SELECT rid_b FROM t_ids), (SELECT emp_b FROM t_ids), 'clock_in', '2026-12-05 15:00+00', '2026-12-05 15:00+00');
INSERT INTO time_punch_audit_log (restaurant_id, punch_id, employee_id, action, after, reason, changed_by) VALUES
  ((SELECT rid_b FROM t_ids), (SELECT pdb FROM t_ids), (SELECT emp_b FROM t_ids), 'delete', '{}'::jsonb, 'seed B',
   '66000000-0000-0000-0000-000000000021'),
  ((SELECT rid FROM t_ids), (SELECT pda FROM t_ids), (SELECT emp FROM t_ids), 'delete', '{}'::jsonb, 'seed A',
   '66000000-0000-0000-0000-000000000021');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_mgr FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'punch-scope-mgr-66@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_mgr FROM t_ids), (SELECT rid FROM t_ids), 'manager');

ALTER TABLE restaurants      ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees        ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_punches     ENABLE ROW LEVEL SECURITY;

-- The manager of A.
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"66000000-0000-0000-0000-000000000021","role":"authenticated"}', true);

-- 1: the id of a punch of B raises 22023, not 'duplicate'.
SELECT throws_ok(
  $$SELECT mcp_create_time_punch('66000000-0000-0000-0000-000000000001', '66000000-0000-0000-0000-0000000000b1',
      '66000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 15:00+00', NULL, 'missed punch')$$,
  '22023', NULL, 'the id of a punch of another restaurant raises 22023');
-- 2: the id of a deleted punch of B is not 'deleted' for A.
SELECT isnt(
  mcp_create_time_punch('66000000-0000-0000-0000-000000000001', '66000000-0000-0000-0000-0000000000b2',
    '66000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 16:00+00', NULL, 'missed punch')->>'status',
  'deleted', 'the audit log of another restaurant does not give deleted');
-- 3: a new id of A gives 'created'.
SELECT is(
  mcp_create_time_punch('66000000-0000-0000-0000-000000000001', '66000000-0000-0000-0000-0000000000a1',
    '66000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 17:00+00', NULL, 'missed punch')->>'status',
  'created', 'a new id gives created');
-- 4: a replay of the id of A still gives 'duplicate'.
SELECT is(
  mcp_create_time_punch('66000000-0000-0000-0000-000000000001', '66000000-0000-0000-0000-0000000000a1',
    '66000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 17:00+00', NULL, 'missed punch')->>'status',
  'duplicate', 'a replay of an id of this restaurant gives duplicate');
-- 5: a replay after a delete in A still gives 'deleted'.
SELECT is(
  mcp_create_time_punch('66000000-0000-0000-0000-000000000001', '66000000-0000-0000-0000-0000000000a2',
    '66000000-0000-0000-0000-000000000011', 'clock_in', '2026-12-05 18:00+00', NULL, 'missed punch')->>'status',
  'deleted', 'a replay after a delete in this restaurant gives deleted');

SET LOCAL role TO postgres;
-- 6: the punch of B did not change.
SELECT results_eq(
  $$SELECT restaurant_id, employee_id, punch_type FROM time_punches WHERE id = '66000000-0000-0000-0000-0000000000b1'$$,
  $$VALUES ('66000000-0000-0000-0000-000000000002'::uuid, '66000000-0000-0000-0000-000000000012'::uuid, 'clock_in'::text)$$,
  'the punch of the other restaurant did not change');
-- 7: no audit row of A for the id of the punch of B.
SELECT is(
  (SELECT count(*)::int FROM time_punch_audit_log
   WHERE punch_id = '66000000-0000-0000-0000-0000000000b1' AND restaurant_id = '66000000-0000-0000-0000-000000000001'),
  0, 'no audit row of this restaurant for the id of the other restaurant');
-- 8: the function is still SECURITY DEFINER.
SELECT ok(
  (SELECT prosecdef FROM pg_proc WHERE proname = 'mcp_create_time_punch'),
  'mcp_create_time_punch is SECURITY DEFINER');

SELECT * FROM finish();
ROLLBACK;
