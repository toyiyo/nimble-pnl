-- ============================================================================
-- Test: shift trade gaps.
--
-- Migrations: 20261220120000_shift_trade_gaps_schema.sql,
--             20261220120100_shift_trade_pickup_findings.sql,
--             20261220120200_shift_trade_holder_checks.sql,
--             20261220120300_shift_reassign_cancels_trades.sql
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
SELECT plan(137);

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
  AND NOT has_table_privilege('authenticated', 'public.shift_trade_pickup_refusals', 'DELETE')
  AND NOT has_table_privilege('authenticated', 'public.shift_trade_pickup_refusals', 'TRUNCATE')
  AND NOT has_table_privilege('anon', 'public.shift_trade_pickup_refusals', 'TRUNCATE')
  AND NOT has_table_privilege('anon', 'public.shift_trade_pickup_refusals', 'SELECT')
  AND has_table_privilege('authenticated', 'public.shift_trade_pickup_refusals', 'SELECT'),
  'only SELECT for authenticated on shift_trade_pickup_refusals'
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

-- ===========================================================================
-- Findings part (D2a, D2b, D2c).
--
-- Migration: 20261220120100_shift_trade_pickup_findings.sql
--
-- Seeds: restaurant R2 (America/Chicago), owner M, picker P (user 15,
--        position ' server '), offerer O, other employee Q, employees N1
--        and N2 for refusal rows. The test week starts on Monday 2038-03-01.
--        The fixed dates use 2038. That year has the same calendar and the
--        same US DST dates as 2027, and its shifts stay in the future.
--        P has 32 h in that week before a pickup: a completed shift with a
--        NULL break, and a cancelled shift that does not count.
-- ===========================================================================
RESET ROLE;
SET LOCAL role TO postgres;

-- The column is NOT NULL today. Drop the constraint inside this transaction
-- so that the NULL position guard has a test. ROLLBACK puts it back.
ALTER TABLE shifts ALTER COLUMN position DROP NOT NULL;

INSERT INTO restaurants (id, name, timezone) VALUES
  ('76100000-0000-0000-0000-000000000002', 'Trade Gaps Restaurant 2', 'America/Chicago')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('76100000-0000-0000-0000-000000000015', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-p-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('76100000-0000-0000-0000-000000000016', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-o-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('76100000-0000-0000-0000-000000000018', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-q-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;

INSERT INTO employees (id, restaurant_id, user_id, name, email, position, is_active, status) VALUES
  ('76100000-0000-0000-0000-000000000061', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000015', 'Picker P', 'gaps-p-76@test.com', ' server ', true, 'active'),
  ('76100000-0000-0000-0000-000000000062', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000016', 'Offerer O', 'gaps-o-76@test.com', 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000064', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000018', 'Other Q', 'gaps-q-76@test.com', 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000065', '76100000-0000-0000-0000-000000000002', NULL, 'Refuser N1', NULL, 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000066', '76100000-0000-0000-0000-000000000002', NULL, 'Refuser N2', NULL, 'Server', true, 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO user_restaurants (id, user_id, restaurant_id, role) VALUES
  ('76100000-0000-0000-0000-000000000032', '76100000-0000-0000-0000-000000000014', '76100000-0000-0000-0000-000000000002', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

-- P's own shifts. 81 starts on Sunday 23:00 restaurant time: the earlier week.
-- 82-85 give 32 h (1920 min). 86 is cancelled and does not count.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, break_duration, status) VALUES
  ('76100000-0000-0000-0000-000000000081', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2038-02-28 23:00 America/Chicago', '2038-03-01 01:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000082', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2038-03-01 09:00 America/Chicago', '2038-03-01 17:00 America/Chicago', 'Server', NULL, 'completed'),
  ('76100000-0000-0000-0000-000000000083', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2038-03-02 09:00 America/Chicago', '2038-03-02 17:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000084', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2038-03-03 09:00 America/Chicago', '2038-03-03 17:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000085', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2038-03-04 09:00 America/Chicago', '2038-03-04 17:30 America/Chicago', 'Server', 30, 'scheduled'),
  ('76100000-0000-0000-0000-000000000086', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2038-03-05 09:00 America/Chicago', '2038-03-05 17:00 America/Chicago', 'Server', 0, 'cancelled')
ON CONFLICT (id) DO NOTHING;

-- Offered shifts. 96 belongs to Q, but O offered it: a reassigned shift.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, break_duration, status) VALUES
  ('76100000-0000-0000-0000-000000000091', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2038-03-05 09:00 America/Chicago', '2038-03-05 17:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000092', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2038-03-05 09:00 America/Chicago', '2038-03-05 17:01 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000093', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2038-03-06 10:00 America/Chicago', '2038-03-06 12:00 America/Chicago', 'Cook', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000094', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2038-03-06 13:00 America/Chicago', '2038-03-06 15:00 America/Chicago', NULL, 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000095', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2038-03-02 10:00 America/Chicago', '2038-03-02 12:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000096', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000064', '2038-03-06 16:00 America/Chicago', '2038-03-06 18:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000097', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', now() + interval '2 hours', now() + interval '4 hours', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000098', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2038-03-07 10:00 America/Chicago', '2038-03-07 12:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000099', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2038-03-07 13:00 America/Chicago', '2038-03-07 15:00 America/Chicago', 'Server', 0, 'scheduled')
ON CONFLICT (id) DO NOTHING;

-- Trades 71-77 are open marketplace trades. 78 is directed to Q. 79 is cancelled.
-- Trade 76 is stranded, so the insert trigger is off for these rows.
ALTER TABLE shift_trades DISABLE TRIGGER trg_shift_protection_trade_insert;
INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id, target_employee_id, status) VALUES
  ('76100000-0000-0000-0000-000000000071', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000091', '76100000-0000-0000-0000-000000000062', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000072', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000092', '76100000-0000-0000-0000-000000000062', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000073', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000093', '76100000-0000-0000-0000-000000000062', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000074', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000094', '76100000-0000-0000-0000-000000000062', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000075', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000095', '76100000-0000-0000-0000-000000000062', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000076', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000096', '76100000-0000-0000-0000-000000000062', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000077', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000097', '76100000-0000-0000-0000-000000000062', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000078', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000098', '76100000-0000-0000-0000-000000000062', '76100000-0000-0000-0000-000000000064', 'open'),
  ('76100000-0000-0000-0000-000000000079', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000099', '76100000-0000-0000-0000-000000000062', NULL, 'cancelled')
ON CONFLICT (id) DO NOTHING;
ALTER TABLE shift_trades ENABLE TRIGGER trg_shift_protection_trade_insert;

INSERT INTO staffing_settings (restaurant_id) VALUES ('76100000-0000-0000-0000-000000000002');

-- Helpers: the mode and the message of one rule for picker P.
CREATE FUNCTION pg_temp.fmode(p_trade uuid, p_rule text, p_incl boolean DEFAULT true)
RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  RETURN (SELECT f->>'mode'
          FROM jsonb_array_elements(public.shift_trade_pickup_findings(
                 p_trade, '76100000-0000-0000-0000-000000000061', p_incl)) f
          WHERE f->>'rule' = p_rule);
END $f$;

CREATE FUNCTION pg_temp.fmsg(p_trade uuid, p_rule text)
RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  RETURN (SELECT f->>'message'
          FROM jsonb_array_elements(public.shift_trade_pickup_findings(
                 p_trade, '76100000-0000-0000-0000-000000000061', true)) f
          WHERE f->>'rule' = p_rule);
END $f$;

-- ---------------------------------------------------------------------------
-- Always-block rules, with every setting off (28-31)
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000076', 'shift_reassigned'), 'block',
  'shift_reassigned is always block');
SELECT is(pg_temp.fmsg('76100000-0000-0000-0000-000000000076', 'shift_reassigned'),
  'This shift now belongs to another employee.', 'shift_reassigned message');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000075', 'overlap'), 'block',
  'overlap is always block');
SELECT is(pg_temp.fmsg('76100000-0000-0000-0000-000000000075', 'overlap'),
  'You already have a shift scheduled during this time', 'overlap message');

-- ---------------------------------------------------------------------------
-- Setting rules in off, warn, and block mode (32-40)
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000077', 'trade_deadline'), NULL,
  'off: no trade_deadline finding');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000073', 'position_mismatch'), NULL,
  'off: no position_mismatch finding');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000072', 'weekly_overtime'), NULL,
  'off: no weekly_overtime finding');

UPDATE staffing_settings
SET trade_deadline_mode = 'warn', trade_position_mode = 'warn', trade_overtime_mode = 'warn'
WHERE restaurant_id = '76100000-0000-0000-0000-000000000002';

SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000077', 'trade_deadline'), 'warn',
  'warn: trade_deadline finding has mode warn');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000073', 'position_mismatch'), 'warn',
  'warn: position_mismatch finding has mode warn');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000072', 'weekly_overtime'), 'warn',
  'warn: weekly_overtime finding has mode warn');

