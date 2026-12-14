-- mcp_save_tip_split writes a tip split, its items, and its exclusion rows in
-- one transaction. It must be SECURITY INVOKER, refuse a caller without
-- edit:tips, give PT409 on a stale preview, refuse an approved or archived
-- split, refuse items that do not add up to the total, refuse an employee of
-- another restaurant, refuse a caller of another restaurant, and stamp the
-- exclusion rows with the caller.
BEGIN;
SELECT plan(21);

SET LOCAL client_min_messages TO WARNING;

SET LOCAL role TO postgres;
ALTER TABLE restaurants      DISABLE ROW LEVEL SECURITY;
ALTER TABLE employees        DISABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants DISABLE ROW LEVEL SECURITY;
ALTER TABLE tip_splits       DISABLE ROW LEVEL SECURITY;

CREATE TEMP TABLE t_ids AS SELECT
  '67000000-0000-0000-0000-000000000001'::uuid AS rid,
  '67000000-0000-0000-0000-000000000011'::uuid AS emp_a,
  '67000000-0000-0000-0000-000000000012'::uuid AS emp_b,
  '67000000-0000-0000-0000-000000000021'::uuid AS uid_owner,
  '67000000-0000-0000-0000-000000000022'::uuid AS uid_staff,
  '67000000-0000-0000-0000-0000000000c1'::uuid AS archived_split,
  '67000000-0000-0000-0000-000000000002'::uuid AS rid_b,
  '67000000-0000-0000-0000-000000000013'::uuid AS emp_x,
  '67000000-0000-0000-0000-000000000023'::uuid AS uid_owner_b;
GRANT SELECT ON t_ids TO PUBLIC;

DELETE FROM tip_splits       WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM user_restaurants WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM employees        WHERE restaurant_id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);
DELETE FROM restaurants      WHERE id IN (SELECT rid FROM t_ids UNION SELECT rid_b FROM t_ids);

INSERT INTO restaurants (id, name, timezone) VALUES
  ((SELECT rid FROM t_ids), 'Tips A', 'America/Chicago'),
  ((SELECT rid_b FROM t_ids), 'Tips B', 'America/Chicago');
INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ((SELECT emp_a FROM t_ids), (SELECT rid FROM t_ids), 'Ana', 'Server', 'active', true),
  ((SELECT emp_b FROM t_ids), (SELECT rid FROM t_ids), 'Bo',  'Server', 'active', true),
  ((SELECT emp_x FROM t_ids), (SELECT rid_b FROM t_ids), 'Xi', 'Server', 'active', true);
INSERT INTO tip_splits (id, restaurant_id, split_date, total_amount, status) VALUES
  ((SELECT archived_split FROM t_ids), (SELECT rid FROM t_ids), '2026-11-01', 1000, 'archived');

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ((SELECT uid_owner FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'tips-owner-67@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ((SELECT uid_staff FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'tips-staff-67@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ((SELECT uid_owner_b FROM t_ids), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'tips-owner-b-67@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ((SELECT uid_owner FROM t_ids), (SELECT rid FROM t_ids), 'owner'),
  ((SELECT uid_staff FROM t_ids), (SELECT rid FROM t_ids), 'staff'),
  ((SELECT uid_owner_b FROM t_ids), (SELECT rid_b FROM t_ids), 'owner');

-- 1-2
SELECT is((SELECT prosecdef FROM pg_proc WHERE proname = 'mcp_save_tip_split'), false,
  'mcp_save_tip_split is SECURITY INVOKER');
SELECT ok(NOT has_function_privilege('anon',
  'public.mcp_save_tip_split(uuid,date,uuid,timestamptz,integer,text,text,text,text,jsonb,jsonb)', 'EXECUTE'),
  'anon cannot execute mcp_save_tip_split');

ALTER TABLE restaurants      ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees        ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tip_splits       ENABLE ROW LEVEL SECURITY;

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"67000000-0000-0000-0000-000000000022","role":"authenticated"}', true);
-- 3
SELECT throws_ok(
  $$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-05', NULL, NULL, 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1000}]', '[]')$$,
  '42501', NULL, 'staff cannot save a tip split');

SELECT set_config('request.jwt.claims', '{"sub":"67000000-0000-0000-0000-000000000021","role":"authenticated"}', true);
-- 4
SELECT throws_ok(
  $$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-05', NULL, NULL, 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":900}]', '[]')$$,
  '22023', NULL, 'items that do not add up to the total raise 22023');
-- 5
SELECT throws_ok(
  $$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-05', NULL, NULL, 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1000}]',
      '[{"employee_id":"67000000-0000-0000-0000-000000000012","reason":"  "}]')$$,
  '23514', NULL, 'a blank exclusion reason fails the check');
-- 6
SELECT is(
  mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-05', NULL, NULL, 1000, 'hours', 'manual',
    NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1000,"hours_worked":6}]',
    '[{"employee_id":"67000000-0000-0000-0000-000000000012","reason":"Trainee shift"}]')->>'status',
  'draft', 'an owner saves a new draft split');
-- 7
SELECT results_eq(
  $$SELECT ts.total_amount, ts.status, count(i.id)::int
    FROM tip_splits ts JOIN tip_split_items i ON i.tip_split_id = ts.id
    WHERE ts.restaurant_id = '67000000-0000-0000-0000-000000000001' AND ts.split_date = '2026-12-05'
    GROUP BY ts.total_amount, ts.status$$,
  $$VALUES (1000, 'draft'::text, 1)$$,
  'the split and its item are saved');
