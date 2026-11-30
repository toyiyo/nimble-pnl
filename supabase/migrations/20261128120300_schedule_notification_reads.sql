-- Read functions for the notification ledger: recipients, pending pairs,
-- and the week change log.
--
-- Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
--
-- Recipient rule (one pair per change and employee):
--   * before side: before_data.employee_id on shift_date_before, for
--     `deleted` rows and for reassignments (an `updated` row with a new
--     employee), where the employee could see the shift
--     (before_data.is_published). For an edit with the same employee, the
--     after side is the one pair;
--   * after side: after_data.employee_id on shift_date_after, for
--     `published` and `updated` rows where after_data.is_published, only
--     for the latest such row of the shift, and only while the shift exists,
--     is published, and still belongs to that employee. An older pending row
--     is void once a newer row exists: the newer row carries the current
--     state. A pair for a shift that was later deleted as a draft,
--     unpublished, or reassigned is void: a reassignment tells the old
--     employee "Removed" through its own before side. One exception: a row
--     that cancels a published shift (or undoes a cancel) stays eligible
--     after a later edit while the shift keeps that status. The later edit
--     does not carry the move, and delivery nets the rows of one shift;
--   * the before side also when the old employee got no notification for
--     the shift: a published shift shows in the employee app, so the old
--     employee can have seen it, and "Removed" is the safe message;
--   * not for a change that the old shift notifier sent in the deploy gap,
--     before the ledger existed (schedule_change_handled_before_ledger);
--   * active employees of the restaurant only; tracked rows only.
-- The template cascade also logs draft shifts, so the visibility tests matter.
--
-- The two public readers are SECURITY DEFINER with an explicit
-- view:scheduling check. SECURITY INVOKER would give a wrong answer: the
-- schedule_change_logs SELECT policy admits any member
-- (20251123000000_schedule_publishing.sql:74-82), but the ledger tables do
-- not, so a staff caller would see every change as pending.