UPDATE staffing_settings
SET trade_deadline_mode = 'block', trade_position_mode = 'block', trade_overtime_mode = 'block'
WHERE restaurant_id = '76100000-0000-0000-0000-000000000002';

SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000077', 'trade_deadline'), 'block',
  'block: trade_deadline finding has mode block');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000073', 'position_mismatch'), 'block',
  'block: position_mismatch finding has mode block');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000072', 'weekly_overtime'), 'block',
  'block: weekly_overtime finding has mode block');

-- ---------------------------------------------------------------------------
-- Deadline and position details (41-45)
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000077', 'trade_deadline', false), NULL,
  'p_include_deadline = false drops trade_deadline');
SELECT is(pg_temp.fmsg('76100000-0000-0000-0000-000000000077', 'trade_deadline'),
  'This trade closed: the shift starts inside the 24-hour trade window.',
  'trade_deadline message');
SELECT is(pg_temp.fmsg('76100000-0000-0000-0000-000000000073', 'position_mismatch'),
  'This shift is for Cook. Your position is server.', 'position_mismatch message');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000071', 'position_mismatch'), NULL,
  'Server and '' server '' give no position_mismatch finding');
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000074', 'position_mismatch'), NULL,
  'a NULL shift position gives no position_mismatch finding');

-- ---------------------------------------------------------------------------
-- Overtime details (46-49)
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000071', 'weekly_overtime'), NULL,
  'exactly 40 h gives no weekly_overtime finding (Sunday 23:00 shift is in the earlier week)');
SELECT is(pg_temp.fmsg('76100000-0000-0000-0000-000000000072', 'weekly_overtime'),
  'This shift takes you to 40.02 h this week. The overtime limit is 40 h.',
  '40 h + 1 min gives a finding: completed counts, cancelled does not, NULL break is 0');

UPDATE employees SET is_exempt = true WHERE id = '76100000-0000-0000-0000-000000000061';
SELECT is(pg_temp.fmode('76100000-0000-0000-0000-000000000072', 'weekly_overtime'), NULL,
  'an exempt employee gives no weekly_overtime finding');
UPDATE employees SET is_exempt = false WHERE id = '76100000-0000-0000-0000-000000000061';

INSERT INTO overtime_rules (restaurant_id, weekly_threshold_hours)
VALUES ('76100000-0000-0000-0000-000000000002', 37.5);
SELECT is(pg_temp.fmsg('76100000-0000-0000-0000-000000000071', 'weekly_overtime'),
  'This shift takes you to 40 h this week. The overtime limit is 37.5 h.',
  'a 37.5 h threshold from overtime_rules applies');

-- ---------------------------------------------------------------------------
-- Grants (50-55)
-- ---------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('authenticated', 'public.shift_trade_pickup_findings(uuid,uuid,boolean)', 'EXECUTE'),
  'authenticated cannot execute shift_trade_pickup_findings');
SELECT ok(NOT has_function_privilege('anon', 'public.shift_trade_pickup_findings(uuid,uuid,boolean)', 'EXECUTE'),
  'anon cannot execute shift_trade_pickup_findings');
