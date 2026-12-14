-- Claim and mark functions for the notification ledger. Both notifiers
-- (notify-schedule-published, notify-shift-changed) use them, for the UI and
-- for the MCP tools.
--
-- Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
-- TLA+:   specs/tla/publish-notifications/PublishNotifications.tla
--   UniqueClaim -> the advisory lock plus the UNIQUE (change, employee) link.
--   IdemKey     -> a taken-back row keeps its id and its change set.
--   RecordAfter -> mark_schedule_notification runs after the provider answers.
--
-- Reclaim rules (a row that holds a pair in scope):
--   * 'failed', provider rejected it (uncertain = false): up to 5 attempts.
--     Nothing arrived, so a resend is safe at any time.
--   * 'failed' with uncertain = true (the answer did not arrive), or
--     'claimed' older than 10 minutes (no live owner): only while the row is
--     less than 60 minutes old, inside the provider idempotency window.
-- An older uncertain or claimed row is never sent again by this function.
-- get_schedule_pending_notifications shows it as in_doubt.
--
-- `uncertain` stays true for the life of a row, once a send of it can have
-- arrived: a timeout, or a take-back of a stale claim (the old run can have
-- sent it). A later clean failure or a deferral does not clear it.

-- The return type gained `attempt` (the fence for mark). A changed OUT list
-- needs a DROP first; the statement is idempotent.
DROP FUNCTION IF EXISTS public.claim_schedule_notifications(UUID, DATE, DATE, TEXT, UUID, UUID);

