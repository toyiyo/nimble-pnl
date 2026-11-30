-- ============================================================================
-- Test: MCP shift template RPCs
--
-- Design: docs/superpowers/specs/2026-11-28-mcp-shift-template-tools-design.md
-- Migration: supabase/migrations/20261129160000_mcp_shift_template_rpcs.sql
--
-- The calls run as the `authenticated` role with request.jwt.claims, so RLS
-- and auth.uid() apply. Fixture changes run as postgres.
--
-- now() is constant in this transaction, and the updated_at trigger uses
-- now(). So the fixture templates get an old, explicit updated_at. A write
-- then gives a different updated_at.
--
-- Fixture map (UUID namespace 11280000-...):
--   R1 ...0001 (main), R2 ...0002 (other restaurant)
--   M1 ...0011 manager of R1, S1 ...0012 staff of R1, M2 ...0013 manager of R2
--   E1 ...0101 employee of R1 (shifts and claims)
--   Templates (R1): ...0201 update, ...0202/...0203 swap pair,
--     ...0204 hide, ...0205 hide (new link), ...0206 delete (new claim),
--     ...0207 delete (new shift), ...0208 delete (A-B-A),
--     ...0209 delete (claim status), ...0210 delete (old updated_at),
--     ...0211 hard delete OK, ...0212 slot owner for the create tests,
--     ...0213 update of a row whose start_time has seconds
--   Template (R2): ...0299
-- ============================================================================
BEGIN;
SELECT plan(63);

SET LOCAL role TO postgres;