SELECT ok(has_function_privilege('authenticated', 'public.get_my_trade_pickup_findings(uuid[])', 'EXECUTE'),
  'authenticated can execute get_my_trade_pickup_findings');
SELECT ok(NOT has_function_privilege('anon', 'public.get_my_trade_pickup_findings(uuid[])', 'EXECUTE'),
  'anon cannot execute get_my_trade_pickup_findings');
SELECT ok(has_function_privilege('authenticated', 'public.get_trade_pickup_refusals(uuid[],integer)', 'EXECUTE'),
  'authenticated can execute get_trade_pickup_refusals');
SELECT ok(NOT has_function_privilege('anon', 'public.get_trade_pickup_refusals(uuid[],integer)', 'EXECUTE'),
  'anon cannot execute get_trade_pickup_refusals');

-- Refusal rows for D2b. Trade 71: N1 is newest, then N2, then Q.
INSERT INTO shift_trade_pickup_refusals (restaurant_id, trade_id, employee_id, reasons, attempts, updated_at) VALUES
  ('76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000071', '76100000-0000-0000-0000-000000000064', '[]'::jsonb, 1, now() - interval '3 minutes'),
  ('76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000071', '76100000-0000-0000-0000-000000000065', '[]'::jsonb, 2, now() - interval '1 minute'),
  ('76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000071', '76100000-0000-0000-0000-000000000066', '[]'::jsonb, 1, now() - interval '2 minutes'),
  ('76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000072', '76100000-0000-0000-0000-000000000064', '[]'::jsonb, 1, now() - interval '1 minute');

-- ---------------------------------------------------------------------------
-- get_my_trade_pickup_findings as picker P (56-61)
-- ---------------------------------------------------------------------------
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000015","role":"authenticated"}', true);

SELECT is((SELECT count(*)::int FROM get_my_trade_pickup_findings(ARRAY['76100000-0000-0000-0000-000000000078']::uuid[])), 0,
  'no row for a trade directed to another employee');
SELECT is((SELECT count(*)::int FROM get_my_trade_pickup_findings(ARRAY['76100000-0000-0000-0000-000000000079']::uuid[])), 0,
  'no row for a trade that is not open');
SELECT is((SELECT count(*)::int FROM get_my_trade_pickup_findings(ARRAY['76100000-0000-0000-0000-000000000071', '76100000-0000-0000-0000-000000000077']::uuid[])), 2,
  'one row for each open marketplace trade');
SELECT is((SELECT count(*)::int
           FROM get_my_trade_pickup_findings(ARRAY['76100000-0000-0000-0000-000000000077']::uuid[]) g,
                jsonb_array_elements(g.findings) f
           WHERE f->>'rule' = 'trade_deadline'), 0,
  'the employee read RPC does not give trade_deadline');
SELECT is((SELECT f->>'mode'
           FROM get_my_trade_pickup_findings(ARRAY['76100000-0000-0000-0000-000000000072']::uuid[]) g,
                jsonb_array_elements(g.findings) f
           WHERE f->>'rule' = 'weekly_overtime'), 'block',
  'the employee read RPC gives weekly_overtime from the settings');
SELECT throws_ok(
  $$ SELECT * FROM get_my_trade_pickup_findings(ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 101))) $$,
  '22023', NULL,
  'more than 100 ids raises'
);

-- ---------------------------------------------------------------------------
-- get_trade_pickup_refusals (62-67)
-- ---------------------------------------------------------------------------
SELECT is((SELECT count(*)::int FROM get_trade_pickup_refusals(ARRAY['76100000-0000-0000-0000-000000000071', '76100000-0000-0000-0000-000000000072']::uuid[], 2)), 0,
  'a non-manager gets no refusal rows');

SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);

SELECT is((SELECT count(*)::int FROM get_trade_pickup_refusals(ARRAY['76100000-0000-0000-0000-000000000071', '76100000-0000-0000-0000-000000000072']::uuid[], 2)
           WHERE trade_id = '76100000-0000-0000-0000-000000000071'), 2,
  'at most p_per_trade rows for each trade');
SELECT is((SELECT array_agg(employee_id ORDER BY updated_at DESC)
           FROM get_trade_pickup_refusals(ARRAY['76100000-0000-0000-0000-000000000071']::uuid[], 2)),
  ARRAY['76100000-0000-0000-0000-000000000065', '76100000-0000-0000-0000-000000000066']::uuid[],
  'the newest refusal rows come first');
SELECT is((SELECT count(*)::int FROM get_trade_pickup_refusals(ARRAY['76100000-0000-0000-0000-000000000071', '76100000-0000-0000-0000-000000000072']::uuid[], 2)
           WHERE trade_id = '76100000-0000-0000-0000-000000000072'), 1,
  'a trade with one refusal gives one row');
SELECT is((SELECT employee_name FROM get_trade_pickup_refusals(ARRAY['76100000-0000-0000-0000-000000000072']::uuid[])),
  'Other Q', 'the row has the employee name');
SELECT throws_ok(
  $$ SELECT * FROM get_trade_pickup_refusals(ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 201))) $$,
  '22023', NULL,
  'more than 200 ids raises'
);

-- ===========================================================================
-- Accept and approve part (D3, D5).
--
-- Migration: 20261220120200_shift_trade_holder_checks.sql
--
-- Seeds: restaurant R3 (UTC), owner M (user 14) with employee ME, picker K
--        (user 19), offerer F (user 20), holder H. The test week starts on
--        Monday 2038-04-05. Trades TR and TSP are stranded: H holds the
--        shift, but F offered it. The insert trigger is off for those rows.
-- ===========================================================================
RESET ROLE;
SET LOCAL role TO postgres;

