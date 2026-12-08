-- mcp_swap_shifts and mcp_apply_week_template: close the window between
-- the active check of the employees and the shift writes.
--
-- 1. employee_activity_lock_key(id): the advisory lock key of an employee.
-- 2. A BEFORE UPDATE trigger on employees takes that transaction lock when
--    is_active or status changes. It needs no UPDATE policy and no change
--    to the shared deactivate_employee RPC: each path that deactivates an
--    employee goes through the trigger.
-- 3. mcp_swap_shifts takes the locks of both holders, and
--    mcp_apply_week_template the locks of the employees of its entries.
--    Both take them before the shift row locks and before the active check.
--    A deactivation that starts after the check waits for the commit. The
--    check sees a deactivation that committed first.
--
-- CREATE OR REPLACE keeps the owner, the grants and the comments.

CREATE OR REPLACE FUNCTION public.employee_activity_lock_key(p_employee_id UUID)
RETURNS BIGINT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $$
  SELECT hashtextextended('employee_activity:' || p_employee_id::text, 0);
$$;

CREATE OR REPLACE FUNCTION public.employees_lock_activity_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(public.employee_activity_lock_key(NEW.id));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS employees_lock_activity_change ON public.employees;
CREATE TRIGGER employees_lock_activity_change
  BEFORE UPDATE OF is_active, status ON public.employees
  FOR EACH ROW
  WHEN (OLD.is_active IS DISTINCT FROM NEW.is_active OR OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.employees_lock_activity_change();

CREATE OR REPLACE FUNCTION public.mcp_swap_shifts(
  p_restaurant_id UUID,
  p_shift_a UUID,
  p_expected_a TIMESTAMPTZ,
  p_shift_b UUID,
  p_expected_b TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
AS $$
DECLARE
  v_a public.shifts;
  v_b public.shifts;
  v_new_a TIMESTAMPTZ;
  v_new_b TIMESTAMPTZ;
BEGIN
  IF public.user_has_capability(p_restaurant_id, 'edit:scheduling') IS NOT TRUE THEN
    RAISE EXCEPTION 'Swapping shifts needs the edit:scheduling permission.' USING ERRCODE = '42501';
  END IF;
  IF p_shift_a IS NULL OR p_shift_b IS NULL OR p_shift_a = p_shift_b THEN
    RAISE EXCEPTION 'Give two different shifts.' USING ERRCODE = '22023';
  END IF;

  -- Take the activity locks of the two holders first, in id order, then the
  -- shift row locks. deactivate_employee updates the employee (and takes the
  -- same lock in its trigger) before it cancels shifts, so the order is the
  -- same in both paths and they cannot deadlock. A holder change after this
  -- read changes the shift stamp, and the stamp check below gives PT409.
  PERFORM pg_advisory_xact_lock(public.employee_activity_lock_key(x.employee_id))
  FROM (
    SELECT DISTINCT s.employee_id FROM public.shifts s
    WHERE s.id IN (p_shift_a, p_shift_b) AND s.restaurant_id = p_restaurant_id
      AND s.employee_id IS NOT NULL
    ORDER BY s.employee_id
  ) x;

  PERFORM 1 FROM public.shifts s
  WHERE s.id IN (p_shift_a, p_shift_b) AND s.restaurant_id = p_restaurant_id
  ORDER BY s.id
  FOR UPDATE;

  SELECT * INTO v_a FROM public.shifts s WHERE s.id = p_shift_a AND s.restaurant_id = p_restaurant_id;
  SELECT * INTO v_b FROM public.shifts s WHERE s.id = p_shift_b AND s.restaurant_id = p_restaurant_id;
  IF v_a.id IS NULL OR v_b.id IS NULL THEN
    RAISE EXCEPTION 'Shift not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_a.updated_at IS DISTINCT FROM p_expected_a OR v_b.updated_at IS DISTINCT FROM p_expected_b THEN
    RAISE EXCEPTION 'A shift changed after the preview.' USING ERRCODE = 'PT409';
  END IF;
  IF v_a.employee_id = v_b.employee_id THEN
    RAISE EXCEPTION 'The two shifts have the same employee.' USING ERRCODE = '22023';
  END IF;
  IF v_a.status = 'cancelled' OR v_b.status = 'cancelled' THEN
    RAISE EXCEPTION 'A cancelled shift cannot be swapped.' USING ERRCODE = '22023';
  END IF;
  -- Each new holder must be active now. A deactivation with no shift
  -- cancellation leaves the shift stamps the same, so the stamp check does
  -- not see it. The activity locks above hold off a deactivation until this
  -- transaction ends, and this read sees one that committed before them.
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[v_a.employee_id, v_b.employee_id]) AS x(employee_id)
    WHERE x.employee_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.employees e
        WHERE e.id = x.employee_id AND e.restaurant_id = p_restaurant_id AND e.is_active
      )
  ) THEN
    RAISE EXCEPTION 'An employee of the swap is not active.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.shifts SET
    employee_id = v_b.employee_id,
    recurrence_parent_id = NULL, is_recurring = false, recurrence_pattern = NULL
  WHERE id = v_a.id
  RETURNING updated_at INTO v_new_a;

  UPDATE public.shifts SET
    employee_id = v_a.employee_id,
    recurrence_parent_id = NULL, is_recurring = false, recurrence_pattern = NULL
  WHERE id = v_b.id
  RETURNING updated_at INTO v_new_b;

  IF v_new_a IS NULL OR v_new_b IS NULL THEN
    -- RLS hid a row from the UPDATE.
    RAISE EXCEPTION 'You cannot change one of these shifts.' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'shifts', jsonb_build_array(
      jsonb_build_object('id', v_a.id, 'employee_id', v_b.employee_id, 'updated_at', v_new_a),
      jsonb_build_object('id', v_b.id, 'employee_id', v_a.employee_id, 'updated_at', v_new_b)));
END;
$$;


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

  -- The same range as the preview read (loadWeekShifts).
  v_read_start := p_target_start - interval '1 day';
  v_read_end := p_target_end + interval '1 day';

  PERFORM 1 FROM public.shifts s
  WHERE s.restaurant_id = p_restaurant_id
    AND s.start_time >= v_read_start AND s.start_time <= v_read_end
  ORDER BY s.id
  FOR UPDATE;

  IF EXISTS (
    (SELECT s.id, s.updated_at FROM public.shifts s
     WHERE s.restaurant_id = p_restaurant_id
       AND s.start_time >= v_read_start AND s.start_time <= v_read_end
     EXCEPT
     SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_expected_shifts) e)
    UNION ALL
    (SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_expected_shifts) e
     EXCEPT
     SELECT s.id, s.updated_at FROM public.shifts s
     WHERE s.restaurant_id = p_restaurant_id
       AND s.start_time >= v_read_start AND s.start_time <= v_read_end)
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