INSERT INTO public.restaurants (id, name) VALUES
  ('11280000-0000-0000-0000-000000000001', 'MCP Templates R1'),
  ('11280000-0000-0000-0000-000000000002', 'MCP Templates R2')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('11280000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'mcp-tpl-m1@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('11280000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'mcp-tpl-s1@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('11280000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'mcp-tpl-m2@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_restaurants (user_id, restaurant_id, role) VALUES
  ('11280000-0000-0000-0000-000000000011', '11280000-0000-0000-0000-000000000001', 'manager'),
  ('11280000-0000-0000-0000-000000000012', '11280000-0000-0000-0000-000000000001', 'staff'),
  ('11280000-0000-0000-0000-000000000013', '11280000-0000-0000-0000-000000000002', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO public.employees (id, restaurant_id, name, email, position, is_active, status) VALUES
  ('11280000-0000-0000-0000-000000000101', '11280000-0000-0000-0000-000000000001', 'MCP Tpl Employee', 'mcp-tpl-e1@test.com', 'Server', true, 'active');

INSERT INTO public.shift_templates (id, restaurant_id, name, start_time, end_time, position, capacity, days, is_active, break_duration, updated_at) VALUES
  ('11280000-0000-0000-0000-000000000201', '11280000-0000-0000-0000-000000000001', 'Upd',    '08:00', '12:00', 'Server', 1, ARRAY[1], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000202', '11280000-0000-0000-0000-000000000001', 'SwapA',  '09:00', '13:00', 'Cook',   1, ARRAY[2], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000203', '11280000-0000-0000-0000-000000000001', 'SwapB',  '14:00', '18:00', 'Cook',   1, ARRAY[2], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000204', '11280000-0000-0000-0000-000000000001', 'Hide1',  '06:00', '10:00', 'Host',   1, ARRAY[3], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000205', '11280000-0000-0000-0000-000000000001', 'Hide2',  '07:00', '10:00', 'Host',   1, ARRAY[3], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000206', '11280000-0000-0000-0000-000000000001', 'DelC',   '06:00', '10:00', 'Bar',    1, ARRAY[4], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000207', '11280000-0000-0000-0000-000000000001', 'DelS',   '07:00', '10:00', 'Bar',    1, ARRAY[4], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000208', '11280000-0000-0000-0000-000000000001', 'DelABA', '08:00', '10:00', 'Bar',    1, ARRAY[4], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000209', '11280000-0000-0000-0000-000000000001', 'DelSt',  '09:00', '10:00', 'Bar',    1, ARRAY[4], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000210', '11280000-0000-0000-0000-000000000001', 'DelOld', '10:00', '11:00', 'Bar',    1, ARRAY[4], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000211', '11280000-0000-0000-0000-000000000001', 'DelOK',  '11:00', '12:00', 'Bar',    1, ARRAY[4], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000212', '11280000-0000-0000-0000-000000000001', 'Owner',  '17:00', '23:00', 'Server', 2, ARRAY[5,6], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000213', '11280000-0000-0000-0000-000000000001', 'Secs',   '11:00:30', '15:00', 'Server', 1, ARRAY[2], true, 0, '2026-01-01 00:00:00+00'),
  ('11280000-0000-0000-0000-000000000299', '11280000-0000-0000-0000-000000000002', 'R2Tpl',  '08:00', '12:00', 'Server', 1, ARRAY[1], true, 0, '2026-01-01 00:00:00+00');

-- Linked shifts. 0301 past (Hide1), 0302 future (Hide1), 0303 (DelABA, to unlink),
-- 0311 past, 0312 future published, 0313 future (DelOK: 3 total, 2 future, 1 published).
INSERT INTO public.shifts (id, restaurant_id, employee_id, start_time, end_time, position, shift_template_id, is_published) VALUES
  ('11280000-0000-0000-0000-000000000301', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() - interval '3 days', now() - interval '3 days' + interval '4 hours', 'Host', '11280000-0000-0000-0000-000000000204', false),
  ('11280000-0000-0000-0000-000000000302', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() + interval '3 days', now() + interval '3 days' + interval '4 hours', 'Host', '11280000-0000-0000-0000-000000000204', false),
  ('11280000-0000-0000-0000-000000000303', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() + interval '4 days', now() + interval '4 days' + interval '2 hours', 'Bar',  '11280000-0000-0000-0000-000000000208', false),
  ('11280000-0000-0000-0000-000000000311', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() - interval '5 days', now() - interval '5 days' + interval '1 hour', 'Bar', '11280000-0000-0000-0000-000000000211', false),
  ('11280000-0000-0000-0000-000000000312', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() + interval '5 days', now() + interval '5 days' + interval '1 hour', 'Bar', '11280000-0000-0000-0000-000000000211', true),
  ('11280000-0000-0000-0000-000000000313', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() + interval '8 days', now() + interval '8 days' + interval '1 hour', 'Bar', '11280000-0000-0000-0000-000000000211', false);

-- Claims. 0401 pending (Hide1), 0402 pending (DelSt).
-- DelOK has every status, each with a different count: 4 pending, 3 approved,
-- 2 rejected, 1 cancelled (0411-0420).
INSERT INTO public.open_shift_claims (id, restaurant_id, shift_template_id, shift_date, claimed_by_employee_id, status) VALUES
  ('11280000-0000-0000-0000-000000000401', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000204', CURRENT_DATE + 10, '11280000-0000-0000-0000-000000000101', 'pending_approval'),
  ('11280000-0000-0000-0000-000000000402', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000209', CURRENT_DATE + 10, '11280000-0000-0000-0000-000000000101', 'pending_approval'),
  ('11280000-0000-0000-0000-000000000411', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 11, '11280000-0000-0000-0000-000000000101', 'pending_approval'),
  ('11280000-0000-0000-0000-000000000412', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 12, '11280000-0000-0000-0000-000000000101', 'approved'),
  ('11280000-0000-0000-0000-000000000413', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 13, '11280000-0000-0000-0000-000000000101', 'rejected'),
  ('11280000-0000-0000-0000-000000000414', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 14, '11280000-0000-0000-0000-000000000101', 'cancelled'),
  ('11280000-0000-0000-0000-000000000415', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 15, '11280000-0000-0000-0000-000000000101', 'pending_approval'),
  ('11280000-0000-0000-0000-000000000416', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 16, '11280000-0000-0000-0000-000000000101', 'pending_approval'),
  ('11280000-0000-0000-0000-000000000417', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 17, '11280000-0000-0000-0000-000000000101', 'pending_approval'),
  ('11280000-0000-0000-0000-000000000418', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 18, '11280000-0000-0000-0000-000000000101', 'approved'),
  ('11280000-0000-0000-0000-000000000419', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 19, '11280000-0000-0000-0000-000000000101', 'approved'),
  ('11280000-0000-0000-0000-000000000420', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000211', CURRENT_DATE + 20, '11280000-0000-0000-0000-000000000101', 'rejected');

-- ============================================================================
-- Grants and settings
-- ============================================================================
SELECT ok(has_function_privilege('authenticated', 'public.mcp_create_shift_templates(uuid, jsonb)', 'EXECUTE'), 'authenticated can run mcp_create_shift_templates');
SELECT ok(NOT has_function_privilege('anon', 'public.mcp_create_shift_templates(uuid, jsonb)', 'EXECUTE'), 'anon cannot run mcp_create_shift_templates');
SELECT ok(NOT has_function_privilege('anon', 'public.mcp_update_shift_templates(uuid, jsonb)', 'EXECUTE'), 'anon cannot run mcp_update_shift_templates');
SELECT ok(NOT has_function_privilege('anon', 'public.mcp_delete_shift_templates(uuid, text, jsonb)', 'EXECUTE'), 'anon cannot run mcp_delete_shift_templates');
SELECT ok(NOT has_function_privilege('anon', 'public.mcp_shift_template_impact(uuid, uuid[])', 'EXECUTE'), 'anon cannot run mcp_shift_template_impact');
SELECT ok(NOT (SELECT prosecdef FROM pg_proc WHERE proname = 'mcp_delete_shift_templates'), 'mcp_delete_shift_templates is SECURITY INVOKER');
SELECT ok(EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'open_shift_claims' AND indexdef LIKE '%(shift_template_id)'), 'open_shift_claims has a shift_template_id index');
SELECT ok(EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'template_hours_cascade_batches' AND indexdef LIKE '%(shift_template_id)'), 'template_hours_cascade_batches has a shift_template_id index');

-- ============================================================================
-- Capability: staff S1 has no edit:scheduling
-- ============================================================================
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"11280000-0000-0000-0000-000000000012","role":"authenticated"}', true);

SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"S","position":"Server","days":[1],"start_time":"08:00","end_time":"09:00"}]'::jsonb)$$,
  '42501', NULL, 'create without edit:scheduling gives 42501');
SELECT throws_ok(
  $$SELECT public.mcp_update_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"id":"11280000-0000-0000-0000-000000000201","updated_at":"x","name":"S","position":"Server","days":[1],"start_time":"08:00","end_time":"12:00"}]'::jsonb)$$,
  '42501', NULL, 'update without edit:scheduling gives 42501');
