-- mcp_apply_week_template: read each shift that overlaps the read range,
-- not only each shift that starts in it.
--
-- The preview (loadWeekShifts) and this function read the shifts with a
-- start_time from p_target_start - 1 day to p_target_end + 1 day. A valid
-- shift that starts before that range and ends in the week (a shift of
-- more than one day) was not in the preview. The merge INSERT checks every
-- shift of the employee, so it skipped the entry, and the insert count of
-- 20261208170000 gave PT409 at each confirm, also when nothing changed.
--
-- The preview and this function now read each shift whose time range
-- overlaps the read range: start_time <= read end and end_time >= read
-- start. Each template entry is inside the read range, so each shift that
-- overlaps an entry is in the preview and in p_expected_shifts. The insert
-- count still gives PT409 for an overlap added after the preview.
--
-- The replace delete does not change: it deletes only the unlocked preview
-- shifts that start in the target week. The signature does not change, so
-- the grants stay.

CREATE OR REPLACE FUNCTION public.mcp_apply_week_template(
  p_restaurant_id UUID,
  p_template_id UUID,
  p_expected_template_updated_at TIMESTAMPTZ,
  p_target_start TIMESTAMPTZ,
  p_target_end TIMESTAMPTZ,
  p_shifts JSONB,
  p_merge_mode TEXT,
  p_expected_shifts JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
AS $$
DECLARE
  v_template_updated_at TIMESTAMPTZ;
  v_read_start TIMESTAMPTZ;
  v_read_end TIMESTAMPTZ;
  v_delete_ids UUID[];
  v_deleted_count INT := 0;
  v_inserted_count INT := 0;
  v_expected_inserts INT;
  v_total INT;
BEGIN
  IF public.user_has_capability(p_restaurant_id, 'edit:scheduling') IS NOT TRUE THEN
    RAISE EXCEPTION 'Applying a week template needs the edit:scheduling permission.' USING ERRCODE = '42501';
  END IF;
  IF p_merge_mode IS NULL OR p_merge_mode NOT IN ('replace', 'merge') THEN
    RAISE EXCEPTION 'p_merge_mode must be replace or merge.' USING ERRCODE = '22023';
  END IF;
  IF p_shifts IS NULL OR jsonb_typeof(p_shifts) <> 'array' THEN
    RAISE EXCEPTION 'p_shifts must be an array.' USING ERRCODE = '22023';
  END IF;
  IF p_expected_shifts IS NULL OR jsonb_typeof(p_expected_shifts) <> 'array' THEN
    RAISE EXCEPTION 'p_expected_shifts must be an array.' USING ERRCODE = '22023';
  END IF;
  IF p_target_start IS NULL OR p_target_end IS NULL OR p_target_end <= p_target_start THEN
    RAISE EXCEPTION 'p_target_end must be after p_target_start.' USING ERRCODE = '22023';
  END IF;
  v_total := jsonb_array_length(p_shifts);

  -- One apply at a time for a restaurant. A lock for each week let two
  -- merge applies of adjacent weeks add overlapping shifts (an overnight
  -- Sunday entry and a Monday entry of the next week).
  PERFORM pg_advisory_xact_lock(
    hashtextextended('mcp_apply_week_template:' || p_restaurant_id::text, 0));
  -- The activity locks of the employees of the sent entries, in id order and
  -- before the shift row locks (the order of mcp_swap_shifts and of
  -- deactivate_employee). A deactivation waits for this apply to commit, and
  -- the active check below sees one that committed first.
  PERFORM pg_advisory_xact_lock(public.employee_activity_lock_key(x.employee_id))
  FROM (
    SELECT DISTINCT (elem->>'employee_id')::uuid AS employee_id
    FROM jsonb_array_elements(p_shifts) elem
    WHERE elem->>'employee_id' IS NOT NULL
    ORDER BY 1
  ) x;

  SELECT t.updated_at INTO v_template_updated_at
  FROM public.schedule_plan_templates t
  WHERE t.id = p_template_id AND t.restaurant_id = p_restaurant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Week template not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_template_updated_at IS DISTINCT FROM p_expected_template_updated_at THEN
    RAISE EXCEPTION 'The template changed after the preview.' USING ERRCODE = 'PT409';
  END IF;

  -- The same range as the preview read (loadWeekShifts). A shift is in the
  -- read when its time range overlaps this range.
  v_read_start := p_target_start - interval '1 day';
  v_read_end := p_target_end + interval '1 day';

  PERFORM 1 FROM public.shifts s
  WHERE s.restaurant_id = p_restaurant_id
    AND s.start_time <= v_read_end AND s.end_time >= v_read_start
  ORDER BY s.id
  FOR UPDATE;

  IF EXISTS (
    (SELECT s.id, s.updated_at FROM public.shifts s
     WHERE s.restaurant_id = p_restaurant_id
       AND s.start_time <= v_read_end AND s.end_time >= v_read_start
     EXCEPT
     SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_expected_shifts) e)
    UNION ALL
    (SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_expected_shifts) e
     EXCEPT
     SELECT s.id, s.updated_at FROM public.shifts s
     WHERE s.restaurant_id = p_restaurant_id
       AND s.start_time <= v_read_end AND s.end_time >= v_read_start)
  ) THEN
    RAISE EXCEPTION 'The shifts of the week changed after the preview.' USING ERRCODE = 'PT409';
  END IF;

  -- The caller sends only the entries of the employees that were active at
  -- the preview. An employee who is inactive now changes the result of the
  -- preview: stop before a delete.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_shifts) elem
    WHERE NOT EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = (elem->>'employee_id')::uuid AND e.restaurant_id = p_restaurant_id AND e.is_active
    )
  ) THEN
    RAISE EXCEPTION 'An employee of the template is not active now.' USING ERRCODE = 'PT409';
  END IF;

  IF p_merge_mode = 'replace' THEN
    SELECT coalesce(array_agg(s.id), '{}') INTO v_delete_ids
    FROM public.shifts s
    WHERE s.restaurant_id = p_restaurant_id
      AND s.locked = false
      AND s.start_time >= p_target_start
      AND s.start_time <= p_target_end
      AND s.id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(p_expected_shifts) e);

    DELETE FROM public.shifts s
    WHERE s.restaurant_id = p_restaurant_id AND s.id = ANY (v_delete_ids);
    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
    IF v_deleted_count <> cardinality(v_delete_ids) THEN
      -- RLS hid a row from the DELETE.
      RAISE EXCEPTION 'You cannot delete one of the shifts of the week.' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- The inserts of the preview. A merge skips an entry that overlaps a
  -- shift of the preview. Those shifts are locked and unchanged here, so
  -- this count is the create count of the preview.
  SELECT count(*)::int INTO v_expected_inserts
  FROM jsonb_array_elements(p_shifts) AS elem
  WHERE p_merge_mode = 'replace'
     OR NOT EXISTS (
       SELECT 1 FROM public.shifts s
       WHERE s.restaurant_id = p_restaurant_id
         AND s.id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(p_expected_shifts) e)
         AND s.employee_id = (elem->>'employee_id')::uuid
         AND s.start_time < (elem->>'end_time')::timestamptz
         AND s.end_time > (elem->>'start_time')::timestamptz
     );

  INSERT INTO public.shifts (
    restaurant_id, employee_id, start_time, end_time,
    break_duration, position, notes, status, is_published, locked
  )
  SELECT
    p_restaurant_id,
    (elem->>'employee_id')::uuid,
    (elem->>'start_time')::timestamptz,
    (elem->>'end_time')::timestamptz,
    (elem->>'break_duration')::int,
    elem->>'position',
    NULLIF(elem->>'notes', 'null'),
    'scheduled',
    false,
    false
  FROM jsonb_array_elements(p_shifts) AS elem
  JOIN public.employees e
    ON e.id = (elem->>'employee_id')::uuid
   AND e.restaurant_id = p_restaurant_id
   AND e.is_active
  WHERE p_merge_mode = 'replace'
     OR NOT EXISTS (
       SELECT 1 FROM public.shifts s
       WHERE s.restaurant_id = p_restaurant_id
         AND s.employee_id = (elem->>'employee_id')::uuid
         AND s.start_time < (elem->>'end_time')::timestamptz
         AND s.end_time > (elem->>'start_time')::timestamptz
     );
  GET DIAGNOSTICS v_inserted_count = ROW_COUNT;
  -- A shift that another write added after the locks (the web create path
  -- takes no apply lock) can turn a create of the preview into a skip. The
  -- preview then does not match the result: roll back.
  IF v_inserted_count <> v_expected_inserts THEN
    RAISE EXCEPTION 'A shift that overlaps the template was added after the preview.' USING ERRCODE = 'PT409';
  END IF;

  RETURN jsonb_build_object(
    'inserted_count', v_inserted_count,
    'skipped_count', v_total - v_inserted_count,
    'deleted_count', v_deleted_count
  );
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'A value in p_shifts or p_expected_shifts has the wrong type: %', SQLERRM USING ERRCODE = '22023';
END;
$$;
