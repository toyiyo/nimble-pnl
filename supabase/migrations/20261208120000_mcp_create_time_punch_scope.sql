-- mcp_create_time_punch is SECURITY DEFINER, so RLS does not apply. The
-- version of 20261207120100 checked p_punch_id in time_punches and in
-- time_punch_audit_log with no restaurant filter. A manager of restaurant A
-- could send the punch id of restaurant B and read 'duplicate' or 'deleted'
-- from the answer. That told the manager that the id exists in B.
--
-- This version reads only the rows of p_restaurant_id:
--   - 'deleted' only when the audit log of this restaurant holds the id.
--   - 'duplicate' only when the punch of this restaurant holds the id.
--   - An id that a punch of another restaurant holds raises 22023. The
--     primary key is global, so the INSERT cannot use that id.
CREATE OR REPLACE FUNCTION public.mcp_create_time_punch(
  p_restaurant_id UUID,
  p_punch_id UUID,
  p_employee_id UUID,
  p_punch_type TEXT,
  p_punch_time TIMESTAMPTZ,
  p_notes TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.time_punches;
BEGIN
  PERFORM public.mcp_time_punch_check(p_restaurant_id, p_reason);

  IF p_punch_type IS NULL OR p_punch_type NOT IN ('clock_in', 'clock_out', 'break_start', 'break_end') THEN
    RAISE EXCEPTION 'punch_type must be clock_in, clock_out, break_start, or break_end.' USING ERRCODE = '22023';
  END IF;
  IF p_punch_time IS NULL THEN
    RAISE EXCEPTION 'punch_time is required.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.employees e WHERE e.id = p_employee_id AND e.restaurant_id = p_restaurant_id
  ) THEN
    RAISE EXCEPTION 'Employee not found.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
       SELECT 1 FROM public.time_punches t
       WHERE t.id = p_punch_id AND t.restaurant_id = p_restaurant_id
     )
     AND EXISTS (
       SELECT 1 FROM public.time_punch_audit_log a
       WHERE a.punch_id = p_punch_id AND a.restaurant_id = p_restaurant_id
     ) THEN
    RETURN jsonb_build_object('status', 'deleted', 'punch_id', p_punch_id);
  END IF;

  INSERT INTO public.time_punches
    (id, restaurant_id, employee_id, punch_type, punch_time, notes, created_by, modified_by)
  VALUES
    (p_punch_id, p_restaurant_id, p_employee_id, p_punch_type, p_punch_time, p_notes, auth.uid(), auth.uid())
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.time_punches t
      WHERE t.id = p_punch_id AND t.restaurant_id = p_restaurant_id
    ) THEN
      RETURN jsonb_build_object('status', 'duplicate', 'punch_id', p_punch_id);
    END IF;
    RAISE EXCEPTION 'The punch id is in use. Run the preview again.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.time_punch_audit_log
    (restaurant_id, punch_id, employee_id, action, before, after, reason, changed_by)
  VALUES
    (p_restaurant_id, v_row.id, v_row.employee_id, 'create', NULL,
     public.mcp_time_punch_snapshot(v_row), btrim(p_reason), auth.uid());

  RETURN jsonb_build_object('status', 'created', 'punch_id', v_row.id, 'updated_at', v_row.updated_at);
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_create_time_punch(UUID, UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_create_time_punch(UUID, UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT) TO authenticated;