INSERT INTO restaurants (id, name, timezone) VALUES
  ('76100000-0000-0000-0000-000000000003', 'Trade Gaps Restaurant 3', 'UTC')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('76100000-0000-0000-0000-000000000019', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-k-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('76100000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gaps-f-76@test.com', crypt('password123', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;

INSERT INTO employees (id, restaurant_id, user_id, name, email, position, is_active, status) VALUES
  ('76100000-0000-0000-0000-000000000111', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000014', 'Manager ME', 'gaps-m-76@test.com', 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000121', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000019', 'Picker K', 'gaps-k-76@test.com', 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000122', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000020', 'Offerer F', 'gaps-f-76@test.com', 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000123', '76100000-0000-0000-0000-000000000003', NULL, 'Holder H', NULL, 'Server', true, 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO user_restaurants (id, user_id, restaurant_id, role) VALUES
  ('76100000-0000-0000-0000-000000000033', '76100000-0000-0000-0000-000000000014', '76100000-0000-0000-0000-000000000003', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

-- 131 and 135 belong to H (stranded). 133 and 134 start soon (deadline).
-- 137 is the good approve fixture. Its times are relative to now(), so the
-- shift does not start before the approve on any run date.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, break_duration, status) VALUES
  ('76100000-0000-0000-0000-000000000131', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000123', '2038-04-06 10:00+00', '2038-04-06 12:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000132', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000122', '2038-04-06 13:00+00', '2038-04-06 15:00+00', 'Cook', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000133', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000122', now() + interval '2 hours', now() + interval '4 hours', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000134', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000122', now() + interval '5 hours', now() + interval '7 hours', 'Cook', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000135', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000123', '2038-04-07 10:00+00', '2038-04-07 12:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000136', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000122', '2038-04-08 10:00+00', '2038-04-08 14:00+00', 'Cook', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000137', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000122', now() + interval '30 days', now() + interval '30 days 2 hours', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000138', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000122', '2038-04-10 10:00+00', '2038-04-10 12:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000139', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000122', '2038-04-11 10:00+00', '2038-04-11 12:00+00', 'Server', 0, 'scheduled')
ON CONFLICT (id) DO NOTHING;

-- Good trades. TP: position. TD, TDP: deadline. TW: approve warnings.
-- TG: good approve. TO: direct UPDATE.
INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id, accepted_by_employee_id, status) VALUES
  ('76100000-0000-0000-0000-000000000142', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000132', '76100000-0000-0000-0000-000000000122', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000143', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000133', '76100000-0000-0000-0000-000000000122', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000144', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000134', '76100000-0000-0000-0000-000000000122', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000146', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000136', '76100000-0000-0000-0000-000000000122', '76100000-0000-0000-0000-000000000121', 'pending_approval'),
  ('76100000-0000-0000-0000-000000000147', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000137', '76100000-0000-0000-0000-000000000122', '76100000-0000-0000-0000-000000000121', 'pending_approval'),
  ('76100000-0000-0000-0000-000000000148', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000138', '76100000-0000-0000-0000-000000000122', NULL, 'open')
ON CONFLICT (id) DO NOTHING;

-- Stranded trades. TR is open. TSP is pending with accepter K.
ALTER TABLE shift_trades DISABLE TRIGGER trg_shift_protection_trade_insert;
INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id, accepted_by_employee_id, status) VALUES
  ('76100000-0000-0000-0000-000000000141', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000131', '76100000-0000-0000-0000-000000000122', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000145', '76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000135', '76100000-0000-0000-0000-000000000122', '76100000-0000-0000-0000-000000000121', 'pending_approval')
ON CONFLICT (id) DO NOTHING;
ALTER TABLE shift_trades ENABLE TRIGGER trg_shift_protection_trade_insert;

INSERT INTO staffing_settings (restaurant_id) VALUES ('76100000-0000-0000-0000-000000000003');
INSERT INTO overtime_rules (restaurant_id, weekly_threshold_hours) VALUES ('76100000-0000-0000-0000-000000000003', 1);

-- RPC results, by key.
CREATE TEMP TABLE rpc_out (k text PRIMARY KEY, v jsonb);
GRANT ALL ON rpc_out TO authenticated;

CREATE FUNCTION pg_temp.has_rule(p_arr jsonb, p_rule text)
RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_arr, '[]'::jsonb)) f
                 WHERE f->>'rule' = p_rule);
$f$;

-- ---------------------------------------------------------------------------
-- Accept of a stranded trade (68-72)
-- ---------------------------------------------------------------------------
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000019","role":"authenticated"}', true);

INSERT INTO rpc_out SELECT 'tr1', accept_shift_trade('76100000-0000-0000-0000-000000000141', '76100000-0000-0000-0000-000000000121');
INSERT INTO rpc_out SELECT 'tr2', accept_shift_trade('76100000-0000-0000-0000-000000000141', '76100000-0000-0000-0000-000000000121');

RESET ROLE;
SET LOCAL role TO postgres;

SELECT is((SELECT v->>'code' FROM rpc_out WHERE k = 'tr1'), 'pickup_refused',
  'accept of a stranded trade returns pickup_refused');
SELECT ok(pg_temp.has_rule((SELECT v->'reasons' FROM rpc_out WHERE k = 'tr1'), 'shift_reassigned'),
  'the refusal reasons have shift_reassigned');
SELECT is((SELECT v->>'error' FROM rpc_out WHERE k = 'tr1'), 'This shift now belongs to another employee.',
  'the error is the first block message');
SELECT is((SELECT count(*)::int FROM shift_trade_pickup_refusals
           WHERE trade_id = '76100000-0000-0000-0000-000000000141'
             AND employee_id = '76100000-0000-0000-0000-000000000121'), 1,
  'two refused accepts keep one refusal row');
SELECT is((SELECT attempts FROM shift_trade_pickup_refusals
           WHERE trade_id = '76100000-0000-0000-0000-000000000141'
             AND employee_id = '76100000-0000-0000-0000-000000000121'), 2,
  'a second refused accept sets attempts = 2');

-- ---------------------------------------------------------------------------
-- Accept with the position rule (73-77)
-- ---------------------------------------------------------------------------
UPDATE staffing_settings SET trade_position_mode = 'block'
WHERE restaurant_id = '76100000-0000-0000-0000-000000000003';

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000019","role":"authenticated"}', true);
INSERT INTO rpc_out SELECT 'tp_block', accept_shift_trade('76100000-0000-0000-0000-000000000142', '76100000-0000-0000-0000-000000000121');

RESET ROLE;
SET LOCAL role TO postgres;
UPDATE staffing_settings SET trade_position_mode = 'warn'
WHERE restaurant_id = '76100000-0000-0000-0000-000000000003';

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000019","role":"authenticated"}', true);
INSERT INTO rpc_out SELECT 'tp_warn', accept_shift_trade('76100000-0000-0000-0000-000000000142', '76100000-0000-0000-0000-000000000121');

RESET ROLE;
SET LOCAL role TO postgres;

SELECT is((SELECT v->>'code' FROM rpc_out WHERE k = 'tp_block'), 'pickup_refused',
  'position block refuses the accept');
SELECT ok(pg_temp.has_rule((SELECT v->'reasons' FROM rpc_out WHERE k = 'tp_block'), 'position_mismatch'),
  'the refusal reasons have position_mismatch');
SELECT is((SELECT (v->>'success')::boolean FROM rpc_out WHERE k = 'tp_warn'), true,
  'position warn lets the accept pass');
SELECT ok(pg_temp.has_rule((SELECT v->'warnings' FROM rpc_out WHERE k = 'tp_warn'), 'position_mismatch'),
  'the accept result has position_mismatch in warnings');
SELECT is((SELECT status FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000142'),
  'pending_approval', 'the warn accept sets pending_approval');

-- ---------------------------------------------------------------------------
-- Manager accept inside the deadline (78-80)
-- ---------------------------------------------------------------------------
UPDATE staffing_settings
SET trade_position_mode = 'block', trade_deadline_mode = 'block', trade_deadline_hours = 24
WHERE restaurant_id = '76100000-0000-0000-0000-000000000003';

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);
INSERT INTO rpc_out SELECT 'td', accept_shift_trade('76100000-0000-0000-0000-000000000143', '76100000-0000-0000-0000-000000000111');
INSERT INTO rpc_out SELECT 'tdp', accept_shift_trade('76100000-0000-0000-0000-000000000144', '76100000-0000-0000-0000-000000000111');

RESET ROLE;
SET LOCAL role TO postgres;

SELECT is((SELECT (v->>'success')::boolean FROM rpc_out WHERE k = 'td'), true,
  'a manager accept inside the deadline in block mode passes');
SELECT is((SELECT v->>'code' FROM rpc_out WHERE k = 'tdp'), 'pickup_refused',
  'a manager accept with a position mismatch in block mode is refused');
SELECT ok(pg_temp.has_rule((SELECT v->'reasons' FROM rpc_out WHERE k = 'tdp'), 'position_mismatch'),
  'the manager refusal has position_mismatch');

-- ---------------------------------------------------------------------------
-- Approve (81-90)
-- ---------------------------------------------------------------------------
UPDATE staffing_settings
SET trade_position_mode = 'warn', trade_overtime_mode = 'warn', trade_deadline_mode = 'off'
WHERE restaurant_id = '76100000-0000-0000-0000-000000000003';

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);
INSERT INTO rpc_out SELECT 'tsp', approve_shift_trade('76100000-0000-0000-0000-000000000145', '76100000-0000-0000-0000-000000000014', NULL, false);
INSERT INTO rpc_out SELECT 'tsp_override', approve_shift_trade('76100000-0000-0000-0000-000000000145', '76100000-0000-0000-0000-000000000014', NULL, true);
INSERT INTO rpc_out SELECT 'tw', approve_shift_trade('76100000-0000-0000-0000-000000000146', '76100000-0000-0000-0000-000000000014', NULL, false);

RESET ROLE;
SET LOCAL role TO postgres;
UPDATE staffing_settings
SET trade_position_mode = 'off', trade_overtime_mode = 'off'
WHERE restaurant_id = '76100000-0000-0000-0000-000000000003';

SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);
INSERT INTO rpc_out SELECT 'tg', approve_shift_trade('76100000-0000-0000-0000-000000000147', '76100000-0000-0000-0000-000000000014', NULL, false);

