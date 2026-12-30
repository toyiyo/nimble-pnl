-- Tests for the queries that collect the evidence of the punch reminder gate.
-- Queries: docs/factory/queries/punch-reminders-replay.sql and
--          docs/factory/queries/punch-reminders-gate.sql
-- Function: public.punch_reminders_gate_report, which must give the counts of
--          the gate query.
--
-- psql reads each query file into a variable, and PREPARE uses that text. The
-- test thus runs the same text as the production check. `git rev-parse` finds
-- the repository from each directory in it. A missing file gives an empty
-- text, and PREPARE then fails. In a Docker container there is no repository:
-- run_tests.sh gives the two texts there as psql variables.
--
-- The queries read all restaurants. Thus the test compares all rows, and
-- deletes the ledger rows inside its transaction. ROLLBACK restores all.
\if :{?replay_sql}
\else
\set replay_sql `cat "$(git rev-parse --show-toplevel)/docs/factory/queries/punch-reminders-replay.sql"`
\endif
\if :{?gate_sql}
\else
\set gate_sql `cat "$(git rev-parse --show-toplevel)/docs/factory/queries/punch-reminders-gate.sql"`
\endif

BEGIN;
SELECT plan(62);

SET LOCAL role TO postgres;

DELETE FROM public.punch_reminders;

