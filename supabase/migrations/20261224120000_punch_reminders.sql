-- Punch reminders: tables, rules, claim, health check and cron job.
-- Spec: docs/superpowers/specs/2026-12-24-punch-reminders-design.md, sections 4, 6.1, 6.2 and 6.3.
--
-- Contents:
--   1. punch_reminders: the ledger. One row for each shift, employee and kind.
--   2. feature_releases: the release mode of a feature (off, record, on).
--   3. feature_release_mode(): reads the release mode.
--   4. punch_reminder_due(): the only place that holds the section 4 rules.
--   5. get_punch_reminder_candidates(): the due rows that have no ledger row.
--   6. claim_punch_reminder() and finish_punch_reminder(): write the ledger.
--   7. get_punch_reminder_managers(): the recipients of the manager message.
--   8. punch_reminder_health(): the answer of the health endpoint.
--   9. Two new types in the notification_channel_settings CHECK constraint.
--  10. dispatch_punch_reminders() and its cron job.

-- ============================================================================
-- 1. punch_reminders
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.punch_reminders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  shift_id      uuid NOT NULL REFERENCES public.shifts(id) ON DELETE CASCADE,
  employee_id   uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('clock_in_employee', 'clock_in_manager', 'clock_out_employee')),
  mode          text NOT NULL CHECK (mode IN ('record', 'on')),
  due_at        timestamptz NOT NULL,
  claimed_at    timestamptz NOT NULL DEFAULT now(),
  outcome       text NOT NULL DEFAULT 'claimed'
                CHECK (outcome IN ('claimed', 'recorded', 'sent', 'no_channel', 'failed', 'held')),
  finished_at   timestamptz,
  UNIQUE (shift_id, employee_id, kind)
);

COMMENT ON TABLE public.punch_reminders IS
  'Ledger of punch reminders. The unique key gives one message at most for each shift, employee and kind. Only service_role reads or writes it.';

CREATE INDEX IF NOT EXISTS idx_punch_reminders_restaurant_due
  ON public.punch_reminders (restaurant_id, due_at);
CREATE INDEX IF NOT EXISTS idx_punch_reminders_employee
  ON public.punch_reminders (employee_id);
CREATE INDEX IF NOT EXISTS idx_punch_reminders_claimed_at
  ON public.punch_reminders (claimed_at);

ALTER TABLE public.punch_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.punch_reminders FROM anon, authenticated;
GRANT ALL ON public.punch_reminders TO service_role;

-- ============================================================================
-- 2. feature_releases
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.feature_releases (
  feature_key   text NOT NULL,
  restaurant_id uuid REFERENCES public.restaurants(id) ON DELETE CASCADE,
  mode          text NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'record', 'on')),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.feature_releases IS
  'Release mode of a feature. A null restaurant_id applies to all restaurants. A restaurant row wins. No row means off.';

-- NULL values are not equal in a unique index. Thus two indexes are necessary.
CREATE UNIQUE INDEX IF NOT EXISTS uq_feature_releases_restaurant
  ON public.feature_releases (feature_key, restaurant_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_feature_releases_all
  ON public.feature_releases (feature_key) WHERE restaurant_id IS NULL;

ALTER TABLE public.feature_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.feature_releases FROM anon, authenticated;
GRANT ALL ON public.feature_releases TO service_role;

-- ============================================================================
-- 3. feature_release_mode
-- ============================================================================
CREATE OR REPLACE FUNCTION public.feature_release_mode(p_key text, p_restaurant_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT f.mode FROM public.feature_releases f
      WHERE f.feature_key = p_key AND f.restaurant_id = p_restaurant_id),
    (SELECT f.mode FROM public.feature_releases f
      WHERE f.feature_key = p_key AND f.restaurant_id IS NULL),
    'off');
$$;

COMMENT ON FUNCTION public.feature_release_mode(text, uuid) IS
  'Release mode of a feature for one restaurant: off, record or on.';
