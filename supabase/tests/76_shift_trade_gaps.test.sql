-- ============================================================================
-- Test: shift trade gaps.
--
-- Migrations: 20261220120000_shift_trade_gaps_schema.sql,
--             20261220120100_shift_trade_pickup_findings.sql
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
SELECT plan(67);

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

-- ===========================================================================
-- Findings part (D2a, D2b, D2c).
--
-- Migration: 20261220120100_shift_trade_pickup_findings.sql
--
-- Seeds: restaurant R2 (America/Chicago), owner M, picker P (user 15,
--        position ' server '), offerer O, other employee Q, employees N1
--        and N2 for refusal rows. The test week starts on Monday 2027-03-01.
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
  ('76100000-0000-0000-0000-000000000081', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2027-02-28 23:00 America/Chicago', '2027-03-01 01:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000082', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2027-03-01 09:00 America/Chicago', '2027-03-01 17:00 America/Chicago', 'Server', NULL, 'completed'),
  ('76100000-0000-0000-0000-000000000083', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2027-03-02 09:00 America/Chicago', '2027-03-02 17:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000084', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2027-03-03 09:00 America/Chicago', '2027-03-03 17:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000085', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2027-03-04 09:00 America/Chicago', '2027-03-04 17:30 America/Chicago', 'Server', 30, 'scheduled'),
  ('76100000-0000-0000-0000-000000000086', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000061', '2027-03-05 09:00 America/Chicago', '2027-03-05 17:00 America/Chicago', 'Server', 0, 'cancelled')
ON CONFLICT (id) DO NOTHING;

-- Offered shifts. 96 belongs to Q, but O offered it: a reassigned shift.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, break_duration, status) VALUES
  ('76100000-0000-0000-0000-000000000091', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2027-03-05 09:00 America/Chicago', '2027-03-05 17:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000092', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2027-03-05 09:00 America/Chicago', '2027-03-05 17:01 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000093', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2027-03-06 10:00 America/Chicago', '2027-03-06 12:00 America/Chicago', 'Cook', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000094', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2027-03-06 13:00 America/Chicago', '2027-03-06 15:00 America/Chicago', NULL, 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000095', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2027-03-02 10:00 America/Chicago', '2027-03-02 12:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000096', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000064', '2027-03-06 16:00 America/Chicago', '2027-03-06 18:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000097', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', now() + interval '2 hours', now() + interval '4 hours', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000098', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2027-03-07 10:00 America/Chicago', '2027-03-07 12:00 America/Chicago', 'Server', 0, 'scheduled'),
  ('76100000-0000-0000-0000-000000000099', '76100000-0000-0000-0000-000000000002', '76100000-0000-0000-0000-000000000062', '2027-03-07 13:00 America/Chicago', '2027-03-07 15:00 America/Chicago', 'Server', 0, 'scheduled')
ON CONFLICT (id) DO NOTHING;

-- Trades 71-77 are open marketplace trades. 78 is directed to Q. 79 is cancelled.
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

SELECT * FROM finish();
ROLLBACK;
