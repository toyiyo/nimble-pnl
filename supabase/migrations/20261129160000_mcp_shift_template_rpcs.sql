-- MCP shift template tools: SQL RPCs.
-- Design: docs/superpowers/specs/2026-11-28-mcp-shift-template-tools-design.md
--
-- The MCP tools create_shift_template, update_shift_template and
-- delete_shift_template call these RPCs on confirm. The preview calls
-- mcp_shift_template_impact. SQL is the authority for the row rules.
--
-- Row JSON (column names):
--   create: { name, position, area?, days: int[], start_time "HH:MM",
--             end_time "HH:MM", break_duration?, capacity? }
--   update: the create fields plus { id, updated_at, is_active? }.
--           The row is the full merged row, not a patch. A time can be
--           "HH:MM:SS" only when it is equal to the stored value. Thus an
--           unpatched time keeps its seconds.
--   delete: { id, updated_at, shifts_hash?, claims_hash? }
--
-- Error codes:
--   22023 invalid row (the message names the row index and the field)
--   P0002 template not found in the restaurant
--   PT409 STALE_PREVIEW (the fingerprint changed after the preview)
--   23505 slot taken (the message names the row index)
--   42501 no edit:scheduling
--   40P01, 55P03 lock conflict

-- ---------------------------------------------------------------------------
-- Indexes for the FK actions of a hard delete.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_template_hours_cascade_batches_template
  ON public.template_hours_cascade_batches (shift_template_id);
CREATE INDEX IF NOT EXISTS idx_open_shift_claims_template
  ON public.open_shift_claims (shift_template_id);