SELECT throws_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'hide',
    '[{"id":"11280000-0000-0000-0000-000000000204","updated_at":"x"}]'::jsonb)$$,
  '42501', NULL, 'delete without edit:scheduling gives 42501');

-- ============================================================================
-- Create (as M1)
-- ============================================================================
SELECT set_config('request.jwt.claims', '{"sub":"11280000-0000-0000-0000-000000000011","role":"authenticated"}', true);

SELECT is(
  (public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"  NewA  ","position":" Server ","area":"  ","days":[3,1,1],"start_time":"08:00","end_time":"16:00","break_duration":30,"capacity":3},
      {"name":"NewB","position":"Cook","area":"Kitchen","days":[0],"start_time":"22:00","end_time":"02:00"}]'::jsonb) ->> 'count')::int,
  2, 'create returns count 2');

SELECT is(
  (SELECT count(*)::int FROM public.shift_templates WHERE restaurant_id = '11280000-0000-0000-0000-000000000001' AND name IN ('NewA', 'NewB')),
  2, 'create writes 2 rows');
SELECT is(
  (SELECT row(position, area, days, break_duration, capacity, is_active)::text FROM public.shift_templates
     WHERE restaurant_id = '11280000-0000-0000-0000-000000000001' AND name = 'NewA'),
  row('Server', NULL::text, ARRAY[1,3], 30, 3, true)::text,
  'create trims text, sends empty area as NULL, sorts and dedupes days');