CREATE FUNCTION pg_temp.emp(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('81000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.shf(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('81000000-0000-0000-0002-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.rst(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('81000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;

PREPARE replay(timestamptz, timestamptz, text) AS
:replay_sql

PREPARE gate(timestamptz, timestamptz, uuid, text) AS
:gate_sql

-- ===== Data =====
-- Restaurant 2 has a zone that does not exist. The rule then uses Chicago.
-- In restaurant 3, a shift at 15:00 UTC starts on the next local date.
INSERT INTO auth.users (id, email) VALUES ('81000000-0000-0000-0009-000000000001', 'manager-81@example.test');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.rst(1), 'Gate One', 'America/Chicago'),
  (pg_temp.rst(2), 'Gate Two', 'Not/A_Zone'),
  (pg_temp.rst(3), 'Gate Three', 'Asia/Tokyo');

INSERT INTO employees (id, restaurant_id, name, email, position, is_active, status)
SELECT pg_temp.emp(n), pg_temp.rst(CASE WHEN n IN (12, 13) THEN 2 WHEN n IN (14, 15) THEN 3 ELSE 1 END), 'Worker ' || n,
       CASE WHEN n <> 6 THEN 'w' || n || '-81@example.test' END, 'Server', true, 'active'
FROM generate_series(1, 19) AS n;

-- Employees 1 to 7: a shift from 15:00 to 21:00 UTC (10:00 to 16:00 Chicago).
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, status, is_published)
SELECT pg_temp.shf(n), pg_temp.rst(1), pg_temp.emp(n),
       '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true
FROM generate_series(1, 7) AS n;

-- 8 to 11: a shift from 09:00 to 15:00 UTC. 8 has a second shift with the same
-- start. 11 has an old shift and an open punch from it.
-- 12 to 15: the zone gives the date of the time off.
-- 16 to 19: an offline punch pair near the start or the end of a shift. 18 and
-- 19 have an earlier shift.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, status, is_published) VALUES
  (pg_temp.shf(8),  pg_temp.rst(1), pg_temp.emp(8),  '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(88), pg_temp.rst(1), pg_temp.emp(8),  '2026-07-15 15:00+00', '2026-07-15 22:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(9),  pg_temp.rst(1), pg_temp.emp(9),  '2026-07-15 09:00+00', '2026-07-15 15:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(10), pg_temp.rst(1), pg_temp.emp(10), '2026-07-15 09:00+00', '2026-07-15 15:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(11), pg_temp.rst(1), pg_temp.emp(11), '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(91), pg_temp.rst(1), pg_temp.emp(11), '2026-07-15 05:00+00', '2026-07-15 11:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(12), pg_temp.rst(2), pg_temp.emp(12), '2026-07-16 03:00+00', '2026-07-16 08:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(13), pg_temp.rst(2), pg_temp.emp(13), '2026-07-16 03:00+00', '2026-07-16 08:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(14), pg_temp.rst(3), pg_temp.emp(14), '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(15), pg_temp.rst(3), pg_temp.emp(15), '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(16), pg_temp.rst(1), pg_temp.emp(16), '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(17), pg_temp.rst(1), pg_temp.emp(17), '2026-07-15 09:00+00', '2026-07-15 15:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(18), pg_temp.rst(1), pg_temp.emp(18), '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(98), pg_temp.rst(1), pg_temp.emp(18), '2026-07-15 10:00+00', '2026-07-15 14:50+00', 'Server', 'scheduled', true),
  (pg_temp.shf(19), pg_temp.rst(1), pg_temp.emp(19), '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true),
  (pg_temp.shf(99), pg_temp.rst(1), pg_temp.emp(19), '2026-07-15 10:00+00', '2026-07-15 14:50+00', 'Server', 'scheduled', true);

INSERT INTO time_off_requests (restaurant_id, employee_id, start_date, end_date, status) VALUES
  (pg_temp.rst(2), pg_temp.emp(12), '2026-07-15', '2026-07-15', 'approved'),
  (pg_temp.rst(2), pg_temp.emp(13), '2026-07-16', '2026-07-16', 'approved'),
  (pg_temp.rst(3), pg_temp.emp(14), '2026-07-15', '2026-07-15', 'approved'),
  (pg_temp.rst(3), pg_temp.emp(15), '2026-07-16', '2026-07-16', 'approved');

CREATE FUNCTION pg_temp.punch(n int, p_type text, p_time timestamptz, p_created timestamptz, p_notes text) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO time_punches (restaurant_id, employee_id, punch_type, punch_time, created_at, notes)
  SELECT e.restaurant_id, e.id, p_type, p_time, p_created, p_notes FROM employees e WHERE e.id = pg_temp.emp(n);
$$;

-- 1: an offline kiosk punch at 14:58 that arrived at 15:30.
SELECT pg_temp.punch(1, 'clock_in', '2026-07-15 14:58+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
-- 2: a manager entered 14:58 at 17:00.
SELECT pg_temp.punch(2, 'clock_in', '2026-07-15 14:58+00', '2026-07-15 17:00+00', NULL);
-- 3: a late kiosk punch.
SELECT pg_temp.punch(3, 'clock_in', '2026-07-15 15:22+00', '2026-07-15 15:22+00', 'Kiosk PIN punch');
-- 4: a manager changed the time of an offline punch.
SELECT pg_temp.punch(4, 'clock_in', '2026-07-15 14:58+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
UPDATE time_punches SET modified_by = '81000000-0000-0000-0009-000000000001' WHERE employee_id = pg_temp.emp(4);
-- 5: an offline punch pair of the morning. It arrived late, but it is not for this shift.
SELECT pg_temp.punch(5, 'clock_in',  '2026-07-15 10:00+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
SELECT pg_temp.punch(5, 'clock_out', '2026-07-15 13:00+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
-- 6: no punch, no email and no user account.
-- 7: a clock-in on time. No reminder.
SELECT pg_temp.punch(7, 'clock_in', '2026-07-15 14:59+00', '2026-07-15 14:59+00', 'Kiosk PIN punch');
SELECT pg_temp.punch(7, 'clock_out', '2026-07-15 21:01+00', '2026-07-15 21:01+00', 'Kiosk PIN punch');
-- 9: an offline clock-out at 15:02 that arrived at 15:40.
SELECT pg_temp.punch(9, 'clock_in',  '2026-07-15 09:00+00', '2026-07-15 09:00+00', 'Kiosk PIN punch');
SELECT pg_temp.punch(9, 'clock_out', '2026-07-15 15:02+00', '2026-07-15 15:40+00', 'Queued offline (kiosk)');
-- 10: an offline break pair that arrived late. The person did not clock out.
SELECT pg_temp.punch(10, 'clock_in',  '2026-07-15 09:00+00', '2026-07-15 09:00+00', 'Kiosk PIN punch');
SELECT pg_temp.punch(10, 'clock_out', '2026-07-15 12:00+00', '2026-07-15 15:40+00', 'Queued offline (kiosk)');
SELECT pg_temp.punch(10, 'clock_in',  '2026-07-15 12:30+00', '2026-07-15 15:40+00', 'Queued offline (kiosk)');
-- 11: an open punch from the old shift.
SELECT pg_temp.punch(11, 'clock_in', '2026-07-15 05:00+00', '2026-07-15 05:00+00', 'Kiosk PIN punch');
-- 16: an offline pair in the 2 hours before the start, with no earlier shift.
-- The rule accepts such a clock-in, so it sends no reminder.
SELECT pg_temp.punch(16, 'clock_in',  '2026-07-15 13:30+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
SELECT pg_temp.punch(16, 'clock_out', '2026-07-15 14:50+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
-- 17: an offline clock-out at the end, and a clock-in for a later period.
SELECT pg_temp.punch(17, 'clock_in',  '2026-07-15 09:00+00', '2026-07-15 09:00+00', 'Kiosk PIN punch');
SELECT pg_temp.punch(17, 'clock_out', '2026-07-15 15:00+00', '2026-07-15 15:40+00', 'Queued offline (kiosk)');
SELECT pg_temp.punch(17, 'clock_in',  '2026-07-15 15:05+00', '2026-07-15 15:40+00', 'Queued offline (kiosk)');
-- 18: the same pair as 16, but it is the end of an earlier shift.
SELECT pg_temp.punch(18, 'clock_in',  '2026-07-15 13:30+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
SELECT pg_temp.punch(18, 'clock_out', '2026-07-15 14:50+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
-- 19: the same as 18, but the clock-out is after the start. The person worked
-- the two shifts in a row.
SELECT pg_temp.punch(19, 'clock_in',  '2026-07-15 13:30+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');
SELECT pg_temp.punch(19, 'clock_out', '2026-07-15 15:03+00', '2026-07-15 15:30+00', 'Queued offline (kiosk)');

-- ===== Replay: the same rows as the rule =====
CREATE FUNCTION pg_temp.due(p_at timestamptz) RETURNS TABLE (restaurant_id uuid, shift_id uuid, employee_id uuid, kind text, due_at timestamptz)
LANGUAGE sql AS $$
  SELECT d.restaurant_id, d.shift_id, d.employee_id, d.kind, d.due_at FROM public.punch_reminder_due(p_at) d;
$$;
CREATE FUNCTION pg_temp.listed(p_rows jsonb) RETURNS TABLE (restaurant_id uuid, shift_id uuid, employee_id uuid, kind text, due_at timestamptz)
LANGUAGE sql AS $$
  SELECT * FROM jsonb_to_recordset(p_rows) AS x(restaurant_id uuid, shift_id uuid, employee_id uuid, kind text, due_at timestamptz);
$$;

CREATE TEMP TABLE at_1 AS EXECUTE replay('2026-07-15 15:05+00', '2026-07-15 15:05+00', 'all');
CREATE TEMP TABLE at_2 AS EXECUTE replay('2026-07-15 15:20+00', '2026-07-15 15:20+00', 'all');
CREATE TEMP TABLE at_3 AS EXECUTE replay('2026-07-16 03:20+00', '2026-07-16 03:20+00', 'all');

SELECT cmp_ok((SELECT count(*) FROM pg_temp.due('2026-07-15 15:05+00')), '>', 0::bigint, 'the rule gives rows at 15:05');
SELECT set_eq('SELECT * FROM pg_temp.listed((SELECT candidates FROM at_1))', $$SELECT * FROM pg_temp.due('2026-07-15 15:05+00')$$,
  'replay gives the same rows as punch_reminder_due at 15:05');
SELECT is((SELECT count(DISTINCT kind) FROM pg_temp.due('2026-07-15 15:20+00')), 3::bigint, 'the rule gives all 3 kinds at 15:20');
SELECT set_eq('SELECT * FROM pg_temp.listed((SELECT candidates FROM at_2))', $$SELECT * FROM pg_temp.due('2026-07-15 15:20+00')$$,
  'replay gives the same rows as punch_reminder_due at 15:20');
SELECT ok(EXISTS (SELECT 1 FROM pg_temp.due('2026-07-16 03:20+00') WHERE employee_id = pg_temp.emp(13))
          AND NOT EXISTS (SELECT 1 FROM pg_temp.due('2026-07-16 03:20+00') WHERE employee_id = pg_temp.emp(12)),
  'the time off of the local date stops the reminder at 03:20');
SELECT ok(EXISTS (SELECT 1 FROM pg_temp.listed((SELECT candidates FROM at_1)) WHERE employee_id = pg_temp.emp(14))
          AND NOT EXISTS (SELECT 1 FROM pg_temp.listed((SELECT candidates FROM at_1)) WHERE employee_id = pg_temp.emp(15)),
  'replay uses the zone of the restaurant for the time off');
SELECT set_eq('SELECT * FROM pg_temp.listed((SELECT candidates FROM at_3))', $$SELECT * FROM pg_temp.due('2026-07-16 03:20+00')$$,
  'replay gives the same rows as punch_reminder_due at 03:20');

-- ===== Replay: a window =====
CREATE TEMP TABLE replay_all AS EXECUTE replay('2026-07-15 09:00+00', '2026-07-16 09:00+00', 'all');
CREATE TEMP TABLE replay_review AS EXECUTE replay('2026-07-15 09:00+00', '2026-07-16 09:00+00', 'review');
CREATE FUNCTION pg_temp.verdict(p_rows jsonb, n int, p_kind text) RETURNS text LANGUAGE sql AS $$
  SELECT r ->> 'verdict' FROM jsonb_array_elements(p_rows) r
  WHERE r ->> 'employee_id' = pg_temp.emp(n)::text AND r ->> 'kind' = p_kind;
$$;

SELECT set_eq('SELECT * FROM pg_temp.listed((SELECT candidates FROM replay_all))',
  $$SELECT DISTINCT d.* FROM generate_series('2026-07-15 09:00+00'::timestamptz, '2026-07-16 09:00+00', '5 minutes') AS at
    CROSS JOIN LATERAL pg_temp.due(at) d$$,
  'replay of 24 hours gives each reminder of all runs');
SELECT is((SELECT records FROM replay_all), (SELECT jsonb_array_length(candidates) FROM replay_all),
  'replay counts each reminder one time');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 1, 'clock_in_employee'), 'wrong',
  'an offline kiosk punch before the reminder counts as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 9, 'clock_out_employee'), 'wrong',
  'an offline kiosk clock-out before the reminder counts as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 2, 'clock_in_employee'), 'not_known',
  'a manager entry does not count as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 4, 'clock_in_employee'), 'not_known',
  'an offline punch that a manager changed does not count as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 3, 'clock_in_employee'), 'correct',
  'a late punch does not count as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 5, 'clock_in_employee'), 'correct',
  'an offline punch pair of an earlier period does not count as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 10, 'clock_out_employee'), 'correct',
  'an offline break pair does not count as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 16, 'clock_in_employee'), 'wrong',
  'an offline pair in the 2 hours before the start, with no earlier shift, counts as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM replay_all), 17, 'clock_out_employee'), 'wrong',
  'an offline clock-out counts as wrong when a clock-in for a later period follows it');
SELECT is((SELECT r ->> 'verdict' FROM jsonb_array_elements((SELECT candidates FROM replay_all)) r
           WHERE r ->> 'shift_id' = pg_temp.shf(18)::text AND r ->> 'kind' = 'clock_in_employee'), 'correct',
  'an offline pair of an earlier shift does not count as wrong');
SELECT is((SELECT r ->> 'verdict' FROM jsonb_array_elements((SELECT candidates FROM replay_all)) r
           WHERE r ->> 'shift_id' = pg_temp.shf(19)::text AND r ->> 'kind' = 'clock_in_employee'), 'wrong',
  'an offline pair of an earlier shift counts as wrong when its clock-out is after the start');
-- The employee kinds of 1, 9, 16, 17 and 19, and the manager kind of 1, 16 and 19.
SELECT is((SELECT wrong FROM replay_all), 8, 'replay counts the wrong reminders');
SELECT is((SELECT not_known FROM replay_all), 4, 'replay counts the not known reminders');
SELECT is((SELECT no_channel FROM replay_all), 1, 'replay counts an employee with no email and no account');
SELECT is((SELECT max_rows_in_run FROM replay_all),
  (SELECT max(n)::int FROM (SELECT count(*) AS n FROM jsonb_array_elements((SELECT candidates FROM replay_all)) r
     GROUP BY r ->> 'restaurant_id', r ->> 'reminder_at') runs),
  'replay gives the largest run of one restaurant');
SELECT is((SELECT jsonb_array_length(candidates) FROM replay_review), 12, 'the review list has only wrong and not known reminders');
SELECT is((SELECT window_start || ' ' || window_end FROM replay_review), '2026-07-15T09:00:00Z 2026-07-16T09:00:00Z',
  'replay gives the window as ISO times');
-- The runs start at the window start. Bounds at .5 would move each run by .5.
CREATE TEMP TABLE replay_fraction AS EXECUTE replay('2026-07-15 15:05:00.5+00', '2026-07-15 15:05:00.5+00', 'all');
SELECT is((SELECT to_jsonb(r) FROM replay_fraction r), (SELECT to_jsonb(r) FROM at_1 r),
  'replay uses whole seconds for a window with a part of a second');
SELECT is((SELECT ARRAY[mode, restaurant_id::text] FROM replay_review), ARRAY['replay', NULL], 'replay gives its own mode and no restaurant');
SELECT ok((SELECT candidates::text !~* 'worker|@|gate (one|two|three)' FROM replay_all), 'the list has no name and no email');

-- ===== Gate =====
-- 21 rows in the run of 15:05, and 1 row in the next run. The ledger has one
-- row for each shift, employee and kind. Thus the test adds 21 shifts.
INSERT INTO employees (id, restaurant_id, name, email, position, is_active, status)
SELECT pg_temp.emp(n), pg_temp.rst(1), 'Worker ' || n, 'w' || n || '-81@example.test', 'Server', true, 'active'
FROM generate_series(101, 121) AS n;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, status, is_published)
SELECT pg_temp.shf(n), pg_temp.rst(1), pg_temp.emp(n),
       '2026-07-15 15:00+00', '2026-07-15 21:00+00', 'Server', 'scheduled', true
FROM generate_series(101, 121) AS n;

CREATE FUNCTION pg_temp.ledger(n int, p_kind text, p_mode text, p_claimed timestamptz, p_outcome text) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO punch_reminders (restaurant_id, shift_id, employee_id, kind, mode, due_at, claimed_at, outcome)
  SELECT s.restaurant_id, s.id, s.employee_id, p_kind, p_mode, p_claimed, p_claimed, p_outcome
  FROM shifts s WHERE s.id = pg_temp.shf(n);
$$;
SELECT pg_temp.ledger(n, 'clock_in_employee', 'record', '2026-07-15 15:05:01+00'::timestamptz + n * interval '1 second', 'recorded')
FROM generate_series(101, 121) AS n;
SELECT pg_temp.ledger(1, 'clock_in_employee', 'record', '2026-07-15 15:10:01+00', 'recorded');
SELECT pg_temp.ledger(2, 'clock_in_employee', 'record', '2026-07-15 15:15:01+00', 'recorded');
SELECT pg_temp.ledger(9, 'clock_out_employee', 'record', '2026-07-15 15:20:01+00', 'recorded');
SELECT pg_temp.ledger(16, 'clock_in_employee', 'record', '2026-07-15 15:10:01+00', 'recorded');
SELECT pg_temp.ledger(17, 'clock_out_employee', 'record', '2026-07-15 15:10:01+00', 'recorded');
-- 4: a manager changed the punch. 7: the punch arrived before the reminder, so
-- the rule does not send this reminder on the present data.
SELECT pg_temp.ledger(4, 'clock_in_employee', 'record', '2026-07-15 15:20:01+00', 'recorded');
SELECT pg_temp.ledger(7, 'clock_in_employee', 'record', '2026-07-15 15:20:01+00', 'recorded');
SELECT pg_temp.ledger(10, 'clock_out_employee', 'record', '2026-07-15 15:20:01+00', 'recorded');
SELECT pg_temp.ledger(6, 'clock_in_employee', 'on', '2026-07-15 15:05:01+00', 'no_channel');
SELECT pg_temp.ledger(3, 'clock_in_employee', 'on', '2026-07-15 15:05:01+00', 'sent');
SELECT pg_temp.ledger(13, 'clock_in_employee', 'on', '2026-07-16 03:05:01+00', 'sent');
-- With 3 and 6, one row for each outcome of the mode `on`.
SELECT pg_temp.ledger(5, 'clock_in_employee', 'on', '2026-07-15 15:05:01+00', 'failed');
SELECT pg_temp.ledger(8, 'clock_in_employee', 'on', '2026-07-15 15:05:01+00', 'held');
SELECT pg_temp.ledger(11, 'clock_in_employee', 'on', '2026-07-15 15:05:01+00', 'claimed');

CREATE TEMP TABLE gate_record AS EXECUTE gate('2026-07-15 15:00+00', '2026-07-16 15:00+00', NULL, 'record');
CREATE TEMP TABLE gate_on AS EXECUTE gate('2026-07-15 15:00+00', '2026-07-16 15:00+00', pg_temp.rst(1), 'on');
CREATE TEMP TABLE gate_empty AS EXECUTE gate('2026-07-14 15:00+00', '2026-07-15 15:00+00', NULL, 'record');

SELECT is((SELECT records FROM gate_record), 29, 'the gate counts the rows of the mode');
SELECT is((SELECT max_rows_in_run FROM gate_record), 21, '21 rows in one 5 minute run gives max_rows_in_run 21');
SELECT is((SELECT wrong FROM gate_record), 4, 'the gate counts an offline punch before the reminder as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM gate_record), 10, 'clock_out_employee'), NULL,
  'the gate does not count an offline break pair as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM gate_record), 16, 'clock_in_employee'), 'wrong',
  'the gate counts an offline pair in the 2 hours before the start as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM gate_record), 17, 'clock_out_employee'), 'wrong',
  'the gate counts an offline clock-out before a later clock-in as wrong');
SELECT is(pg_temp.verdict((SELECT candidates FROM gate_record), 7, 'clock_in_employee'), 'not_known',
  'the gate does not hide a reminder that the rule does not send on the present data');
SELECT is((SELECT not_known FROM gate_record), 3, 'the gate counts a manager entry, a manager change and changed data as not known');
SELECT is(pg_temp.verdict((SELECT candidates FROM gate_record), 1, 'clock_in_employee'), 'wrong', 'the gate lists the wrong reminder');
SELECT is((SELECT jsonb_array_length(candidates) FROM gate_record), 7, 'the gate lists only wrong and not known reminders');
SELECT is((SELECT no_channel FROM gate_on), 1, 'no_channel rows are counted');
SELECT is((SELECT sent FROM gate_on), 1, 'sent does not count failed, held, claimed and no_channel rows');
SELECT is((SELECT sent FROM gate_record), 0, 'the mode record sends nothing');
SELECT is((SELECT records FROM gate_on), 5, 'the gate counts the rows of one restaurant');
SELECT is((SELECT window_start || ' ' || window_end FROM gate_on), '2026-07-15T15:00:00Z 2026-07-16T15:00:00Z',
  'the gate gives the window as ISO times');
SELECT is((SELECT records + wrong + not_known + no_channel + sent + max_rows_in_run FROM gate_empty), 0, 'a window with no rows gives 0 for each count');
SELECT is((SELECT candidates FROM gate_empty), '[]'::jsonb, 'a window with no rows gives an empty list');

SELECT is((SELECT ARRAY[mode, restaurant_id::text] FROM gate_record), ARRAY['record', NULL], 'the gate gives the mode, and no restaurant for all restaurants');
SELECT is((SELECT ARRAY[mode, restaurant_id::text] FROM gate_on), ARRAY['on', pg_temp.rst(1)::text], 'the gate gives the mode and the restaurant');

-- ===== The two files =====
-- Two NULL values are equal, so first make sure that each file has the text.
SELECT ok(substring(:'gate_sql' FROM '\nverdict AS \(.*?\n\)\n') IS NOT NULL, 'the gate query has a verdict');
SELECT ok(substring(:'replay_sql' FROM '\nverdict AS \(.*?\n\)\n') IS NOT NULL, 'the replay query has a verdict');
SELECT is(substring(:'gate_sql' FROM '\nverdict AS \(.*?\n\)\n'), substring(:'replay_sql' FROM '\nverdict AS \(.*?\n\)\n'),
  'the verdict is the same text in the two query files');

-- ===== The report function =====
-- The function gives the counts of the gate query, without the list.
SELECT is(public.punch_reminders_gate_report('2026-07-15 15:00+00', '2026-07-16 15:00+00', NULL, 'record'),
  (SELECT to_jsonb(g) - 'candidates' FROM gate_record g), 'the function agrees with the query for all restaurants');
SELECT is(public.punch_reminders_gate_report('2026-07-15 15:00+00', '2026-07-16 15:00+00', pg_temp.rst(1), 'on'),
  (SELECT to_jsonb(g) - 'candidates' FROM gate_on g), 'the function agrees with the query for one restaurant');

-- A window with a part of a second. Two rows are 250 ms after the start, and one
-- row is 250 ms after the end. Whole seconds count the two rows at the start.
-- The bounds at .5 count the row at the end only.
SELECT pg_temp.ledger(n, 'clock_in_employee', 'record', '2026-07-15 15:00:00.25+00', 'recorded')
FROM generate_series(14, 15) AS n;
SELECT pg_temp.ledger(12, 'clock_in_employee', 'record', '2026-07-16 15:00:00.25+00', 'recorded');
CREATE TEMP TABLE gate_fraction AS
  EXECUTE gate('2026-07-15 15:00:00.5+00', '2026-07-16 15:00:00.5+00', NULL, 'record');
CREATE TEMP TABLE fraction_counts AS SELECT jsonb_build_object(
  'mode', 'record', 'restaurant_id', NULL,
  'window_start', '2026-07-15T15:00:00Z', 'window_end', '2026-07-16T15:00:00Z',
  'records', 31, 'wrong', 4, 'not_known', 3, 'no_channel', 0, 'sent', 0, 'max_rows_in_run', 21) AS counts;
SELECT is(public.punch_reminders_gate_report('2026-07-15 15:00:00.5+00', '2026-07-16 15:00:00.5+00', NULL, 'record'),
  (SELECT counts FROM fraction_counts), 'the function uses whole seconds for a window with a part of a second');
SELECT is((SELECT to_jsonb(g) - 'candidates' FROM gate_fraction g),
  (SELECT counts FROM fraction_counts), 'the gate query uses whole seconds for a window with a part of a second');
-- The next tests use the rows from before.
DELETE FROM punch_reminders
WHERE claimed_at IN ('2026-07-15 15:00:00.25+00', '2026-07-16 15:00:00.25+00');

SELECT is(public.punch_reminders_gate_report('2026-07-14 15:00+00', '2026-07-15 15:00+00', NULL, 'record'),
  (SELECT to_jsonb(g) - 'candidates' FROM gate_empty g), 'the function agrees with the query for a window with no rows');
SELECT ok(position(substring(:'gate_sql' FROM '\n  CROSS JOIN LATERAL \(\n    -- The punch conditions.*?\n  \) a\n')
    IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.punch_reminders_gate_report'::regproc)) > 0,
  'the function has the verdict rule of the query file');

SELECT is((SELECT ARRAY[provolatile::text, prosecdef::text, array_to_string(proconfig, ';')] FROM pg_proc
    WHERE oid = 'public.punch_reminders_gate_report'::regproc),
  ARRAY['s', 'false', 'search_path=public, pg_temp'], 'the function is STABLE, has no definer rights and sets search_path');
SELECT ok(NOT has_function_privilege('anon', 'public.punch_reminders_gate_report(timestamptz,timestamptz,uuid,text)', 'EXECUTE'),
  'anon cannot run the function');
SELECT ok(NOT has_function_privilege('authenticated', 'public.punch_reminders_gate_report(timestamptz,timestamptz,uuid,text)', 'EXECUTE'),
  'authenticated cannot run the function');
SELECT ok(has_function_privilege('service_role', 'public.punch_reminders_gate_report(timestamptz,timestamptz,uuid,text)', 'EXECUTE'),
  'service_role can run the function');
SET LOCAL role TO service_role;
CREATE TEMP TABLE as_service AS SELECT public.punch_reminders_gate_report(
  '2026-07-15 15:00+00', '2026-07-16 15:00+00', NULL, 'record') AS counts;
SET LOCAL role TO postgres;
SELECT is((SELECT (counts ->> 'records')::int FROM as_service), 29, 'service_role reads the rows');

SELECT * FROM finish();
ROLLBACK;
