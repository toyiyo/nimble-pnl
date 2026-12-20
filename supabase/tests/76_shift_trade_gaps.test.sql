-- ============================================================================
-- Test: shift trade gaps.
--
-- Migration: 20261220120000_shift_trade_gaps_schema.sql
--
-- Schema part (D1): shift_trades.cancel_reason and its two CHECKs, the two
-- new staffing_settings mode columns, the shift_trade_pickup_refusals table
-- (shape, RLS, grants), and the two new keys of
-- get_shift_protection_settings.
--
-- Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md
--
-- Fixture namespace: UUIDs that start with 76100000-...
-- Seeds: restaurant R, owner M (user_restaurants), employees A (offerer),
--        B (refused picker), C (other employee). Trade T1 is open on shift
--        S1. Trade T2 is open on shift S2. One refusal row for (T1, B).
-- ============================================================================

BEGIN;
SELECT plan(27);

SET LOCAL role TO postgres;

INSERT INTO restaurants (id, name) VALUES
  ('76100000-0000-0000-0000-000000000001', 'Trade Gaps Restaurant')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('76100000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-a-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('76100000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-b-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('76100000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-c-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('76100000-0000-0000-0000-000000000014', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-m-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;

INSERT INTO employees (id, restaurant_id, user_id, name, email, position, is_active, status) VALUES
  ('76100000-0000-0000-0000-000000000021', '76100000-0000-0000-0000-000000000001', '76100000-0000-0000-0000-000000000011', 'Offerer A', 'gaps-a-76@test.com', 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000022', '76100000-0000-0000-0000-000000000001', '76100000-0000-0000-0000-000000000012', 'Picker B', 'gaps-b-76@test.com', 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000023', '76100000-0000-0000-0000-000000000001', '76100000-0000-0000-0000-000000000013', 'Other C', 'gaps-c-76@test.com', 'Server', true, 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO user_restaurants (id, user_id, restaurant_id, role) VALUES
  ('76100000-0000-0000-0000-000000000031', '76100000-0000-0000-0000-000000000014', '76100000-0000-0000-0000-000000000001', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, break_duration, status, is_published) VALUES
  ('76100000-0000-0000-0000-000000000041', '76100000-0000-0000-0000-000000000001', '76100000-0000-0000-0000-000000000021', now() + interval '2 days', now() + interval '2 days 6 hours', 'Server', 0, 'scheduled', true),
  ('76100000-0000-0000-0000-000000000042', '76100000-0000-0000-0000-000000000001', '76100000-0000-0000-0000-000000000021', now() + interval '3 days', now() + interval '3 days 6 hours', 'Server', 0, 'scheduled', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id, status) VALUES
  ('76100000-0000-0000-0000-000000000051', '76100000-0000-0000-0000-000000000001', '76100000-0000-0000-0000-000000000041', '76100000-0000-0000-0000-000000000021', 'open'),
  ('76100000-0000-0000-0000-000000000052', '76100000-0000-0000-0000-000000000001', '76100000-0000-0000-0000-000000000042', '76100000-0000-0000-0000-000000000021', 'open')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Columns (1-7)
-- ---------------------------------------------------------------------------
SELECT has_column('public', 'shift_trades', 'cancel_reason', 'shift_trades.cancel_reason exists');
SELECT has_column('public', 'staffing_settings', 'trade_position_mode', 'staffing_settings.trade_position_mode exists');
SELECT has_column('public', 'staffing_settings', 'trade_overtime_mode', 'staffing_settings.trade_overtime_mode exists');
SELECT col_default_is('public', 'staffing_settings', 'trade_position_mode', 'off', 'trade_position_mode defaults to off');
SELECT col_default_is('public', 'staffing_settings', 'trade_overtime_mode', 'off', 'trade_overtime_mode defaults to off');
SELECT col_not_null('public', 'staffing_settings', 'trade_position_mode', 'trade_position_mode is NOT NULL');
SELECT col_not_null('public', 'staffing_settings', 'trade_overtime_mode', 'trade_overtime_mode is NOT NULL');

-- ---------------------------------------------------------------------------
-- CHECK constraints (8-12)
-- ---------------------------------------------------------------------------
SELECT throws_ok(
  $$ UPDATE shift_trades SET status = 'cancelled', cancel_reason = 'x'
     WHERE id = '76100000-0000-0000-0000-000000000052' $$,
  '23514', NULL,
  'cancel_reason refuses an unknown value'
);

SELECT throws_ok(
  $$ UPDATE shift_trades SET cancel_reason = 'manager'
     WHERE id = '76100000-0000-0000-0000-000000000052' $$,
  '23514', NULL,
  'cancel_reason refuses a value on an open trade'
);

SELECT throws_ok(
  $$ INSERT INTO staffing_settings (restaurant_id, trade_position_mode)
     VALUES ('76100000-0000-0000-0000-000000000001', 'x') $$,
  '23514', NULL,
  'trade_position_mode refuses an unknown mode'
);

SELECT throws_ok(
  $$ INSERT INTO staffing_settings (restaurant_id, trade_overtime_mode)
     VALUES ('76100000-0000-0000-0000-000000000001', 'x') $$,
  '23514', NULL,
  'trade_overtime_mode refuses an unknown mode'
);

SELECT lives_ok(
  $$ UPDATE shift_trades SET status = 'cancelled', cancel_reason = 'manager'
     WHERE id = '76100000-0000-0000-0000-000000000052' $$,
  'cancel_reason accepts manager on a cancelled trade'
);

-- ---------------------------------------------------------------------------
-- shift_trade_pickup_refusals shape (13-17)
-- ---------------------------------------------------------------------------
SELECT has_table('public', 'shift_trade_pickup_refusals', 'shift_trade_pickup_refusals exists');

SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.shift_trade_pickup_refusals'::regclass),
  'shift_trade_pickup_refusals has RLS enabled'
);

SELECT col_is_unique(
  'public', 'shift_trade_pickup_refusals', ARRAY['trade_id', 'employee_id'],
  'shift_trade_pickup_refusals is unique on (trade_id, employee_id)'
);

SELECT has_index(
  'public', 'shift_trade_pickup_refusals', 'shift_trade_pickup_refusals_trade_updated_idx',
  'shift_trade_pickup_refusals has an index on (trade_id, updated_at DESC)'
);

SELECT has_index(
  'public', 'shift_trade_pickup_refusals', 'shift_trade_pickup_refusals_employee_idx', ARRAY['employee_id'],
  'shift_trade_pickup_refusals has an index on employee_id'
);

INSERT INTO shift_trade_pickup_refusals (restaurant_id, trade_id, employee_id, reasons)
VALUES (
  '76100000-0000-0000-0000-000000000001',
  '76100000-0000-0000-0000-000000000051',
  '76100000-0000-0000-0000-000000000022',
  '[{"rule":"position","mode":"block","message":"Wrong position"}]'::jsonb
);

-- ---------------------------------------------------------------------------
-- Grants (18-20)
-- ---------------------------------------------------------------------------
SELECT ok(
  NOT has_table_privilege('anon', 'public.shift_trade_pickup_refusals', 'INSERT')
  AND NOT has_table_privilege('anon', 'public.shift_trade_pickup_refusals', 'UPDATE')
  AND NOT has_table_privilege('anon', 'public.shift_trade_pickup_refusals', 'DELETE'),
  'anon cannot write shift_trade_pickup_refusals'
);

SELECT ok(
  NOT has_table_privilege('authenticated', 'public.shift_trade_pickup_refusals', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.shift_trade_pickup_refusals', 'DELETE'),
  'authenticated cannot update or delete shift_trade_pickup_refusals'
);

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000012","role":"authenticated"}', true);

SELECT throws_ok(
  $$ INSERT INTO public.shift_trade_pickup_refusals (restaurant_id, trade_id, employee_id, reasons)
     VALUES ('76100000-0000-0000-0000-000000000001', '76100000-0000-0000-0000-000000000051',
             '76100000-0000-0000-0000-000000000022', '[]'::jsonb) $$,
  '42501', NULL,
  'authenticated cannot insert into shift_trade_pickup_refusals'
);

-- ---------------------------------------------------------------------------
-- RLS (21-23)
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT count(*)::int FROM shift_trade_pickup_refusals),
  1,
  'the refused employee sees the own refusal row'
);

SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000013","role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM shift_trade_pickup_refusals),
  0,
  'another employee does not see the refusal row'
);

SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM shift_trade_pickup_refusals),
  1,
  'a manager sees the refusal row'
);

-- ---------------------------------------------------------------------------
-- get_shift_protection_settings (24-27)
-- ---------------------------------------------------------------------------
SELECT is(
  get_shift_protection_settings('76100000-0000-0000-0000-000000000001')->>'trade_position_mode',
  'off',
  'no settings row: trade_position_mode is off'
);

SELECT is(
  get_shift_protection_settings('76100000-0000-0000-0000-000000000001')->>'trade_overtime_mode',
  'off',
  'no settings row: trade_overtime_mode is off'
);

RESET ROLE;
SET LOCAL role TO postgres;

INSERT INTO staffing_settings (restaurant_id, trade_position_mode, trade_overtime_mode)
VALUES ('76100000-0000-0000-0000-000000000001', 'block', 'warn');

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);

SELECT is(
  get_shift_protection_settings('76100000-0000-0000-0000-000000000001')->>'trade_position_mode',
  'block',
  'settings row: trade_position_mode comes from the row'
);

SELECT is(
  get_shift_protection_settings('76100000-0000-0000-0000-000000000001')->>'trade_overtime_mode',
  'warn',
  'settings row: trade_overtime_mode comes from the row'
);

SELECT * FROM finish();
ROLLBACK;
