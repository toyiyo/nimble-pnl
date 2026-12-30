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
-- WRONG: the rule does not send the reminder when it knows the late offline
-- punches. The query runs the punch conditions of the rule again, for a
-- reminder at time "at". It then knows these punches p:
--   p.created_at <= at, as the rule does
--   OR (p.punch_time <= at
--       AND p.notes = 'Queued offline (kiosk)' AND p.modified_by IS NULL)
-- One or more punches of the second type must exist.
-- NOT KNOWN: the reminder is not wrong, but the rule does not send it in one of
-- these two conditions:
-- * The rule knows all punches with punch_time <= at. A manager entered or
--   changed a punch, so it does not prove a wrong reminder.
-- * There is no late punch. A person changed the data after the reminder. Only
--   the gate query can find this condition. The list then has no punch id.
-- A punch with a punch_time after "at" is a late punch. The reminder was right.
-- The CTE "verdict" is the same text in punch-reminders-gate.sql. The test
-- compares the two texts.
--
-- MODE: the output has mode 'replay' and restaurant_id NULL. The ledger has no
-- such mode. Thus the counts of a replay cannot pass as the counts of a release.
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
-- The CTE "verdict" holds the punch conditions of the rule also.
-- When that function changes, change the two files also. The test
-- supabase/tests/81_punch_reminder_gate_queries.test.sql compares the two.
WITH params AS (
  -- The output shows whole seconds. Thus the window has whole seconds too.
  SELECT date_trunc('second', $1::timestamptz) AS window_start,
         date_trunc('second', $2::timestamptz) AS window_end,
         $3::text AS list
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
         k.kind, k.due_at, j.start_time, j.end_time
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
  SELECT m.*, p.id AS punch_id, p.punch_time, p.created_at AS punch_created_at, a.verdict
  FROM reminder m
  CROSS JOIN LATERAL (
    -- The punch conditions of the rule, two times for each reminder: with the
    -- late offline punches, and with all late punches.
    SELECT CASE
             WHEN bool_or(t.has_late_offline AND NOT t.sends) FILTER (WHERE k.source = 'offline') THEN 'wrong'
             WHEN bool_or(NOT t.sends) THEN 'not_known'
             ELSE 'correct'
           END AS verdict
    FROM (VALUES ('offline'), ('all')) AS k(source)
    CROSS JOIN LATERAL (
      SELECT max(i.punch_time) FILTER (WHERE i.punch_type = 'clock_in') AS last_clock_in,
             COALESCE(bool_or(i.created_at > m.at), false) AS has_late_offline
      FROM public.time_punches i
      WHERE i.employee_id = m.employee_id
        AND i.restaurant_id = m.restaurant_id
        AND (i.created_at <= m.at OR (i.punch_time <= m.at AND (
              k.source = 'all' OR (i.notes = 'Queued offline (kiosk)' AND i.modified_by IS NULL))))
    ) ci
    CROSS JOIN LATERAL (
      -- The first clock-out after the last clock-in.
      SELECT min(o.punch_time) AS clock_out
      FROM public.time_punches o
      WHERE o.employee_id = m.employee_id
        AND o.restaurant_id = m.restaurant_id
        AND o.punch_type = 'clock_out'
        AND o.punch_time >= ci.last_clock_in
        AND (o.created_at <= m.at OR (o.punch_time <= m.at AND (
              k.source = 'all' OR (o.notes = 'Queued offline (kiosk)' AND o.modified_by IS NULL))))
    ) co
    CROSS JOIN LATERAL (
      SELECT ci.last_clock_in IS NOT NULL AND co.clock_out IS NULL AS is_open
    ) op
    CROSS JOIN LATERAL (
      SELECT op.is_open AND EXISTS (
        SELECT 1 FROM public.shifts a
        WHERE a.employee_id = m.employee_id
          AND a.restaurant_id = m.restaurant_id
          AND a.is_published
          AND a.status <> 'cancelled'
          AND a.end_time > ci.last_clock_in + interval '15 minutes'
          AND a.end_time < m.start_time - interval '60 minutes'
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
    ) old
    CROSS JOIN LATERAL (
      SELECT ci.has_late_offline,
             CASE WHEN m.kind = 'clock_out_employee' THEN
               op.is_open
               AND NOT old.has_old_open_punch
               AND ci.last_clock_in > m.at - interval '16 hours'
               AND ci.last_clock_in < m.end_time - interval '15 minutes'
             ELSE
               NOT (op.is_open AND NOT old.has_old_open_punch
                    AND ci.last_clock_in > m.at - interval '16 hours')
               AND NOT COALESCE(
                 ci.last_clock_in >= m.start_time - interval '2 hours'
                 AND NOT old.has_old_open_punch
                 AND NOT (
                   EXISTS (
                     SELECT 1 FROM public.shifts q
                     WHERE q.employee_id = m.employee_id
                       AND q.restaurant_id = m.restaurant_id
                       AND q.is_published
                       AND q.status <> 'cancelled'
                       AND q.end_time <= m.start_time
                       AND q.end_time > ci.last_clock_in + interval '15 minutes'
                   )
                   AND COALESCE(co.clock_out <= m.start_time, false)
                 ), false)
             END AS sends
    ) t
  ) a
  -- The punch to look at: first the late punches that agree with the verdict,
  -- then a punch of the type that the reminder asks for, then the latest one.
  LEFT JOIN LATERAL (
    SELECT i.id, i.punch_time, i.created_at
    FROM public.time_punches i
    WHERE a.verdict <> 'correct'
      AND i.employee_id = m.employee_id
      AND i.restaurant_id = m.restaurant_id
      AND i.created_at > m.at
      AND i.punch_time > m.at - interval '16 hours'
      AND i.punch_time <= m.at
    ORDER BY (i.notes IS NOT DISTINCT FROM 'Queued offline (kiosk)' AND i.modified_by IS NULL) = (a.verdict = 'wrong') DESC,
             i.punch_type = CASE WHEN m.kind = 'clock_out_employee' THEN 'clock_out' ELSE 'clock_in' END DESC,
             i.punch_time DESC, i.id
    LIMIT 1
  ) p ON true
)
SELECT 'replay' AS mode, NULL::uuid AS restaurant_id,
       to_char(w.window_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_start,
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
