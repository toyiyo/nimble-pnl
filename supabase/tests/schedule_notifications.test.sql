-- pgTAP tests for the schedule notification ledger.
-- Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
-- TLA+:   specs/tla/publish-notifications/PublishNotifications.tla
--
-- Covers:
--   * the tables, the unique (change, employee) link, grants, and RLS;
--   * the change-log date columns, `tracked`, and nullable changed_by;
--   * log_shift_change: the `published` branch (flip and INSERT), the
--     column-compare rule for `updated`, `deleted`, and `unpublished`;
--   * get_schedule_pending_notifications and get_schedule_week_change_log;
--   * claim_schedule_notifications and mark_schedule_notification, with the
--     TLA+ invariants: a second publish with no change claims nothing, and
--     no (change, employee) pair is claimed twice.
--
-- No hardcoded dates: the week is the next Monday after CURRENT_DATE.
-- Instants are `<local timestamp> AT TIME ZONE 'America/Chicago'`.

BEGIN;

SELECT plan(141);

SET LOCAL role TO postgres;

CREATE TEMP TABLE cfg AS
SELECT (CURRENT_DATE + (8 - EXTRACT(ISODOW FROM CURRENT_DATE)::int)) AS ws;
GRANT SELECT ON cfg TO authenticated, service_role;

-- Users: a manager (owner of R1), a staff member of R1, and an owner of R2.
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES
  ('5c000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sn-owner@example.com', crypt('pw', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('5c000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sn-staff@example.com', crypt('pw', gen_salt('bf')), now(), now(), now(), '', '', '', ''),
  ('5c000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sn-other@example.com', crypt('pw', gen_salt('bf')), now(), now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;

INSERT INTO restaurants (id, name, timezone) VALUES
  ('5c100000-0000-0000-0000-000000000001', 'SN Chicago', 'America/Chicago'),
  ('5c100000-0000-0000-0000-000000000002', 'SN Other',   'America/Chicago'),
  ('5c100000-0000-0000-0000-000000000003', 'SN Bad TZ',  'Not/AZone')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone;

INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('5c000000-0000-0000-0000-000000000001', '5c100000-0000-0000-0000-000000000001', 'owner'),
  ('5c000000-0000-0000-0000-000000000002', '5c100000-0000-0000-0000-000000000001', 'staff'),
  ('5c000000-0000-0000-0000-000000000003', '5c100000-0000-0000-0000-000000000002', 'owner'),
  ('5c000000-0000-0000-0000-000000000001', '5c100000-0000-0000-0000-000000000003', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO employees (id, restaurant_id, name, position, status) VALUES
  ('5c200000-0000-0000-0000-00000000000a', '5c100000-0000-0000-0000-000000000001', 'Ana',  'Server', 'active'),
  ('5c200000-0000-0000-0000-00000000000b', '5c100000-0000-0000-0000-000000000001', 'Ben',  'Server', 'active'),
  ('5c200000-0000-0000-0000-00000000000c', '5c100000-0000-0000-0000-000000000002', 'Cara', 'Server', 'active'),
  ('5c200000-0000-0000-0000-00000000000d', '5c100000-0000-0000-0000-000000000003', 'Dan',  'Server', 'active')
ON CONFLICT (id) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id, name = EXCLUDED.name, status = EXCLUDED.status;

SELECT set_config('request.jwt.claims',
  '{"sub":"5c000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

INSERT INTO profiles (user_id, full_name)
VALUES ('5c000000-0000-0000-0000-000000000001', 'Olive Owner')
ON CONFLICT (user_id) DO UPDATE SET full_name = EXCLUDED.full_name;

-- ============================================================
-- 1. Tables, unique link, grants
-- ============================================================
SELECT has_table('public', 'schedule_notifications', 'schedule_notifications exists');
SELECT has_table('public', 'schedule_notification_changes', 'schedule_notification_changes exists');
SELECT ok(
  EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'schedule_notification_changes'
          AND indexdef ILIKE '%UNIQUE%(change_log_id, employee_id)%'),
  'a UNIQUE index covers (change_log_id, employee_id)');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conrelid = 'public.schedule_notification_changes'::regclass
    AND contype = 'f' AND confrelid = 'public.employees'::regclass),
  'schedule_notification_changes has no FK to employees (else the schedule_change_logs -> employees embed is ambiguous)');
SELECT ok(NOT has_table_privilege('authenticated', 'public.schedule_notifications', 'INSERT'),
  'authenticated cannot INSERT schedule_notifications');
SELECT ok(NOT has_table_privilege('authenticated', 'public.schedule_notification_changes', 'INSERT'),
  'authenticated cannot INSERT schedule_notification_changes');
SELECT ok(has_table_privilege('authenticated', 'public.schedule_notifications', 'SELECT'),
  'authenticated can SELECT schedule_notifications (RLS decides rows)');
SELECT ok(NOT has_table_privilege('anon', 'public.schedule_notifications', 'SELECT'),
  'anon cannot SELECT schedule_notifications');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.claim_schedule_notifications(uuid, date, date, text, uuid, uuid)', 'EXECUTE'),
  'authenticated cannot execute claim_schedule_notifications');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.mark_schedule_notification(uuid, text, text[], text, boolean, integer)', 'EXECUTE'),
  'authenticated cannot execute mark_schedule_notification');
SELECT ok(has_function_privilege('service_role',
  'public.claim_schedule_notifications(uuid, date, date, text, uuid, uuid)', 'EXECUTE'),
  'service_role can execute claim_schedule_notifications');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.schedule_change_recipients(uuid, date, date, uuid[])', 'EXECUTE'),
  'authenticated cannot execute schedule_change_recipients');
SELECT ok(NOT has_function_privilege('anon',
  'public.schedule_change_recipients(uuid, date, date, uuid[])', 'EXECUTE'),
  'anon cannot execute schedule_change_recipients');
SELECT ok(NOT has_function_privilege('anon',
  'public.get_schedule_pending_notifications(uuid, date, date, integer)', 'EXECUTE'),
  'anon cannot execute get_schedule_pending_notifications');
SELECT ok(NOT has_function_privilege('anon',
  'public.get_schedule_week_change_log(uuid, date, date, integer)', 'EXECUTE'),
  'anon cannot execute get_schedule_week_change_log');

-- ============================================================
-- 2. Change-log columns
-- ============================================================
SELECT has_column('schedule_change_logs', 'shift_date_before', 'shift_date_before exists');
SELECT has_column('schedule_change_logs', 'shift_date_after', 'shift_date_after exists');
SELECT col_not_null('schedule_change_logs', 'tracked', 'tracked is NOT NULL');
SELECT col_is_null('schedule_change_logs', 'changed_by', 'changed_by is nullable');

-- ============================================================
-- 3. Trigger branches
-- ============================================================
-- S1: Ana, Monday 10:00-18:00 local. S2: Ben, Sunday 22:00 local (next UTC day).
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position)
SELECT '5c300000-0000-0000-0000-000000000001', '5c100000-0000-0000-0000-000000000001',
       '5c200000-0000-0000-0000-00000000000a',
       (ws::timestamp + interval '10 hours') AT TIME ZONE 'America/Chicago',
       (ws::timestamp + interval '18 hours') AT TIME ZONE 'America/Chicago', 'Server'
FROM cfg;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position)
SELECT '5c300000-0000-0000-0000-000000000002', '5c100000-0000-0000-0000-000000000001',
       '5c200000-0000-0000-0000-00000000000b',
       ((ws + 6)::timestamp + interval '22 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 6)::timestamp + interval '26 hours') AT TIME ZONE 'America/Chicago', 'Server'
FROM cfg;

SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001'), 0,
  'a draft INSERT writes no change-log row');

-- First publish: two flips -> two `published` rows.
SELECT lives_ok($$
  SELECT publish_schedule('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), NULL)
$$, 'first publish runs');

SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001' AND change_type = 'published'), 2,
  'the publish flip writes one published row per shift');