SELECT is(
  (SELECT row(start_time, end_time, break_duration, capacity, area)::text FROM public.shift_templates
     WHERE restaurant_id = '11280000-0000-0000-0000-000000000001' AND name = 'NewB'),
  row('22:00'::time, '02:00'::time, 0, 1, 'Kitchen')::text,
  'create keeps an overnight slot and uses the defaults');

SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"BadA","position":"Server","days":[1],"start_time":"08:00","end_time":"09:00"},
      {"name":"   ","position":"Server","days":[1],"start_time":"10:00","end_time":"11:00"}]'::jsonb)$$,
  '22023', NULL, 'create with an empty name gives 22023');
SELECT is((SELECT count(*)::int FROM public.shift_templates WHERE name = 'BadA'), 0, 'a bad row rolls back the batch');

SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"BadT","position":"Server","days":[1],"start_time":"08:00","end_time":"08:00"}]'::jsonb)$$,
  '22023', NULL, 'create with start equal to end gives 22023');
SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"BadD","position":"Server","days":[7],"start_time":"08:00","end_time":"09:00"}]'::jsonb)$$,
  '22023', NULL, 'create with a day out of range gives 22023');
SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"BadC","position":"Server","days":[1],"start_time":"08:00","end_time":"09:00","capacity":0}]'::jsonb)$$,
  '22023', NULL, 'create with capacity 0 gives 22023');
SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"BadB","position":"Server","days":[1],"start_time":"08:00","end_time":"09:00","break_duration":-5}]'::jsonb)$$,
  '22023', NULL, 'create with a negative break gives 22023');
SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"BadTm","position":"Server","days":[1],"start_time":"8am","end_time":"09:00"}]'::jsonb)$$,
  '22023', NULL, 'create with a bad time text gives 22023');

SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"DupA","position":"Server","days":[1],"start_time":"06:00","end_time":"07:00"},
      {"name":"DupB","position":"Server","days":[6,5],"start_time":"17:00","end_time":"23:00"}]'::jsonb)$$,
  '23505', NULL, 'create of a taken slot gives 23505');
SELECT is((SELECT count(*)::int FROM public.shift_templates WHERE name = 'DupA'), 0, 'a duplicate slot rolls back the batch');
SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"name":"InA","position":"Server","days":[1],"start_time":"06:00","end_time":"07:00"},
      {"name":"InB","position":"Server","days":[1],"start_time":"06:00","end_time":"07:00"}]'::jsonb)$$,
  '23505', NULL, 'create of 2 rows with one slot gives 23505');

SELECT throws_ok(
  format($$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001', %L::jsonb)$$,
    (SELECT jsonb_agg(jsonb_build_object('name', 'Many' || g, 'position', 'Server', 'days', jsonb_build_array(1),
       'start_time', to_char(time '00:00' + g * interval '1 minute', 'HH24:MI'), 'end_time', '23:59'))
     FROM generate_series(1, 51) g)::text),
  '22023', NULL, 'create of 51 rows gives 22023');
SELECT throws_ok(
  $$SELECT public.mcp_create_shift_templates('11280000-0000-0000-0000-000000000001', '[]'::jsonb)$$,
  '22023', NULL, 'create of 0 rows gives 22023');