CREATE OR REPLACE FUNCTION public.claim_schedule_notifications(
  p_restaurant_id UUID,
  p_from DATE,
  p_to DATE,
  p_source TEXT,
  p_publication_id UUID DEFAULT NULL,
  p_change_log_id UUID DEFAULT NULL
)
-- attempt: the attempt number of this claim. mark_schedule_notification
-- takes it back as p_attempt, so a late mark from an older run (after a
-- take-back at the end of the lease) cannot write over this run's row.
RETURNS TABLE (notification_id UUID, employee_id UUID, change_log_ids UUID[], reclaimed BOOLEAN, attempt INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row RECORD;
  v_id UUID;
  v_links INTEGER;
  v_ids UUID[];
  v_prior JSONB := '{}'::jsonb;
BEGIN
  IF p_source NOT IN ('publish', 'shift_change') THEN
    RAISE EXCEPTION 'Invalid source %', p_source USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_publication_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.schedule_publications sp
    WHERE sp.id = p_publication_id AND sp.restaurant_id = p_restaurant_id
  ) THEN
    RAISE EXCEPTION 'Publication % does not belong to restaurant %', p_publication_id, p_restaurant_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- One claimer per restaurant at a time.
  PERFORM pg_advisory_xact_lock(hashtext('schedule_notifications'), hashtext(p_restaurant_id::text));

  -- A shift-change claim also takes the sibling rows that the same
  -- transaction wrote for the same shift (one now() per transaction). The
  -- template cascade writes its own tagged row next to the trigger row; both
  -- describe one change, so they go into one message, not two.
  IF p_change_log_id IS NOT NULL THEN
    SELECT array_agg(sib.id) INTO v_ids
    FROM public.schedule_change_logs base
    JOIN public.schedule_change_logs sib
      ON sib.restaurant_id = base.restaurant_id
     AND sib.shift_id = base.shift_id
     AND sib.changed_at = base.changed_at
     AND sib.tracked
    WHERE base.id = p_change_log_id
      AND base.restaurant_id = p_restaurant_id;
    v_ids := COALESCE(v_ids, ARRAY[p_change_log_id]);
  END IF;

  -- 0. A row that the provider rejected (nothing arrived) and that now holds
  --    a void pair is deleted, so step 2 rebuilds it from the pairs that are
  --    still eligible, under a new id and key. A row that can have arrived
  --    (uncertain, or claimed) keeps its frozen set: its retry must send the
  --    same body under the same key.
  --    The row is deleted only when every eligible pair of it is in this
  --    claim's scope, so step 2 rebuilds all of them now. v_prior keeps the
  --    attempt count of each rebuilt pair (key "change_log_id:employee_id"),
  --    so the 5-attempt limit holds for those pairs, and a new pair starts
  --    at 1.
  WITH doomed AS (
    SELECT n.id, n.attempts
    FROM public.schedule_notifications n
    WHERE n.restaurant_id = p_restaurant_id
      AND n.status = 'failed'
      AND NOT n.uncertain
      AND n.attempts < 5
      AND EXISTS (
        SELECT 1 FROM public.schedule_notification_changes c
        WHERE c.notification_id = n.id
          AND NOT EXISTS (
            SELECT 1 FROM public.schedule_change_recipients(p_restaurant_id, NULL, NULL, ARRAY[c.change_log_id]) r
            WHERE r.employee_id = c.employee_id
          )
      )
      AND EXISTS (
        SELECT 1
        FROM public.schedule_notification_changes c
        JOIN public.schedule_change_recipients(p_restaurant_id, p_from, p_to, v_ids) s
          ON s.change_log_id = c.change_log_id AND s.employee_id = c.employee_id
        WHERE c.notification_id = n.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.schedule_notification_changes c
        JOIN public.schedule_change_recipients(p_restaurant_id, NULL, NULL, ARRAY[c.change_log_id]) e
          ON e.employee_id = c.employee_id
        WHERE c.notification_id = n.id
          AND NOT EXISTS (
            SELECT 1 FROM public.schedule_change_recipients(p_restaurant_id, p_from, p_to, v_ids) s
            WHERE s.change_log_id = c.change_log_id AND s.employee_id = c.employee_id
          )
      )
  ),
  prior AS (
    SELECT c.change_log_id, c.employee_id, d.attempts
    FROM public.schedule_notification_changes c
    JOIN doomed d ON d.id = c.notification_id
  ),
  gone AS (
    DELETE FROM public.schedule_notifications n
    USING doomed d
    WHERE n.id = d.id
    RETURNING n.id
  )
  SELECT COALESCE(jsonb_object_agg(p.change_log_id::text || ':' || p.employee_id::text, p.attempts), '{}'::jsonb)
  INTO v_prior
  FROM prior p;

  -- 1. Take back eligible rows that hold a pair in scope. Same id, same set.
  FOR v_row IN
    UPDATE public.schedule_notifications n
    SET status = 'claimed',
        claimed_at = now(),
        attempts = n.attempts + 1,
        uncertain = n.uncertain OR n.status = 'claimed',
        last_error = NULL
    WHERE n.restaurant_id = p_restaurant_id
      AND (
        (n.status = 'failed' AND NOT n.uncertain AND n.attempts < 5)
        OR (n.status = 'failed' AND n.uncertain AND n.created_at >= now() - interval '60 minutes')
        OR (n.status = 'claimed'
            AND n.claimed_at < now() - interval '10 minutes'
            AND n.created_at >= now() - interval '60 minutes')
      )
      AND EXISTS (
        SELECT 1
        FROM public.schedule_notification_changes c
        JOIN public.schedule_change_recipients(p_restaurant_id, p_from, p_to, v_ids) s
          ON s.change_log_id = c.change_log_id AND s.employee_id = c.employee_id
        WHERE c.notification_id = n.id
      )
    RETURNING n.id, n.employee_id, n.attempts
  LOOP
    notification_id := v_row.id;
    employee_id := v_row.employee_id;
    reclaimed := true;
    attempt := v_row.attempts;
    SELECT array_agg(c.change_log_id ORDER BY c.change_log_id) INTO change_log_ids
    FROM public.schedule_notification_changes c WHERE c.notification_id = v_row.id;
    RETURN NEXT;
  END LOOP;

  -- 2. New rows for free pairs, one row per employee and prior attempt
  --    count. Normally that is one row per employee. A pair rebuilt by step 0
  --    keeps its count, so it goes into its own row and a new pair starts at 1.
  FOR v_row IN
    SELECT x.emp, x.prior, array_agg(x.cid ORDER BY x.cid) AS ids
    FROM (
      SELECT s.employee_id AS emp, s.change_log_id AS cid,
             COALESCE((v_prior ->> (s.change_log_id::text || ':' || s.employee_id::text))::int, 0) AS prior
      FROM public.schedule_change_recipients(p_restaurant_id, p_from, p_to, v_ids) s
      WHERE NOT EXISTS (
        SELECT 1 FROM public.schedule_notification_changes c
        WHERE c.change_log_id = s.change_log_id AND c.employee_id = s.employee_id
      )
    ) x
    GROUP BY x.emp, x.prior
  LOOP
    INSERT INTO public.schedule_notifications (restaurant_id, employee_id, source, publication_id, attempts)
    VALUES (p_restaurant_id, v_row.emp, p_source, p_publication_id, v_row.prior + 1)
    RETURNING id INTO v_id;

    INSERT INTO public.schedule_notification_changes (notification_id, change_log_id, employee_id, restaurant_id)
    SELECT v_id, unnest(v_row.ids), v_row.emp, p_restaurant_id
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_links = ROW_COUNT;

    IF v_links = 0 THEN
      DELETE FROM public.schedule_notifications WHERE id = v_id;
      CONTINUE;
    END IF;

    notification_id := v_id;
    employee_id := v_row.emp;
    reclaimed := false;
    attempt := v_row.prior + 1;
    SELECT array_agg(c.change_log_id ORDER BY c.change_log_id) INTO change_log_ids
    FROM public.schedule_notification_changes c WHERE c.notification_id = v_id;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_schedule_notifications(UUID, DATE, DATE, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_schedule_notifications(UUID, DATE, DATE, TEXT, UUID, UUID) TO service_role;

-- p_status:
--   sent     - a channel went out;
--   skipped  - the changes cancel out, so nothing to tell;
--   failed   - no channel went out (p_uncertain = true for a timeout);
--   deferred - not tried (the send budget ran out). Stored as 'failed' and
--              the attempt is given back, so the next claim retries it.
-- p_attempt: the attempt that the claim returned. With it, the mark only
-- matches the claim of this run. Null skips the fence (tests, old callers).
DROP FUNCTION IF EXISTS public.mark_schedule_notification(UUID, TEXT, TEXT[], TEXT, BOOLEAN);

CREATE OR REPLACE FUNCTION public.mark_schedule_notification(
  p_id UUID,
  p_status TEXT,
  p_channels TEXT[] DEFAULT '{}',
  p_error TEXT DEFAULT NULL,
  p_uncertain BOOLEAN DEFAULT false,
  p_attempt INTEGER DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_status NOT IN ('sent', 'skipped', 'failed', 'deferred') THEN
    RAISE EXCEPTION 'Invalid status %', p_status USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE public.schedule_notifications
  SET status = CASE WHEN p_status = 'deferred' THEN 'failed' ELSE p_status END,
      uncertain = uncertain OR (p_status = 'failed' AND COALESCE(p_uncertain, false)),
      attempts = CASE WHEN p_status = 'deferred' THEN GREATEST(attempts - 1, 0) ELSE attempts END,
      channels = COALESCE(p_channels, '{}'),
      last_error = LEFT(p_error, 500),
      sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE NULL END
  WHERE id = p_id AND status = 'claimed'
    AND (p_attempt IS NULL OR attempts = p_attempt);

  RETURN FOUND;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mark_schedule_notification(UUID, TEXT, TEXT[], TEXT, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_schedule_notification(UUID, TEXT, TEXT[], TEXT, BOOLEAN, INTEGER) TO service_role;