SELECT is((SELECT shift_date_after FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-000000000002' AND change_type = 'published'),
          (SELECT ws + 6 FROM cfg),
  'shift_date_after is the restaurant local date (Sunday 22:00 Chicago stays Sunday)');

SELECT ok((SELECT bool_and(tracked) FROM schedule_change_logs
           WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001'),
  'new rows are tracked');

SELECT is((SELECT changed_by FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-000000000001' AND change_type = 'published'),
          '5c000000-0000-0000-0000-000000000001'::uuid,
  'the published row records the actor');

-- No-op update (Sling-style upsert): no row.
UPDATE shifts SET updated_at = now(), locked = true WHERE id = '5c300000-0000-0000-0000-000000000001';
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-000000000001' AND change_type = 'updated'), 0,
  'an update with no visible change writes no row');

-- Status change (clock-in): no row.
UPDATE shifts SET status = 'confirmed' WHERE id = '5c300000-0000-0000-0000-000000000001';
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-000000000001' AND change_type = 'updated'), 0,
  'a status change writes no row');

-- ============================================================
-- 4. Claim after the first publish
-- ============================================================
SET LOCAL role TO service_role;

CREATE TEMP TABLE claim1 AS
SELECT * FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL);

SELECT is((SELECT count(*)::int FROM claim1), 2, 'first claim makes one row per employee');
SELECT is((SELECT array_length(change_log_ids, 1) FROM claim1
           WHERE employee_id = '5c200000-0000-0000-0000-00000000000a'), 1,
  'Ana''s row holds her one change');

-- A concurrent second claim finds nothing free (rows are claimed, not sent).
SELECT is((SELECT count(*)::int FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL)), 0,
  'a second claim while the first is in flight claims nothing (no double send)');

-- Mark Ana sent, Ben failed.
SELECT ok(mark_schedule_notification(
  (SELECT notification_id FROM claim1 WHERE employee_id = '5c200000-0000-0000-0000-00000000000a'),
  'sent', ARRAY['email'], NULL), 'mark sent returns true');
SELECT ok(mark_schedule_notification(
  (SELECT notification_id FROM claim1 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b'),
  'failed', ARRAY[]::text[], 'provider 500'), 'mark failed returns true');
SELECT ok(NOT mark_schedule_notification(
  (SELECT notification_id FROM claim1 WHERE employee_id = '5c200000-0000-0000-0000-00000000000a'),
  'failed', ARRAY[]::text[], NULL), 'a sent row cannot be marked again');
SELECT isnt((SELECT sent_at FROM schedule_notifications
             WHERE id = (SELECT notification_id FROM claim1 WHERE employee_id = '5c200000-0000-0000-0000-00000000000a')),
            NULL, 'mark sent stamps sent_at');

-- ============================================================
-- 5. Pending, as the owner
-- ============================================================
SET LOCAL role TO authenticated;

SELECT is((SELECT count(*)::int FROM get_schedule_pending_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))), 1,
  'only Ben''s failed change is pending');
SELECT is((SELECT state FROM get_schedule_pending_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))), 'failed',
  'the pending state is failed');

-- ============================================================
-- 6. Second publish with no change: nothing new; the failed row comes back
-- ============================================================
SELECT lives_ok($$
  SELECT publish_schedule('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), NULL)
$$, 'second publish runs');
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001' AND change_type = 'published'), 2,
  'a second publish with no draft writes no row');

SET LOCAL role TO service_role;
CREATE TEMP TABLE claim2 AS
SELECT * FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL);
SELECT is((SELECT count(*)::int FROM claim2), 1, 'the retry claims only the failed row');
SELECT is((SELECT notification_id FROM claim2),
          (SELECT notification_id FROM claim1 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b'),
  'the failed row keeps its id (same idempotency key)');
SELECT ok((SELECT reclaimed FROM claim2), 'the retry row is flagged reclaimed');
SELECT ok(mark_schedule_notification((SELECT notification_id FROM claim2), 'sent', ARRAY['push'], NULL),
  'the retry is marked sent');

SELECT is((SELECT count(*)::int FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL)), 0,
  'TLA+ NoEmptyNotification: a publish with no change claims nothing');

-- ============================================================
-- 7. Edit after publish: reassignment Ana -> Ben, and a time change
-- ============================================================
SET LOCAL role TO authenticated;
UPDATE shifts SET employee_id = '5c200000-0000-0000-0000-00000000000b'
WHERE id = '5c300000-0000-0000-0000-000000000001';
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-000000000001' AND change_type = 'updated'), 1,
  'a reassignment writes exactly one updated row (TLA+ LogExactlyOnce)');

SELECT is((SELECT count(*)::int FROM get_schedule_pending_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))), 2,
  'the reassignment is pending for both the old and the new employee');

SET LOCAL role TO service_role;
CREATE TEMP TABLE claim3 AS
SELECT * FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL,
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000000001' AND change_type = 'updated'));
SELECT is((SELECT count(*)::int FROM claim3), 2, 'a shift-change claim makes a row for each recipient');
SELECT ok(NOT EXISTS (SELECT 1 FROM claim3 WHERE notification_id IN (SELECT notification_id FROM claim1)),
  'new pairs go to new rows, never into an old row');

-- The publish notifier now runs too: it must not take the same pairs.
SELECT is((SELECT count(*)::int FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL)), 0,
  'TLA+ NoDuplicateDelivery: the publish claim skips pairs held by the shift-change claim');

-- Stale claim inside the window comes back; outside the window it does not.
UPDATE schedule_notifications SET claimed_at = now() - interval '15 minutes', created_at = now() - interval '15 minutes'
WHERE id = (SELECT notification_id FROM claim3 WHERE employee_id = '5c200000-0000-0000-0000-00000000000a');
UPDATE schedule_notifications SET claimed_at = now() - interval '2 hours', created_at = now() - interval '2 hours'
WHERE id = (SELECT notification_id FROM claim3 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b');

CREATE TEMP TABLE claim4 AS
SELECT * FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL);
SELECT is((SELECT count(*)::int FROM claim4), 1, 'only the 15-minute-old claim is taken back');
SELECT is((SELECT employee_id FROM claim4), '5c200000-0000-0000-0000-00000000000a'::uuid,
  'the taken-back claim is Ana''s');

SET LOCAL role TO authenticated;
SELECT is((SELECT state FROM get_schedule_pending_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
  WHERE employee_id = '5c200000-0000-0000-0000-00000000000b'), 'in_doubt',
  'a claim older than the window shows as in_doubt');

-- ============================================================
-- 8. Change log
-- ============================================================
SELECT is((SELECT count(*)::int FROM get_schedule_week_change_log(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))), 3,
  'the week change log has two published rows and one updated row');