-- ============================================================================
-- Update (as M1)
-- ============================================================================
SELECT is(
  (public.mcp_update_shift_templates('11280000-0000-0000-0000-000000000001',
    jsonb_build_array(jsonb_build_object('id', '11280000-0000-0000-0000-000000000201',
      'updated_at', (SELECT updated_at::text FROM public.shift_templates WHERE id = '11280000-0000-0000-0000-000000000201'),
      'name', 'Upd2', 'position', 'Server', 'days', jsonb_build_array(1, 2),
      'start_time', '08:00', 'end_time', '13:00', 'break_duration', 15, 'capacity', 2, 'is_active', true))) ->> 'count')::int,
  1, 'update with a correct fingerprint returns count 1');
SELECT is(
  (SELECT row(name, days, end_time, break_duration, capacity)::text FROM public.shift_templates WHERE id = '11280000-0000-0000-0000-000000000201'),
  row('Upd2', ARRAY[1,2], '13:00'::time, 15, 2)::text,
  'update writes the merged row');

SELECT throws_ok(
  $$SELECT public.mcp_update_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"id":"11280000-0000-0000-0000-000000000201","updated_at":"2026-01-01 00:00:00+00","name":"Upd3","position":"Server","days":[1],"start_time":"08:00","end_time":"12:00"}]'::jsonb)$$,
  'PT409', 'STALE_PREVIEW', 'update with an old updated_at gives PT409');
SELECT is((SELECT name FROM public.shift_templates WHERE id = '11280000-0000-0000-0000-000000000201'), 'Upd2', 'a stale update changes nothing');

-- The fingerprints come from the fixture rows. Thus the session time zone
-- does not change them, and the call gets to the slot check.
SELECT throws_ok(
  format($$SELECT public.mcp_update_shift_templates('11280000-0000-0000-0000-000000000001', %L::jsonb)$$,
    jsonb_build_array(
      jsonb_build_object('id', t_a.id, 'updated_at', t_a.updated_at::text, 'name', 'SwapA', 'position', 'Cook',
        'days', jsonb_build_array(2), 'start_time', '14:00', 'end_time', '18:00'),
      jsonb_build_object('id', t_b.id, 'updated_at', t_b.updated_at::text, 'name', 'SwapB', 'position', 'Cook',
        'days', jsonb_build_array(2), 'start_time', '09:00', 'end_time', '13:00'))::text),
  '23505', NULL, 'a slot swap in one update batch gives 23505')
FROM public.shift_templates t_a, public.shift_templates t_b
WHERE t_a.id = '11280000-0000-0000-0000-000000000202' AND t_b.id = '11280000-0000-0000-0000-000000000203';
SELECT is((SELECT start_time FROM public.shift_templates WHERE id = '11280000-0000-0000-0000-000000000202'), '09:00'::time, 'a failed swap changes nothing');

SELECT throws_ok(
  $$SELECT public.mcp_update_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"id":"11280000-0000-0000-0000-000000000299","updated_at":"2026-01-01 00:00:00+00","name":"X","position":"Server","days":[1],"start_time":"08:00","end_time":"12:00"}]'::jsonb)$$,
  'P0002', NULL, 'update of a template of another restaurant gives P0002');
SELECT throws_ok(
  $$SELECT public.mcp_update_shift_templates('11280000-0000-0000-0000-000000000001',
    '[{"id":"11280000-0000-0000-0000-000000000201","updated_at":"x","name":"","position":"Server","days":[1],"start_time":"08:00","end_time":"12:00"}]'::jsonb)$$,
  '22023', NULL, 'update with an empty name gives 22023');

-- Secs (0213) starts at 11:00:30. A time with seconds must be the stored value.
SELECT throws_ok(
  format($$SELECT public.mcp_update_shift_templates('11280000-0000-0000-0000-000000000001', %L::jsonb)$$,
    jsonb_build_array(jsonb_build_object('id', t.id, 'updated_at', t.updated_at::text, 'name', 'Secs', 'position', 'Server',
      'days', jsonb_build_array(2), 'start_time', '11:00:45', 'end_time', '15:00', 'capacity', 3))::text),
  '22023', 'row 0: start_time must be HH:MM', 'update with a new time that has seconds gives 22023')