-- True when the shift notifier from before the ledger already sent this
-- change. The deploy runs the migrations a few minutes before the edge
-- functions. In that gap new rows are tracked, but the old notifiers send
-- without ledger rows. The old shift notifier stamps notified_at on the row,
-- and new code writes the ledger row first, so this test cannot match a
-- change of the new code.
-- The publication stamp of the old publish notifier (notification_sent) is
-- not read. The old notifier set it when one employee got a message, so it
-- does not prove that a given employee got one. A change of the gap that the
-- old publish notifier sent is sent again by the next publish: a duplicate
-- in a window of a few minutes, not a missed notification.
-- A template cascade writes a trigger row and a tagged row for one change.
-- The old shift notifier stamped one of them, so a stamp on the other row of
-- the pair also counts. Separate edits are not pairs (one row is tagged, and
-- both snapshots and changed_at match), so they stay independent.
CREATE OR REPLACE FUNCTION public.schedule_change_handled_before_ledger(
  p_change_log_id UUID,
  p_notified_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT NOT EXISTS (
           SELECT 1 FROM public.schedule_notification_changes c
           WHERE c.change_log_id = p_change_log_id
         )
     AND (
           p_notified_at IS NOT NULL
           OR EXISTS (
             SELECT 1
             FROM public.schedule_change_logs base
             JOIN public.schedule_change_logs x
               ON x.shift_id = base.shift_id
              AND x.id <> base.id
              AND x.restaurant_id = base.restaurant_id
              AND x.changed_at = base.changed_at
              AND x.change_type = base.change_type
              AND x.before_data IS NOT DISTINCT FROM base.before_data
              AND x.after_data = base.after_data
              AND (x.cascade_batch_id IS NULL) <> (base.cascade_batch_id IS NULL)
             WHERE base.id = p_change_log_id
               AND x.notified_at IS NOT NULL
           )
         );
$$;

REVOKE EXECUTE ON FUNCTION public.schedule_change_handled_before_ledger(UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;

-- A shift status of a snapshot, or of the current row, is "cancelled".
CREATE OR REPLACE FUNCTION public.schedule_is_cancelled(p_status TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(p_status, '') = 'cancelled';
$$;

-- p_change_log_ids set: only those rows (by primary key). Else the date
-- range. The two branches are separate statements, so each one gets an
-- index plan (a single statement with `x IS NULL OR ...` does not).
CREATE OR REPLACE FUNCTION public.schedule_change_recipients(
  p_restaurant_id UUID,
  p_from DATE,
  p_to DATE,
  p_change_log_ids UUID[] DEFAULT NULL
)
RETURNS TABLE (change_log_id UUID, employee_id UUID, shift_date DATE)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_from DATE := COALESCE(p_from, '-infinity'::date);
  v_to DATE := COALESCE(p_to, 'infinity'::date);
BEGIN
  IF p_change_log_ids IS NOT NULL THEN
    RETURN QUERY
    WITH rows AS (
      SELECT l.* FROM public.schedule_change_logs l
      WHERE l.id = ANY(p_change_log_ids)
        AND l.restaurant_id = p_restaurant_id
        AND l.tracked
    )
    SELECT DISTINCT ON (x.cid, x.eid) x.cid, x.eid, x.d
    FROM (
      SELECT r.id AS cid, (r.before_data->>'employee_id')::uuid AS eid, r.shift_date_before AS d, 2 AS pref
      FROM rows r
      WHERE (r.change_type = 'deleted'
             OR (r.change_type = 'updated'
                 AND r.before_data->>'employee_id' IS DISTINCT FROM r.after_data->>'employee_id'))
        AND NULLIF(r.before_data->>'employee_id', '') IS NOT NULL
        AND COALESCE((r.before_data->>'is_published')::boolean, false)
        AND NOT public.schedule_change_handled_before_ledger(r.id, r.notified_at)
      UNION ALL
      SELECT r.id, (r.after_data->>'employee_id')::uuid, r.shift_date_after, 1
      FROM rows r
      JOIN public.shifts s
        ON s.id = r.shift_id AND s.is_published
       AND s.employee_id = (r.after_data->>'employee_id')::uuid
      WHERE r.change_type IN ('published', 'updated')
        AND (
          NOT EXISTS (
            SELECT 1 FROM public.schedule_change_logs later
            WHERE later.shift_id = r.shift_id
              AND later.restaurant_id = p_restaurant_id
              AND later.tracked
              AND later.change_type IN ('published', 'updated')
              AND later.changed_at > r.changed_at
          )
          -- A cancel (or an undo of a cancel) of a published shift stays
          -- eligible after a later edit, while the shift still has that
          -- status: the later edit does not carry the move.
          OR (
            COALESCE((r.before_data->>'is_published')::boolean, false)
            AND public.schedule_is_cancelled(r.before_data->>'status')
                <> public.schedule_is_cancelled(r.after_data->>'status')
            AND public.schedule_is_cancelled(s.status)
                = public.schedule_is_cancelled(r.after_data->>'status')
            -- and no later row moves the shift out of that status again (a
            -- cancel, an undo, and a second cancel leave only the last one).
            AND NOT EXISTS (
              SELECT 1 FROM public.schedule_change_logs flip
              WHERE flip.shift_id = r.shift_id
                AND flip.restaurant_id = p_restaurant_id
                AND flip.tracked
                AND flip.change_type = 'updated'
                AND flip.changed_at > r.changed_at
                AND public.schedule_is_cancelled(flip.before_data->>'status')
                    <> public.schedule_is_cancelled(flip.after_data->>'status')
            )
          )
        )
        AND NULLIF(r.after_data->>'employee_id', '') IS NOT NULL
        AND COALESCE((r.after_data->>'is_published')::boolean, false)
        AND NOT public.schedule_change_handled_before_ledger(r.id, r.notified_at)
    ) x
    JOIN public.employees e ON e.id = x.eid AND e.restaurant_id = p_restaurant_id AND e.status = 'active'
    ORDER BY x.cid, x.eid, x.pref;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT DISTINCT ON (x.cid, x.eid) x.cid, x.eid, x.d
  FROM (
    SELECT l.id AS cid, (l.before_data->>'employee_id')::uuid AS eid, l.shift_date_before AS d, 2 AS pref
    FROM public.schedule_change_logs l
    WHERE l.restaurant_id = p_restaurant_id
      AND l.tracked
      AND l.shift_date_before BETWEEN v_from AND v_to
      AND (l.change_type = 'deleted'
           OR (l.change_type = 'updated'
               AND l.before_data->>'employee_id' IS DISTINCT FROM l.after_data->>'employee_id'))
      AND NULLIF(l.before_data->>'employee_id', '') IS NOT NULL
      AND COALESCE((l.before_data->>'is_published')::boolean, false)
      AND NOT public.schedule_change_handled_before_ledger(l.id, l.notified_at)
    UNION ALL
    SELECT l.id, (l.after_data->>'employee_id')::uuid, l.shift_date_after, 1
    FROM public.schedule_change_logs l
    JOIN public.shifts s
      ON s.id = l.shift_id AND s.is_published
     AND s.employee_id = (l.after_data->>'employee_id')::uuid
    WHERE l.restaurant_id = p_restaurant_id
      AND (
        NOT EXISTS (
          SELECT 1 FROM public.schedule_change_logs later
          WHERE later.shift_id = l.shift_id
            AND later.restaurant_id = p_restaurant_id
            AND later.tracked
            AND later.change_type IN ('published', 'updated')
            AND later.changed_at > l.changed_at
        )
        -- The cancel rule of the branch above.
        OR (
          COALESCE((l.before_data->>'is_published')::boolean, false)
          AND public.schedule_is_cancelled(l.before_data->>'status')
              <> public.schedule_is_cancelled(l.after_data->>'status')
          AND public.schedule_is_cancelled(s.status)
              = public.schedule_is_cancelled(l.after_data->>'status')
          -- and no later row moves the shift out of that status again (a
          -- cancel, an undo, and a second cancel leave only the last one).
          AND NOT EXISTS (
            SELECT 1 FROM public.schedule_change_logs flip
            WHERE flip.shift_id = l.shift_id
              AND flip.restaurant_id = p_restaurant_id
              AND flip.tracked
              AND flip.change_type = 'updated'
              AND flip.changed_at > l.changed_at
              AND public.schedule_is_cancelled(flip.before_data->>'status')
                  <> public.schedule_is_cancelled(flip.after_data->>'status')
          )
        )
      )
      AND l.tracked
      AND l.shift_date_after BETWEEN v_from AND v_to
      AND l.change_type IN ('published', 'updated')
      AND NULLIF(l.after_data->>'employee_id', '') IS NOT NULL
      AND COALESCE((l.after_data->>'is_published')::boolean, false)
      AND NOT public.schedule_change_handled_before_ledger(l.id, l.notified_at)
  ) x
  JOIN public.employees e ON e.id = x.eid AND e.restaurant_id = p_restaurant_id AND e.status = 'active'
  ORDER BY x.cid, x.eid, x.pref;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.schedule_change_recipients(UUID, DATE, DATE, UUID[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_change_recipients(UUID, DATE, DATE, UUID[]) TO service_role;

-- A small shift summary, never the whole row.
CREATE OR REPLACE FUNCTION public.schedule_shift_summary(p_data JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN p_data IS NULL THEN NULL ELSE jsonb_strip_nulls(jsonb_build_object(
    'start_time', p_data->'start_time',
    'end_time', p_data->'end_time',
    'position', p_data->'position',
    'employee_id', p_data->'employee_id',
    'break_duration', p_data->'break_duration',
    'notes', p_data->'notes',
    'status', p_data->'status'
  )) END;
$$;

-- The state of a pair that has a ledger row that is not sent or skipped.
--   sending:  claimed less than 10 minutes ago (a notifier holds it);
--   retrying: claimed 10-60 minutes ago with no live owner, or an uncertain
--             failure inside the key window; the next claim sends it again
--             under the same key;
--   failed:   the provider rejected it; the next claim sends it again;
--   gave_up:  the provider rejected it 5 times; no claim takes it again;
--   in_doubt: a send of it can have arrived, and the key window (60 minutes)
--             is over. Nothing sends it again automatically.
CREATE OR REPLACE FUNCTION public.schedule_notification_state(
  p_status TEXT, p_uncertain BOOLEAN, p_claimed_at TIMESTAMPTZ, p_created_at TIMESTAMPTZ, p_attempts INTEGER
)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_status IS NULL THEN 'pending'
    WHEN p_status = 'claimed' AND p_claimed_at >= now() - interval '10 minutes' THEN 'sending'
    WHEN p_uncertain AND p_created_at < now() - interval '60 minutes' THEN 'in_doubt'
    WHEN p_status = 'claimed' AND p_created_at < now() - interval '60 minutes' THEN 'in_doubt'
    WHEN p_uncertain OR p_status = 'claimed' THEN 'retrying'
    WHEN p_attempts >= 5 THEN 'gave_up'
    ELSE 'failed'
  END;
$$;

-- p_limit: at most this many rows (null = all). The MCP tool asks for one
-- more than it shows, to detect truncation, so the database does not send
-- rows that the tool drops. The return list changed, so DROP first.
DROP FUNCTION IF EXISTS public.get_schedule_pending_notifications(UUID, DATE, DATE);

CREATE OR REPLACE FUNCTION public.get_schedule_pending_notifications(
  p_restaurant_id UUID,
  p_from DATE DEFAULT NULL,
  p_to DATE DEFAULT NULL,
  p_limit INTEGER DEFAULT NULL
)
RETURNS TABLE (
  change_log_id UUID,
  employee_id UUID,
  employee_name TEXT,
  shift_date DATE,
  change_type TEXT,
  changed_at TIMESTAMPTZ,
  changed_by UUID,
  shift_id UUID,
  shift_before JSONB,
  shift_after JSONB,
  state TEXT,
  notification_id UUID
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.user_has_capability(p_restaurant_id, 'view:scheduling') THEN
    RAISE EXCEPTION 'Not authorized to view scheduling for restaurant %', p_restaurant_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT r.change_log_id,
         r.employee_id,
         e.name::text,
         r.shift_date,
         l.change_type,
         l.changed_at,
         l.changed_by,
         l.shift_id,
         public.schedule_shift_summary(l.before_data),
         public.schedule_shift_summary(l.after_data),
         public.schedule_notification_state(n.status, n.uncertain, n.claimed_at, n.created_at, n.attempts),
         n.id
  FROM public.schedule_change_recipients(p_restaurant_id, p_from, p_to) r
  JOIN public.schedule_change_logs l ON l.id = r.change_log_id
  JOIN public.employees e ON e.id = r.employee_id
  LEFT JOIN public.schedule_notification_changes c
    ON c.change_log_id = r.change_log_id AND c.employee_id = r.employee_id
  LEFT JOIN public.schedule_notifications n ON n.id = c.notification_id
  WHERE n.id IS NULL OR n.status NOT IN ('sent', 'skipped')
  ORDER BY r.shift_date, e.name, l.changed_at
  LIMIT p_limit;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_schedule_pending_notifications(UUID, DATE, DATE, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_schedule_pending_notifications(UUID, DATE, DATE, INTEGER) TO authenticated, service_role;

-- changed_by_name is the profile name of the actor, and only when the actor
-- is a member of this restaurant. No email: employees.email is not readable
-- by `authenticated` (20260806110000), and a log row can name any user id.
-- p_limit: at most this many change rows (null = all). DROP first: the
-- argument list changed.
DROP FUNCTION IF EXISTS public.get_schedule_week_change_log(UUID, DATE, DATE);

CREATE OR REPLACE FUNCTION public.get_schedule_week_change_log(
  p_restaurant_id UUID,
  p_from DATE,
  p_to DATE,
  p_limit INTEGER DEFAULT NULL
)
RETURNS TABLE (
  change_log_id UUID,
  change_type TEXT,
  changed_at TIMESTAMPTZ,
  changed_by UUID,
  changed_by_name TEXT,
  shift_id UUID,
  employee_id UUID,
  employee_name TEXT,
  shift_before JSONB,
  shift_after JSONB,
  reason TEXT,
  tracked BOOLEAN,
  notified_at TIMESTAMPTZ,
  notifications JSONB,
  pending_employees JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_from DATE := COALESCE(p_from, '-infinity'::date);
  v_to DATE := COALESCE(p_to, 'infinity'::date);
  v_ids UUID[];
BEGIN
  IF NOT public.user_has_capability(p_restaurant_id, 'view:scheduling') THEN
    RAISE EXCEPTION 'Not authorized to view scheduling for restaurant %', p_restaurant_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT array_agg(DISTINCT x.id) INTO v_ids
  FROM (
    SELECT l.id FROM public.schedule_change_logs l
    WHERE l.restaurant_id = p_restaurant_id AND l.shift_date_after BETWEEN v_from AND v_to
    UNION ALL
    SELECT l.id FROM public.schedule_change_logs l
    WHERE l.restaurant_id = p_restaurant_id AND l.shift_date_before BETWEEN v_from AND v_to
  ) x;

  IF v_ids IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH base AS (
    SELECT l.id, l.shift_id, l.changed_at, l.change_type, l.before_data, l.after_data,
           (l.cascade_batch_id IS NOT NULL) AS tagged
    FROM public.schedule_change_logs l
    WHERE l.id = ANY(v_ids)
  ),
  ranked AS (
    SELECT b.*,
           row_number() OVER (
             PARTITION BY b.shift_id, b.changed_at, b.change_type, b.before_data, b.after_data, b.tagged
             ORDER BY b.id
           ) AS rn
    FROM base b
  ),
  grp AS (
    -- The template cascade writes two rows for one change: the trigger row
    -- and its own tagged row (cascade_batch_id), with the same shift,
    -- changed_at, change type, and before and after snapshots (both rows
    -- come from one UPDATE of one row). The log lists that change
    -- once, under the tagged row, with the notifications of both rows.
    -- The pairs are one to one: the k-th untagged match joins the k-th
    -- tagged row, and an extra untagged row stays apart. Two untagged rows
    -- never merge, so repeat edits in one transaction (notes A -> B -> C ->
    -- B, or hours A -> B -> A -> B around a cascade) stay apart. The before
    -- snapshot keeps a later C -> B row from taking the place of the A -> B
    -- trigger row. Rows that match on every key carry the same text and the
    -- same recipients, so the choice between them changes nothing.
    SELECT u.id, COALESCE(t.id, u.id) AS canon
    FROM ranked u
    LEFT JOIN ranked t
      ON NOT u.tagged
     AND t.tagged
     AND t.shift_id = u.shift_id
     AND t.changed_at = u.changed_at
     AND t.change_type = u.change_type
     AND t.before_data IS NOT DISTINCT FROM u.before_data
     AND t.after_data = u.after_data
     AND t.rn = u.rn
  ),
  recips AS (
    -- One recipient call for the whole week, by id.
    SELECT r.change_log_id, r.employee_id
    FROM public.schedule_change_recipients(p_restaurant_id, NULL, NULL, v_ids) r
  ),
  open_recips AS (
    SELECT y.canon,
           jsonb_agg(jsonb_build_object('employee_id', y.employee_id, 'employee_name', y.name)
                     ORDER BY y.name) AS pending
    FROM (
      SELECT DISTINCT g.canon, r.employee_id, re.name
      FROM recips r
      JOIN grp g ON g.id = r.change_log_id
      JOIN public.employees re ON re.id = r.employee_id
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.schedule_notification_changes c
        JOIN public.schedule_notifications n ON n.id = c.notification_id
        WHERE c.change_log_id = r.change_log_id AND c.employee_id = r.employee_id
          AND n.status IN ('sent', 'skipped')
      )
    ) y
    GROUP BY y.canon
  ),
  notes AS (
    SELECT z.canon,
           jsonb_agg(jsonb_build_object(
             'notification_id', z.nid,
             'employee_id', z.employee_id,
             'employee_name', z.name,
             'status', z.status,
             'source', z.source,
             'channels', z.channels,
             'claimed_at', z.claimed_at,
             'sent_at', z.sent_at
           ) ORDER BY z.name) AS list
    FROM (
      SELECT DISTINCT ON (g.canon, n.id, c.employee_id)
             g.canon, n.id AS nid, c.employee_id, ce.name, n.status, n.source,
             to_jsonb(n.channels) AS channels, n.claimed_at, n.sent_at
      FROM public.schedule_notification_changes c
      JOIN grp g ON g.id = c.change_log_id
      JOIN public.schedule_notifications n ON n.id = c.notification_id
      LEFT JOIN public.employees ce ON ce.id = c.employee_id AND ce.restaurant_id = p_restaurant_id
      ORDER BY g.canon, n.id, c.employee_id
    ) z
    GROUP BY z.canon
  ),
  -- The latest stamp of every row in the entry, once per entry: the shift
  -- notifier can stamp the trigger row of a cascade pair, not the tagged row.
  stamps AS (
    SELECT g.canon, max(x.notified_at) AS notified_at
    FROM grp g
    JOIN public.schedule_change_logs x ON x.id = g.id
    GROUP BY g.canon
  )
  SELECT l.id,
         l.change_type,
         l.changed_at,
         l.changed_by,
         CASE WHEN m.user_id IS NOT NULL THEN p.full_name::text END,
         l.shift_id,
         l.employee_id,
         e.name::text,
         public.schedule_shift_summary(l.before_data),
         public.schedule_shift_summary(l.after_data),
         l.reason,
         l.tracked,
         st.notified_at,
         COALESCE(nt.list, '[]'::jsonb),
         COALESCE(o.pending, '[]'::jsonb)
  FROM public.schedule_change_logs l
  LEFT JOIN public.employees e ON e.id = l.employee_id AND e.restaurant_id = p_restaurant_id
  LEFT JOIN public.user_restaurants m ON m.user_id = l.changed_by AND m.restaurant_id = p_restaurant_id
  LEFT JOIN LATERAL (
    SELECT pr.full_name FROM public.profiles pr WHERE pr.user_id = l.changed_by LIMIT 1
  ) p ON true
  LEFT JOIN notes nt ON nt.canon = l.id
  LEFT JOIN open_recips o ON o.canon = l.id
  LEFT JOIN stamps st ON st.canon = l.id
  WHERE l.id IN (SELECT g.canon FROM grp g)
  ORDER BY l.changed_at, l.id
  LIMIT p_limit;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_schedule_week_change_log(UUID, DATE, DATE, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_schedule_week_change_log(UUID, DATE, DATE, INTEGER) TO authenticated, service_role;
