-- Tests for the punch reminder claim, recipients, health check and cron job.
-- Migration: 20261224120000_punch_reminders.sql
-- Spec: docs/superpowers/specs/2026-12-24-punch-reminders-design.md, sections 6.1 and 6.3.
--
-- The candidate and health functions read all restaurants. Thus the test
-- deletes the release rows and the ledger rows inside its transaction, and
-- turns the feature on for its own restaurants only. ROLLBACK restores all.
BEGIN;
SELECT plan(68);

SET LOCAL role TO postgres;

DELETE FROM public.punch_reminders;
DELETE FROM public.feature_releases WHERE feature_key = 'punch_reminders';

CREATE FUNCTION pg_temp.usr(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('80000000-0000-0000-0003-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.emp(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('80000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.shf(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('80000000-0000-0000-0002-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.rst(n int) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('80000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;

INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.rst(1), 'Claim One', 'America/Chicago'),
  (pg_temp.rst(2), 'Claim Two', 'America/Chicago');

-- Users 1 to 4 have a scheduler role. 5 is staff. 6 is a deleted manager.
-- 7 is the late employee and a manager. 8 is an owner of restaurant 2.
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change, deleted_at)
SELECT pg_temp.usr(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'punch-user-' || n || '-80@example.test', crypt('x', gen_salt('bf')), now(), now(), now(), '', '', '', '',
       CASE WHEN n = 6 THEN now() END
FROM generate_series(1, 8) AS n;

CREATE FUNCTION pg_temp.add_emp(n int, p_restaurant int DEFAULT 1) RETURNS void LANGUAGE sql AS $$
  INSERT INTO employees (id, restaurant_id, name, email, position, is_active, status)
  VALUES (pg_temp.emp(n), pg_temp.rst(p_restaurant), 'Worker ' || n, 'w' || n || '-80@example.test', 'Server', true, 'active');
$$;
CREATE FUNCTION pg_temp.add_shift(p_shift int, p_emp int, p_start timestamptz, p_end timestamptz) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, status, is_published)
  SELECT pg_temp.shf(p_shift), e.restaurant_id, e.id, p_start, p_end, 'Server', 'scheduled', true
  FROM employees e WHERE e.id = pg_temp.emp(p_emp);
$$;
CREATE FUNCTION pg_temp.release(p_restaurant int, p_mode text) RETURNS void LANGUAGE sql AS $$
  DELETE FROM feature_releases
  WHERE feature_key = 'punch_reminders'
    AND restaurant_id IS NOT DISTINCT FROM CASE WHEN p_restaurant IS NULL THEN NULL ELSE pg_temp.rst(p_restaurant) END;
  INSERT INTO feature_releases (feature_key, restaurant_id, mode)
  SELECT 'punch_reminders', CASE WHEN p_restaurant IS NULL THEN NULL ELSE pg_temp.rst(p_restaurant) END, p_mode
  WHERE p_mode IS NOT NULL;
$$;
-- "shift:kind" of each candidate of the two test restaurants, in order.
CREATE FUNCTION pg_temp.cands(p_now timestamptz, p_restaurant int DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  RETURN (SELECT COALESCE(string_agg(right(c.shift_id::text, 2)::int || ':' || c.kind, ','), '')
          FROM public.get_punch_reminder_candidates(p_now, 100) c
          WHERE p_restaurant IS NULL OR c.restaurant_id = pg_temp.rst(p_restaurant));
END $$;
-- The mode of a successful claim, or 'none'.
CREATE FUNCTION pg_temp.claim(p_shift int, p_emp int, p_kind text, p_now timestamptz DEFAULT '2026-07-15 15:05+00')
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  RETURN COALESCE((SELECT c.mode FROM public.claim_punch_reminder(p_now, pg_temp.shf(p_shift), pg_temp.emp(p_emp), p_kind) c), 'none');
END $$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------
SELECT is(
  (SELECT count(*)::int FROM pg_class WHERE oid IN ('public.punch_reminders'::regclass, 'public.feature_releases'::regclass) AND relrowsecurity),
  2, 'both tables have RLS');

SET LOCAL role TO authenticated;
SELECT throws_ok('SELECT count(*) FROM public.punch_reminders', '42501', NULL, 'authenticated cannot read punch_reminders');
SELECT throws_ok('SELECT count(*) FROM public.feature_releases', '42501', NULL, 'authenticated cannot read feature_releases');
SET LOCAL role TO postgres;

CREATE TEMP TABLE new_functions(sig text) ON COMMIT DROP;
INSERT INTO new_functions VALUES
  ('public.get_punch_reminder_candidates(timestamptz,integer,timestamptz,uuid,text)'),
  ('public.claim_punch_reminder(timestamptz,uuid,uuid,text)'),
  ('public.finish_punch_reminder(uuid,text)'),
  ('public.get_punch_reminder_managers(uuid,uuid)'),
  ('public.punch_reminder_health(timestamptz)'),
  ('public.dispatch_punch_reminders()');

SELECT ok(
  NOT has_function_privilege('anon', sig, 'EXECUTE')
  AND NOT has_function_privilege('authenticated', sig, 'EXECUTE')
  AND has_function_privilege('service_role', sig, 'EXECUTE'),
  'only service_role runs ' || sig)
FROM new_functions;

SELECT is(
  (SELECT count(*)::int FROM new_functions f JOIN pg_proc p ON p.oid = f.sig::regprocedure
   WHERE p.proconfig::text LIKE '%search_path=public, pg_temp%'),
  6, 'each new function has a fixed search_path');
SELECT is(
  (SELECT string_agg(p.proname, ',' ORDER BY p.proname)
   FROM new_functions f JOIN pg_proc p ON p.oid = f.sig::regprocedure WHERE p.prosecdef),
  'dispatch_punch_reminders,get_punch_reminder_managers',
  'only the dispatcher and the managers list are security definer');

-- ---------------------------------------------------------------------------
-- Release mode. Shift 1 (restaurant 1) and shift 2 (restaurant 2) start at
-- 15:00 UTC.
-- ---------------------------------------------------------------------------
SELECT pg_temp.add_emp(1);
SELECT pg_temp.add_shift(1, 1, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
SELECT pg_temp.add_emp(2, 2);
SELECT pg_temp.add_shift(2, 2, '2026-07-15 15:00+00', '2026-07-15 23:00+00');

SELECT is(public.feature_release_mode('punch_reminders', pg_temp.rst(1)), 'off', 'no release row: mode off');
SELECT is((SELECT count(*)::int FROM public.get_punch_reminder_candidates('2026-07-15 15:05+00', 100)),
  0, 'no release row: no candidate');
SELECT is(pg_temp.claim(1, 1, 'clock_in_employee'), 'none', 'claim in mode off: no row');

SELECT pg_temp.release(NULL, 'record');
SELECT is(
  (SELECT string_agg(DISTINCT c.mode, ',') FROM public.get_punch_reminder_candidates('2026-07-15 15:05+00', 100) c
   WHERE c.restaurant_id = pg_temp.rst(1)),
  'record', 'the row for all restaurants gives record');

SELECT pg_temp.release(NULL, 'on');
SELECT pg_temp.release(1, 'off');
SELECT is(pg_temp.cands('2026-07-15 15:05+00'), '2:clock_in_employee', 'a restaurant row off wins over a row on');
SELECT pg_temp.release(NULL, NULL);
SELECT pg_temp.release(1, 'on');

-- ---------------------------------------------------------------------------
-- Candidates
-- ---------------------------------------------------------------------------
SELECT results_eq(
  $$ SELECT shift_id, restaurant_id, restaurant_name, employee_id, employee_name, employee_user_id, employee_email,
            kind, due_at, start_time, end_time, timezone, has_old_open_punch, mode
     FROM public.get_punch_reminder_candidates('2026-07-15 15:05+00', 100) $$,
  $$ VALUES (pg_temp.shf(1), pg_temp.rst(1), 'Claim One'::text, pg_temp.emp(1), 'Worker 1'::text, NULL::uuid,
             'w1-80@example.test'::text, 'clock_in_employee'::text, '2026-07-15 15:05+00'::timestamptz,
             '2026-07-15 15:00+00'::timestamptz, '2026-07-15 23:00+00'::timestamptz, 'America/Chicago'::text,
             false, 'on'::text) $$,
  'a candidate has the columns of the rule function and the mode');

SELECT pg_temp.release(2, 'on');
SELECT is(pg_temp.cands('2026-07-15 15:15+00'),
  '1:clock_in_employee,2:clock_in_employee,1:clock_in_manager,2:clock_in_manager',
  'order: due_at, shift id, kind');
SELECT is(
  (SELECT count(*)::int FROM public.get_punch_reminder_candidates('2026-07-15 15:15+00', 3)), 3, 'p_limit limits the rows');
SELECT is(
  (SELECT string_agg(right(c.shift_id::text, 2)::int || ':' || c.kind, ',')
   FROM public.get_punch_reminder_candidates('2026-07-15 15:15+00', 100,
          '2026-07-15 15:05+00', pg_temp.shf(2), 'clock_in_employee') c),
  '1:clock_in_manager,2:clock_in_manager', 'the cursor gives the rows after it');
SELECT pg_temp.release(2, NULL);

-- ---------------------------------------------------------------------------
-- Claim
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.claim(1, 1, 'clock_out_employee'), 'none', 'claim of a kind that is not due: no row');
SELECT is(pg_temp.claim(1, 2, 'clock_in_employee'), 'none', 'claim for a different employee: no row');
SELECT is(pg_temp.claim(1, 1, 'clock_in_employee'), 'on', 'the first claim gives a row');
SELECT is(pg_temp.claim(1, 1, 'clock_in_employee'), 'none', 'the second claim gives no row');
SELECT results_eq(
  $$ SELECT restaurant_id, shift_id, employee_id, kind, mode, due_at, outcome, finished_at FROM punch_reminders $$,
  $$ VALUES (pg_temp.rst(1), pg_temp.shf(1), pg_temp.emp(1), 'clock_in_employee'::text, 'on'::text,
             '2026-07-15 15:05+00'::timestamptz, 'claimed'::text, NULL::timestamptz) $$,
  'the ledger row of a claim in mode on');
SELECT is(pg_temp.cands('2026-07-15 15:05+00'), '', 'a claimed key is not a candidate');

UPDATE shifts SET start_time = '2026-07-15 15:30+00' WHERE id = pg_temp.shf(1);
SELECT is(pg_temp.cands('2026-07-15 15:35+00'), '', 'a moved shift time gives no second candidate for the key');
SELECT is(pg_temp.claim(1, 1, 'clock_in_employee', '2026-07-15 15:35+00'), 'none', 'a moved shift time gives no second claim');

SELECT pg_temp.add_emp(3);
SELECT pg_temp.add_shift(3, 3, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
SELECT is(pg_temp.cands('2026-07-15 15:05+00'), '3:clock_in_employee', 'shift 3 is a candidate before the punch');
INSERT INTO time_punches (restaurant_id, employee_id, punch_type, punch_time, created_at)
VALUES (pg_temp.rst(1), pg_temp.emp(3), 'clock_in', '2026-07-15 15:04+00', '2026-07-15 15:04+00');
SELECT is(pg_temp.claim(3, 3, 'clock_in_employee'), 'none', 'claim after a new clock_in: no row');

-- The worker takes p_now before the claim. A punch can arrive between the two.
-- The candidate read of a past moment ignores it. The claim must see it.
SELECT pg_temp.add_emp(97);
SELECT pg_temp.add_shift(97, 97, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
INSERT INTO time_punches (restaurant_id, employee_id, punch_type, punch_time, created_at)
VALUES (pg_temp.rst(1), pg_temp.emp(97), 'clock_in', '2026-07-15 15:04+00', '2026-07-15 15:05:01+00');
SELECT is(
  (SELECT count(*)::int FROM public.get_punch_reminder_candidates('2026-07-15 15:05+00', 100) c
   WHERE c.shift_id = pg_temp.shf(97)), 1,
  'the candidate read ignores a punch with created_at after p_now');
SELECT is(pg_temp.claim(97, 97, 'clock_in_employee'), 'none', 'the claim sees a punch with created_at after p_now');

SELECT pg_temp.add_emp(4);
SELECT pg_temp.add_emp(5);
SELECT pg_temp.add_shift(4, 4, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
UPDATE shifts SET employee_id = pg_temp.emp(5) WHERE id = pg_temp.shf(4);
SELECT is(pg_temp.claim(4, 4, 'clock_in_employee'), 'none', 'claim after a trade: no row for the old holder');
SELECT is(pg_temp.claim(4, 5, 'clock_in_employee'), 'on', 'claim after a trade: a row for the new holder');

-- The shift and the employee change after the candidate read. The claim gives
-- the data that it checked, so the message is correct.
SELECT pg_temp.add_emp(98);
SELECT pg_temp.add_shift(98, 98, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
UPDATE shifts SET start_time = '2026-07-15 14:55+00', end_time = '2026-07-15 22:00+00' WHERE id = pg_temp.shf(98);
UPDATE employees SET name = 'New Name', email = 'new-80@example.test' WHERE id = pg_temp.emp(98);
SELECT results_eq(
  $$ SELECT mode, restaurant_name, employee_name, employee_user_id, employee_email,
            start_time, end_time, timezone, has_old_open_punch
     FROM public.claim_punch_reminder('2026-07-15 15:05+00', pg_temp.shf(98), pg_temp.emp(98), 'clock_in_employee') $$,
  $$ VALUES ('on'::text, 'Claim One'::text, 'New Name'::text, NULL::uuid, 'new-80@example.test'::text,
             '2026-07-15 14:55+00'::timestamptz, '2026-07-15 22:00+00'::timestamptz, 'America/Chicago'::text, false) $$,
  'the claim gives the data that it checked');
DELETE FROM punch_reminders WHERE shift_id = pg_temp.shf(98);

SELECT pg_temp.release(1, 'record');
SELECT pg_temp.add_emp(6);
SELECT pg_temp.add_shift(6, 6, '2026-07-15 15:00+00', '2026-07-15 23:00+00');
SELECT is(pg_temp.claim(6, 6, 'clock_in_employee'), 'record', 'claim in mode record gives a row');
SELECT is((SELECT outcome FROM punch_reminders WHERE shift_id = pg_temp.shf(6)), 'recorded',
  'the outcome of a record claim is recorded');

-- ---------------------------------------------------------------------------
-- Finish
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.row_id(p_shift int) RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  RETURN (SELECT id FROM punch_reminders WHERE shift_id = pg_temp.shf(p_shift));
END $$;

SELECT is(public.finish_punch_reminder(pg_temp.row_id(1), 'recorded'), false, 'finish refuses an outcome that is not final');
SELECT is(public.finish_punch_reminder(pg_temp.row_id(1), 'sent'), true, 'finish writes the outcome of a claimed row');
SELECT ok(
  (SELECT outcome = 'sent' AND finished_at IS NOT NULL FROM punch_reminders WHERE shift_id = pg_temp.shf(1)),
  'the row has the outcome and the finish time');
SELECT is(public.finish_punch_reminder(pg_temp.row_id(1), 'failed'), false, 'finish does not change a finished row');
SELECT is(public.finish_punch_reminder(pg_temp.row_id(6), 'sent'), false, 'finish does not change a recorded row');

-- ---------------------------------------------------------------------------
-- Managers
-- ---------------------------------------------------------------------------
INSERT INTO user_restaurants (user_id, restaurant_id, role)
SELECT pg_temp.usr(n), pg_temp.rst(r), role
FROM (VALUES (1, 1, 'owner'), (2, 1, 'manager'), (3, 1, 'operations_manager'),
             (4, 1, 'collaborator_operations_manager'), (5, 1, 'staff'), (6, 1, 'manager'),
             (7, 1, 'manager'), (8, 2, 'owner')) AS v(n, r, role);
UPDATE employees SET user_id = pg_temp.usr(7) WHERE id = pg_temp.emp(1);

SELECT results_eq(
  $$ SELECT user_id, email FROM public.get_punch_reminder_managers(pg_temp.rst(1), pg_temp.emp(1)) ORDER BY user_id $$,
  $$ SELECT pg_temp.usr(n), 'punch-user-' || n || '-80@example.test' FROM generate_series(1, 4) AS n $$,
  'the schedulers, without the late employee, the staff and the deleted user');
SELECT is(
  (SELECT count(*)::int FROM public.get_punch_reminder_managers(pg_temp.rst(1), pg_temp.emp(3))),
  5, 'a late employee with no user id removes no manager');

SELECT pg_temp.add_emp(8);
UPDATE employees SET email = 'Punch-User-2-80@Example.test' WHERE id = pg_temp.emp(8);
SELECT results_eq(
  $$ SELECT user_id FROM public.get_punch_reminder_managers(pg_temp.rst(1), pg_temp.emp(8)) ORDER BY user_id $$,
  $$ SELECT pg_temp.usr(n) FROM unnest(ARRAY[1, 3, 4, 7]) AS n $$,
  'a late manager with no user id and the same email gets no manager message');
UPDATE employees SET email = '' WHERE id = pg_temp.emp(8);
SELECT is((SELECT count(*)::int FROM public.get_punch_reminder_managers(pg_temp.rst(1), pg_temp.emp(8))),
  5, 'an empty employee email removes no manager');
UPDATE employees SET email = NULL WHERE id = pg_temp.emp(8);
SELECT is((SELECT count(*)::int FROM public.get_punch_reminder_managers(pg_temp.rst(1), pg_temp.emp(8))),
  5, 'a null employee email removes no manager');

-- ---------------------------------------------------------------------------
-- Health. The due row: shift 7 starts at 15:00 UTC on 2026-08-10, so the
-- employee reminder is due at 15:05 and the manager reminder at 15:15.
-- ---------------------------------------------------------------------------
DELETE FROM punch_reminders;
SELECT pg_temp.release(1, 'on');
SELECT is(public.punch_reminder_health('2026-08-10 15:16+00'), true, 'health: no rows');
SELECT pg_temp.add_emp(7);
SELECT pg_temp.add_shift(7, 7, '2026-08-10 15:00+00', '2026-08-10 23:00+00');
SELECT is(public.punch_reminder_health('2026-08-10 15:14+00'), true, 'health: a due row 9 min late');
SELECT is(public.punch_reminder_health('2026-08-10 15:16+00'), false, 'health: a due row 11 min late with no ledger row');
SELECT pg_temp.release(1, 'record');
SELECT is(public.punch_reminder_health('2026-08-10 15:16+00'), false, 'health: mode record also needs the ledger row');
SELECT pg_temp.release(1, 'off');
SELECT is(public.punch_reminder_health('2026-08-10 15:16+00'), true, 'health: mode off');
SELECT pg_temp.release(1, 'on');
SELECT pg_temp.claim(7, 7, 'clock_in_employee', '2026-08-10 15:06+00');
SELECT public.finish_punch_reminder(pg_temp.row_id(7), 'sent');
SELECT is(public.punch_reminder_health('2026-08-10 15:16+00'), true, 'health: the due row has a ledger row');

-- One ledger row, at a time with no due reminder.
DELETE FROM punch_reminders;
CREATE FUNCTION pg_temp.health_of(p_outcome text, p_age interval) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM punch_reminders;
  INSERT INTO punch_reminders (restaurant_id, shift_id, employee_id, kind, mode, due_at, claimed_at, outcome)
  VALUES (pg_temp.rst(1), pg_temp.shf(1), pg_temp.emp(1), 'clock_in_employee', 'on',
          timestamptz '2026-09-01 12:00+00' - p_age, timestamptz '2026-09-01 12:00+00' - p_age, p_outcome);
  RETURN public.punch_reminder_health('2026-09-01 12:00+00');
END $$;

SELECT is(pg_temp.health_of('no_channel', '1 minute'), true, 'health: no_channel is not a fault');
SELECT is(pg_temp.health_of('failed', '1 minute'), false, 'health: a failed row');
SELECT is(pg_temp.health_of('held', '1 minute'), false, 'health: a held row');
SELECT is(pg_temp.health_of('claimed', '4 minutes'), true, 'health: a row claimed for 4 min');
SELECT is(pg_temp.health_of('claimed', '6 minutes'), false, 'health: a row claimed for 6 min');
SELECT is(pg_temp.health_of('failed', '61 minutes'), true, 'health: a failed row 61 min old');

-- ---------------------------------------------------------------------------
-- Notification types
-- ---------------------------------------------------------------------------
SELECT lives_ok(
  $$ INSERT INTO notification_channel_settings (restaurant_id, notification_type)
     VALUES (pg_temp.rst(1), 'late_clock_in'), (pg_temp.rst(1), 'missed_clock_out') $$,
  'the CHECK accepts late_clock_in and missed_clock_out');
SELECT throws_ok(
  $$ INSERT INTO notification_channel_settings (restaurant_id, notification_type) VALUES (pg_temp.rst(1), 'nonsense') $$,
  '23514', NULL, 'the CHECK refuses an unknown type');

-- ---------------------------------------------------------------------------
-- Cron job and dispatcher
-- ---------------------------------------------------------------------------
SELECT results_eq(
  $$ SELECT schedule, command, active FROM cron.job WHERE jobname = 'punch-reminders' $$,
  $$ VALUES ('*/5 * * * *'::text, 'SELECT public.dispatch_punch_reminders();'::text, true) $$,
  'the cron job runs every 5 minutes');

DELETE FROM vault.secrets WHERE name = 'supabase_service_role_key';
SELECT set_config('app.settings.service_role_key', '', true);
SELECT is(public.dispatch_punch_reminders(), NULL::bigint, 'no key: the dispatcher returns NULL');

SELECT set_config('app.settings.service_role_key', 'test-service-role-key-80', true);
SELECT ok(public.dispatch_punch_reminders() IS NOT NULL, 'with a key: the dispatcher returns a request id');
SELECT results_eq(
  $$ SELECT url, headers->>'Authorization' FROM net.http_request_queue WHERE url LIKE '%punch-reminders%' $$,
  $$ VALUES ('https://ncdujvdgqtaunuyigflp.supabase.co/functions/v1/punch-reminders'::text,
             'Bearer test-service-role-key-80'::text) $$,
  'the request goes to the punch-reminders function with the key');

-- ---------------------------------------------------------------------------
-- All releases off: the rules do not run. The fake rule function raises an
-- error when it runs. ROLLBACK restores the real function.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.punch_reminder_due(
  p_now timestamptz, p_shift_id uuid DEFAULT NULL, p_punch_cutoff timestamptz DEFAULT NULL)
RETURNS TABLE (
  shift_id uuid, restaurant_id uuid, restaurant_name text,
  employee_id uuid, employee_name text, employee_user_id uuid, employee_email text,
  kind text, due_at timestamptz, start_time timestamptz, end_time timestamptz,
  timezone text, has_old_open_punch boolean
)
LANGUAGE plpgsql STABLE AS $$ BEGIN RAISE EXCEPTION 'the rules ran'; END $$;

DELETE FROM public.feature_releases WHERE feature_key = 'punch_reminders';
SELECT lives_ok($$ SELECT * FROM public.get_punch_reminder_candidates('2026-07-15 15:05+00', 100) $$,
  'no release row: the rules do not run');
SELECT pg_temp.release(NULL, 'off');
SELECT pg_temp.release(1, 'off');
SELECT lives_ok($$ SELECT public.punch_reminder_health('2026-07-15 15:05+00') $$,
  'all release rows off: the health check does not run the rules');
SELECT pg_temp.release(1, 'record');
SELECT throws_ok($$ SELECT * FROM public.get_punch_reminder_candidates('2026-07-15 15:05+00', 100) $$,
  'P0001', 'the rules ran', 'one restaurant in mode record: the rules run');

SELECT * FROM finish();
ROLLBACK;
