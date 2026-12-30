-- Counts of the punch reminder ledger for a release gate. Read-only.
--
-- The edge function factory-gate-report calls this function for a session that
-- has no access to the database. It gives the counts of
-- docs/factory/queries/punch-reminders-gate.sql, without the list of the
-- reminders. The verdict rule is the same text as in that file, and
-- supabase/tests/81_punch_reminder_gate_queries.test.sql compares the two.
-- A change of the rule needs a new migration.
CREATE FUNCTION public.punch_reminders_gate_report(
  p_window_start timestamptz, p_window_end timestamptz, p_restaurant_id uuid, p_mode text
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
WITH params AS (
  -- The output shows whole seconds. Thus the window has whole seconds too.
  SELECT date_trunc('second', p_window_start) AS window_start,
         date_trunc('second', p_window_end) AS window_end,
         p_restaurant_id AS restaurant_id, p_mode AS mode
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
  SELECT m.*, a.verdict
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
),
counts AS (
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
         ) run), 0)::int AS max_rows_in_run
  FROM params w
)
SELECT to_jsonb(c) FROM counts c;
$function$;

REVOKE ALL ON FUNCTION public.punch_reminders_gate_report(timestamptz, timestamptz, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.punch_reminders_gate_report(timestamptz, timestamptz, uuid, text)
  TO service_role;
