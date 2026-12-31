-- Counts of the punch reminder ledger for a release gate. Read-only.
--
-- The query gives one row: the counts for the gate, and a list of the wrong
-- and the not known reminders.
--
-- PARAMETERS. Each one occurs one time, in the CTE "params":
--   $1  timestamptz  The start of the window.
--   $2  timestamptz  The end of the window. This time is not in the window.
--                    Use a time in the past.
--   $3  uuid         The restaurant. NULL reads all restaurants.
--   $4  text         The mode of the rows.
-- Values for each step of the release:
--   record  $3 is NULL, or the first restaurant when the record runs there only
--                                          $4 is 'record'
--   demo    $3 is the demo restaurant      $4 is 'on'
--   first   $3 is the first restaurant     $4 is 'on'
-- With PREPARE: PREPARE gate(timestamptz, timestamptz, uuid, text) AS <this file>
-- In a plain SQL tool: write the values in place of $1, $2, $3 and $4, for
-- example '2027-01-01T15:00:00Z', '2027-01-02T15:00:00Z', NULL and 'record'.
--
-- MODE: the output has the values of $4 and $3 as mode and restaurant_id.
-- dev-tools/factory-gate-result.mjs compares them with the step.
--
-- WRONG and NOT KNOWN: see the top of punch-reminders-replay.sql. The time "at"
-- is claimed_at here. The CTE "verdict" is the same text in the two files.
-- A kiosk can send its queue some hours later. Run the query again after a
-- kiosk was offline.
--
-- RUN: the cron job runs each 5 minutes. Thus a 5 minute step of claimed_at is
-- one run. See section 7 of
-- docs/superpowers/specs/2026-12-24-punch-reminders-design.md.
WITH params AS (
  -- The output shows whole seconds. Thus the window has whole seconds too.
  SELECT date_trunc('second', $1::timestamptz) AS window_start,
         date_trunc('second', $2::timestamptz) AS window_end,
         $3::uuid AS restaurant_id, $4::text AS mode
),
reminder AS (
  SELECT m.restaurant_id, m.shift_id, m.employee_id, m.kind, m.due_at, m.outcome,
         m.claimed_at AS at, s.start_time, s.end_time
  FROM params w
  JOIN public.punch_reminders m
    ON m.claimed_at >= w.window_start
   AND m.claimed_at < w.window_end
   AND m.mode = w.mode
   AND (w.restaurant_id IS NULL OR m.restaurant_id = w.restaurant_id)
  JOIN public.shifts s ON s.id = m.shift_id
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
SELECT w.mode, w.restaurant_id,
       to_char(w.window_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_start,
       to_char(w.window_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_end,
       (SELECT count(*) FROM verdict)::int AS records,
       (SELECT count(*) FROM verdict v WHERE v.verdict = 'wrong')::int AS wrong,
       (SELECT count(*) FROM verdict v WHERE v.verdict = 'not_known')::int AS not_known,
       (SELECT count(*) FROM verdict v WHERE v.outcome = 'no_channel')::int AS no_channel,
       (SELECT count(*) FROM verdict v WHERE v.outcome = 'sent')::int AS sent,
       COALESCE((SELECT max(run.n) FROM (
         SELECT count(*) AS n FROM verdict v
         GROUP BY v.restaurant_id, date_bin('5 minutes', v.at, TIMESTAMPTZ '2000-01-01')
       ) run), 0)::int AS max_rows_in_run,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
                  'verdict', v.verdict, 'restaurant_id', v.restaurant_id, 'shift_id', v.shift_id,
                  'employee_id', v.employee_id, 'kind', v.kind, 'due_at', v.due_at, 'reminder_at', v.at,
                  'punch_id', v.punch_id, 'punch_time', v.punch_time, 'punch_created_at', v.punch_created_at
                ) ORDER BY v.at, v.shift_id, v.kind)
         FROM verdict v
         WHERE v.verdict <> 'correct'
       ), '[]'::jsonb) AS candidates
FROM params w;