FROM public.shift_templates t WHERE t.id = '11280000-0000-0000-0000-000000000213';
SELECT is(
  (public.mcp_update_shift_templates('11280000-0000-0000-0000-000000000001',
    jsonb_build_array(jsonb_build_object('id', '11280000-0000-0000-0000-000000000213',
      'updated_at', (SELECT updated_at::text FROM public.shift_templates WHERE id = '11280000-0000-0000-0000-000000000213'),
      'name', 'Secs', 'position', 'Server', 'days', jsonb_build_array(2),
      'start_time', '11:00:30', 'end_time', '15:00', 'capacity', 3))) ->> 'count')::int,
  1, 'update that sends the stored time with seconds returns count 1');
SELECT is(
  (SELECT row(start_time, capacity)::text FROM public.shift_templates WHERE id = '11280000-0000-0000-0000-000000000213'),
  row('11:00:30'::time, 3)::text,
  'update keeps the seconds of an unpatched start_time');

-- ============================================================================
-- Impact read
-- ============================================================================
SELECT is(
  (SELECT row(linked_shifts, future_linked_shifts, published_linked_shifts, claims_pending, claims_approved, claims_rejected, claims_cancelled)::text
     FROM public.mcp_shift_template_impact('11280000-0000-0000-0000-000000000001', ARRAY['11280000-0000-0000-0000-000000000211'::uuid])),
  row(3, 2, 1, 4, 3, 2, 1)::text,
  'impact counts linked shifts and claims per status');
SELECT is(
  (SELECT array_agg(shifts_hash || claims_hash || updated_at_text ORDER BY template_id)
     FROM public.mcp_shift_template_impact('11280000-0000-0000-0000-000000000001', ARRAY['11280000-0000-0000-0000-000000000204'::uuid, '11280000-0000-0000-0000-000000000211'::uuid])),
  (SELECT array_agg(shifts_hash || claims_hash || updated_at_text ORDER BY template_id)
     FROM public.mcp_shift_template_impact('11280000-0000-0000-0000-000000000001', ARRAY['11280000-0000-0000-0000-000000000204'::uuid, '11280000-0000-0000-0000-000000000211'::uuid])),
  'impact gives the same hashes for 2 reads');
-- mcp_update_shift_templates compares t.updated_at::text inline. The impact stamp must use the same formula.
SELECT is(
  (SELECT i.updated_at_text
     FROM public.mcp_shift_template_impact('11280000-0000-0000-0000-000000000001', ARRAY['11280000-0000-0000-0000-000000000201'::uuid]) i),
  (SELECT t.updated_at::text FROM public.shift_templates t WHERE t.id = '11280000-0000-0000-0000-000000000201'),
  'impact updated_at_text equals the updated_at::text formula of the update stale check');
SELECT is(
  (SELECT count(*)::int FROM public.mcp_shift_template_impact('11280000-0000-0000-0000-000000000001', ARRAY['11280000-0000-0000-0000-000000000299'::uuid])),
  0, 'impact returns no row for a template of another restaurant');

-- Store fingerprints for the delete tests. A later fixture change makes them stale.
SELECT set_config('test.fp', (
  SELECT jsonb_object_agg(template_id::text, jsonb_build_object('id', template_id, 'updated_at', updated_at_text,
           'shifts_hash', shifts_hash, 'claims_hash', claims_hash))::text
  FROM public.mcp_shift_template_impact('11280000-0000-0000-0000-000000000001', ARRAY[
    '11280000-0000-0000-0000-000000000204', '11280000-0000-0000-0000-000000000205', '11280000-0000-0000-0000-000000000206',
    '11280000-0000-0000-0000-000000000207', '11280000-0000-0000-0000-000000000208', '11280000-0000-0000-0000-000000000209',
    '11280000-0000-0000-0000-000000000210', '11280000-0000-0000-0000-000000000211']::uuid[])), true);

