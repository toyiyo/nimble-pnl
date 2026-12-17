-- ============================================================================
-- Test: schedule_template_applications RLS and grants
--
-- The executor apply_week_template_plan is SECURITY INVOKER. It writes one
-- apply record per apply. The table rules:
--   1. A user with view:scheduling reads the records of the restaurant.
--   2. A user of another restaurant reads no records.
--   3. An INSERT with applied_by of another user is refused.
--   4. An INSERT without edit:scheduling is refused.
--   5. An INSERT by a scheduler with applied_by = auth.uid() is accepted.
--   6. UPDATE and DELETE are refused for authenticated.
--   7. The index idx_shifts_restaurant_start exists.
--   8. An INSERT that names a template of another restaurant is refused.
--   9. The column written is jsonb NOT NULL (design revision 4).
--
-- Design: docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md (3.2)
-- Fixture namespace: UUIDs starting with 7a000000-...
-- ============================================================================

BEGIN;
SELECT plan(15);

SET LOCAL role TO postgres;

INSERT INTO restaurants (id, name) VALUES
  ('7a000000-0000-0000-0000-000000000001', 'Apply Record Restaurant A'),
  ('7a000000-0000-0000-0000-000000000002', 'Apply Record Restaurant B')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

-- U1: scheduler at A. U2: view-only at A. U3: scheduler at B only.
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('7a000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sta-u1-7a@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7a000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sta-u2-7a@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('7a000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sta-u3-7a@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.roles (id, restaurant_id, name, description, flavor, builtin) VALUES
  ('7a000000-0000-0000-0000-0000000000c1', '7a000000-0000-0000-0000-000000000001', 'Apply Manage Role', 'pgTAP fixture: scheduling:manage', 'platform', false),
  ('7a000000-0000-0000-0000-0000000000c2', '7a000000-0000-0000-0000-000000000001', 'Apply View Role', 'pgTAP fixture: scheduling:view', 'platform', false),
  ('7a000000-0000-0000-0000-0000000000c3', '7a000000-0000-0000-0000-000000000002', 'Apply Manage Role B', 'pgTAP fixture: scheduling:manage', 'platform', false)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.role_areas (role_id, area_key, level) VALUES
  ('7a000000-0000-0000-0000-0000000000c1', 'scheduling', 'manage'),
  ('7a000000-0000-0000-0000-0000000000c2', 'scheduling', 'view'),
  ('7a000000-0000-0000-0000-0000000000c3', 'scheduling', 'manage')
ON CONFLICT (role_id, area_key) DO UPDATE SET level = EXCLUDED.level;

INSERT INTO user_restaurants (id, user_id, restaurant_id, role, role_id) VALUES
  ('7a000000-0000-0000-0000-000000000031', '7a000000-0000-0000-0000-000000000011', '7a000000-0000-0000-0000-000000000001', 'collaborator_custom', '7a000000-0000-0000-0000-0000000000c1'),
  ('7a000000-0000-0000-0000-000000000032', '7a000000-0000-0000-0000-000000000012', '7a000000-0000-0000-0000-000000000001', 'collaborator_custom', '7a000000-0000-0000-0000-0000000000c2'),
  ('7a000000-0000-0000-0000-000000000033', '7a000000-0000-0000-0000-000000000013', '7a000000-0000-0000-0000-000000000002', 'collaborator_custom', '7a000000-0000-0000-0000-0000000000c3')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role, role_id = EXCLUDED.role_id;

-- One template at A and one at B, written as postgres.
INSERT INTO schedule_plan_templates (id, restaurant_id, name, shifts, shift_count) VALUES
  ('7a000000-0000-0000-0000-000000000051', '7a000000-0000-0000-0000-000000000001', 'Apply Record Template A', '[]'::jsonb, 0),
  ('7a000000-0000-0000-0000-000000000052', '7a000000-0000-0000-0000-000000000002', 'Apply Record Template B', '[]'::jsonb, 0);

-- One existing record at A, written as postgres.
INSERT INTO schedule_template_applications (id, restaurant_id, template_id, week_start, mode, applied_by, slots, written) VALUES
  ('7a000000-0000-0000-0000-000000000041', '7a000000-0000-0000-0000-000000000001', NULL, DATE '2027-01-04', 'replace', '7a000000-0000-0000-0000-000000000011', ARRAY['slot-a'], '[]');

SELECT has_index('public', 'shifts', 'idx_shifts_restaurant_start', ARRAY['restaurant_id', 'start_time'],
  'shifts has idx_shifts_restaurant_start on (restaurant_id, start_time)');

SELECT col_type_is('public', 'schedule_template_applications', 'written', 'jsonb',
  'written is jsonb');
SELECT col_not_null('public', 'schedule_template_applications', 'written',
  'written is NOT NULL');

-- ---------------------------------------------------------------------------
-- RLS as authenticated
-- ---------------------------------------------------------------------------
SET LOCAL role TO authenticated;

-- U1: scheduler at A.
SELECT set_config('request.jwt.claims', '{"sub":"7a000000-0000-0000-0000-000000000011","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM schedule_template_applications WHERE restaurant_id = '7a000000-0000-0000-0000-000000000001'),
  1,
  'a scheduler reads the apply records of the restaurant'
);

SELECT throws_ok(
  $$INSERT INTO schedule_template_applications (restaurant_id, week_start, mode, applied_by, slots, written)
    VALUES ('7a000000-0000-0000-0000-000000000001', DATE '2027-01-11', 'replace', '7a000000-0000-0000-0000-000000000012', ARRAY['x'], '[]')$$,
  '42501',
  NULL,
  'an insert with applied_by of another user is refused'
);

SELECT lives_ok(
  $$INSERT INTO schedule_template_applications (restaurant_id, week_start, mode, applied_by, slots, written)
    VALUES ('7a000000-0000-0000-0000-000000000001', DATE '2027-01-11', 'fill_gaps', '7a000000-0000-0000-0000-000000000011', ARRAY['x'], '[]')$$,
  'a scheduler inserts a record with applied_by = auth.uid()'
);

SELECT throws_ok(
  $$UPDATE schedule_template_applications SET mode = 'fill_gaps' WHERE id = '7a000000-0000-0000-0000-000000000041'$$,
  '42501',
  NULL,
  'UPDATE is refused for authenticated'
);

SELECT throws_ok(
  $$DELETE FROM schedule_template_applications WHERE id = '7a000000-0000-0000-0000-000000000041'$$,
  '42501',
  NULL,
  'DELETE is refused for authenticated'
);

-- U2: view-only at A.
SELECT set_config('request.jwt.claims', '{"sub":"7a000000-0000-0000-0000-000000000012","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM schedule_template_applications WHERE restaurant_id = '7a000000-0000-0000-0000-000000000001'),
  2,
  'a user with view:scheduling reads the apply records'
);

SELECT throws_ok(
  $$INSERT INTO schedule_template_applications (restaurant_id, week_start, mode, applied_by, slots, written)
    VALUES ('7a000000-0000-0000-0000-000000000001', DATE '2027-01-18', 'replace', '7a000000-0000-0000-0000-000000000012', ARRAY['x'], '[]')$$,
  '42501',
  NULL,
  'an insert without edit:scheduling is refused'
);

-- U3: scheduler at B only.
SELECT set_config('request.jwt.claims', '{"sub":"7a000000-0000-0000-0000-000000000013","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM schedule_template_applications WHERE restaurant_id = '7a000000-0000-0000-0000-000000000001'),
  0,
  'a user of another restaurant reads no apply records'
);

SELECT throws_ok(
  $$INSERT INTO schedule_template_applications (restaurant_id, week_start, mode, applied_by, slots, written)
    VALUES ('7a000000-0000-0000-0000-000000000001', DATE '2027-01-25', 'replace', '7a000000-0000-0000-0000-000000000013', ARRAY['x'], '[]')$$,
  '42501',
  NULL,
  'a user of another restaurant cannot insert a record'
);

SELECT throws_ok(
  $$INSERT INTO schedule_template_applications (restaurant_id, template_id, week_start, mode, applied_by, slots, written)
    VALUES ('7a000000-0000-0000-0000-000000000002', '7a000000-0000-0000-0000-000000000051', DATE '2027-01-25', 'replace', '7a000000-0000-0000-0000-000000000013', ARRAY['x'], '[]')$$,
  '42501',
  NULL,
  'an insert that names a template of another restaurant is refused'
);

SELECT lives_ok(
  $$INSERT INTO schedule_template_applications (restaurant_id, template_id, week_start, mode, applied_by, slots, written)
    VALUES ('7a000000-0000-0000-0000-000000000002', '7a000000-0000-0000-0000-000000000052', DATE '2027-01-25', 'replace', '7a000000-0000-0000-0000-000000000013', ARRAY['x'], '[]')$$,
  'an insert that names a template of the same restaurant is accepted'
);

-- anon has no UPDATE or DELETE grant.
SET LOCAL role TO postgres;
SELECT ok(
  NOT has_table_privilege('anon', 'public.schedule_template_applications', 'UPDATE')
  AND NOT has_table_privilege('anon', 'public.schedule_template_applications', 'DELETE'),
  'anon has no UPDATE or DELETE privilege'
);

SELECT * FROM finish();
ROLLBACK;
