-- mcp_deactivate_employee: compare the updated_at of each preview shift, not
-- only its id.
--
-- 20261208160000 compared the ids of the future shifts with the preview ids.
-- A preview shift that another session changed after the connector check
-- kept its id, so the function cancelled a shift that differs from the
-- preview. The function now takes the (id, updated_at) pairs of the preview,
-- as mcp_apply_week_template does, and gives PT409 when a pair differs.
--
-- The parameter type changes (UUID[] to JSONB), so this drops the old
-- function and creates the new one with its grants.
--
-- SECURITY INVOKER: the RLS of shifts and employees applies.
--
-- Errors:
--   42501  no manage:employees, or the user cannot change a preview shift
--   P0002  no such employee in the restaurant
--   PT409  the future shifts changed after the preview
--   22023  p_expected_shifts is not an array, or a value has the wrong type
SET lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.mcp_deactivate_employee(UUID, UUID, TEXT, DATE, UUID[]);

CREATE FUNCTION public.mcp_deactivate_employee(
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
  IF NOT EXISTS (
    SELECT 1 FROM public.employees e WHERE e.id = p_employee_id AND e.restaurant_id = p_restaurant_id
  ) THEN
    RAISE EXCEPTION 'No such employee in the restaurant.' USING ERRCODE = 'P0002';
  END IF;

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

REVOKE ALL ON FUNCTION public.mcp_deactivate_employee(UUID, UUID, TEXT, DATE, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_deactivate_employee(UUID, UUID, TEXT, DATE, JSONB) TO authenticated;

COMMENT ON FUNCTION public.mcp_deactivate_employee(UUID, UUID, TEXT, DATE, JSONB) IS
  'The set_employee_status connector tool. Deactivates an employee and cancels only the preview shifts. '
  'SECURITY INVOKER. Needs manage:employees. PT409 when a preview shift is new, removed or changed.';

RESET lock_timeout;