-- ---------------------------------------------------------------------------
-- Impact read. One row per template of the restaurant.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_shift_template_impact(
  p_restaurant_id uuid,
  p_template_ids uuid[]
)
RETURNS TABLE (
  template_id uuid,
  updated_at_text text,
  shifts_hash text,
  claims_hash text,
  linked_shifts integer,
  future_linked_shifts integer,
  published_linked_shifts integer,
  claims_pending integer,
  claims_approved integer,
  claims_rejected integer,
  claims_cancelled integer
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT
    t.id,
    t.updated_at::text,
    md5(COALESCE(s.ids, '')),
    md5(COALESCE(c.ids, '')),
    COALESCE(s.total, 0),
    COALESCE(s.future, 0),
    COALESCE(s.published, 0),
    COALESCE(c.pending, 0),
    COALESCE(c.approved, 0),
    COALESCE(c.rejected, 0),
    COALESCE(c.cancelled, 0)
  FROM public.shift_templates t
  LEFT JOIN LATERAL (
    SELECT
      string_agg(sh.id::text, ',' ORDER BY sh.id) AS ids,
      count(*)::int AS total,
      (count(*) FILTER (WHERE sh.start_time > now()))::int AS future,
      (count(*) FILTER (WHERE sh.is_published))::int AS published
    FROM public.shifts sh
    WHERE sh.shift_template_id = t.id
  ) s ON true
  LEFT JOIN LATERAL (
    SELECT
      string_agg(cl.id::text || ':' || cl.status, ',' ORDER BY cl.id) AS ids,
      (count(*) FILTER (WHERE cl.status = 'pending_approval'))::int AS pending,
      (count(*) FILTER (WHERE cl.status = 'approved'))::int AS approved,
      (count(*) FILTER (WHERE cl.status = 'rejected'))::int AS rejected,
      (count(*) FILTER (WHERE cl.status = 'cancelled'))::int AS cancelled
    FROM public.open_shift_claims cl
    WHERE cl.shift_template_id = t.id
  ) c ON true
  WHERE t.restaurant_id = p_restaurant_id
    AND t.id = ANY (p_template_ids)
  ORDER BY t.id;
$$;

-- ---------------------------------------------------------------------------
-- Row rules. Internal helper for the create and update RPCs.
-- p_allow_seconds accepts "HH:MM:SS" times. The update RPC uses it, and then
-- checks that a time with seconds is equal to the stored value.
-- ---------------------------------------------------------------------------
-- An earlier draft of this file had a 2-argument form. Remove it, so that a
-- 2-argument call is not ambiguous.
DROP FUNCTION IF EXISTS public.mcp_shift_template_parse_row(jsonb, integer);

CREATE OR REPLACE FUNCTION public.mcp_shift_template_parse_row(
  p_row jsonb,
  p_idx integer,
  p_allow_seconds boolean DEFAULT false,
  OUT name text,
  OUT "position" text,
  OUT area text,
  OUT days integer[],
  OUT start_time time,
  OUT end_time time,
  OUT break_duration integer,
  OUT capacity integer
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_text text;
  v_day jsonb;
  v_days integer[] := ARRAY[]::integer[];
  v_time_re text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
BEGIN
  IF p_allow_seconds THEN
    v_time_re := '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$';
  END IF;

  IF jsonb_typeof(p_row) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'row %: row must be an object', p_idx USING ERRCODE = '22023';
  END IF;

  -- name and position: trim, not empty, max 100 characters.
  IF jsonb_typeof(p_row -> 'name') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'row %: name must be text', p_idx USING ERRCODE = '22023';
  END IF;
  name := btrim(p_row ->> 'name');
  IF name = '' OR length(name) > 100 THEN
    RAISE EXCEPTION 'row %: name must have 1 to 100 characters', p_idx USING ERRCODE = '22023';
  END IF;

  IF jsonb_typeof(p_row -> 'position') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'row %: position must be text', p_idx USING ERRCODE = '22023';
  END IF;
  "position" := btrim(p_row ->> 'position');
  IF "position" = '' OR length("position") > 100 THEN
    RAISE EXCEPTION 'row %: position must have 1 to 100 characters', p_idx USING ERRCODE = '22023';
  END IF;

  -- area: optional. Trim. Empty gives NULL.
  IF p_row ? 'area' AND jsonb_typeof(p_row -> 'area') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'row %: area must be text or null', p_idx USING ERRCODE = '22023';
  END IF;
  area := NULLIF(btrim(p_row ->> 'area'), '');

  -- days: not empty, each an integer 0-6. Sort and dedupe.
  IF jsonb_typeof(p_row -> 'days') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_row -> 'days') = 0 THEN
    RAISE EXCEPTION 'row %: days must be a list with at least 1 day', p_idx USING ERRCODE = '22023';
  END IF;
  FOR v_day IN SELECT value FROM jsonb_array_elements(p_row -> 'days') LOOP
    IF jsonb_typeof(v_day) <> 'number'
       OR (v_day #>> '{}')::numeric <> trunc((v_day #>> '{}')::numeric)
       OR (v_day #>> '{}')::numeric NOT BETWEEN 0 AND 6 THEN
      RAISE EXCEPTION 'row %: days must hold integers 0-6', p_idx USING ERRCODE = '22023';
    END IF;
    v_days := v_days || (v_day #>> '{}')::integer;
  END LOOP;
  days := ARRAY(SELECT DISTINCT d FROM unnest(v_days) d ORDER BY d);

  -- start_time and end_time: "HH:MM", 24 h. Start is not equal to end.
  v_text := p_row ->> 'start_time';
  IF jsonb_typeof(p_row -> 'start_time') IS DISTINCT FROM 'string' OR v_text !~ v_time_re THEN
    RAISE EXCEPTION 'row %: start_time must be HH:MM', p_idx USING ERRCODE = '22023';
  END IF;
  start_time := v_text::time;
  v_text := p_row ->> 'end_time';
  IF jsonb_typeof(p_row -> 'end_time') IS DISTINCT FROM 'string' OR v_text !~ v_time_re THEN
    RAISE EXCEPTION 'row %: end_time must be HH:MM', p_idx USING ERRCODE = '22023';
  END IF;
  end_time := v_text::time;
  IF start_time = end_time THEN
    RAISE EXCEPTION 'row %: end_time must not be equal to start_time', p_idx USING ERRCODE = '22023';
  END IF;

  -- break_duration: integer >= 0, default 0.
  IF p_row -> 'break_duration' IS NULL OR jsonb_typeof(p_row -> 'break_duration') = 'null' THEN
    break_duration := 0;
  ELSIF jsonb_typeof(p_row -> 'break_duration') <> 'number'
     OR (p_row ->> 'break_duration')::numeric <> trunc((p_row ->> 'break_duration')::numeric)
     OR (p_row ->> 'break_duration')::numeric < 0
     OR (p_row ->> 'break_duration')::numeric > 2147483647 THEN
    RAISE EXCEPTION 'row %: break_duration must be an integer >= 0', p_idx USING ERRCODE = '22023';
  ELSE
    break_duration := (p_row ->> 'break_duration')::integer;
  END IF;

  -- capacity: integer >= 1, default 1.
  IF p_row -> 'capacity' IS NULL OR jsonb_typeof(p_row -> 'capacity') = 'null' THEN
    capacity := 1;
  ELSIF jsonb_typeof(p_row -> 'capacity') <> 'number'
     OR (p_row ->> 'capacity')::numeric <> trunc((p_row ->> 'capacity')::numeric)
     OR (p_row ->> 'capacity')::numeric < 1
     OR (p_row ->> 'capacity')::numeric > 2147483647 THEN
    RAISE EXCEPTION 'row %: capacity must be an integer >= 1', p_idx USING ERRCODE = '22023';
  ELSE
    capacity := (p_row ->> 'capacity')::integer;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Shared batch checks. Internal helper.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_shift_template_check_batch(
  p_restaurant_id uuid,
  p_rows jsonb
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.user_has_capability(p_restaurant_id, 'edit:scheduling') THEN
    RAISE EXCEPTION 'permission denied: edit:scheduling is required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'rows must be a list' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) < 1 OR jsonb_array_length(p_rows) > 50 THEN
    RAISE EXCEPTION 'rows must hold 1 to 50 items' USING ERRCODE = '22023';
  END IF;
END;
$$;

-- Lock the templates of an update or delete batch, in id order.
-- Returns the ids in batch order. Raises 22023 for a bad or repeated id,
-- and P0002 for an id that is not in the restaurant.
CREATE OR REPLACE FUNCTION public.mcp_shift_template_lock_rows(
  p_restaurant_id uuid,
  p_rows jsonb
)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids uuid[] := ARRAY[]::uuid[];
  v_row jsonb;
  v_idx integer := 0;
  v_id uuid;
  v_found integer;
BEGIN
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    IF jsonb_typeof(v_row -> 'id') IS DISTINCT FROM 'string'
       OR (v_row ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'row %: id must be a uuid', v_idx USING ERRCODE = '22023';
    END IF;
    v_id := (v_row ->> 'id')::uuid;
    IF v_id = ANY (v_ids) THEN
      RAISE EXCEPTION 'row %: id is repeated in the batch', v_idx USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(v_row -> 'updated_at') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'row %: updated_at must be text', v_idx USING ERRCODE = '22023';
    END IF;
    v_ids := v_ids || v_id;
    v_idx := v_idx + 1;
  END LOOP;

  PERFORM set_config('lock_timeout', '5s', true);

  PERFORM 1
  FROM public.shift_templates
  WHERE restaurant_id = p_restaurant_id
    AND id = ANY (v_ids)
  ORDER BY id
  FOR UPDATE;
  GET DIAGNOSTICS v_found = ROW_COUNT;

  IF v_found <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'NOT_FOUND: a template is not in this restaurant' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_ids;
END;
$$;

-- Raise 23505 when an active template other than p_exclude_id holds the slot.
CREATE OR REPLACE FUNCTION public.mcp_shift_template_check_slot(
  p_restaurant_id uuid,
  p_idx integer,
  p_exclude_id uuid,
  p_position text,
  p_start time,
  p_end time,
  p_days integer[],
  p_area text
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_other uuid;
BEGIN
  SELECT t.id INTO v_other
  FROM public.shift_templates t
  WHERE t.restaurant_id = p_restaurant_id
    AND t.is_active = true
    AND t.id IS DISTINCT FROM p_exclude_id
    AND t.position = p_position
    AND t.start_time = p_start
    AND t.end_time = p_end
    AND t.days = p_days
    AND COALESCE(t.area, '') = COALESCE(p_area, '')
  LIMIT 1;

  IF v_other IS NOT NULL THEN
    RAISE EXCEPTION 'row %: SLOT_TAKEN by template %', p_idx, v_other USING ERRCODE = '23505';
  END IF;
END;
$$;

-- JSON shape of one template row in an RPC result.
CREATE OR REPLACE FUNCTION public.mcp_shift_template_to_json(t public.shift_templates)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', t.id,
    'name', t.name,
    'position', t.position,
    'area', t.area,
    'days', to_jsonb(t.days),
    'start_time', to_char(t.start_time, 'HH24:MI'),
    'end_time', to_char(t.end_time, 'HH24:MI'),
    'break_duration', t.break_duration,
    'capacity', t.capacity,
    'is_active', t.is_active,
    'updated_at', t.updated_at::text
  );
$$;

-- ---------------------------------------------------------------------------
-- Create. All rows in one transaction. Any error rolls back every row.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_create_shift_templates(
  p_restaurant_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row jsonb;
  v_idx integer := 0;
  r record;
  v_new public.shift_templates;
  v_out jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.mcp_shift_template_check_batch(p_restaurant_id, p_rows);

  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    SELECT * INTO r FROM public.mcp_shift_template_parse_row(v_row, v_idx);
    PERFORM public.mcp_shift_template_check_slot(
      p_restaurant_id, v_idx, NULL, r.position, r.start_time, r.end_time, r.days, r.area);

    INSERT INTO public.shift_templates (
      restaurant_id, name, position, area, days, start_time, end_time,
      break_duration, capacity, is_active
    ) VALUES (
      p_restaurant_id, r.name, r.position, r.area, r.days, r.start_time, r.end_time,
      r.break_duration, r.capacity, true
    )
    RETURNING * INTO v_new;

    v_out := v_out || public.mcp_shift_template_to_json(v_new);
    v_idx := v_idx + 1;
  END LOOP;

  RETURN jsonb_build_object('count', v_idx, 'rows', v_out);
END;
$$;

-- ---------------------------------------------------------------------------
-- Update. Each row is the full merged row with its updated_at fingerprint.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_update_shift_templates(
  p_restaurant_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids uuid[];
  v_row jsonb;
  v_idx integer := 0;
  r record;
  v_active boolean;
  v_cur public.shift_templates;
  v_hhmm constant text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  v_new public.shift_templates;
  v_out jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.mcp_shift_template_check_batch(p_restaurant_id, p_rows);

  -- Check every row before the lock. A bad row then fails before any lock wait.
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    PERFORM public.mcp_shift_template_parse_row(v_row, v_idx, true);
    IF v_row ? 'is_active' AND jsonb_typeof(v_row -> 'is_active') NOT IN ('boolean', 'null') THEN
      RAISE EXCEPTION 'row %: is_active must be true or false', v_idx USING ERRCODE = '22023';
    END IF;
    v_idx := v_idx + 1;
  END LOOP;

  v_ids := public.mcp_shift_template_lock_rows(p_restaurant_id, p_rows);

  -- A separate statement: it sees every row that committed while the lock waited.
  -- Update compares only updated_at, so it reads the column, not the full impact.
  -- updated_at::text is the same formula as mcp_shift_template_impact.updated_at_text.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_rows) AS b(value)
    JOIN public.shift_templates t
      ON t.restaurant_id = p_restaurant_id
     AND t.id = (b.value ->> 'id')::uuid
    WHERE t.updated_at::text IS DISTINCT FROM b.value ->> 'updated_at'
  ) THEN
    RAISE EXCEPTION 'STALE_PREVIEW' USING ERRCODE = 'PT409';
  END IF;

  -- Write in batch order. The slot index is partial, so Postgres checks each row.
  v_idx := 0;
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    SELECT * INTO r FROM public.mcp_shift_template_parse_row(v_row, v_idx, true);
    SELECT * INTO v_cur FROM public.shift_templates t
    WHERE t.restaurant_id = p_restaurant_id AND t.id = (v_row ->> 'id')::uuid;

    -- A new time must be "HH:MM". A time with seconds must be the stored value.
    IF (v_row ->> 'start_time') !~ v_hhmm AND r.start_time IS DISTINCT FROM v_cur.start_time THEN
      RAISE EXCEPTION 'row %: start_time must be HH:MM', v_idx USING ERRCODE = '22023';
    END IF;
    IF (v_row ->> 'end_time') !~ v_hhmm AND r.end_time IS DISTINCT FROM v_cur.end_time THEN
      RAISE EXCEPTION 'row %: end_time must be HH:MM', v_idx USING ERRCODE = '22023';
    END IF;

    v_active := COALESCE((v_row ->> 'is_active')::boolean, v_cur.is_active);

    IF v_active THEN
      PERFORM public.mcp_shift_template_check_slot(
        p_restaurant_id, v_idx, (v_row ->> 'id')::uuid,
        r.position, r.start_time, r.end_time, r.days, r.area);
    END IF;

    UPDATE public.shift_templates t
    SET name = r.name,
        position = r.position,
        area = r.area,
        days = r.days,
        start_time = r.start_time,
        end_time = r.end_time,
        break_duration = r.break_duration,
        capacity = r.capacity,
        is_active = v_active
    WHERE t.restaurant_id = p_restaurant_id
      AND t.id = (v_row ->> 'id')::uuid
    RETURNING * INTO v_new;

    -- RLS can filter the row without an error, for example after a permission
    -- change during the loop. Then stop: the exception rolls back every row.
    IF NOT FOUND THEN
      RAISE EXCEPTION 'row %: template not found in restaurant', v_idx USING ERRCODE = 'P0002';
    END IF;

    v_out := v_out || public.mcp_shift_template_to_json(v_new);
    v_idx := v_idx + 1;
  END LOOP;

  RETURN jsonb_build_object('count', v_idx, 'rows', v_out);
END;
$$;

-- ---------------------------------------------------------------------------
-- Delete. Mode 'hide' sets is_active = false. Mode 'delete' is a hard DELETE.
-- Hide compares updated_at. Delete also compares shifts_hash and claims_hash.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_delete_shift_templates(
  p_restaurant_id uuid,
  p_mode text,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids uuid[];
  v_out jsonb;
  v_stale boolean;
  v_affected integer;
BEGIN
  PERFORM public.mcp_shift_template_check_batch(p_restaurant_id, p_rows);
  IF p_mode IS NULL OR p_mode NOT IN ('hide', 'delete') THEN
    RAISE EXCEPTION 'mode must be hide or delete' USING ERRCODE = '22023';
  END IF;

  v_ids := public.mcp_shift_template_lock_rows(p_restaurant_id, p_rows);

  -- Hard delete: lock the linked shifts too, in id order, after the template
  -- rows. A publish of a linked shift then cannot commit between the impact
  -- read and the DELETE. Thus published_linked_shifts in the result matches
  -- the shifts that the DELETE unlinks. The FK action (ON DELETE SET NULL)
  -- of the DELETE locks these shifts after the template rows anyway. This
  -- statement takes the same locks in the same order, only earlier.
  IF p_mode = 'delete' THEN
    PERFORM 1
    FROM public.shifts
    WHERE shift_template_id = ANY (v_ids)
    ORDER BY id
    FOR UPDATE;
  END IF;

  -- A separate statement: it sees every row that committed while the lock waited.
  -- One impact read gives the stale flag and the result rows.
  SELECT bool_or(
           i.updated_at_text IS DISTINCT FROM b.value ->> 'updated_at'
           OR (p_mode = 'delete' AND (
                 i.shifts_hash IS DISTINCT FROM b.value ->> 'shifts_hash'
              OR i.claims_hash IS DISTINCT FROM b.value ->> 'claims_hash'))),
         jsonb_agg(jsonb_build_object(
           'id', i.template_id,
           'linked_shifts', i.linked_shifts,
           'future_linked_shifts', i.future_linked_shifts,
           'published_linked_shifts', i.published_linked_shifts,
           'claims_pending', i.claims_pending,
           'claims_approved', i.claims_approved,
           'claims_rejected', i.claims_rejected,
           'claims_cancelled', i.claims_cancelled
         ) ORDER BY b.ord)
  INTO v_stale, v_out
  FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS b(value, ord)
  JOIN public.mcp_shift_template_impact(p_restaurant_id, v_ids) i
    ON i.template_id = (b.value ->> 'id')::uuid;

  IF v_stale IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'STALE_PREVIEW' USING ERRCODE = 'PT409';
  END IF;

  IF p_mode = 'hide' THEN
    UPDATE public.shift_templates
    SET is_active = false
    WHERE restaurant_id = p_restaurant_id
      AND id = ANY (v_ids);
  ELSE
    DELETE FROM public.shift_templates
    WHERE restaurant_id = p_restaurant_id
      AND id = ANY (v_ids);
  END IF;

  -- RLS can filter rows without an error. A short count means that some rows
  -- did not change. The exception rolls back the whole call.
  GET DIAGNOSTICS v_affected = ROW_COUNT;
  IF v_affected IS DISTINCT FROM cardinality(v_ids) THEN
    RAISE EXCEPTION 'NOT_FOUND: the write changed % of % templates', v_affected, cardinality(v_ids)
      USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('mode', p_mode, 'count', cardinality(v_ids), 'rows', v_out);
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.mcp_shift_template_impact(uuid, uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_shift_template_parse_row(jsonb, integer, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_shift_template_check_batch(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_shift_template_lock_rows(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_shift_template_check_slot(uuid, integer, uuid, text, time, time, integer[], text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_shift_template_to_json(public.shift_templates) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_create_shift_templates(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_update_shift_templates(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_delete_shift_templates(uuid, text, jsonb) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.mcp_shift_template_impact(uuid, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_shift_template_parse_row(jsonb, integer, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_shift_template_check_batch(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_shift_template_lock_rows(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_shift_template_check_slot(uuid, integer, uuid, text, time, time, integer[], text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_shift_template_to_json(public.shift_templates) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_create_shift_templates(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_update_shift_templates(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_delete_shift_templates(uuid, text, jsonb) TO authenticated;