-- 8
SELECT results_eq(
  $$SELECT employee_id, reason, excluded_by FROM tip_split_exclusions
    WHERE restaurant_id = '67000000-0000-0000-0000-000000000001'$$,
  $$VALUES ('67000000-0000-0000-0000-000000000012'::uuid, 'Trainee shift'::text, '67000000-0000-0000-0000-000000000021'::uuid)$$,
  'the exclusion row holds the reason and the caller');
-- 9
SELECT throws_ok(
  $$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-05', NULL, NULL, 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1000}]', '[]')$$,
  'PT409', NULL, 'a preview without the new split is stale');
-- 9a
SELECT throws_ok(
  format($f$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-05', %L, '2000-01-01T00:00:00Z', 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000012","amount":1000}]', '[]')$f$,
    (SELECT id FROM tip_splits WHERE restaurant_id = '67000000-0000-0000-0000-000000000001' AND split_date = '2026-12-05')),
  'PT409', NULL, 'the real split id with an old updated_at is stale');
-- 9b
SELECT results_eq(
  $$SELECT i.employee_id, i.amount FROM tip_split_items i JOIN tip_splits ts ON ts.id = i.tip_split_id
    WHERE ts.restaurant_id = '67000000-0000-0000-0000-000000000001' AND ts.split_date = '2026-12-05'$$,
  $$VALUES ('67000000-0000-0000-0000-000000000011'::uuid, 1000)$$,
  'the stale save does not change the items of the draft');
-- 10
SELECT lives_ok(
  format($f$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-05', %L, %L, 1200, 'hours', 'manual',
      NULL, 'approved', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":700},{"employee_id":"67000000-0000-0000-0000-000000000012","amount":500}]', '[]')$f$,
    (SELECT id FROM tip_splits WHERE restaurant_id = '67000000-0000-0000-0000-000000000001' AND split_date = '2026-12-05'),
    (SELECT updated_at FROM tip_splits WHERE restaurant_id = '67000000-0000-0000-0000-000000000001' AND split_date = '2026-12-05')),
  'the draft is replaced and approved with the current stamp');
-- 11
SELECT results_eq(
  $$SELECT (SELECT count(*)::int FROM tip_split_items i JOIN tip_splits ts ON ts.id = i.tip_split_id
            WHERE ts.restaurant_id = '67000000-0000-0000-0000-000000000001' AND ts.split_date = '2026-12-05'),
           (SELECT count(*)::int FROM tip_split_exclusions WHERE restaurant_id = '67000000-0000-0000-0000-000000000001'),
           (SELECT approved_by FROM tip_splits WHERE restaurant_id = '67000000-0000-0000-0000-000000000001' AND split_date = '2026-12-05')$$,
  $$VALUES (2, 0, '67000000-0000-0000-0000-000000000021'::uuid)$$,
  'the replace keeps 2 items, deletes the old exclusion, and sets approved_by');
-- 12
SELECT throws_ok(
  format($f$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-05', %L, %L, 1200, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1200}]', '[]')$f$,
    (SELECT id FROM tip_splits WHERE restaurant_id = '67000000-0000-0000-0000-000000000001' AND split_date = '2026-12-05'),
    (SELECT updated_at FROM tip_splits WHERE restaurant_id = '67000000-0000-0000-0000-000000000001' AND split_date = '2026-12-05')),
  'P0001', NULL, 'an approved split is refused');
-- 13
SELECT throws_ok(
  format($f$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-11-01', %L, %L, 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1000}]', '[]')$f$,
    '67000000-0000-0000-0000-0000000000c1',
    (SELECT updated_at FROM tip_splits WHERE id = '67000000-0000-0000-0000-0000000000c1')),
  'P0001', NULL, 'an archived split is refused');
-- 14
SELECT throws_ok(
  $$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-06', NULL, NULL, 0, 'hours', 'manual',
      NULL, 'approved', '[]', '[]')$$,
  '22023', NULL, 'an approved split with no shares raises 22023');
-- 15
SELECT throws_ok(
  $$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-08', NULL, NULL, 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000013","amount":1000}]', '[]')$$,
  '22023', NULL, 'an item employee of another restaurant raises 22023');
-- 16
SELECT throws_ok(
  $$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-08', NULL, NULL, 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1000}]',
      '[{"employee_id":"67000000-0000-0000-0000-000000000013","reason":"Other place"}]')$$,
  '22023', NULL, 'an exclusion employee of another restaurant raises 22023');
-- 17
SELECT is(
  mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-09', NULL, NULL, 1000, 'hours', 'manual',
    NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1000,"applied_rule":{"mode":"at_least","percentage":30}}]',
    '[]')->>'status',
  'draft', 'a split with an applied rule saves');
-- 18
SELECT is(
  (SELECT i.applied_rule FROM tip_split_items i JOIN tip_splits ts ON ts.id = i.tip_split_id
    WHERE ts.restaurant_id = '67000000-0000-0000-0000-000000000001' AND ts.split_date = '2026-12-09'),
  '{"mode":"at_least","percentage":30}'::jsonb,
  'the item keeps the applied rule');

SELECT set_config('request.jwt.claims', '{"sub":"67000000-0000-0000-0000-000000000023","role":"authenticated"}', true);
-- 19
SELECT throws_ok(
  $$SELECT mcp_save_tip_split('67000000-0000-0000-0000-000000000001', '2026-12-10', NULL, NULL, 1000, 'hours', 'manual',
      NULL, 'draft', '[{"employee_id":"67000000-0000-0000-0000-000000000011","amount":1000}]', '[]')$$,
  '42501', NULL, 'an owner of another restaurant cannot save a split of this restaurant');

SELECT * FROM finish();
ROLLBACK;
