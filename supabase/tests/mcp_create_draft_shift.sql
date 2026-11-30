-- mcp_create_draft_shift runs the copy check and the INSERT of the
-- create_shift connector tool in one transaction, behind an advisory lock for
-- the restaurant and the employee. It must create a draft, give "duplicate"
-- for a replay of the same id and for a not-cancelled copy, skip a cancelled
-- copy, raise 22023 on a bad interval, respect RLS, and refuse anon.
BEGIN;
SELECT plan(14);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants      DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees        DISABLE ROW LEVEL SECURITY;
ALTER TABLE shifts           DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '63000000-0000-0000-0000-000000000001'::uuid AS rid,
  '63000000-0000-0000-0000-000000000002'::uuid AS rid_b,
  '63000000-0000-0000-0000-000000000011'::uuid AS emp,
  '63000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '63000000-0000-0000-0000-000000000021'::uuid AS uid_a,
  '63000000-0000-0000-0000-0000000000a1'::uuid AS s1,
  '63000000-0000-0000-0000-0000000000a2'::uuid AS s2,
  '63000000-0000-0000-0000-0000000000a3'::uuid AS s3,
  '63000000-0000-0000-0000-0000000000a4'::uuid AS s4,
  '63000000-0000-0000-0000-0000000000a5'::uuid AS s5;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM shifts           WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM user_restaurants WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM employees        WHERE restaurant_id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));
DELETE FROM restaurants      WHERE id IN ((SELECT rid FROM t_ids), (SELECT rid_b FROM t_ids));

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids),   'Draft A', 'America/Chicago'),
  ((SELECT rid_b FROM t_ids), 'Draft B', 'America/Chicago');

INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ((SELECT emp FROM t_ids),   (SELECT rid FROM t_ids),   'Ben', 'Host', 'active', true),
  ((SELECT emp_b FROM t_ids), (SELECT rid_b FROM t_ids), 'Bea', 'Host', 'active', true);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES ((SELECT uid_a FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'draft-a-63@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role)
VALUES ((SELECT uid_a FROM t_ids), (SELECT rid FROM t_ids), 'owner');

-- 1
SELECT has_function('public', 'mcp_create_draft_shift',
  ARRAY['uuid','uuid','uuid','timestamp with time zone','timestamp with time zone','integer','text','text']);
-- 2
SELECT is(
  (SELECT prosecdef FROM pg_proc WHERE proname = 'mcp_create_draft_shift'),
  false, 'mcp_create_draft_shift is SECURITY INVOKER');
-- 3
SELECT is(
  mcp_create_draft_shift((SELECT s1 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp FROM t_ids),
    '2026-12-03 22:00+00', '2026-12-04 03:00+00', 30, 'Host', 'note'),
  jsonb_build_object('status', 'created', 'shift_id', (SELECT s1 FROM t_ids)),
  'a free slot gives created with the given id');
-- 4
SELECT results_eq(
  $$SELECT is_published, locked, source, status, break_duration, position, notes
    FROM shifts WHERE id = (SELECT s1 FROM t_ids)$$,
  $$VALUES (false, false, 'manual'::text, 'scheduled'::text, 30, 'Host'::text, 'note'::text)$$,
  'the new row is an unpublished, unlocked, manual draft with the given fields');
-- 5
SELECT ok(
  EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted),
  'the function holds a transaction advisory lock until the transaction ends');
-- 6
SELECT is(
  mcp_create_draft_shift((SELECT s1 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp FROM t_ids),
    '2026-12-05 22:00+00', '2026-12-06 03:00+00', 0, 'Host', NULL),
  jsonb_build_object('status', 'duplicate', 'shift_id', (SELECT s1 FROM t_ids)),
  'a replay of the same id gives duplicate with that id (shifts_pkey)');
-- 7
SELECT is(
  mcp_create_draft_shift((SELECT s2 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp FROM t_ids),
    '2026-12-03 16:00-06', '2026-12-03 21:00-06', 0, 'Host', NULL),
  jsonb_build_object('status', 'duplicate', 'shift_id', (SELECT s1 FROM t_ids)),
  'a second id for the same employee and the same instants gives duplicate with the first id');
-- 8
SELECT is((SELECT count(*)::int FROM shifts WHERE restaurant_id = (SELECT rid FROM t_ids)), 1,
  'the duplicates insert no row');
-- 9
UPDATE shifts SET status = 'cancelled' WHERE id = (SELECT s1 FROM t_ids);
SELECT is(
  mcp_create_draft_shift((SELECT s3 FROM t_ids), (SELECT rid FROM t_ids), (SELECT emp FROM t_ids),
    '2026-12-03 22:00+00', '2026-12-04 03:00+00', 0, 'Host', NULL)->>'status',
  'created', 'a cancelled copy does not block a new create');
-- 10
SELECT throws_ok(
  $$SELECT mcp_create_draft_shift('63000000-0000-0000-0000-0000000000a4', '63000000-0000-0000-0000-000000000001',
      '63000000-0000-0000-0000-000000000011', '2026-12-03 22:00+00', '2026-12-03 22:00+00', 0, 'Host', NULL)$$,
  '22023', NULL, 'an empty interval raises 22023');
-- 11
SELECT ok(NOT has_function_privilege('anon',
  'public.mcp_create_draft_shift(uuid,uuid,uuid,timestamptz,timestamptz,integer,text,text)', 'EXECUTE'),
  'anon cannot execute mcp_create_draft_shift');
-- 12
SELECT ok(has_function_privilege('authenticated',
  'public.mcp_create_draft_shift(uuid,uuid,uuid,timestamptz,timestamptz,integer,text,text)', 'EXECUTE'),
  'authenticated can execute mcp_create_draft_shift');

-- RLS block: a member of restaurant A creates in A, not in B.
ALTER TABLE shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurants ENABLE ROW LEVEL SECURITY;

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"63000000-0000-0000-0000-000000000021","role":"authenticated"}', true);

-- 13
SELECT is(
  mcp_create_draft_shift('63000000-0000-0000-0000-0000000000a4', '63000000-0000-0000-0000-000000000001',
    '63000000-0000-0000-0000-000000000011', '2026-12-10 22:00+00', '2026-12-11 03:00+00', 0, 'Host', NULL)->>'status',
  'created', 'RLS: an owner of A creates a draft in A');
-- 14
SELECT throws_ok(
  $$SELECT mcp_create_draft_shift('63000000-0000-0000-0000-0000000000a5', '63000000-0000-0000-0000-000000000002',
      '63000000-0000-0000-0000-000000000012', '2026-12-10 22:00+00', '2026-12-11 03:00+00', 0, 'Host', NULL)$$,
  '42501', NULL, 'RLS: an owner of A cannot create a draft in B');

SELECT * FROM finish();
ROLLBACK;