SELECT is((SELECT jsonb_array_length(notifications) FROM get_schedule_week_change_log(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
  WHERE shift_id = '5c300000-0000-0000-0000-000000000002'), 1,
  'Ben''s published row shows one notification');
SELECT is((SELECT notifications->0->>'status' FROM get_schedule_week_change_log(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
  WHERE shift_id = '5c300000-0000-0000-0000-000000000002'), 'sent',
  'that notification is sent');
SELECT is((SELECT jsonb_array_length(pending_employees) FROM get_schedule_week_change_log(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
  WHERE change_type = 'updated'), 2,
  'the change log lists both reassignment recipients as pending (no sent row yet)');
SELECT is((SELECT changed_by_name FROM get_schedule_week_change_log(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
  WHERE change_type = 'updated'), 'Olive Owner',
  'the change log names a member actor by profile name');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM information_schema.routines r
  JOIN information_schema.parameters p ON p.specific_name = r.specific_name
  WHERE r.routine_name = 'get_schedule_week_change_log' AND p.parameter_name ILIKE '%email%'),
  'the change log returns no email column');

-- ============================================================
-- 9. Access checks
-- ============================================================
SELECT set_config('request.jwt.claims',
  '{"sub":"5c000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$
  SELECT * FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
$$, '42501', NULL, 'a staff member cannot read pending notifications');
SELECT is((SELECT count(*)::int FROM schedule_notifications
           WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001'), 0,
  'RLS hides notification rows from a staff member');

SELECT set_config('request.jwt.claims',
  '{"sub":"5c000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$
  SELECT * FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', NULL, NULL)
$$, '42501', NULL, 'an owner of another restaurant cannot read the change log');
SELECT is((SELECT count(*)::int FROM schedule_notifications
           WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001'), 0,
  'RLS hides notification rows across tenants');

-- ============================================================
-- 10. Delete, unpublish, INSERT published, bad time zone, untracked rows
-- ============================================================
SELECT set_config('request.jwt.claims',
  '{"sub":"5c000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SET LOCAL role TO postgres;

DELETE FROM shifts WHERE id = '5c300000-0000-0000-0000-000000000002';
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-000000000002' AND change_type = 'deleted'), 1,
  'deleting a published shift writes one deleted row');

-- Open-shift claim path: an INSERT with is_published = true.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published, locked)
SELECT '5c300000-0000-0000-0000-000000000003', '5c100000-0000-0000-0000-000000000001',
       '5c200000-0000-0000-0000-00000000000a',
       ((ws + 2)::timestamp + interval '9 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 2)::timestamp + interval '15 hours') AT TIME ZONE 'America/Chicago', 'Server', true, true
FROM cfg;
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-000000000003' AND change_type = 'published'), 1,
  'an INSERT of a published shift writes one published row');

SELECT lives_ok($$
  SELECT unpublish_schedule('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'test')
$$, 'unpublish runs');
SET LOCAL role TO authenticated;
SELECT ok(NOT EXISTS (SELECT 1 FROM get_schedule_pending_notifications(
  '5c100000-0000-0000-0000-000000000001', NULL, NULL) WHERE change_type = 'unpublished'),
  'unpublished rows are never pending');
SET LOCAL role TO postgres;

-- Bad time zone falls back to UTC (publish_schedule's rule).
INSERT INTO schedule_change_logs (restaurant_id, shift_id, employee_id, change_type, changed_by, after_data)
VALUES ('5c100000-0000-0000-0000-000000000003', gen_random_uuid(), '5c200000-0000-0000-0000-00000000000d',
        'updated', NULL, jsonb_build_object('start_time', '2030-01-07T03:00:00+00:00', 'employee_id', '5c200000-0000-0000-0000-00000000000d'));
SELECT is((SELECT shift_date_after FROM schedule_change_logs WHERE restaurant_id = '5c100000-0000-0000-0000-000000000003'),
          DATE '2030-01-07', 'an invalid time zone falls back to UTC; a null changed_by is accepted');

-- Untracked (pre-deploy) rows are never pending. The fixture is a real
-- published shift, so its pair is pending while the row is tracked, and only
-- the tracked filter can take it away.
DELETE FROM schedule_change_logs WHERE restaurant_id = '5c100000-0000-0000-0000-000000000003';
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
VALUES ('5c300000-0000-0000-0000-0000000000c7', '5c100000-0000-0000-0000-000000000003',
        '5c200000-0000-0000-0000-00000000000d',
        ((SELECT ws FROM cfg) + 1 + time '10:00') AT TIME ZONE 'UTC',
        ((SELECT ws FROM cfg) + 1 + time '18:00') AT TIME ZONE 'UTC',
        'Server', true);
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM get_schedule_pending_notifications(
  '5c100000-0000-0000-0000-000000000003', NULL, NULL)
  WHERE employee_id = '5c200000-0000-0000-0000-00000000000d'), 1,
  'a tracked published shift gives one pending pair');
SET LOCAL role TO postgres;
UPDATE schedule_change_logs SET tracked = false WHERE restaurant_id = '5c100000-0000-0000-0000-000000000003';
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM get_schedule_pending_notifications(
  '5c100000-0000-0000-0000-000000000003', NULL, NULL)), 0,
  'the same pair is not pending once its row is untracked');


-- ============================================================
-- 11. Review fixes: skipped, deferred, uncertain, publication check,
--     derived dates, void pairs
-- ============================================================
SET LOCAL role TO postgres;
DELETE FROM schedule_notification_changes WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001';
DELETE FROM schedule_notifications WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001';
SELECT lives_ok($$
  SELECT publish_schedule('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), NULL)
$$, 'republish after the unpublish runs');

INSERT INTO schedule_publications (id, restaurant_id, week_start_date, week_end_date, published_by)
SELECT '5c400000-0000-0000-0000-000000000002', '5c100000-0000-0000-0000-000000000002', ws, ws + 6,
       '5c000000-0000-0000-0000-000000000003'
FROM cfg;

SET LOCAL role TO service_role;
SELECT throws_ok($$
  SELECT * FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'publish',
    '5c400000-0000-0000-0000-000000000002', NULL)
$$, '22023', NULL, 'a claim refuses a publication of another restaurant');

CREATE TEMP TABLE claim5 AS
SELECT * FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL);
GRANT SELECT ON claim5 TO authenticated;
SELECT ok((SELECT count(*) FROM claim5) >= 2, 'the republish claims the visible changes again (two rows or more)');

SELECT ok(mark_schedule_notification((SELECT notification_id FROM claim5 ORDER BY notification_id LIMIT 1), 'skipped', ARRAY[]::text[], 'no visible change'),
  'a row can be marked skipped');
SELECT is((SELECT status FROM schedule_notifications WHERE id = (SELECT notification_id FROM claim5 ORDER BY notification_id LIMIT 1)), 'skipped',
  'skipped is stored');

-- deferred gives the attempt back and leaves the row failed.
SELECT ok(mark_schedule_notification((SELECT notification_id FROM claim5 ORDER BY notification_id OFFSET 1 LIMIT 1), 'deferred', ARRAY[]::text[], 'send budget exhausted'),
  'a row can be marked deferred');

-- An uncertain failure older than the window is not taken back.
UPDATE schedule_notifications SET status = 'failed', uncertain = true, created_at = now() - interval '2 hours'
WHERE id = (SELECT notification_id FROM claim5 ORDER BY notification_id LIMIT 1);
-- Check the changes of the row, not its id: a regression could put the same
-- pairs in a new row, which the notifier would send under a new key.
-- A pair is (change, employee): one change can also have a pair for another
-- employee (a reassignment), which a new row can take.
CREATE TEMP TABLE old5_changes ON COMMIT DROP AS
  SELECT change_log_id, employee_id FROM schedule_notification_changes
  WHERE notification_id = (SELECT notification_id FROM claim5 ORDER BY notification_id LIMIT 1);
SELECT ok(NOT EXISTS (SELECT 1 FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL) cl
  JOIN old5_changes o ON o.employee_id = cl.employee_id AND o.change_log_id = ANY(cl.change_log_ids)),
  'an uncertain failure older than 60 minutes is never resent, not even under a new id');

SET LOCAL role TO authenticated;
SELECT ok(EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
  WHERE notification_id = (SELECT notification_id FROM claim5 ORDER BY notification_id LIMIT 1) AND state = 'in_doubt'),
  'an old uncertain failure shows as in_doubt');

SET LOCAL role TO postgres;
-- Client-sent dates are ignored.
INSERT INTO schedule_change_logs (restaurant_id, shift_id, employee_id, change_type, changed_by, after_data, shift_date_after)
VALUES ('5c100000-0000-0000-0000-000000000003', gen_random_uuid(), '5c200000-0000-0000-0000-00000000000d', 'updated', NULL,
        jsonb_build_object('start_time', '2030-02-04T12:00:00+00:00'), DATE '1999-01-01');
SELECT is((SELECT shift_date_after FROM schedule_change_logs
           WHERE restaurant_id = '5c100000-0000-0000-0000-000000000003' AND after_data->>'start_time' = '2030-02-04T12:00:00+00:00'),
          DATE '2030-02-04', 'the date trigger ignores a client-sent shift_date_after');

-- A pending pair for a shift deleted while it is a draft is void.
SET LOCAL role TO authenticated;
UPDATE shifts SET start_time = start_time + interval '1 hour' WHERE id = '5c300000-0000-0000-0000-000000000003';
SELECT ok(EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
  WHERE shift_id = '5c300000-0000-0000-0000-000000000003' AND change_type = 'updated'),
  'an edit of a published shift is pending');
SET LOCAL role TO postgres;
SELECT unpublish_schedule('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), 'test');
DELETE FROM shifts WHERE id = '5c300000-0000-0000-0000-000000000003';
SET LOCAL role TO authenticated;
SELECT ok(NOT EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
  WHERE shift_id = '5c300000-0000-0000-0000-000000000003'),
  'after unpublish and a draft delete, the old pair is void');


-- ============================================================
-- 12. Re-review fixes: sticky uncertain, gave_up, non-member actor
-- ============================================================
SET LOCAL role TO postgres;
CREATE TEMP TABLE sticky AS
SELECT id FROM schedule_notifications WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001' LIMIT 1;
GRANT SELECT ON sticky TO service_role, authenticated;