REVOKE EXECUTE ON FUNCTION public.feature_release_mode(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.feature_release_mode(text, uuid) TO service_role;

-- The rules read the last clock-in of each candidate. A plain CREATE INDEX is
-- safe: production has 5,486 rows (2,112 kB) in time_punches.
CREATE INDEX IF NOT EXISTS idx_time_punches_employee_restaurant_type_time
  ON public.time_punches (employee_id, restaurant_id, punch_type, punch_time DESC);

-- ============================================================================
-- 4. punch_reminder_due
-- ============================================================================
-- The function gives the reminders that are due at p_now. It does not read the
-- ledger or the release mode.
--
-- It sees only the punches with created_at <= p_punch_cutoff. NULL means p_now,
-- so a run for a past moment gives the result of that moment. The claim gives
-- 'infinity': a punch can arrive after the worker took p_now.
-- It does not filter on punch_time, because the clock of a kiosk can be ahead
-- of the server.
--
-- The scan reads the shifts that start in the 26 hours before p_now.
-- DROP the form with two parameters, so that no call can be ambiguous.
DROP FUNCTION IF EXISTS public.punch_reminder_due(timestamptz, uuid);
CREATE OR REPLACE FUNCTION public.punch_reminder_due(
  p_now          timestamptz,
  p_shift_id     uuid DEFAULT NULL,
  p_punch_cutoff timestamptz DEFAULT NULL
)
RETURNS TABLE (
  shift_id           uuid,
  restaurant_id      uuid,
  restaurant_name    text,
  employee_id        uuid,
  employee_name      text,
  employee_user_id   uuid,
  employee_email     text,
  kind               text,
  due_at             timestamptz,
  start_time         timestamptz,
  end_time           timestamptz,
  timezone           text,
  has_old_open_punch boolean
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH candidate AS (
    SELECT s.id AS shift_id, s.restaurant_id, r.name AS restaurant_name,
           s.employee_id, e.name AS employee_name, e.user_id AS employee_user_id,
           e.email AS employee_email, s.start_time, s.end_time,
           public.safe_restaurant_tz(r.timezone) AS tz
    FROM public.shifts s
    JOIN public.restaurants r ON r.id = s.restaurant_id
    JOIN public.employees e ON e.id = s.employee_id AND e.restaurant_id = s.restaurant_id
    WHERE s.start_time > p_now - interval '26 hours'
      AND s.start_time <= p_now - interval '5 minutes'
      AND (p_shift_id IS NULL OR s.id = p_shift_id)
      AND s.is_published
      AND s.status IN ('scheduled', 'confirmed')
      AND e.is_active
      AND NOT EXISTS (
        SELECT 1 FROM public.time_off_requests t
        WHERE t.employee_id = s.employee_id
          AND t.restaurant_id = s.restaurant_id
          AND t.status = 'approved'
          AND (s.start_time AT TIME ZONE public.safe_restaurant_tz(r.timezone))::date
              BETWEEN t.start_date AND t.end_date
      )
  ),
  punched AS (
    -- The last clock-in of the employee. It is open when no clock-out follows it.
    SELECT c.*, ci.punch_time AS last_clock_in,
           ci.punch_time IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM public.time_punches o
             WHERE o.employee_id = c.employee_id
               AND o.restaurant_id = c.restaurant_id
               AND o.punch_type = 'clock_out'
               AND o.punch_time >= ci.punch_time
               AND o.created_at <= COALESCE(p_punch_cutoff, p_now)
           ) AS is_open
    FROM candidate c
    LEFT JOIN LATERAL (
      SELECT i.punch_time FROM public.time_punches i
      WHERE i.employee_id = c.employee_id
        AND i.restaurant_id = c.restaurant_id
        AND i.punch_type = 'clock_in'
        AND i.created_at <= COALESCE(p_punch_cutoff, p_now)
      ORDER BY i.punch_time DESC
      LIMIT 1
    ) ci ON true
  ),
  judged AS (
    -- An open punch is old when a published shift after the clock-in ended,
    -- and no shift of the employee followed it in 60 minutes, and this shift
    -- starts more than 60 minutes after that end. Shifts in a row thus count
    -- as one period of work.
    SELECT p.*,
           p.is_open AND EXISTS (
             SELECT 1 FROM public.shifts a
             WHERE a.employee_id = p.employee_id
               AND a.restaurant_id = p.restaurant_id
               AND a.is_published
               AND a.status <> 'cancelled'
               -- A clock-in in the last 15 minutes of a shift is for a later
               -- shift. The person came early.
               AND a.end_time > p.last_clock_in + interval '15 minutes'
               AND a.end_time < p.start_time - interval '60 minutes'
               AND NOT EXISTS (
                 SELECT 1 FROM public.shifts b
                 WHERE b.employee_id = a.employee_id
                   AND b.restaurant_id = a.restaurant_id
                   AND b.is_published
                   AND b.status <> 'cancelled'
                   AND b.start_time <= a.end_time + interval '60 minutes'
                   AND b.end_time > a.end_time
               )
           ) AS has_old_open_punch
    FROM punched p
  )
  SELECT j.shift_id, j.restaurant_id, j.restaurant_name, j.employee_id, j.employee_name,
         j.employee_user_id, j.employee_email, k.kind, k.due_at, j.start_time, j.end_time,
         j.tz, j.has_old_open_punch
  FROM judged j
  CROSS JOIN LATERAL (VALUES
    ('clock_in_employee'::text,  j.start_time + interval '5 minutes'),
    ('clock_in_manager'::text,   j.start_time + interval '15 minutes'),
    ('clock_out_employee'::text, j.end_time + interval '10 minutes')
  ) AS k(kind, due_at)
  WHERE p_now >= k.due_at
    AND p_now <= k.due_at + interval '60 minutes'
    AND CASE WHEN k.kind = 'clock_out_employee' THEN
          -- Clocked in, from before the end of this shift.
          j.is_open
          AND NOT j.has_old_open_punch
          AND j.last_clock_in > p_now - interval '16 hours'
          -- Not a clock-in for a later shift (the same 15 minutes as above).
          AND j.last_clock_in < j.end_time - interval '15 minutes'
          -- No shift that ends later starts less than 60 minutes after this end.
          AND NOT EXISTS (
            SELECT 1 FROM public.shifts n
            WHERE n.employee_id = j.employee_id
              AND n.restaurant_id = j.restaurant_id
              AND n.is_published
              AND n.status IN ('scheduled', 'confirmed')
              AND n.start_time < j.end_time + interval '60 minutes'
              AND (n.end_time, n.id) > (j.end_time, j.shift_id)
          )
        ELSE
          p_now < j.end_time
          -- Not clocked in.
          AND NOT (j.is_open AND NOT j.has_old_open_punch
                   AND j.last_clock_in > p_now - interval '16 hours')
          -- No clock-in from 2 hours before the start. A clock-in of an
          -- earlier shift does not count when its clock-out is not after this
          -- start.
          AND NOT COALESCE(
            j.last_clock_in >= j.start_time - interval '2 hours'
            AND NOT j.has_old_open_punch
            AND NOT (
              EXISTS (
                SELECT 1 FROM public.shifts q
                WHERE q.employee_id = j.employee_id
                  AND q.restaurant_id = j.restaurant_id
                  AND q.is_published
                  AND q.status <> 'cancelled'
                  AND q.end_time <= j.start_time
                  AND q.end_time > j.last_clock_in + interval '15 minutes'
              )
              AND EXISTS (
                SELECT 1 FROM public.time_punches o
                WHERE o.employee_id = j.employee_id
                  AND o.restaurant_id = j.restaurant_id
                  AND o.punch_type = 'clock_out'
                  AND o.punch_time >= j.last_clock_in
                  AND o.punch_time <= j.start_time
                  AND o.created_at <= COALESCE(p_punch_cutoff, p_now)
              )
            ), false)
          -- Of the shifts with the same start, only one gives a reminder.
          AND NOT EXISTS (
            SELECT 1 FROM public.shifts d
            WHERE d.employee_id = j.employee_id
              AND d.restaurant_id = j.restaurant_id
              AND d.is_published
              AND d.status IN ('scheduled', 'confirmed')
              AND d.start_time = j.start_time
              AND (d.end_time, d.id) > (j.end_time, j.shift_id)
          )
        END;
$$;

COMMENT ON FUNCTION public.punch_reminder_due(timestamptz, uuid, timestamptz) IS
  'The punch reminders that are due at p_now. Holds all the rules of the spec, section 4. Reads no ledger and no release mode.';
REVOKE EXECUTE ON FUNCTION public.punch_reminder_due(timestamptz, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.punch_reminder_due(timestamptz, uuid, timestamptz) TO service_role;

-- ============================================================================
-- 5. get_punch_reminder_candidates
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_punch_reminder_candidates(
  p_now            timestamptz,
  p_limit          int,
  p_after_due_at   timestamptz DEFAULT NULL,
  p_after_shift_id uuid DEFAULT NULL,
  p_after_kind     text DEFAULT NULL
)
RETURNS TABLE (
  shift_id uuid, restaurant_id uuid, restaurant_name text,
  employee_id uuid, employee_name text, employee_user_id uuid, employee_email text,
  kind text, due_at timestamptz, start_time timestamptz, end_time timestamptz,
  timezone text, has_old_open_punch boolean, mode text
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT d.*, m.mode
  FROM public.punch_reminder_due(p_now) d
  CROSS JOIN LATERAL (
    SELECT public.feature_release_mode('punch_reminders', d.restaurant_id) AS mode
  ) m
  -- When each release row is off, this stops the query before the rules run.
  WHERE EXISTS (
      SELECT 1 FROM public.feature_releases f
      WHERE f.feature_key = 'punch_reminders' AND f.mode <> 'off'
    )
    AND m.mode <> 'off'
    AND NOT EXISTS (
      SELECT 1 FROM public.punch_reminders r
      WHERE r.shift_id = d.shift_id AND r.employee_id = d.employee_id AND r.kind = d.kind
    )
    AND (p_after_due_at IS NULL
         OR (d.due_at, d.shift_id, d.kind) > (p_after_due_at, p_after_shift_id, p_after_kind))
  ORDER BY d.due_at, d.shift_id, d.kind
  LIMIT p_limit;
$$;

COMMENT ON FUNCTION public.get_punch_reminder_candidates(timestamptz, int, timestamptz, uuid, text) IS
  'Due punch reminders with no ledger row, for restaurants with release mode record or on. Keyset cursor: due_at, shift_id, kind.';
REVOKE EXECUTE ON FUNCTION public.get_punch_reminder_candidates(timestamptz, int, timestamptz, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_punch_reminder_candidates(timestamptz, int, timestamptz, uuid, text) TO service_role;

-- ============================================================================
-- 6. claim_punch_reminder and finish_punch_reminder
-- ============================================================================
-- One statement reads the rules and the release mode again, then inserts.
-- Thus a clock-in, a trade or a mode change stops the claim. The unique key
-- lets one worker only get the row.
--
-- The claim uses each punch that its statement can see. It does not stop at
-- p_now, because the worker takes p_now before the claim.
--
-- The claim also gives the data that it checked. The worker writes the message
-- from this data, so a changed shift or name does not give old text.
--
-- DROP first: CREATE OR REPLACE cannot change the columns of the result.
DROP FUNCTION IF EXISTS public.claim_punch_reminder(timestamptz, uuid, uuid, text);
CREATE FUNCTION public.claim_punch_reminder(
  p_now         timestamptz,
  p_shift_id    uuid,
  p_employee_id uuid,
  p_kind        text
)
RETURNS TABLE (
  id                 uuid,
  mode               text,
  restaurant_name    text,
  employee_name      text,
  employee_user_id   uuid,
  employee_email     text,
  start_time         timestamptz,
  end_time           timestamptz,
  timezone           text,
  has_old_open_punch boolean
)
LANGUAGE sql
VOLATILE
SET search_path = public, pg_temp
AS $$
  WITH due AS (
    SELECT d.*, m.mode
    FROM public.punch_reminder_due(p_now, p_shift_id, 'infinity') d
    CROSS JOIN LATERAL (
      SELECT public.feature_release_mode('punch_reminders', d.restaurant_id) AS mode
    ) m
    WHERE d.employee_id = p_employee_id
      AND d.kind = p_kind
      AND m.mode <> 'off'
  ),
  claimed AS (
    INSERT INTO public.punch_reminders AS r
      (restaurant_id, shift_id, employee_id, kind, mode, due_at, claimed_at, outcome)
    SELECT due.restaurant_id, due.shift_id, due.employee_id, due.kind, due.mode, due.due_at, p_now,
           CASE due.mode WHEN 'on' THEN 'claimed' ELSE 'recorded' END
    FROM due
    ON CONFLICT (shift_id, employee_id, kind) DO NOTHING
    RETURNING r.id, r.mode
  )
  -- The rules give one row at most for a shift, an employee and a kind.
  SELECT claimed.id, claimed.mode, due.restaurant_name, due.employee_name,
         due.employee_user_id, due.employee_email, due.start_time, due.end_time,
         due.timezone, due.has_old_open_punch
  FROM claimed
  CROSS JOIN due;
$$;

COMMENT ON FUNCTION public.claim_punch_reminder(timestamptz, uuid, uuid, text) IS
  'Takes one punch reminder. No row means that the caller must not send.';
REVOKE EXECUTE ON FUNCTION public.claim_punch_reminder(timestamptz, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_punch_reminder(timestamptz, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.finish_punch_reminder(p_id uuid, p_outcome text)
RETURNS boolean
LANGUAGE sql
VOLATILE
SET search_path = public, pg_temp
AS $$
  WITH done AS (
    UPDATE public.punch_reminders
    SET outcome = p_outcome, finished_at = now()
    WHERE id = p_id
      AND outcome = 'claimed'
      AND p_outcome IN ('sent', 'no_channel', 'failed', 'held')
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM done);
$$;

COMMENT ON FUNCTION public.finish_punch_reminder(uuid, text) IS
  'Writes the final outcome of a claimed punch reminder. Returns false if the row is not claimed or the outcome is not final.';
REVOKE EXECUTE ON FUNCTION public.finish_punch_reminder(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_punch_reminder(uuid, text) TO service_role;

-- ============================================================================
-- 7. get_punch_reminder_managers
-- ============================================================================
-- SECURITY DEFINER: the function reads auth.users.
CREATE OR REPLACE FUNCTION public.get_punch_reminder_managers(p_restaurant_id uuid, p_employee_id uuid)
RETURNS TABLE (user_id uuid, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT ur.user_id, u.email::text
  FROM public.user_restaurants ur
  JOIN auth.users u ON u.id = ur.user_id
  WHERE ur.restaurant_id = p_restaurant_id
    AND ur.role IN ('owner', 'manager', 'operations_manager', 'collaborator_operations_manager')
    AND u.email IS NOT NULL
    AND u.deleted_at IS NULL
    -- The late employee does not get the manager message.
    AND ur.user_id IS DISTINCT FROM (SELECT e.user_id FROM public.employees e WHERE e.id = p_employee_id)
    -- An employee record with no user id can have the login email of a manager.
    AND lower(u.email) IS DISTINCT FROM
        (SELECT lower(e.email) FROM public.employees e WHERE e.id = p_employee_id);
$$;

COMMENT ON FUNCTION public.get_punch_reminder_managers(uuid, uuid) IS
  'Users with a scheduler role for a restaurant, without the late employee.';
REVOKE EXECUTE ON FUNCTION public.get_punch_reminder_managers(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_punch_reminder_managers(uuid, uuid) TO service_role;

-- ============================================================================
-- 8. punch_reminder_health
-- ============================================================================
-- False when one of the three faults of the spec, section 6.3, is true in the
-- last 60 minutes. It does not depend on a report from the worker, thus it
-- also finds a worker that does not run.
CREATE OR REPLACE FUNCTION public.punch_reminder_health(p_now timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT NOT EXISTS (
    -- A reminder is more than 10 minutes past its time with no ledger row.
    -- The candidates are due in the last 60 minutes by rule.
    SELECT 1 FROM public.get_punch_reminder_candidates(p_now, NULL) c
    WHERE c.due_at < p_now - interval '10 minutes'
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.punch_reminders r
    WHERE r.claimed_at >= p_now - interval '60 minutes'
      AND (r.outcome IN ('failed', 'held')
           OR (r.outcome = 'claimed' AND r.claimed_at < p_now - interval '5 minutes'))
  );
$$;

COMMENT ON FUNCTION public.punch_reminder_health(timestamptz) IS
  'False when a punch reminder is late, failed, held or stopped at claimed in the last 60 minutes.';
REVOKE EXECUTE ON FUNCTION public.punch_reminder_health(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.punch_reminder_health(timestamptz) TO service_role;

-- ============================================================================
-- 9. Notification types
-- ============================================================================
ALTER TABLE public.notification_channel_settings
  DROP CONSTRAINT IF EXISTS notification_channel_settings_type_check;

ALTER TABLE public.notification_channel_settings
  ADD CONSTRAINT notification_channel_settings_type_check
  CHECK (notification_type IN (
    'schedule_published', 'shift_created', 'shift_modified', 'shift_deleted',
    'open_shifts_broadcast', 'shift_trade_created', 'shift_trade_accepted',
    'shift_trade_approved', 'shift_trade_rejected', 'shift_trade_cancelled',
    'time_off_requested', 'time_off_approved', 'time_off_rejected',
    'pin_reset', 'availability_reminder', 'open_shift_claim_reviewed',
    'bank_reauth_required', 'shift_trade_reminder', 'shift_trade_unclaimed',
    'late_clock_in', 'missed_clock_out'
  ));

COMMENT ON COLUMN public.notification_channel_settings.notification_type IS
  'One of the 21 catalog keys in src/lib/notificationTypes.ts. Keep that list, the list in supabase/functions/_shared/resolveChannels.ts and this constraint the same.';

-- ============================================================================
-- 10. Dispatcher and cron job
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE OR REPLACE FUNCTION public.dispatch_punch_reminders()
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- The project URL, the same literal that the other cron jobs use.
  c_url CONSTANT text := 'https://ncdujvdgqtaunuyigflp.supabase.co';
  v_key text;
BEGIN
  v_key := NULLIF(current_setting('app.settings.service_role_key', true), '');

  -- Vault fallback for hosted environments where the GUC is not set.
  IF v_key IS NULL THEN
    BEGIN
      SELECT decrypted_secret INTO v_key
      FROM vault.decrypted_secrets
      WHERE name = 'supabase_service_role_key'
      LIMIT 1;
    EXCEPTION WHEN OTHERS THEN
      v_key := NULL;
    END;
  END IF;

  IF v_key IS NULL OR v_key = '' THEN
    RETURN NULL;
  END IF;

  RETURN net.http_post(
    url := c_url || '/functions/v1/punch-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_key
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
END;
$$;

COMMENT ON FUNCTION public.dispatch_punch_reminders() IS
  'pg_cron entry point. Calls the punch-reminders edge function with the service role key.';
REVOKE EXECUTE ON FUNCTION public.dispatch_punch_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_punch_reminders() TO service_role;

DO $$
BEGIN
  PERFORM cron.unschedule('punch-reminders');
EXCEPTION WHEN OTHERS THEN
  NULL; -- the job does not exist on a first run
END $$;

SELECT cron.schedule(
  'punch-reminders',
  '*/5 * * * *',
  $$SELECT public.dispatch_punch_reminders();$$
);
