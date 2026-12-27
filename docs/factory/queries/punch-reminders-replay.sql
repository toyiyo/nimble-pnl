-- Replay of the punch reminder rule on data of the past. Read-only.
--
-- The query runs the rule at each 5 minutes of a window, as the cron job does.
-- It gives one row: the counts for the gate, and a list of reminders.
--
-- PARAMETERS. Each one occurs one time, in the CTE "params":
--   $1  timestamptz  The start of the window. Use a time on a 5 minute step.
--   $2  timestamptz  The end of the window. Use a time in the past.
--   $3  text         'review' lists the wrong and the not known reminders.
--                    'all' lists each reminder.
-- With PREPARE: PREPARE replay(timestamptz, timestamptz, text) AS <this file>
-- In a plain SQL tool: write the values in place of $1, $2 and $3, for example
--   '2026-12-03T00:00:00Z', '2026-12-27T00:00:00Z' and 'review'.
--
-- HOW THE TABLE KEEPS A LATE KIOSK PUNCH
-- An offline kiosk keeps the punch in a queue and sends it later.
--   notes       is 'Queued offline (kiosk)'. Only the queue writes this text.
--               See queuePunchOffline in src/pages/KioskMode.tsx.
--   punch_time  is the time of the punch on the clock of the kiosk.
--   created_at  is the time when the server received the punch.
--   modified_by is NULL until a person changes the punch.
--
-- WRONG: the person punched before the reminder, and the server did
-- not know it. The exact condition on a punch p, for a reminder at time "at":
--   p.notes = 'Queued offline (kiosk)' AND p.modified_by IS NULL
--   AND p.created_at > at
--   AND p.punch_time > at - 16 hours AND p.punch_time <= at
--   AND the punch is for this reminder:
--     clock-in kinds: a clock_in with no clock_out between it and the start
--       of the shift. Such a pair is for an earlier shift.
--     clock-out kind: a clock_out with no clock_in between it and "at". Such a
--       pair is a break.
-- NOT KNOWN: the same condition, but the punch is not an unchanged offline
-- punch. A manager entered or changed it, so it does not prove a wrong
-- reminder. A reminder is never wrong and not known at the same time.
-- A punch with a punch_time after "at" is a late punch. The reminder was right.
-- Keep this condition the same as in punch-reminders-gate.sql.
--
-- NO CHANNEL: only an employee with no email and no user account. The tables do
-- not show if a push message or an email arrives. The count is thus a minimum.
--
-- LIMITS
-- * The query reads the present data. The data at that time can be different,
--   for example when a manager changed a shift later.
-- * The replay starts at $1 with no earlier reminders. A reminder that was due
--   in the hour before $1 can thus show at $1.
--
-- The CTEs "candidate" to "reminder" are the body of punch_reminder_due in
-- supabase/migrations/20261227120000_punch_reminders_review_fixes.sql. The
-- production role cannot run that function. The differences are:
-- * "at" replaces p_now and the punch cutoff. There is no p_shift_id.
-- * The CTE "restaurant" replaces safe_restaurant_tz.
-- * There is no name and no email in the output.
-- When that function changes, change this file also. The test
-- supabase/tests/81_punch_reminder_gate_queries.test.sql compares the two.
WITH params AS (
  SELECT $1::timestamptz AS window_start, $2::timestamptz AS window_end, $3::text AS list
),
restaurant AS (
  SELECT r.id, COALESCE(z.name, 'America/Chicago') AS tz
  FROM public.restaurants r
  LEFT JOIN pg_catalog.pg_timezone_names z ON z.name = r.timezone
),
candidate AS (
  SELECT st.at, s.id AS shift_id, s.restaurant_id, s.employee_id,
         e.user_id IS NULL AND COALESCE(e.email, '') = '' AS has_no_channel,
         s.start_time, s.end_time
  FROM params w
  JOIN public.shifts s
    ON s.start_time > w.window_start - interval '26 hours'
   AND s.start_time <= w.window_end - interval '5 minutes'
  JOIN restaurant r ON r.id = s.restaurant_id
  JOIN public.employees e ON e.id = s.employee_id AND e.restaurant_id = s.restaurant_id
  -- The 5 minute steps of the window in the 26 hours after the start.
  CROSS JOIN LATERAL generate_series(
    date_bin('5 minutes', s.start_time, w.window_start),
    s.start_time + interval '26 hours',
    interval '5 minutes'
  ) AS st(at)
  WHERE st.at BETWEEN w.window_start AND w.window_end
    -- Only the steps in which a reminder of this shift can be due. The last
    -- WHERE of the rule has the same limits. This makes the query fast.
    AND (st.at BETWEEN s.start_time + interval '5 minutes' AND s.start_time + interval '75 minutes'
         OR st.at BETWEEN s.end_time + interval '10 minutes' AND s.end_time + interval '70 minutes')
    AND s.start_time > st.at - interval '26 hours'
    AND s.start_time <= st.at - interval '5 minutes'
    AND s.is_published
    AND s.status IN ('scheduled', 'confirmed')
    AND e.is_active
    AND NOT EXISTS (
      SELECT 1 FROM public.time_off_requests t
      WHERE t.employee_id = s.employee_id
        AND t.restaurant_id = s.restaurant_id
        AND t.status = 'approved'
        AND (s.start_time AT TIME ZONE r.tz)::date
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
             AND o.created_at <= c.at
         ) AS is_open
  FROM candidate c
  LEFT JOIN LATERAL (
    SELECT i.punch_time FROM public.time_punches i
    WHERE i.employee_id = c.employee_id
      AND i.restaurant_id = c.restaurant_id
      AND i.punch_type = 'clock_in'
      AND i.created_at <= c.at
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
),
due AS (
  SELECT j.at, j.shift_id, j.restaurant_id, j.employee_id, j.has_no_channel,
         k.kind, k.due_at, j.start_time
  FROM judged j
  CROSS JOIN LATERAL (VALUES
    ('clock_in_employee'::text,  j.start_time + interval '5 minutes'),
    ('clock_in_manager'::text,   j.start_time + interval '15 minutes'),
    ('clock_out_employee'::text, j.end_time + interval '10 minutes')
  ) AS k(kind, due_at)
  WHERE j.at >= k.due_at
    AND j.at <= k.due_at + interval '60 minutes'
    AND CASE WHEN k.kind = 'clock_out_employee' THEN
          -- Clocked in, from before the end of this shift.
          j.is_open
          AND NOT j.has_old_open_punch
          AND j.last_clock_in > j.at - interval '16 hours'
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
          j.at < j.end_time
          -- Not clocked in.
          AND NOT (j.is_open AND NOT j.has_old_open_punch
                   AND j.last_clock_in > j.at - interval '16 hours')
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
                  AND o.created_at <= j.at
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
        END
),
reminder AS (
  -- The ledger permits one reminder for each shift, employee and kind.
  SELECT DISTINCT ON (d.shift_id, d.employee_id, d.kind) d.*
  FROM due d
  ORDER BY d.shift_id, d.employee_id, d.kind, d.at
),
verdict AS (
  SELECT m.*, p.id AS punch_id, p.punch_time, p.created_at AS punch_created_at,
         CASE WHEN p.id IS NULL THEN 'correct' WHEN p.is_offline THEN 'wrong' ELSE 'not_known' END AS verdict
  FROM reminder m
  LEFT JOIN LATERAL (
    SELECT i.id, i.punch_time, i.created_at,
           i.notes IS NOT DISTINCT FROM 'Queued offline (kiosk)' AND i.modified_by IS NULL AS is_offline
    FROM public.time_punches i
    WHERE i.employee_id = m.employee_id
      AND i.restaurant_id = m.restaurant_id
      AND i.created_at > m.at
      AND i.punch_time > m.at - interval '16 hours'
      AND i.punch_time <= m.at
      AND i.punch_type = CASE WHEN m.kind = 'clock_out_employee' THEN 'clock_out' ELSE 'clock_in' END
      AND NOT EXISTS (
        SELECT 1 FROM public.time_punches o
        WHERE o.employee_id = i.employee_id
          AND o.restaurant_id = i.restaurant_id
          AND o.punch_type = CASE WHEN m.kind = 'clock_out_employee' THEN 'clock_in' ELSE 'clock_out' END
          AND o.punch_time >= i.punch_time
          AND o.punch_time <= CASE WHEN m.kind = 'clock_out_employee' THEN m.at ELSE m.start_time END
      )
    ORDER BY is_offline DESC, i.punch_time DESC, i.id
    LIMIT 1
  ) p ON true
)
SELECT to_char(w.window_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_start,
       to_char(w.window_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_end,
       (SELECT count(*) FROM verdict)::int AS records,
       (SELECT count(*) FROM verdict v WHERE v.verdict = 'wrong')::int AS wrong,
       (SELECT count(*) FROM verdict v WHERE v.verdict = 'not_known')::int AS not_known,
       (SELECT count(*) FROM verdict v WHERE v.has_no_channel AND v.kind <> 'clock_in_manager')::int AS no_channel,
       COALESCE((SELECT max(run.n) FROM (
         SELECT count(*) AS n FROM verdict v GROUP BY v.restaurant_id, v.at
       ) run), 0)::int AS max_rows_in_run,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
                  'verdict', v.verdict, 'restaurant_id', v.restaurant_id, 'shift_id', v.shift_id,
                  'employee_id', v.employee_id, 'kind', v.kind, 'due_at', v.due_at, 'reminder_at', v.at,
                  'punch_id', v.punch_id, 'punch_time', v.punch_time, 'punch_created_at', v.punch_created_at
                ) ORDER BY v.at, v.shift_id, v.kind)
         FROM verdict v
         WHERE w.list = 'all' OR v.verdict <> 'correct'
       ), '[]'::jsonb) AS candidates
FROM params w;