-- A deferral keeps the uncertain flag.
UPDATE schedule_notifications SET status = 'claimed', uncertain = true WHERE id = (SELECT id FROM sticky);
SET LOCAL role TO service_role;
SELECT ok(mark_schedule_notification((SELECT id FROM sticky), 'deferred', ARRAY[]::text[], 'send budget exhausted'),
  'the uncertain row is deferred');
SELECT ok((SELECT uncertain FROM schedule_notifications WHERE id = (SELECT id FROM sticky)),
  'a deferral keeps uncertain = true');
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET status = 'claimed' WHERE id = (SELECT id FROM sticky);
SET LOCAL role TO service_role;
SELECT ok(mark_schedule_notification((SELECT id FROM sticky), 'failed', ARRAY[]::text[], 'provider 400', false),
  'a clean failure is marked');
SELECT ok((SELECT uncertain FROM schedule_notifications WHERE id = (SELECT id FROM sticky)),
  'a clean failure after an uncertain send keeps uncertain = true');

-- The reclaim of a stale claim sets uncertain.
SET LOCAL role TO postgres;
CREATE TEMP TABLE stale AS
SELECT n.id FROM schedule_notifications n
WHERE n.restaurant_id = '5c100000-0000-0000-0000-000000000001' AND n.id <> (SELECT id FROM sticky)
  AND EXISTS (SELECT 1 FROM schedule_notification_changes c
              JOIN schedule_change_recipients('5c100000-0000-0000-0000-000000000001', NULL, NULL, NULL) r
                ON r.change_log_id = c.change_log_id AND r.employee_id = c.employee_id
              WHERE c.notification_id = n.id)
LIMIT 1;
GRANT SELECT ON stale TO service_role, authenticated;
UPDATE schedule_notifications SET status = 'claimed', uncertain = false,
       claimed_at = now() - interval '15 minutes', created_at = now() - interval '15 minutes'
WHERE id = (SELECT id FROM stale);
SET LOCAL role TO service_role;
SELECT ok(EXISTS (SELECT 1 FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', NULL, NULL, 'publish', NULL, NULL) WHERE notification_id = (SELECT id FROM stale)),
  'a stale claim inside the window is taken back');
SELECT ok((SELECT uncertain FROM schedule_notifications WHERE id = (SELECT id FROM stale)),
  'the take-back of a stale claim marks the row uncertain');

-- gave_up after 5 clean failures.
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET status = 'failed', uncertain = false, attempts = 5
WHERE id = (SELECT id FROM stale);
SET LOCAL role TO authenticated;
SELECT is((SELECT state FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
           WHERE notification_id = (SELECT id FROM stale) LIMIT 1), 'gave_up',
  'a row that failed 5 times shows as gave_up');

-- An actor who is not a member gets no name.
SET LOCAL role TO postgres;
INSERT INTO profiles (user_id, full_name)
VALUES ('5c000000-0000-0000-0000-000000000003', 'Oscar Outsider')
ON CONFLICT (user_id) DO UPDATE SET full_name = EXCLUDED.full_name;
INSERT INTO schedule_change_logs (restaurant_id, shift_id, employee_id, change_type, changed_by, after_data)
SELECT '5c100000-0000-0000-0000-000000000001', gen_random_uuid(), '5c200000-0000-0000-0000-00000000000c', 'updated',
       '5c000000-0000-0000-0000-000000000003',
       jsonb_build_object('start_time', ((ws + 3)::timestamp + interval '10 hours') AT TIME ZONE 'America/Chicago')
FROM cfg;
SET LOCAL role TO authenticated;
SELECT ok(EXISTS (SELECT 1 FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
  WHERE changed_by = '5c000000-0000-0000-0000-000000000003' AND changed_by_name IS NULL AND employee_name IS NULL),
  'a non-member actor and a foreign employee get no name');

-- ============================================================
-- 13. Codex P1: a quiet publish, then a reassignment with notify
-- ============================================================
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position)
SELECT '5c300000-0000-0000-0000-000000000009', '5c100000-0000-0000-0000-000000000001',
       '5c200000-0000-0000-0000-00000000000a',
       ((ws + 4)::timestamp + interval '9 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 4)::timestamp + interval '17 hours') AT TIME ZONE 'America/Chicago', 'Server'
FROM cfg;
-- Quiet publish: the published row for Ana stays pending.
SELECT publish_schedule('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg), NULL);
-- A later row must have a later changed_at (one transaction has one now()).
UPDATE schedule_change_logs SET changed_at = changed_at - interval '1 minute'
WHERE shift_id = '5c300000-0000-0000-0000-000000000009';
SET LOCAL role TO authenticated;
UPDATE shifts SET employee_id = '5c200000-0000-0000-0000-00000000000b'
WHERE id = '5c300000-0000-0000-0000-000000000009';
SELECT is((SELECT array_agg(employee_id::text || ':' || change_type ORDER BY employee_id)
           FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
           WHERE shift_id = '5c300000-0000-0000-0000-000000000009'),
          ARRAY['5c200000-0000-0000-0000-00000000000a:updated', '5c200000-0000-0000-0000-00000000000b:updated'],
  'after a reassignment, Ana has only the removal pending, not the old published row');

-- ============================================================
-- 14. CodeRabbit: rebuild a rejected row that holds a void pair
-- ============================================================
SET LOCAL role TO postgres;
CREATE TEMP TABLE r14 AS
SELECT
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000000009'
     AND change_type = 'updated' ORDER BY changed_at DESC LIMIT 1) AS removal_id,
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000000009'
     AND change_type = 'published' LIMIT 1) AS void_id,
  gen_random_uuid() AS n_id;
GRANT SELECT ON r14 TO service_role, authenticated;
INSERT INTO schedule_notifications (id, restaurant_id, employee_id, source, status, attempts, uncertain)
SELECT n_id, '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a', 'publish', 'failed', 4, false
FROM r14;
INSERT INTO schedule_notification_changes (notification_id, change_log_id, employee_id, restaurant_id)
SELECT n_id, removal_id, '5c200000-0000-0000-0000-00000000000a'::uuid, '5c100000-0000-0000-0000-000000000001'::uuid FROM r14
UNION ALL
SELECT n_id, void_id, '5c200000-0000-0000-0000-00000000000a'::uuid, '5c100000-0000-0000-0000-000000000001'::uuid FROM r14;

SET LOCAL role TO service_role;
CREATE TEMP TABLE claim14 AS
SELECT * FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'publish', NULL, NULL);
SELECT ok(NOT EXISTS (SELECT 1 FROM schedule_notifications WHERE id = (SELECT n_id FROM r14)),
  'a rejected row with a void pair is deleted');
SELECT ok(EXISTS (SELECT 1 FROM claim14
  WHERE employee_id = '5c200000-0000-0000-0000-00000000000a'
    AND (SELECT removal_id FROM r14) = ANY(change_log_ids)
    AND NOT (SELECT void_id FROM r14) = ANY(change_log_ids)
    AND NOT reclaimed),
  'the rebuilt row holds only the eligible pair, under a new id');
-- The rebuild keeps the retry count: 4 earlier attempts + this claim = 5,
-- so one more rejection gives gave_up, not 4 fresh tries.
SELECT is((SELECT n.attempts FROM schedule_notifications n
           JOIN claim14 c ON c.notification_id = n.id
           WHERE c.employee_id = '5c200000-0000-0000-0000-00000000000a' AND NOT c.reclaimed),
          5,
  'the rebuilt row keeps the attempt count of the deleted row');

-- ============================================================
-- 15. CodeRabbit: a shift-change claim takes its same-transaction sibling
-- ============================================================
SET LOCAL role TO authenticated;
UPDATE shifts SET end_time = end_time + interval '30 minutes'
WHERE id = '5c300000-0000-0000-0000-000000000009';
SET LOCAL role TO postgres;
-- Select the end-time edit by its snapshot: an earlier row of this shift in
-- the same test transaction has the same changed_at and created_at.
CREATE TEMP TABLE r15 AS
SELECT id AS trigger_id, NULL::uuid AS sibling_id FROM schedule_change_logs
WHERE shift_id = '5c300000-0000-0000-0000-000000000009' AND change_type = 'updated'
  AND before_data->>'end_time' IS DISTINCT FROM after_data->>'end_time'
  AND before_data->>'employee_id' = after_data->>'employee_id'
  AND before_data->>'start_time' = after_data->>'start_time';