RESET ROLE;
SET LOCAL role TO postgres;

SELECT is((SELECT v->>'code' FROM rpc_out WHERE k = 'tsp'), 'shift_reassigned',
  'approve of a stranded trade returns shift_reassigned');
SELECT is((SELECT v->>'code' FROM rpc_out WHERE k = 'tsp_override'), 'shift_reassigned',
  'p_override does not skip the holder check');
SELECT is((SELECT status FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000145'),
  'pending_approval', 'the stranded trade stays pending_approval');
SELECT is((SELECT v->>'code' FROM rpc_out WHERE k = 'tw'), 'policy_warning',
  'approve with position and overtime findings returns policy_warning');
SELECT ok(pg_temp.has_rule((SELECT v->'warnings' FROM rpc_out WHERE k = 'tw'), 'position_mismatch'),
  'the approve warnings have position_mismatch');
SELECT ok(pg_temp.has_rule((SELECT v->'warnings' FROM rpc_out WHERE k = 'tw'), 'weekly_overtime'),
  'the approve warnings have weekly_overtime');
SELECT is((SELECT (v->>'success')::boolean FROM rpc_out WHERE k = 'tg'), true,
  'a good approve passes');
SELECT is((SELECT status FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000147'),
  'approved', 'a good approve sets the trade to approved');
SELECT is((SELECT cancel_reason FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000147'),
  NULL, 'a good approve keeps cancel_reason NULL');
SELECT is((SELECT employee_id FROM shifts WHERE id = '76100000-0000-0000-0000-000000000137'),
  '76100000-0000-0000-0000-000000000121'::uuid, 'a good approve gives the shift to the accepter');

-- ---------------------------------------------------------------------------
-- Direct table writes (91-93)
-- ---------------------------------------------------------------------------
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000019","role":"authenticated"}', true);

UPDATE shift_trades
SET status = 'pending_approval', accepted_by_employee_id = '76100000-0000-0000-0000-000000000121'
WHERE id = '76100000-0000-0000-0000-000000000148';

SELECT throws_ok(
  $$ INSERT INTO shift_trades (restaurant_id, offered_shift_id, offered_by_employee_id, status)
     VALUES ('76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000139',
             '76100000-0000-0000-0000-000000000121', 'open') $$,
  'P0001',
  'shift_protection:shift_reassigned This shift now belongs to another employee.',
  'a direct INSERT of a trade from a non-holder raises'
);

SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000020","role":"authenticated"}', true);
SELECT lives_ok(
  $$ INSERT INTO shift_trades (restaurant_id, offered_shift_id, offered_by_employee_id, status)
     VALUES ('76100000-0000-0000-0000-000000000003', '76100000-0000-0000-0000-000000000139',
             '76100000-0000-0000-0000-000000000122', 'open') $$,
  'a direct INSERT of a trade from the holder passes'
);

RESET ROLE;
SET LOCAL role TO postgres;

SELECT is((SELECT status FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000148'),
  'open', 'an employee direct UPDATE to pending_approval changes 0 rows');


-- ===========================================================================
-- Reassign trigger and cleanup part (D4, D6).
--
-- Migration: 20261220120300_shift_reassign_cancels_trades.sql
--
-- Seeds: restaurant R4 (UTC), owner M (user 14), employees X (holder), Y and
--        Z. Shifts 231-243. Trades 251-263. A shift has at most one active
--        trade (idx_unique_active_trade_per_shift).
-- ===========================================================================

SET LOCAL role TO postgres;

INSERT INTO restaurants (id, name, timezone) VALUES
  ('76100000-0000-0000-0000-000000000004', 'Trade Gaps Restaurant 4', 'UTC')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone;

INSERT INTO employees (id, restaurant_id, user_id, name, email, position, is_active, status) VALUES
  ('76100000-0000-0000-0000-000000000211', '76100000-0000-0000-0000-000000000004', NULL, 'Holder X', NULL, 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000212', '76100000-0000-0000-0000-000000000004', NULL, 'New Holder Y', NULL, 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000213', '76100000-0000-0000-0000-000000000004', NULL, 'Other Z', NULL, 'Server', true, 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO user_restaurants (id, user_id, restaurant_id, role) VALUES
  ('76100000-0000-0000-0000-000000000035', '76100000-0000-0000-0000-000000000014', '76100000-0000-0000-0000-000000000004', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

-- X holds 231-238, 240 and 242. Z holds 239. Y holds 241 and 243 (stranded).
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, break_duration, status) VALUES
  ('76100000-0000-0000-0000-000000000231', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-03 10:00+00', '2038-05-03 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000232', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-04 10:00+00', '2038-05-04 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000233', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-05 10:00+00', '2038-05-05 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000234', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-05 16:00+00', '2038-05-05 20:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000235', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-06 10:00+00', '2038-05-06 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000236', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-07 10:00+00', '2038-05-07 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000237', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-08 10:00+00', '2038-05-08 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000238', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-09 10:00+00', '2038-05-09 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000239', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000213', '2038-05-10 10:00+00', '2038-05-10 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000240', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-11 10:00+00', '2038-05-11 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000241', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000212', '2038-05-12 10:00+00', '2038-05-12 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000242', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000211', '2038-05-13 10:00+00', '2038-05-13 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000243', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000212', '2038-05-14 10:00+00', '2038-05-14 14:00+00', 'Server', 0, 'scheduled')
ON CONFLICT (id) DO NOTHING;

-- 254 (Z on X's shift 234), 261 and 263 (X on Y's shifts) are stranded, so the insert
-- trigger is off for these rows.
ALTER TABLE shift_trades DISABLE TRIGGER trg_shift_protection_trade_insert;
INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id, accepted_by_employee_id, status) VALUES
  ('76100000-0000-0000-0000-000000000251', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000231', '76100000-0000-0000-0000-000000000211', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000252', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000232', '76100000-0000-0000-0000-000000000211', '76100000-0000-0000-0000-000000000213', 'pending_approval'),
  ('76100000-0000-0000-0000-000000000253', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000233', '76100000-0000-0000-0000-000000000211', '76100000-0000-0000-0000-000000000213', 'approved'),
  ('76100000-0000-0000-0000-000000000254', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000234', '76100000-0000-0000-0000-000000000213', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000255', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000235', '76100000-0000-0000-0000-000000000211', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000256', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000236', '76100000-0000-0000-0000-000000000211', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000257', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000237', '76100000-0000-0000-0000-000000000211', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000258', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000238', '76100000-0000-0000-0000-000000000211', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000259', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000239', '76100000-0000-0000-0000-000000000213', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000260', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000240', '76100000-0000-0000-0000-000000000211', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000261', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000241', '76100000-0000-0000-0000-000000000211', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000262', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000242', '76100000-0000-0000-0000-000000000211', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000263', '76100000-0000-0000-0000-000000000004', '76100000-0000-0000-0000-000000000243', '76100000-0000-0000-0000-000000000211', '76100000-0000-0000-0000-000000000213', 'pending_approval')
ON CONFLICT (id) DO NOTHING;
ALTER TABLE shift_trades ENABLE TRIGGER trg_shift_protection_trade_insert;

-- Helper: status and cancel_reason of one trade.
CREATE FUNCTION pg_temp.trade_state_76(p_id uuid) RETURNS text
LANGUAGE sql AS $f$
  SELECT status || '/' || COALESCE(cancel_reason, '-') FROM public.shift_trades WHERE id = p_id
$f$;

-- ---------------------------------------------------------------------------
-- Trigger shape (94-95)
-- ---------------------------------------------------------------------------
SELECT has_trigger('public', 'shifts', 'shifts_cancel_trades_of_previous_holder',
  'shifts has the trigger shifts_cancel_trades_of_previous_holder');
SELECT has_function('public', 'cancel_trades_of_previous_holder', ARRAY[]::text[],
  'the function cancel_trades_of_previous_holder() exists');

-- ---------------------------------------------------------------------------
-- Direct UPDATE with a JWT (96-104)
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);

UPDATE shifts SET employee_id = '76100000-0000-0000-0000-000000000212'
WHERE id IN ('76100000-0000-0000-0000-000000000231',
             '76100000-0000-0000-0000-000000000232',
             '76100000-0000-0000-0000-000000000233',
             '76100000-0000-0000-0000-000000000234');

SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000251'),
  'cancelled/shift_reassigned', 'a direct reassign cancels the open trade of the old holder');
SELECT ok((SELECT reviewed_at IS NOT NULL FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000251'),
  'the cancelled open trade has reviewed_at');
SELECT is((SELECT reviewed_by FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000251'),
  '76100000-0000-0000-0000-000000000014'::uuid, 'reviewed_by is the user of the JWT');
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000252'),
  'cancelled/shift_reassigned', 'a direct reassign cancels the pending_approval trade of the old holder');
SELECT ok((SELECT reviewed_at IS NOT NULL FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000252'),
  'the cancelled pending_approval trade has reviewed_at');
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000253'),
  'approved/-', 'a direct reassign does not touch an approved trade');
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000254'),
  'open/-', 'a direct reassign does not touch a trade from another employee');

-- A no-op update: the same employee, and a change of another column.
UPDATE shifts SET employee_id = '76100000-0000-0000-0000-000000000211'
WHERE id = '76100000-0000-0000-0000-000000000235';
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000255'),
  'open/-', 'an update to the same employee cancels nothing');
UPDATE shifts SET notes = 'changed by test 76'
WHERE id = '76100000-0000-0000-0000-000000000235';
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000255'),
  'open/-', 'an update of another column cancels nothing');

-- ---------------------------------------------------------------------------
-- RPC writers (105-108)
-- ---------------------------------------------------------------------------
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);

SELECT * FROM update_shift_series(
  '76100000-0000-0000-0000-000000000236', '76100000-0000-0000-0000-000000000004', 'all',
  '{"employee_id":"76100000-0000-0000-0000-000000000212"}'::jsonb);
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000256'),
  'cancelled/shift_reassigned', 'update_shift_series cancels the trade of the old holder');

SELECT public.mcp_batch_update_shifts(
  '76100000-0000-0000-0000-000000000004',
  jsonb_build_array(jsonb_build_object(
    'id', s.id, 'expected_updated_at', s.updated_at,
    'employee_id', '76100000-0000-0000-0000-000000000212',
    'start_time', s.start_time, 'end_time', s.end_time,
    'break_duration', s.break_duration, 'position', s.position, 'notes', s.notes)))
FROM shifts s WHERE s.id = '76100000-0000-0000-0000-000000000237';
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000257'),
  'cancelled/shift_reassigned', 'mcp_batch_update_shifts cancels the trade of the old holder');