-- ============================================================================
-- Fixture changes after the preview (as postgres)
-- ============================================================================
RESET ROLE;
-- New pending claim on DelC.
INSERT INTO public.open_shift_claims (id, restaurant_id, shift_template_id, shift_date, claimed_by_employee_id, status) VALUES
  ('11280000-0000-0000-0000-000000000403', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000206', CURRENT_DATE + 20, '11280000-0000-0000-0000-000000000101', 'pending_approval');
-- New linked shift on DelS and on Hide2.
INSERT INTO public.shifts (id, restaurant_id, employee_id, start_time, end_time, position, shift_template_id) VALUES
  ('11280000-0000-0000-0000-000000000304', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() + interval '6 days', now() + interval '6 days' + interval '1 hour', 'Bar',  '11280000-0000-0000-0000-000000000207'),
  ('11280000-0000-0000-0000-000000000305', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() + interval '6 days', now() + interval '6 days' + interval '1 hour', 'Host', '11280000-0000-0000-0000-000000000205');
-- A-B-A on DelABA: unlink one shift, link a new one. The count stays 1.
UPDATE public.shifts SET shift_template_id = NULL WHERE id = '11280000-0000-0000-0000-000000000303';
INSERT INTO public.shifts (id, restaurant_id, employee_id, start_time, end_time, position, shift_template_id) VALUES
  ('11280000-0000-0000-0000-000000000306', '11280000-0000-0000-0000-000000000001', '11280000-0000-0000-0000-000000000101', now() + interval '7 days', now() + interval '7 days' + interval '1 hour', 'Bar', '11280000-0000-0000-0000-000000000208');
-- Claim status change on DelSt.
UPDATE public.open_shift_claims SET status = 'rejected' WHERE id = '11280000-0000-0000-0000-000000000402';

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"11280000-0000-0000-0000-000000000011","role":"authenticated"}', true);

-- ============================================================================
-- Delete: hide
-- ============================================================================
SELECT is(
  (public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'hide',
    jsonb_build_array(current_setting('test.fp')::jsonb -> '11280000-0000-0000-0000-000000000204')) ->> 'count')::int,
  1, 'hide returns count 1');
SELECT is((SELECT is_active FROM public.shift_templates WHERE id = '11280000-0000-0000-0000-000000000204'), false, 'hide sets is_active to false');
SELECT is((SELECT count(*)::int FROM public.shifts WHERE shift_template_id = '11280000-0000-0000-0000-000000000204'), 2, 'hide keeps the linked shifts');
SELECT is((SELECT count(*)::int FROM public.open_shift_claims WHERE shift_template_id = '11280000-0000-0000-0000-000000000204'), 1, 'hide keeps the claims');
SELECT lives_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'hide',
    jsonb_build_array(current_setting('test.fp')::jsonb -> '11280000-0000-0000-0000-000000000205'))$$,
  'a new linked shift gives no error for hide');

-- ============================================================================
-- Delete: hard delete, stale cases
-- ============================================================================
SELECT throws_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'delete',
    jsonb_build_array(current_setting('test.fp')::jsonb -> '11280000-0000-0000-0000-000000000206'))$$,
  'PT409', 'STALE_PREVIEW', 'a new pending claim gives PT409 for delete');
SELECT throws_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'delete',
    jsonb_build_array(current_setting('test.fp')::jsonb -> '11280000-0000-0000-0000-000000000207'))$$,
  'PT409', 'STALE_PREVIEW', 'a new linked shift gives PT409 for delete');
SELECT throws_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'delete',
    jsonb_build_array(current_setting('test.fp')::jsonb -> '11280000-0000-0000-0000-000000000208'))$$,
  'PT409', 'STALE_PREVIEW', 'an unlink plus a new link gives PT409 for delete');