GRANT SELECT ON r15 TO service_role;
-- The cascade-style sibling: same shift, same changed_at, its own row.
WITH ins AS (
  INSERT INTO schedule_change_logs (restaurant_id, shift_id, employee_id, change_type, changed_by, changed_at, before_data, after_data, reason)
  SELECT restaurant_id, shift_id, employee_id, 'updated', changed_by, changed_at, before_data, after_data, 'Template hours cascade'
  FROM schedule_change_logs WHERE id = (SELECT trigger_id FROM r15)
  RETURNING id
)
UPDATE r15 SET sibling_id = (SELECT id FROM ins);
SET LOCAL role TO service_role;
CREATE TEMP TABLE claim15 AS
SELECT * FROM claim_schedule_notifications(
  '5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT trigger_id FROM r15))
WHERE employee_id = '5c200000-0000-0000-0000-00000000000b';
SELECT ok((SELECT count(*) = 1 FROM r15)
          AND (SELECT array_length(change_log_ids, 1) = 2
                      AND change_log_ids @> ARRAY[(SELECT trigger_id FROM r15), (SELECT sibling_id FROM r15)]
               FROM claim15),
  'the claim puts the end-time edit and its sibling into one message');

-- ============================================================
-- 16. Hardening review: compare fields, inactive employees, the attempt
--     limit, deferral refund, states, the deploy gap, the cascade log row,
--     no client insert, and the per-pair attempt carry
-- ============================================================
SET LOCAL role TO postgres;
INSERT INTO employees (id, restaurant_id, name, position, status, is_active) VALUES
  ('5c200000-0000-0000-0000-0000000000e1', '5c100000-0000-0000-0000-000000000001', 'Ivy', 'Server', 'inactive', false)
ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, is_active = EXCLUDED.is_active;

-- (a) Each visible column gives exactly one updated row.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-0000000000a1', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a',
       ((ws + 2)::timestamp + interval '18 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 2)::timestamp + interval '22 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
UPDATE shifts SET notes = 'Bring a jacket' WHERE id = '5c300000-0000-0000-0000-0000000000a1';
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-0000000000a1' AND change_type = 'updated'), 1,
  'a notes change gives one updated row');
UPDATE shifts SET position = 'Host' WHERE id = '5c300000-0000-0000-0000-0000000000a1';
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-0000000000a1' AND change_type = 'updated'), 2,
  'a position change gives one updated row');
UPDATE shifts SET break_duration = 30 WHERE id = '5c300000-0000-0000-0000-0000000000a1';
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-0000000000a1' AND change_type = 'updated'), 3,
  'a break change gives one updated row');
UPDATE shifts SET status = 'cancelled' WHERE id = '5c300000-0000-0000-0000-0000000000a1';
SELECT is((SELECT count(*)::int FROM schedule_change_logs
           WHERE shift_id = '5c300000-0000-0000-0000-0000000000a1' AND change_type = 'updated'), 4,
  'a move to cancelled gives one updated row');