SELECT public.mcp_swap_shifts(
  '76100000-0000-0000-0000-000000000004',
  a.id, a.updated_at, b.id, b.updated_at)
FROM shifts a, shifts b
WHERE a.id = '76100000-0000-0000-0000-000000000238'
  AND b.id = '76100000-0000-0000-0000-000000000239';
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000258'),
  'cancelled/shift_reassigned', 'mcp_swap_shifts cancels the trade of the holder of shift A');
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000259'),
  'cancelled/shift_reassigned', 'mcp_swap_shifts cancels the trade of the holder of shift B');

-- ---------------------------------------------------------------------------
-- No JWT (109-110)
-- ---------------------------------------------------------------------------
RESET ROLE;
SET LOCAL role TO postgres;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '', true);

UPDATE shifts SET employee_id = '76100000-0000-0000-0000-000000000212'
WHERE id = '76100000-0000-0000-0000-000000000240';
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000260'),
  'cancelled/shift_reassigned', 'with no JWT, a reassign cancels the trade');
SELECT ok((SELECT reviewed_by IS NULL FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000260'),
  'with no JWT, reviewed_by is NULL');

-- ---------------------------------------------------------------------------
-- Cleanup of the stranded trades (111-114)
-- The same statement as the end of the migration.
-- ---------------------------------------------------------------------------
UPDATE shift_trades t
   SET status = 'cancelled', cancel_reason = 'shift_reassigned',
       reviewed_at = now(), updated_at = now()
  FROM shifts s
 WHERE s.id = t.offered_shift_id
   AND t.status IN ('open', 'pending_approval')
   AND s.employee_id IS DISTINCT FROM t.offered_by_employee_id;

SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000261'),
  'cancelled/shift_reassigned', 'the cleanup cancels a stranded open trade');
