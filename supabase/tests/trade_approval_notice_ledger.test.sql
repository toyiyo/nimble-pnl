-- A shift trade approval and the notification ledger.
-- Design: docs/superpowers/specs/2027-01-01-trade-notice-ledger-and-shift-alerts-design.md
--
-- Covers the link that tradeApprovalNotice.ts reads (reviewed_at =
-- changed_at), the claim by change id, and the two results: a sent notice is
-- not claimed by a later publish, and a failed notice stays pending.
BEGIN;
SELECT plan(10);
SET LOCAL role TO postgres;

CREATE TEMP TABLE cfg AS
SELECT (CURRENT_DATE + (8 - EXTRACT(ISODOW FROM CURRENT_DATE)::int)) AS ws;
GRANT SELECT ON cfg TO authenticated, service_role;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES ('7a000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ta-owner@example.com', crypt('pw', gen_salt('bf')), now(), now(), now(), '', '', '', '');
INSERT INTO restaurants (id, name, timezone) VALUES ('7a100000-0000-0000-0000-000000000001', 'TA Chicago', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role)
VALUES ('7a000000-0000-0000-0000-000000000001', '7a100000-0000-0000-0000-000000000001', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO employees (id, restaurant_id, name, position, status) VALUES
  ('7a200000-0000-0000-0000-00000000000a', '7a100000-0000-0000-0000-000000000001', 'Ana', 'Server', 'active'),
  ('7a200000-0000-0000-0000-00000000000b', '7a100000-0000-0000-0000-000000000001', 'Ben', 'Server', 'active');

INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position, is_published)
SELECT '7a300000-0000-0000-0000-000000000001', '7a100000-0000-0000-0000-000000000001', '7a200000-0000-0000-0000-00000000000a',
       ((ws + 1)::timestamp + interval '10 hours') AT TIME ZONE 'America/Chicago',
       ((ws + 1)::timestamp + interval '16 hours') AT TIME ZONE 'America/Chicago', 'Server', true
FROM cfg;
-- Only the change of the approval is in scope.
DELETE FROM schedule_change_logs WHERE restaurant_id = '7a100000-0000-0000-0000-000000000001';

INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id, accepted_by_employee_id, status)
VALUES ('7a400000-0000-0000-0000-000000000001', '7a100000-0000-0000-0000-000000000001', '7a300000-0000-0000-0000-000000000001',
        '7a200000-0000-0000-0000-00000000000a', '7a200000-0000-0000-0000-00000000000b', 'pending_approval');

SELECT set_config('request.jwt.claims', '{"sub":"7a000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SET LOCAL role TO authenticated;
SELECT is(
  (approve_shift_trade('7a400000-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', NULL, true))->>'success',
  'true', 'the manager approves the trade');
SET LOCAL role TO postgres;

CREATE TEMP TABLE chg AS
SELECT l.id FROM schedule_change_logs l
JOIN shift_trades t ON t.offered_shift_id = l.shift_id AND t.restaurant_id = l.restaurant_id AND t.reviewed_at = l.changed_at
WHERE t.id = '7a400000-0000-0000-0000-000000000001' AND l.change_type = 'updated' AND l.tracked;
SELECT is((SELECT count(*)::int FROM chg), 1, 'reviewed_at finds the one change row of the approval');

SELECT is((SELECT count(*)::int FROM schedule_change_logs l JOIN chg USING (id)
           WHERE l.before_data->>'employee_id' = '7a200000-0000-0000-0000-00000000000a'
             AND l.after_data->>'employee_id' = '7a200000-0000-0000-0000-00000000000b'), 1,
  'the change row names the offerer before and the accepter after');

CREATE TEMP TABLE claimed AS
SELECT * FROM claim_schedule_notifications('7a100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT id FROM chg));
SELECT results_eq(
  'SELECT employee_id FROM claimed ORDER BY employee_id',
  $$VALUES ('7a200000-0000-0000-0000-00000000000a'::uuid), ('7a200000-0000-0000-0000-00000000000b'::uuid)$$,
  'the claim gives the offerer and the accepter');
SELECT is_empty(
  $$SELECT 1 FROM claim_schedule_notifications('7a100000-0000-0000-0000-000000000001', NULL, NULL, 'shift_change', NULL, (SELECT id FROM chg))$$,
  'a second call for the same trade claims nothing');

-- Ana gets the notice. The send to Ben fails.
SELECT ok(mark_schedule_notification((SELECT notification_id FROM claimed WHERE employee_id = '7a200000-0000-0000-0000-00000000000a'), 'sent', ARRAY['email'], NULL, false, 1),
  'the sent mark is recorded');
SELECT ok(mark_schedule_notification((SELECT notification_id FROM claimed WHERE employee_id = '7a200000-0000-0000-0000-00000000000b'), 'failed', '{}', 'rejected', false, 1),
  'the failed mark is recorded');

SET LOCAL role TO authenticated;
SELECT results_eq(
  $$SELECT employee_id FROM get_schedule_pending_notifications('7a100000-0000-0000-0000-000000000001', NULL, NULL)$$,
  $$VALUES ('7a200000-0000-0000-0000-00000000000b'::uuid)$$,
  'only the failed employee stays on the pending list');
SET LOCAL role TO postgres;

CREATE TEMP TABLE publish_claim AS
SELECT c.* FROM cfg, claim_schedule_notifications('7a100000-0000-0000-0000-000000000001', cfg.ws, cfg.ws + 6, 'publish') c;
SELECT results_eq('SELECT employee_id, reclaimed FROM publish_claim',
  $$VALUES ('7a200000-0000-0000-0000-00000000000b'::uuid, true)$$,
  'the next publish sends only to the failed employee');
SELECT is((SELECT notification_id FROM publish_claim), (SELECT notification_id FROM claimed WHERE employee_id = '7a200000-0000-0000-0000-00000000000b'),
  'the retry keeps the row id, which is the email key');

SELECT * FROM finish();
ROLLBACK;