-- (b) An inactive employee gets no pair.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-0000000000b1', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-0000000000e1',
       ((ws + 6)::timestamp + interval '6 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 6)::timestamp + interval '8 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
SELECT ok(NOT EXISTS (SELECT 1 FROM schedule_change_recipients('5c100000-0000-0000-0000-000000000001', NULL, NULL, NULL)
                      WHERE employee_id = '5c200000-0000-0000-0000-0000000000e1'),
  'an inactive employee gets no pending pair');

-- (c)-(e) The states, the deferral refund, and the attempt limit.
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-0000000000c1', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000b',
       ((ws + 6)::timestamp + interval '10 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 6)::timestamp + interval '14 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
SET LOCAL role TO service_role;
CREATE TEMP TABLE claim16 AS
SELECT * FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', (SELECT ws + 6 FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL);
GRANT SELECT ON claim16 TO authenticated;
SET LOCAL role TO postgres;
SELECT is((SELECT count(*)::int FROM claim16 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b'), 1, 'the claim takes the new published shift');
SET LOCAL role TO authenticated;
SELECT is((SELECT state FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', (SELECT ws + 6 FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE notification_id = (SELECT notification_id FROM claim16 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b')), 'sending',
  'a fresh claim reads as sending');
SET LOCAL role TO service_role;
SELECT ok(mark_schedule_notification((SELECT notification_id FROM claim16 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b'),
          'deferred', ARRAY[]::text[], 'send budget exhausted'),
  'the claimed row can be deferred');
SET LOCAL role TO postgres;
SELECT is((SELECT status || ':' || attempts FROM schedule_notifications
           WHERE id = (SELECT notification_id FROM claim16 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b')), 'failed:0',
  'a deferral stores failed and gives the attempt back');
UPDATE schedule_notifications SET uncertain = true
WHERE id = (SELECT notification_id FROM claim16 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b');
SET LOCAL role TO authenticated;
SELECT is((SELECT state FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', (SELECT ws + 6 FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE notification_id = (SELECT notification_id FROM claim16 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b')), 'retrying',
  'an uncertain failure inside the window reads as retrying');
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET uncertain = false, attempts = 5
WHERE id = (SELECT notification_id FROM claim16 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b');
SET LOCAL role TO service_role;
SELECT ok(NOT EXISTS (SELECT 1 FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', (SELECT ws + 6 FROM cfg), (SELECT ws + 6 FROM cfg), 'publish', NULL, NULL)
                      WHERE notification_id = (SELECT notification_id FROM claim16 WHERE employee_id = '5c200000-0000-0000-0000-00000000000b')),
  'a row with 5 clean failures is not taken back');

-- (f) The deploy gap: a change that an old notifier sent gets no pair.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-0000000000f1', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a',
       ((ws + 1)::timestamp + interval '18 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 1)::timestamp + interval '20 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
UPDATE schedule_change_logs SET notified_at = now()
WHERE shift_id = '5c300000-0000-0000-0000-0000000000f1';
SELECT ok(NOT EXISTS (SELECT 1 FROM schedule_change_recipients('5c100000-0000-0000-0000-000000000001', NULL, NULL, NULL) r
                      JOIN schedule_change_logs l ON l.id = r.change_log_id
                      WHERE l.shift_id = '5c300000-0000-0000-0000-0000000000f1'),
  'a change that the old shift notifier stamped gets no pair');
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-0000000000f2', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000b',
       ((ws + 1)::timestamp + interval '6 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 1)::timestamp + interval '9 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
INSERT INTO schedule_publications (id, restaurant_id, week_start_date, week_end_date, published_by, published_at, shift_count, notification_sent)
SELECT '5c400000-0000-0000-0000-0000000000f2', '5c100000-0000-0000-0000-000000000001', ws, ws + 6, '5c000000-0000-0000-0000-000000000001', now(), 1, true
FROM cfg;
-- The old publish stamp does not prove that this employee got a message
-- (the old notifier set it after one send), so the pair stays: a duplicate
-- is the accepted risk, not a missed notification.
SELECT ok(EXISTS (SELECT 1 FROM schedule_change_recipients('5c100000-0000-0000-0000-000000000001', NULL, NULL, NULL) r
                  JOIN schedule_change_logs l ON l.id = r.change_log_id
                  WHERE l.shift_id = '5c300000-0000-0000-0000-0000000000f2'),
  'an old publish stamp (no ledger row) does not hide a change');
INSERT INTO schedule_notifications (restaurant_id, employee_id, source, publication_id, status)
VALUES ('5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000b', 'publish', '5c400000-0000-0000-0000-0000000000f2', 'sent');
SELECT ok(EXISTS (SELECT 1 FROM schedule_change_recipients('5c100000-0000-0000-0000-000000000001', NULL, NULL, NULL) r
                  JOIN schedule_change_logs l ON l.id = r.change_log_id
                  WHERE l.shift_id = '5c300000-0000-0000-0000-0000000000f2'),
  'a publication of the new notifier (with a ledger row) does not hide a change');

-- (g) The template cascade row: one entry in the change log.
UPDATE shifts SET end_time = end_time + interval '1 hour' WHERE id = '5c300000-0000-0000-0000-0000000000c1';
INSERT INTO schedule_change_logs (restaurant_id, shift_id, employee_id, change_type, changed_by, changed_at, before_data, after_data, reason, cascade_batch_id)
SELECT restaurant_id, shift_id, employee_id, 'updated', changed_by, changed_at, before_data, after_data, 'Template hours cascade', gen_random_uuid()
FROM schedule_change_logs
WHERE shift_id = '5c300000-0000-0000-0000-0000000000c1' AND change_type = 'updated';
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws + 6 FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE shift_id = '5c300000-0000-0000-0000-0000000000c1' AND change_type = 'updated'), 1,
  'the cascade row and the trigger row show as one change');
SELECT is((SELECT reason FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws + 6 FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE shift_id = '5c300000-0000-0000-0000-0000000000c1' AND change_type = 'updated'), 'Template hours cascade',
  'the change log keeps the tagged cascade row');

-- (h) A client cannot insert a change log.
SELECT throws_ok($$
  INSERT INTO schedule_change_logs (restaurant_id, change_type, changed_by, before_data)
  VALUES ('5c100000-0000-0000-0000-000000000001', 'deleted', '5c000000-0000-0000-0000-000000000001',
          jsonb_build_object('employee_id', '5c200000-0000-0000-0000-00000000000a', 'is_published', true))
$$, '42501', NULL, 'a client INSERT into schedule_change_logs is refused');

-- (i) A rebuilt pair keeps its attempt count; a new pair starts at 1.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published) VALUES
  ('5c300000-0000-0000-0000-0000000000d1', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a',
   ((SELECT ws + 5 FROM cfg)::timestamp + interval '9 hours') AT TIME ZONE 'America/Chicago',
   ((SELECT ws + 5 FROM cfg)::timestamp + interval '12 hours') AT TIME ZONE 'America/Chicago', 'Server', true),
  ('5c300000-0000-0000-0000-0000000000d2', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a',
   ((SELECT ws + 5 FROM cfg)::timestamp + interval '14 hours') AT TIME ZONE 'America/Chicago',
   ((SELECT ws + 5 FROM cfg)::timestamp + interval '17 hours') AT TIME ZONE 'America/Chicago', 'Server', true);
UPDATE schedule_change_logs SET changed_at = changed_at - interval '2 minutes'
WHERE shift_id IN ('5c300000-0000-0000-0000-0000000000d1', '5c300000-0000-0000-0000-0000000000d2');
SET LOCAL role TO service_role;
CREATE TEMP TABLE claim16i AS
SELECT * FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', (SELECT ws + 5 FROM cfg), (SELECT ws + 5 FROM cfg), 'publish', NULL, NULL);
GRANT SELECT ON claim16i TO authenticated, service_role;
SET LOCAL role TO postgres;
SELECT is((SELECT cardinality(change_log_ids) FROM claim16i WHERE employee_id = '5c200000-0000-0000-0000-00000000000a'), 2,
  'one row holds both new shifts of Ana');
UPDATE schedule_notifications SET status = 'failed', uncertain = false, attempts = 4
WHERE id = (SELECT notification_id FROM claim16i WHERE employee_id = '5c200000-0000-0000-0000-00000000000a');
-- A newer row for d1 makes its first pair void; d2 stays eligible.
UPDATE shifts SET end_time = end_time + interval '30 minutes' WHERE id = '5c300000-0000-0000-0000-0000000000d1';
SET LOCAL role TO service_role;
CREATE TEMP TABLE claim16j AS
SELECT * FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', (SELECT ws + 5 FROM cfg), (SELECT ws + 5 FROM cfg), 'publish', NULL, NULL);
GRANT SELECT ON claim16j TO authenticated, service_role;
SET LOCAL role TO postgres;
SELECT ok(NOT EXISTS (SELECT 1 FROM schedule_notifications WHERE id = (SELECT notification_id FROM claim16i WHERE employee_id = '5c200000-0000-0000-0000-00000000000a')),
  'the row with a void pair is deleted');
SELECT is((SELECT array_agg(n.attempts ORDER BY n.attempts) FROM schedule_notifications n
           JOIN claim16j c ON c.notification_id = n.id WHERE c.employee_id = '5c200000-0000-0000-0000-00000000000a'),
          ARRAY[1, 5],
  'the rebuilt pair keeps 4 + 1 attempts, and the new change starts at 1');

-- ============================================================
-- 17. Hardening review 2: RLS positive control, the claim windows at the
--     10 and 60 minute limits, and the mark fence
-- ============================================================
-- RLS: the owner of R1 sees the ledger rows of R1 in both tables; staff and
-- the owner of R2 see none.
SET LOCAL role TO postgres;
SELECT policies_are('public', 'schedule_notifications', ARRAY['Schedule viewers can read notifications', 'tax_preparer_no_access'],
  'schedule_notifications has only the viewer SELECT policy');
SELECT policies_are('public', 'schedule_notification_changes', ARRAY['Schedule viewers can read notification changes', 'tax_preparer_no_access'],
  'schedule_notification_changes has only the viewer SELECT policy');
SET LOCAL role TO authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"5c000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT ok((SELECT count(*) FROM schedule_notifications WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001') > 0,
  'the owner reads the notification rows of the restaurant');
SELECT ok((SELECT count(*) FROM schedule_notification_changes WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001') > 0,
  'the owner reads the notification links of the restaurant');
SELECT set_config('request.jwt.claims', '{"sub":"5c000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM schedule_notification_changes WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001'), 0,
  'RLS hides notification links from a staff member');
SELECT set_config('request.jwt.claims', '{"sub":"5c000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM schedule_notification_changes WHERE restaurant_id = '5c100000-0000-0000-0000-000000000001'), 0,
  'RLS hides notification links across tenants');
SELECT set_config('request.jwt.claims', '{"sub":"5c000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- One published shift, claimed by its change id (a scope of its own).
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-0000000000e7', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000b',
       ((ws + 3)::timestamp + interval '20 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 3)::timestamp + interval '23 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
CREATE TEMP TABLE r17 AS
SELECT id AS cid FROM schedule_change_logs
WHERE shift_id = '5c300000-0000-0000-0000-0000000000e7' AND change_type = 'published';
GRANT SELECT ON r17 TO service_role;
SET LOCAL role TO service_role;
CREATE TEMP TABLE claim17 AS
SELECT * FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT cid FROM r17));
GRANT SELECT ON claim17 TO service_role;
SELECT is((SELECT attempt FROM claim17), 1, 'a new claim returns attempt 1');

-- The mark fence: a mark with another attempt does not match.
SELECT ok(NOT mark_schedule_notification((SELECT notification_id FROM claim17), 'sent', ARRAY['email'], NULL, false, 2),
  'a mark with a stale attempt number changes nothing');
SELECT ok(mark_schedule_notification((SELECT notification_id FROM claim17), 'failed', ARRAY[]::text[], 'rejected', false, 1),
  'a mark with the attempt of the claim matches');

-- A live claim (5 and 9 minutes old) is not taken back; 11 minutes is.
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET status = 'claimed', claimed_at = now() - interval '5 minutes', created_at = now() - interval '20 minutes'
WHERE id = (SELECT notification_id FROM claim17);
SET LOCAL role TO service_role;
SELECT ok(NOT EXISTS (SELECT 1 FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT cid FROM r17))),
  'a claim 5 minutes old is not taken back');
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET claimed_at = now() - interval '9 minutes' WHERE id = (SELECT notification_id FROM claim17);
SET LOCAL role TO service_role;
SELECT ok(NOT EXISTS (SELECT 1 FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT cid FROM r17))),
  'a claim 9 minutes old is not taken back');
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET claimed_at = now() - interval '11 minutes' WHERE id = (SELECT notification_id FROM claim17);
SET LOCAL role TO service_role;
SELECT ok(EXISTS (SELECT 1 FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT cid FROM r17))
                  WHERE notification_id = (SELECT notification_id FROM claim17) AND reclaimed),
  'a claim 11 minutes old is taken back');

-- An uncertain failure is taken back at 30 and 59 minutes, not at 61.
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET status = 'failed', uncertain = true, created_at = now() - interval '30 minutes'
WHERE id = (SELECT notification_id FROM claim17);
SET LOCAL role TO service_role;
SELECT ok(EXISTS (SELECT 1 FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT cid FROM r17))
                  WHERE notification_id = (SELECT notification_id FROM claim17)),
  'an uncertain failure 30 minutes old is taken back');
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET status = 'failed', created_at = now() - interval '59 minutes'
WHERE id = (SELECT notification_id FROM claim17);
SET LOCAL role TO service_role;
SELECT ok(EXISTS (SELECT 1 FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT cid FROM r17))
                  WHERE notification_id = (SELECT notification_id FROM claim17)),
  'an uncertain failure 59 minutes old is taken back');
