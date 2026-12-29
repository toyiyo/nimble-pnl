-- Review fixes for the punch reminders.
-- 20261224120000_punch_reminders.sql is already in production, so this file
-- replaces two of its functions:
--   punch_reminder_due    gets p_punch_cutoff, the last punch time that it reads.
--   claim_punch_reminder  returns the data that it checked, for the message.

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