SELECT ok((SELECT reviewed_at IS NOT NULL FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000261'),
  'the cleanup sets reviewed_at');
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000263'),
  'cancelled/shift_reassigned', 'the cleanup cancels a stranded pending_approval trade');
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000262'),
  'open/-', 'the cleanup does not touch a trade from the holder');

-- ===========================================================================
-- Manager cancel part (D7).
--
-- Migration: 20261220120400_manager_cancel_shift_trade.sql
--
-- Seeds: restaurant R5 (UTC), owner M (user 14), staff C (user 13),
--        employee H (holder). Shifts 321-326. Trades 331-336. Each trade
--        has its own shift (idx_unique_active_trade_per_shift).
-- ===========================================================================

RESET ROLE;
SET LOCAL role TO postgres;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '', true);

INSERT INTO restaurants (id, name, timezone) VALUES
  ('76100000-0000-0000-0000-000000000005', 'Trade Gaps Restaurant 5', 'UTC')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone;

INSERT INTO employees (id, restaurant_id, user_id, name, email, position, is_active, status) VALUES
  ('76100000-0000-0000-0000-000000000311', '76100000-0000-0000-0000-000000000005', NULL, 'Holder H', NULL, 'Server', true, 'active'),
  ('76100000-0000-0000-0000-000000000312', '76100000-0000-0000-0000-000000000005', NULL, 'Picker K', NULL, 'Server', true, 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO user_restaurants (id, user_id, restaurant_id, role) VALUES
  ('76100000-0000-0000-0000-000000000036', '76100000-0000-0000-0000-000000000014', '76100000-0000-0000-0000-000000000005', 'owner'),
  ('76100000-0000-0000-0000-000000000037', '76100000-0000-0000-0000-000000000013', '76100000-0000-0000-0000-000000000005', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, break_duration, status) VALUES
  ('76100000-0000-0000-0000-000000000321', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000311', '2038-06-01 10:00+00', '2038-06-01 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000322', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000311', '2038-06-02 10:00+00', '2038-06-02 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000323', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000311', '2038-06-03 10:00+00', '2038-06-03 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000324', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000311', '2038-06-04 10:00+00', '2038-06-04 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000325', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000311', '2038-06-05 10:00+00', '2038-06-05 14:00+00', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000326', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000311', '2038-06-06 10:00+00', '2038-06-06 14:00+00', 'Server', 0, 'scheduled')
ON CONFLICT (id) DO NOTHING;

INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id, accepted_by_employee_id, status) VALUES
  ('76100000-0000-0000-0000-000000000331', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000321', '76100000-0000-0000-0000-000000000311', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000332', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000322', '76100000-0000-0000-0000-000000000311', '76100000-0000-0000-0000-000000000312', 'pending_approval'),
  ('76100000-0000-0000-0000-000000000333', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000323', '76100000-0000-0000-0000-000000000311', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000334', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000324', '76100000-0000-0000-0000-000000000311', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000335', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000325', '76100000-0000-0000-0000-000000000311', NULL, 'open'),
  ('76100000-0000-0000-0000-000000000336', '76100000-0000-0000-0000-000000000005', '76100000-0000-0000-0000-000000000326', '76100000-0000-0000-0000-000000000311', NULL, 'open')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Function shape and grants (115-118)
-- ---------------------------------------------------------------------------
SELECT has_function('public', 'manager_cancel_shift_trade', ARRAY['uuid', 'text'],
  'the function manager_cancel_shift_trade(uuid, text) exists');
SELECT is_definer('public', 'manager_cancel_shift_trade', ARRAY['uuid', 'text'],
  'manager_cancel_shift_trade is SECURITY DEFINER');
SELECT ok(has_function_privilege('authenticated', 'public.manager_cancel_shift_trade(uuid, text)', 'EXECUTE'),
  'authenticated can execute manager_cancel_shift_trade');
SELECT ok(NOT has_function_privilege('anon', 'public.manager_cancel_shift_trade(uuid, text)', 'EXECUTE'),
  'anon cannot execute manager_cancel_shift_trade');

-- ---------------------------------------------------------------------------
-- No JWT (119)
-- ---------------------------------------------------------------------------
SELECT is(public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000331', NULL)->>'code',
  'not_authenticated', 'with no JWT, the cancel returns not_authenticated');

-- ---------------------------------------------------------------------------
-- Staff refusal (120-121)
-- ---------------------------------------------------------------------------
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000013","role":"authenticated"}', true);

SELECT is(public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000331', 'No.')->>'code',
  'unauthorized', 'a staff user gets the code unauthorized');
RESET ROLE;
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000331'),
  'open/-', 'the staff refusal does not change the trade');

-- ---------------------------------------------------------------------------
-- Manager cancel of an open trade (122-127)
-- ---------------------------------------------------------------------------
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);

SELECT is((public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000331', '  Shift is covered.  ')->>'success')::boolean,
  true, 'a manager cancels an open trade');
RESET ROLE;
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000331'),
  'cancelled/manager', 'the cancel sets status cancelled and cancel_reason manager');
SELECT is((SELECT reviewed_by FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000331'),
  '76100000-0000-0000-0000-000000000014'::uuid, 'the cancel sets reviewed_by to the manager');
SELECT ok((SELECT reviewed_at IS NOT NULL FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000331'),
  'the cancel sets reviewed_at');
SELECT is((SELECT manager_note FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000331'),
  'Shift is covered.', 'the cancel stores the trimmed note');
SELECT is((SELECT employee_id FROM shifts WHERE id = '76100000-0000-0000-0000-000000000321'),
  '76100000-0000-0000-0000-000000000311'::uuid, 'the cancel does not change the shift');

-- ---------------------------------------------------------------------------
-- Refusals for the manager (128-133)
-- ---------------------------------------------------------------------------
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);

SELECT is(public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000332', NULL)->>'code',
  'trade_not_open', 'a pending_approval trade returns trade_not_open');
SELECT is(public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000331', NULL)->>'code',
  'trade_not_open', 'a cancelled trade returns trade_not_open');
SELECT is(public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000334', '  auto_expired ')->>'code',
  'invalid_note', 'the note auto_expired returns invalid_note');
SELECT is(public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000399', NULL)->>'code',
  'trade_not_found', 'an unknown trade returns trade_not_found');
RESET ROLE;
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000332'),
  'pending_approval/-', 'the trade_not_open refusal does not change the trade');
SELECT is(pg_temp.trade_state_76('76100000-0000-0000-0000-000000000334'),
  'open/-', 'the invalid_note refusal does not change the trade');

-- ---------------------------------------------------------------------------
-- Note rules (134-137)
-- ---------------------------------------------------------------------------
SET LOCAL role = 'authenticated';
SELECT set_config('request.jwt.claims', '{"sub":"76100000-0000-0000-0000-000000000014","role":"authenticated"}', true);

SELECT is((public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000333', '   ')->>'success')::boolean,
  true, 'a blank note cancels the trade');
SELECT is((public.manager_cancel_shift_trade('76100000-0000-0000-0000-000000000335', repeat('x', 600))->>'success')::boolean,
  true, 'a 600-character note cancels the trade');
RESET ROLE;
SELECT ok((SELECT manager_note IS NULL FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000333'),
  'a blank note stores NULL');
SELECT is((SELECT length(manager_note) FROM shift_trades WHERE id = '76100000-0000-0000-0000-000000000335'),
  500, 'a 600-character note is cut to 500 characters');


SELECT * FROM finish();
ROLLBACK;
