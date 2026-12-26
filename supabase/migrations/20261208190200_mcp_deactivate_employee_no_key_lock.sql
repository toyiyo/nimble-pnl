-- mcp_deactivate_employee: lock the employee row FOR NO KEY UPDATE.
--
-- 20261208190100 locked the employee row FOR UPDATE and then waited for the
-- employee activity lock. mcp_swap_shifts holds the activity lock and then
-- changes shifts.employee_id. The foreign-key check of that change takes a
-- KEY SHARE lock on the employee row. FOR UPDATE conflicts with KEY SHARE,
-- so the swap and the deactivation could wait for each other: a deadlock.
--
-- FOR NO KEY UPDATE does not conflict with KEY SHARE. It is also the lock
-- of the UPDATE in deactivate_employee, which changes no key column. So the
-- function takes no stronger row lock than the web deactivation path. The
-- lock order and the signature do not change, so the grants stay.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.mcp_deactivate_employee(
  p_restaurant_id UUID,
  p_employee_id UUID,
  p_reason TEXT,
  p_termination_date DATE,
  p_expected_shifts JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
AS $$
DECLARE
  v_current UUID[];
  v_cancelled INT;
BEGIN
  IF public.user_has_capability(p_restaurant_id, 'manage:employees') IS NOT TRUE THEN
    RAISE EXCEPTION 'Deactivating an employee needs the manage:employees permission.' USING ERRCODE = '42501';
  END IF;
  IF p_expected_shifts IS NULL OR jsonb_typeof(p_expected_shifts) <> 'array' THEN
    RAISE EXCEPTION 'p_expected_shifts must be an array.' USING ERRCODE = '22023';
  END IF;
  -- The employee row lock and then the activity lock, before the shift
  -- locks. This is the order of deactivate_employee (its UPDATE, then its
  -- trigger) and of mcp_swap_shifts (the activity lock, then the shifts).
  PERFORM 1 FROM public.employees e
  WHERE e.id = p_employee_id AND e.restaurant_id = p_restaurant_id
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such employee in the restaurant.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM pg_advisory_xact_lock(public.employee_activity_lock_key(p_employee_id));

  -- Lock the future shifts, then compare each (id, updated_at) pair with the
  -- preview. A new, removed or changed shift gives PT409.
  SELECT COALESCE(array_agg(f.id), '{}') INTO v_current
  FROM (
    SELECT s.id FROM public.shifts s
    WHERE s.restaurant_id = p_restaurant_id
      AND s.employee_id = p_employee_id
      AND s.status = 'scheduled'
      AND s.start_time > now()
    ORDER BY s.id
    FOR UPDATE
  ) f;

  IF EXISTS (
    (SELECT s.id, s.updated_at FROM public.shifts s WHERE s.id = ANY (v_current)
     EXCEPT
     SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_expected_shifts) e)
    UNION ALL
    (SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_expected_shifts) e
     EXCEPT
     SELECT s.id, s.updated_at FROM public.shifts s WHERE s.id = ANY (v_current))
  ) THEN
    RAISE EXCEPTION 'The future shifts of the employee changed after the preview.' USING ERRCODE = 'PT409';
  END IF;

  PERFORM public.deactivate_employee(p_employee_id, auth.uid(), p_reason, false, p_termination_date);

  UPDATE public.shifts SET status = 'cancelled'
  WHERE id = ANY (v_current)
    AND restaurant_id = p_restaurant_id;
  GET DIAGNOSTICS v_cancelled = ROW_COUNT;

  -- RLS hides a row from an UPDATE with no error. Do not report a partial cancel.
  IF v_cancelled <> cardinality(v_current) THEN
    RAISE EXCEPTION 'You cannot cancel each future shift of the employee.' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object('employee_id', p_employee_id, 'cancelled_count', v_cancelled);
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'A value in p_expected_shifts has the wrong type: %', SQLERRM USING ERRCODE = '22023';
END;
$$;

RESET lock_timeout;
