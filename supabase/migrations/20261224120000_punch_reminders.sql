-- Punch reminders: tables and the rule function.
-- Spec: docs/superpowers/specs/2026-12-24-punch-reminders-design.md, sections 4 and 6.1.
--
-- Contents:
--   1. punch_reminders: the ledger. One row for each shift, employee and kind.
--   2. feature_releases: the release mode of a feature (off, record, on).
--   3. feature_release_mode(): reads the release mode.
--   4. punch_reminder_due(): the only place that holds the section 4 rules.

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

-- ============================================================================
-- 4. punch_reminder_due
-- ============================================================================
-- The function gives the reminders that are due at p_now. It does not read the
-- ledger or the release mode.
--
-- It sees only the punches with created_at <= p_now. It does not filter on
-- punch_time, because the clock of a kiosk can be ahead of the server.
--
-- The scan reads the shifts that start in the 26 hours before p_now.
CREATE OR REPLACE FUNCTION public.punch_reminder_due(p_now timestamptz, p_shift_id uuid DEFAULT NULL)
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
               AND o.created_at <= p_now
           ) AS is_open
    FROM candidate c
    LEFT JOIN LATERAL (
      SELECT i.punch_time FROM public.time_punches i
      WHERE i.employee_id = c.employee_id
        AND i.restaurant_id = c.restaurant_id
        AND i.punch_type = 'clock_in'
        AND i.created_at <= p_now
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
               AND a.is_published
               AND a.status <> 'cancelled'
               AND a.end_time > p.last_clock_in
               AND a.end_time < p.start_time - interval '60 minutes'
               AND NOT EXISTS (
                 SELECT 1 FROM public.shifts b
                 WHERE b.employee_id = a.employee_id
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
          AND j.last_clock_in < j.end_time
          -- No shift that ends later starts less than 60 minutes after this end.
          AND NOT EXISTS (
            SELECT 1 FROM public.shifts n
            WHERE n.employee_id = j.employee_id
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
          -- No clock-in from 2 hours before the start.
          AND NOT COALESCE(j.last_clock_in >= j.start_time - interval '2 hours'
                           AND NOT j.has_old_open_punch, false)
          -- Of the shifts with the same start, only one gives a reminder.
          AND NOT EXISTS (
            SELECT 1 FROM public.shifts d
            WHERE d.employee_id = j.employee_id
              AND d.is_published
              AND d.status IN ('scheduled', 'confirmed')
              AND d.start_time = j.start_time
              AND (d.end_time, d.id) > (j.end_time, j.shift_id)
          )
        END;
$$;

COMMENT ON FUNCTION public.punch_reminder_due(timestamptz, uuid) IS
  'The punch reminders that are due at p_now. Holds all the rules of the spec, section 4. Reads no ledger and no release mode.';
REVOKE EXECUTE ON FUNCTION public.punch_reminder_due(timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.punch_reminder_due(timestamptz, uuid) TO service_role;