SELECT throws_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'delete',
    jsonb_build_array(current_setting('test.fp')::jsonb -> '11280000-0000-0000-0000-000000000209'))$$,
  'PT409', 'STALE_PREVIEW', 'a claim status change gives PT409 for delete');
-- The real DelOld fingerprint with only updated_at changed. The two hashes stay valid.
SELECT throws_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'delete',
    jsonb_build_array(jsonb_set(current_setting('test.fp')::jsonb -> '11280000-0000-0000-0000-000000000210',
      '{updated_at}', '"2020-01-01 00:00:00+00"')))$$,
  'PT409', 'STALE_PREVIEW', 'an old updated_at gives PT409 for delete');
SELECT is((SELECT count(*)::int FROM public.shift_templates WHERE id IN (
  '11280000-0000-0000-0000-000000000206', '11280000-0000-0000-0000-000000000207', '11280000-0000-0000-0000-000000000208',
  '11280000-0000-0000-0000-000000000209', '11280000-0000-0000-0000-000000000210')), 5, 'a stale delete deletes nothing');

SELECT throws_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'delete',
    '[{"id":"11280000-0000-0000-0000-000000000299","updated_at":"x","shifts_hash":"x","claims_hash":"x"}]'::jsonb)$$,
  'P0002', NULL, 'delete of a template of another restaurant gives P0002');
SELECT throws_ok(
  $$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'purge',
    '[{"id":"11280000-0000-0000-0000-000000000211","updated_at":"x"}]'::jsonb)$$,
  '22023', NULL, 'an unknown mode gives 22023');
SELECT throws_ok(
  format($$SELECT public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'hide', %L::jsonb)$$,
    (SELECT jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'updated_at', 'x')) FROM generate_series(1, 51))::text),
  '22023', NULL, 'delete of 51 rows gives 22023');

-- ============================================================================
-- Delete: hard delete OK
-- ============================================================================
SELECT set_config('test.del', public.mcp_delete_shift_templates('11280000-0000-0000-0000-000000000001', 'delete',
    jsonb_build_array(current_setting('test.fp')::jsonb -> '11280000-0000-0000-0000-000000000211'))::text, true);
SELECT is((current_setting('test.del')::jsonb ->> 'count')::int, 1, 'hard delete returns count 1');
SELECT is(
  (SELECT row((r ->> 'linked_shifts')::int, (r ->> 'future_linked_shifts')::int, (r ->> 'published_linked_shifts')::int)::text
     FROM jsonb_array_elements(current_setting('test.del')::jsonb -> 'rows') r),
  row(3, 2, 1)::text,
  'hard delete returns the linked shift counts of the deleted template');

RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.shift_templates WHERE id = '11280000-0000-0000-0000-000000000211'), 0, 'hard delete deletes the template');
SELECT is(
  (SELECT count(*)::int FROM public.shifts WHERE id IN (
    '11280000-0000-0000-0000-000000000311', '11280000-0000-0000-0000-000000000312',
    '11280000-0000-0000-0000-000000000313') AND shift_template_id IS NULL),
  3, 'hard delete keeps the linked shifts and sets shift_template_id to NULL');
SELECT is(
  (SELECT count(*)::int FROM public.shifts WHERE id IN (
    '11280000-0000-0000-0000-000000000301', '11280000-0000-0000-0000-000000000302')
    AND shift_template_id = '11280000-0000-0000-0000-000000000204'),
  2, 'hard delete keeps the links of shifts on another template');
SELECT is(
  (SELECT count(*)::int FROM public.open_shift_claims WHERE shift_template_id = '11280000-0000-0000-0000-000000000211'
     OR id BETWEEN '11280000-0000-0000-0000-000000000411' AND '11280000-0000-0000-0000-000000000420'),
  0, 'hard delete deletes the claims in every status');
SELECT is(
  (SELECT count(*)::int FROM public.open_shift_claims WHERE id = '11280000-0000-0000-0000-000000000401'),
  1, 'hard delete keeps the claim of another template');

SELECT * FROM finish();
ROLLBACK;
