-- Rechecks inside the connector RPCs, after a review of PR #908.
--
-- 1. mcp_update_employee: a change to contractor pay needs a payment
--    interval. With no interval, the daily labor cost is 0.
-- 2. mcp_swap_shifts: each new holder must be active at the write.
-- 3. mcp_apply_week_template: the caller sends only the entries of the
--    employees that were active at the preview. An employee who is inactive
--    at the write gives PT409 before a delete. The advisory lock is for the
--    restaurant, not for one week, so two merge applies of adjacent weeks
--    cannot add overlapping shifts.
-- 4. mcp_update_time_punch: an explicit null punch_type gives 22023.
-- 5. lock_timeout: the earlier migrations set it for the migration session
--    only. A function-level SET applies it to each API call, so a wait for
--    a row lock stops after 5 s with 55P03 (CONFLICT_RETRY).
--
-- CREATE OR REPLACE keeps the owner, the grants and the comments.

CREATE OR REPLACE FUNCTION public.mcp_update_employee(
  p_restaurant_id UUID,
  p_employee_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_changes JSONB,
  p_effective_date DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
AS $$
DECLARE
  v_plain_keys CONSTANT TEXT[] := ARRAY[
    'name', 'position', 'area', 'employment_type', 'notes', 'hire_date',
    'tip_eligible', 'requires_time_punch'];
  v_pay_keys CONSTANT TEXT[] := ARRAY[
    'compensation_type', 'hourly_rate', 'salary_amount', 'pay_period_type',
    'contractor_payment_amount', 'contractor_payment_interval'];
  v_key TEXT;
  v_found BOOLEAN;
  v_old_type TEXT;
  v_type TEXT;
  v_amount_key TEXT;
  v_amount INTEGER;
  v_pay_change BOOLEAN;
  v_history BOOLEAN := false;
  v_updated_at TIMESTAMPTZ;
BEGIN
  IF public.user_has_role(p_restaurant_id, ARRAY['owner', 'manager']) IS NOT TRUE THEN
    RAISE EXCEPTION 'Only an owner or a manager can change an employee.' USING ERRCODE = '42501';
  END IF;

  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object' OR p_changes = '{}'::jsonb THEN
    RAISE EXCEPTION 'p_changes must be a non-empty object.' USING ERRCODE = '22023';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(p_changes) LOOP
    IF NOT (v_key = ANY (v_plain_keys) OR v_key = ANY (v_pay_keys)) THEN
      RAISE EXCEPTION 'Unknown field: %', v_key USING ERRCODE = '22023';
    END IF;
  END LOOP;

  v_pay_change := p_changes ?| v_pay_keys;
  IF v_pay_change
     AND public.user_has_capability(p_restaurant_id, 'view:pay_rates') IS NOT TRUE THEN
    RAISE EXCEPTION 'A pay change needs the view:pay_rates permission.' USING ERRCODE = '42501';
  END IF;

  -- Lock the row, then compare updated_at. These columns are readable.
  SELECT true, e.compensation_type
    INTO v_found, v_old_type
  FROM public.employees e
  WHERE e.id = p_employee_id AND e.restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'Employee not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.employees e
    WHERE e.id = p_employee_id AND e.updated_at = p_expected_updated_at
  ) THEN
    RAISE EXCEPTION 'The employee changed after the preview.' USING ERRCODE = 'PT409';
  END IF;

  v_type := COALESCE(p_changes->>'compensation_type', v_old_type);
  IF v_pay_change AND (v_type NOT IN ('hourly', 'salary', 'contractor') OR v_old_type = 'daily_rate') THEN
    RAISE EXCEPTION 'The connector cannot change daily rate pay. Use the web app.' USING ERRCODE = '22023';
  END IF;
  -- A contractor with no payment interval gets a daily labor cost of 0.
  -- contractor_payment_interval is readable (not a pay amount column).
  IF v_pay_change AND v_type = 'contractor' AND COALESCE(
       p_changes->>'contractor_payment_interval',
       (SELECT e.contractor_payment_interval FROM public.employees e WHERE e.id = p_employee_id)) IS NULL THEN
    RAISE EXCEPTION 'A contractor employee needs contractor_payment_interval.' USING ERRCODE = '22023';
  END IF;

  -- The plain columns. Each one keeps its value when the key is absent.
  UPDATE public.employees e SET
    name = CASE WHEN p_changes ? 'name' THEN p_changes->>'name' ELSE e.name END,
    position = CASE WHEN p_changes ? 'position' THEN p_changes->>'position' ELSE e.position END,
    area = CASE WHEN p_changes ? 'area' THEN p_changes->>'area' ELSE e.area END,
    employment_type = CASE WHEN p_changes ? 'employment_type' THEN p_changes->>'employment_type' ELSE e.employment_type END,
    notes = CASE WHEN p_changes ? 'notes' THEN p_changes->>'notes' ELSE e.notes END,
    hire_date = CASE WHEN p_changes ? 'hire_date' THEN (p_changes->>'hire_date')::date ELSE e.hire_date END,
    tip_eligible = CASE WHEN p_changes ? 'tip_eligible' THEN (p_changes->>'tip_eligible')::boolean ELSE e.tip_eligible END,
    requires_time_punch = CASE WHEN p_changes ? 'requires_time_punch'
      THEN (p_changes->>'requires_time_punch')::boolean ELSE e.requires_time_punch END,
    compensation_type = v_type,
    pay_period_type = CASE WHEN p_changes ? 'pay_period_type' THEN p_changes->>'pay_period_type' ELSE e.pay_period_type END,
    contractor_payment_interval = CASE WHEN p_changes ? 'contractor_payment_interval'
      THEN p_changes->>'contractor_payment_interval' ELSE e.contractor_payment_interval END
  WHERE e.id = p_employee_id AND e.restaurant_id = p_restaurant_id;

  -- The pay amounts: one UPDATE each, with no read of a pay column.
  IF p_changes ? 'hourly_rate' THEN
    UPDATE public.employees SET hourly_rate = (p_changes->>'hourly_rate')::integer
    WHERE id = p_employee_id AND restaurant_id = p_restaurant_id;
  END IF;
  IF p_changes ? 'salary_amount' THEN
    UPDATE public.employees SET salary_amount = (p_changes->>'salary_amount')::integer
    WHERE id = p_employee_id AND restaurant_id = p_restaurant_id;
  END IF;
  IF p_changes ? 'contractor_payment_amount' THEN
    UPDATE public.employees SET contractor_payment_amount = (p_changes->>'contractor_payment_amount')::integer
    WHERE id = p_employee_id AND restaurant_id = p_restaurant_id;
  END IF;

  -- The history row, as the web UI writes it (EmployeeDialog.tsx:400-450).
  IF v_pay_change THEN
    v_amount_key := CASE v_type
      WHEN 'hourly' THEN 'hourly_rate'
      WHEN 'salary' THEN 'salary_amount'
      ELSE 'contractor_payment_amount' END;
    IF NOT p_changes ? v_amount_key THEN
      RAISE EXCEPTION 'A pay change needs %.', v_amount_key USING ERRCODE = '22023';
    END IF;
    v_amount := (p_changes->>v_amount_key)::integer;
    IF v_amount IS NULL OR v_amount <= 0 THEN
      RAISE EXCEPTION '% must be more than 0.', v_amount_key USING ERRCODE = '22023';
    END IF;
    IF p_effective_date IS NULL THEN
      RAISE EXCEPTION 'p_effective_date is required for a pay change.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.employee_compensation_history
      (employee_id, restaurant_id, compensation_type, amount_cents, pay_period_type, effective_date)
    VALUES (
      p_employee_id, p_restaurant_id, v_type, v_amount,
      CASE WHEN v_type = 'salary' THEN
        COALESCE(p_changes->>'pay_period_type',
                 (SELECT e.pay_period_type FROM public.employees e WHERE e.id = p_employee_id))
      END,
      p_effective_date)
    ON CONFLICT (employee_id, effective_date) DO UPDATE SET
      compensation_type = EXCLUDED.compensation_type,
      amount_cents = EXCLUDED.amount_cents,
      pay_period_type = EXCLUDED.pay_period_type;
    v_history := true;
  END IF;

  SELECT e.updated_at INTO v_updated_at FROM public.employees e WHERE e.id = p_employee_id;

  RETURN jsonb_build_object(
    'employee_id', p_employee_id,
    'updated_at', v_updated_at,
    'history_written', v_history,
    'effective_date', CASE WHEN v_history THEN p_effective_date END);