SET LOCAL role TO postgres;
UPDATE schedule_notifications SET status = 'failed', created_at = now() - interval '61 minutes'
WHERE id = (SELECT notification_id FROM claim17);
SET LOCAL role TO service_role;
-- The claim is scoped to this change, so it must give no row at all: a row
-- under a new id would send the change again under a new key.
SELECT ok(NOT EXISTS (SELECT 1 FROM claim_schedule_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT cid FROM r17))),
  'an uncertain failure 61 minutes old is not taken back (in_doubt), not even under a new id');


-- ============================================================
-- 18. CodeRabbit on 687a207: a quiet cancel after a later edit, the
--     deploy-gap stamp and removals, and two edits in one transaction
-- ============================================================
-- (a) Cancel a published shift with no notification, then edit its notes.
-- The test runs in one transaction, so changed_at is set by hand to order
-- the rows.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-000000001801', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a',
       ((ws + 5)::timestamp + interval '9 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 5)::timestamp + interval '13 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
UPDATE schedule_change_logs SET changed_at = now() - interval '3 minutes'
WHERE shift_id = '5c300000-0000-0000-0000-000000001801';
UPDATE shifts SET status = 'cancelled' WHERE id = '5c300000-0000-0000-0000-000000001801';
CREATE TEMP TABLE r18 AS
SELECT
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000001801'
     AND change_type = 'published') AS published_id,
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000001801'
     AND change_type = 'updated' AND after_data->>'status' = 'cancelled') AS cancel_id;
GRANT SELECT ON r18 TO service_role, authenticated;
UPDATE schedule_change_logs SET changed_at = now() - interval '2 minutes' WHERE id = (SELECT cancel_id FROM r18);
UPDATE shifts SET notes = 'see the manager' WHERE id = '5c300000-0000-0000-0000-000000001801';
SET LOCAL role TO authenticated;
SELECT ok(EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
                  WHERE change_log_id = (SELECT cancel_id FROM r18)
                    AND employee_id = '5c200000-0000-0000-0000-00000000000a'),
  'a quiet cancel stays pending after a later notes edit');
SELECT ok(NOT EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
                      WHERE change_log_id = (SELECT published_id FROM r18)),
  'the older publish row is still void after the later rows');
-- Restore the shift: the cancel row is void again, so no stale removal goes out.
SET LOCAL role TO postgres;
UPDATE shifts SET status = 'scheduled' WHERE id = '5c300000-0000-0000-0000-000000001801';
UPDATE schedule_change_logs SET changed_at = now() + interval '1 minute'
WHERE shift_id = '5c300000-0000-0000-0000-000000001801' AND change_type = 'updated'
  AND before_data->>'status' = 'cancelled' AND after_data->>'status' = 'scheduled';
SET LOCAL role TO authenticated;
SELECT ok(NOT EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
                      WHERE change_log_id = (SELECT cancel_id FROM r18)),
  'the cancel row is void once the shift is restored');

-- (b) The deploy gap: a publication stamped by the old notifier, with no
-- ledger row. The stamp hides neither a removal (the old notifier did not
-- reach an employee who lost a shift) nor a current shift (the old notifier
-- set the stamp after one send, so a failed send can hide behind it).
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT x.id, '5c100000-0000-0000-0000-000000000001', x.emp,
       ((ws + 15)::timestamp + interval '9 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 15)::timestamp + interval '13 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg, (VALUES ('5c300000-0000-0000-0000-000000001802'::uuid, '5c200000-0000-0000-0000-00000000000b'::uuid),
                  ('5c300000-0000-0000-0000-000000001803'::uuid, '5c200000-0000-0000-0000-00000000000a'::uuid)) AS x(id, emp);
DELETE FROM shifts WHERE id = '5c300000-0000-0000-0000-000000001802';
INSERT INTO schedule_publications (restaurant_id, week_start_date, week_end_date, published_by, published_at, notification_sent)
SELECT '5c100000-0000-0000-0000-000000000001', ws + 14, ws + 20, '5c000000-0000-0000-0000-000000000001', now(), true
FROM cfg;
SET LOCAL role TO authenticated;
SELECT ok(EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', (SELECT ws + 14 FROM cfg), (SELECT ws + 20 FROM cfg))
                  WHERE employee_id = '5c200000-0000-0000-0000-00000000000b' AND change_type = 'deleted'),
  'a legacy publication stamp does not hide a removal');
SELECT ok(EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', (SELECT ws + 14 FROM cfg), (SELECT ws + 20 FROM cfg))
                  WHERE employee_id = '5c200000-0000-0000-0000-00000000000a'),
  'a legacy publication stamp does not hide a current shift');

-- (c) Two edits of one shift in one transaction share changed_at. The log
-- keeps both, because their after snapshots differ.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-000000001804', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000b',
       ((ws + 6)::timestamp + interval '9 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 6)::timestamp + interval '13 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
UPDATE shifts SET notes = 'first edit' WHERE id = '5c300000-0000-0000-0000-000000001804';
UPDATE shifts SET position = 'Host' WHERE id = '5c300000-0000-0000-0000-000000001804';
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE shift_id = '5c300000-0000-0000-0000-000000001804' AND change_type = 'updated'), 2,
  'two edits of one shift in one transaction stay two rows in the log');
-- A repeated snapshot: notes A -> B -> C -> B in one transaction. The first
-- and the third rows have the same after snapshot and changed_at, but no
-- cascade tag, so the log keeps all three.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published, notes)
SELECT '5c300000-0000-0000-0000-000000001805', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a',
       ((ws + 6)::timestamp + interval '14 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 6)::timestamp + interval '18 hours') AT TIME ZONE 'America/Chicago', 'Server', true, 'A'
FROM cfg;
UPDATE shifts SET notes = 'B' WHERE id = '5c300000-0000-0000-0000-000000001805';
UPDATE shifts SET notes = 'C' WHERE id = '5c300000-0000-0000-0000-000000001805';
UPDATE shifts SET notes = 'B' WHERE id = '5c300000-0000-0000-0000-000000001805';
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE shift_id = '5c300000-0000-0000-0000-000000001805' AND change_type = 'updated'), 3,
  'a repeated snapshot with no cascade tag stays three rows in the log');
-- A cascade pair next to a repeated snapshot: hours A -> B -> A -> B in one
-- transaction, and one tagged cascade row for the last B. The tagged row
-- takes one untagged B; the other untagged B and the A stay apart.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-000000001806', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000b',
       ((ws + 5)::timestamp + interval '14 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 5)::timestamp + interval '18 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
UPDATE shifts SET end_time = end_time + interval '1 hour' WHERE id = '5c300000-0000-0000-0000-000000001806';
UPDATE shifts SET end_time = end_time - interval '1 hour' WHERE id = '5c300000-0000-0000-0000-000000001806';
UPDATE shifts SET end_time = end_time + interval '1 hour' WHERE id = '5c300000-0000-0000-0000-000000001806';
INSERT INTO schedule_change_logs (restaurant_id, shift_id, employee_id, change_type, changed_by, changed_at, before_data, after_data, reason, cascade_batch_id)
SELECT restaurant_id, shift_id, employee_id, 'updated', changed_by, changed_at, before_data, after_data, 'Template hours cascade', gen_random_uuid()
FROM schedule_change_logs
WHERE shift_id = '5c300000-0000-0000-0000-000000001806' AND change_type = 'updated'
  AND (after_data->>'end_time')::timestamptz > (before_data->>'end_time')::timestamptz
ORDER BY id
LIMIT 1;
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE shift_id = '5c300000-0000-0000-0000-000000001806' AND change_type = 'updated'), 3,
  'a cascade row pairs with one trigger row only: A -> B -> A -> B stays three rows');

-- The pair must be the right one: hours A -> B (the cascade), then B -> C,
-- then C -> B, in one transaction. The two B rows have the same after
-- snapshot but different before snapshots. The tagged row must pair with
-- the A -> B trigger row, so the log shows A -> B, B -> C, and C -> B, and a
-- notification of the C -> B row stays under the C -> B entry.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-000000001807', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a',
       ((ws + 4)::timestamp + interval '14 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 4)::timestamp + interval '18 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
UPDATE shifts SET end_time = end_time + interval '1 hour' WHERE id = '5c300000-0000-0000-0000-000000001807';
UPDATE shifts SET end_time = end_time + interval '1 hour' WHERE id = '5c300000-0000-0000-0000-000000001807';
UPDATE shifts SET end_time = end_time - interval '1 hour' WHERE id = '5c300000-0000-0000-0000-000000001807';
CREATE TEMP TABLE r18d AS
SELECT
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000001807' AND change_type = 'updated'
     AND (after_data->>'end_time')::timestamptz - (before_data->>'end_time')::timestamptz = interval '1 hour'
     AND (before_data->>'end_time')::timestamptz = (before_data->>'start_time')::timestamptz + interval '4 hours') AS ab_id,
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000001807' AND change_type = 'updated'
     AND (after_data->>'end_time')::timestamptz < (before_data->>'end_time')::timestamptz) AS cb_id,
  NULL::uuid AS tag_id;
GRANT SELECT ON r18d TO authenticated;
WITH ins AS (
  INSERT INTO schedule_change_logs (restaurant_id, shift_id, employee_id, change_type, changed_by, changed_at, before_data, after_data, reason, cascade_batch_id)
  SELECT restaurant_id, shift_id, employee_id, 'updated', changed_by, changed_at, before_data, after_data, 'Template hours cascade', gen_random_uuid()
  FROM schedule_change_logs WHERE id = (SELECT ab_id FROM r18d)
  RETURNING id
)
UPDATE r18d SET tag_id = (SELECT id FROM ins);
-- A sent notification on the C -> B row.
WITH n AS (
  INSERT INTO schedule_notifications (restaurant_id, employee_id, source, status)
  VALUES ('5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a', 'shift_change', 'sent')
  RETURNING id
)
INSERT INTO schedule_notification_changes (notification_id, change_log_id, employee_id, restaurant_id)
SELECT n.id, (SELECT cb_id FROM r18d), '5c200000-0000-0000-0000-00000000000a', '5c100000-0000-0000-0000-000000000001' FROM n;
SET LOCAL role TO authenticated;
CREATE TEMP TABLE log18d AS
SELECT * FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
WHERE shift_id = '5c300000-0000-0000-0000-000000001807' AND change_type = 'updated';
SELECT ok((SELECT count(*) = 3 FROM log18d)
          AND EXISTS (SELECT 1 FROM log18d WHERE change_log_id = (SELECT tag_id FROM r18d))
          AND EXISTS (SELECT 1 FROM log18d WHERE change_log_id = (SELECT cb_id FROM r18d))
          AND NOT EXISTS (SELECT 1 FROM log18d WHERE change_log_id = (SELECT ab_id FROM r18d)),
  'the cascade row pairs with the A -> B trigger row, not with the C -> B row');
SELECT ok((SELECT jsonb_array_length(notifications) = 1 FROM log18d WHERE change_log_id = (SELECT cb_id FROM r18d))
          AND (SELECT jsonb_array_length(notifications) = 0 FROM log18d WHERE change_log_id = (SELECT tag_id FROM r18d)),
  'a notification of the C -> B row stays under the C -> B entry');

-- A stamp on the trigger row of a cascade pair shows on the merged entry.
SET LOCAL role TO postgres;
UPDATE schedule_change_logs SET notified_at = now() WHERE id = (SELECT ab_id FROM r18d);
SET LOCAL role TO authenticated;
SELECT ok((SELECT notified_at IS NOT NULL
           FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE change_log_id = (SELECT tag_id FROM r18d)),
  'a stamp on the trigger row of a cascade pair shows on the merged entry');

-- Identical transitions (hours A -> B -> A -> B, the 135 fixture): a stamp
-- on one of the two B rows shows on exactly one entry, whichever B row the
-- tagged row takes. The two B rows carry the same text and recipients.
SET LOCAL role TO postgres;
UPDATE schedule_change_logs SET notified_at = now()
WHERE id = (SELECT id FROM schedule_change_logs
            WHERE shift_id = '5c300000-0000-0000-0000-000000001806' AND change_type = 'updated'
              AND cascade_batch_id IS NULL
              AND (after_data->>'end_time')::timestamptz > (before_data->>'end_time')::timestamptz
            ORDER BY id DESC LIMIT 1);
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int
           FROM get_schedule_week_change_log('5c100000-0000-0000-0000-000000000001', (SELECT ws FROM cfg), (SELECT ws + 6 FROM cfg))
           WHERE shift_id = '5c300000-0000-0000-0000-000000001806' AND change_type = 'updated'
             AND notified_at IS NOT NULL), 1,
  'a stamp on one of two identical rows shows on exactly one entry');

-- (d) Cancel, undo, cancel again. Only the last cancel stays eligible: the
-- undo moves the shift out of the first cancel's status.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-000000001808', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000a',
       ((ws + 3)::timestamp + interval '7 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 3)::timestamp + interval '11 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
UPDATE schedule_change_logs SET changed_at = now() - interval '5 minutes' WHERE shift_id = '5c300000-0000-0000-0000-000000001808';
UPDATE shifts SET status = 'cancelled' WHERE id = '5c300000-0000-0000-0000-000000001808';
UPDATE schedule_change_logs SET changed_at = now() - interval '4 minutes'
WHERE shift_id = '5c300000-0000-0000-0000-000000001808' AND changed_at = now();
UPDATE shifts SET status = 'scheduled' WHERE id = '5c300000-0000-0000-0000-000000001808';
UPDATE schedule_change_logs SET changed_at = now() - interval '3 minutes'
WHERE shift_id = '5c300000-0000-0000-0000-000000001808' AND changed_at = now();
UPDATE shifts SET status = 'cancelled' WHERE id = '5c300000-0000-0000-0000-000000001808';
CREATE TEMP TABLE r18e AS
SELECT
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000001808'
     AND changed_at = now() - interval '4 minutes') AS first_cancel,
  (SELECT id FROM schedule_change_logs WHERE shift_id = '5c300000-0000-0000-0000-000000001808'
     AND changed_at = now() AND after_data->>'status' = 'cancelled') AS last_cancel;
GRANT SELECT ON r18e TO authenticated;
SET LOCAL role TO authenticated;
SELECT ok(NOT EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
                      WHERE change_log_id = (SELECT first_cancel FROM r18e))
          AND EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL)
                      WHERE change_log_id = (SELECT last_cancel FROM r18e)),
  'after cancel, undo, cancel, only the last cancel is pending');

-- (e) The deploy gap with a cascade pair: the old shift notifier stamped the
-- trigger row. Neither row of the pair is pending.
SET LOCAL role TO postgres;
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '5c300000-0000-0000-0000-000000001809', '5c100000-0000-0000-0000-000000000001', '5c200000-0000-0000-0000-00000000000b',
       ((ws + 2)::timestamp + interval '7 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 2)::timestamp + interval '11 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
UPDATE schedule_change_logs SET changed_at = now() - interval '5 minutes' WHERE shift_id = '5c300000-0000-0000-0000-000000001809';
UPDATE shifts SET end_time = end_time + interval '1 hour' WHERE id = '5c300000-0000-0000-0000-000000001809';
INSERT INTO schedule_change_logs (restaurant_id, shift_id, employee_id, change_type, changed_by, changed_at, before_data, after_data, reason, cascade_batch_id)
SELECT restaurant_id, shift_id, employee_id, 'updated', changed_by, changed_at, before_data, after_data, 'Template hours cascade', gen_random_uuid()
FROM schedule_change_logs
WHERE shift_id = '5c300000-0000-0000-0000-000000001809' AND change_type = 'updated';
UPDATE schedule_change_logs SET notified_at = now()
WHERE shift_id = '5c300000-0000-0000-0000-000000001809' AND change_type = 'updated' AND cascade_batch_id IS NULL;
SET LOCAL role TO authenticated;
SELECT ok(NOT EXISTS (SELECT 1 FROM get_schedule_pending_notifications('5c100000-0000-0000-0000-000000000001', NULL, NULL) p
                      JOIN schedule_change_logs l ON l.id = p.change_log_id
                      WHERE l.shift_id = '5c300000-0000-0000-0000-000000001809' AND l.change_type = 'updated'),
  'a legacy stamp on the trigger row also covers its tagged cascade row');

SELECT * FROM finish();
ROLLBACK;