EXCEPTION
  WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format THEN
    RAISE EXCEPTION 'A value in p_changes has the wrong type: %', SQLERRM USING ERRCODE = '22023';
  WHEN check_violation THEN
    RAISE EXCEPTION 'A value breaks a rule of the employees table: %', SQLERRM USING ERRCODE = '22023';
END;
$$;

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
  -- not see it.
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

CREATE OR REPLACE FUNCTION public.mcp_update_time_punch(
  p_restaurant_id UUID,
  p_punch_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_changes JSONB,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
AS $$
DECLARE
  v_before public.time_punches;
  v_after public.time_punches;
  v_key TEXT;
BEGIN
  PERFORM public.mcp_time_punch_check(p_restaurant_id, p_reason);

  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object' OR p_changes = '{}'::jsonb THEN
    RAISE EXCEPTION 'p_changes must be a non-empty object.' USING ERRCODE = '22023';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(p_changes) LOOP
    IF v_key NOT IN ('punch_type', 'punch_time', 'notes') THEN
      RAISE EXCEPTION 'Unknown field: %', v_key USING ERRCODE = '22023';
    END IF;
  END LOOP;
  -- An explicit JSON null is a bad value too. An absent key keeps the type.
  IF p_changes ? 'punch_type'
     AND (p_changes->>'punch_type' IS NULL
          OR (p_changes->>'punch_type') NOT IN ('clock_in', 'clock_out', 'break_start', 'break_end')) THEN
    RAISE EXCEPTION 'punch_type must be clock_in, clock_out, break_start, or break_end.' USING ERRCODE = '22023';
  END IF;
  IF p_changes ? 'punch_time' AND p_changes->>'punch_time' IS NULL THEN
    RAISE EXCEPTION 'punch_time cannot be null.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_before
  FROM public.time_punches tp
  WHERE tp.id = p_punch_id AND tp.restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF v_before.id IS NULL THEN
    RAISE EXCEPTION 'Time punch not found.' USING ERRCODE = 'P0002';
  END IF;
  IF COALESCE(v_before.updated_at, v_before.created_at) IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'The time punch changed after the preview.' USING ERRCODE = 'PT409';
  END IF;

  UPDATE public.time_punches tp SET
    punch_type = CASE WHEN p_changes ? 'punch_type' THEN p_changes->>'punch_type' ELSE tp.punch_type END,
    punch_time = CASE WHEN p_changes ? 'punch_time' THEN (p_changes->>'punch_time')::timestamptz ELSE tp.punch_time END,
    notes = CASE WHEN p_changes ? 'notes' THEN p_changes->>'notes' ELSE tp.notes END,
    modified_by = auth.uid()
  WHERE tp.id = p_punch_id
  RETURNING * INTO v_after;

  INSERT INTO public.time_punch_audit_log
    (restaurant_id, punch_id, employee_id, action, before, after, reason, changed_by)
  VALUES
    (p_restaurant_id, p_punch_id, v_before.employee_id, 'update',
     public.mcp_time_punch_snapshot(v_before), public.mcp_time_punch_snapshot(v_after),
     btrim(p_reason), auth.uid());

  RETURN jsonb_build_object('status', 'updated', 'punch_id', p_punch_id, 'updated_at', v_after.updated_at);
EXCEPTION
  WHEN invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'punch_time is not a valid time: %', SQLERRM USING ERRCODE = '22023';
END;
$$;

ALTER FUNCTION public.mcp_batch_update_shifts(UUID, JSONB) SET lock_timeout = '5s';
ALTER FUNCTION public.mcp_save_tip_split(UUID, DATE, UUID, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB)
  SET lock_timeout = '5s';
ALTER FUNCTION public.mcp_create_time_punch(UUID, UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT) SET lock_timeout = '5s';
ALTER FUNCTION public.mcp_delete_time_punch(UUID, UUID, TIMESTAMPTZ, TEXT) SET lock_timeout = '5s';
