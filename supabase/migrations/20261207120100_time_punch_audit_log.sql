-- time_punch_audit_log and the 3 punch write functions of the connector.
-- Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D8.
--
-- Each function writes the punch and one audit row in the same transaction.
-- The audit row holds who, when, the row before, the row after, and the
-- reason.
--
-- SECURITY DEFINER: the audit table has no write policy, so only these
-- functions write it. Each function checks the caller itself:
--   * user_has_role(restaurant, owner or manager). These are the roles of
--     the time_punches UPDATE and DELETE policies
--     (20251115165031_3275bc7c-bc33-4b20-b42c-fd1a9c022d07.sql:76-98).
--   * the punch and the employee belong to p_restaurant_id.
--   * updated_at is p_expected_updated_at (PT409 on a stale preview).
--
-- Errors:
--   42501  not owner or manager of the restaurant
--   P0002  no such punch or employee in the restaurant
--   PT409  the punch changed after the preview
--   22023  a bad value

-- ============================================================================
-- The audit table
-- ============================================================================
-- Fail fast instead of a queue behind a long transaction that holds a lock.
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.time_punch_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  -- No foreign key: the row stays after a delete of the punch.
  punch_id UUID NOT NULL,
  employee_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  before JSONB,
  after JSONB,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  changed_by UUID NOT NULL,
  source TEXT NOT NULL DEFAULT 'mcp',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.time_punch_audit_log IS
  'One row for each punch change of the connector tools: who, when, before, after, and reason. '
  'Only the mcp_*_time_punch functions write it.';

CREATE INDEX IF NOT EXISTS idx_time_punch_audit_log_restaurant_created
  ON public.time_punch_audit_log (restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_time_punch_audit_log_punch
  ON public.time_punch_audit_log (punch_id);

ALTER TABLE public.time_punch_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners and managers can view punch audit rows" ON public.time_punch_audit_log;
CREATE POLICY "Owners and managers can view punch audit rows"
  ON public.time_punch_audit_log
  FOR SELECT
  USING (public.user_has_role(restaurant_id, ARRAY['owner', 'manager']));

-- No INSERT, UPDATE, or DELETE policy. State the grants too.
REVOKE ALL ON public.time_punch_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.time_punch_audit_log TO authenticated;

-- ============================================================================
-- Shared checks
-- ============================================================================

-- The audited columns of a punch.
CREATE OR REPLACE FUNCTION public.mcp_time_punch_snapshot(p public.time_punches)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'employee_id', p.employee_id,
    'punch_type', p.punch_type,
    'punch_time', p.punch_time,
    'notes', p.notes,
    'shift_id', p.shift_id,
    'updated_at', p.updated_at);
$$;

REVOKE ALL ON FUNCTION public.mcp_time_punch_snapshot(public.time_punches) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_time_punch_snapshot(public.time_punches) TO authenticated;

CREATE OR REPLACE FUNCTION public.mcp_time_punch_check(
  p_restaurant_id UUID,
  p_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL
     OR public.user_has_role(p_restaurant_id, ARRAY['owner', 'manager']) IS NOT TRUE THEN
    RAISE EXCEPTION 'Only an owner or a manager can change a time punch.' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 OR length(btrim(p_reason)) > 500 THEN
    RAISE EXCEPTION 'reason is required (1 to 500 characters).' USING ERRCODE = '22023';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_time_punch_check(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_time_punch_check(UUID, TEXT) TO authenticated;

-- ============================================================================
-- mcp_create_time_punch
-- ============================================================================
-- p_punch_id comes from the preview token, so a replay of a confirm does not
-- add a second punch. It gives status 'duplicate'. A replay after a delete of
-- the punch gives status 'deleted' and adds nothing: the audit log still
-- holds the id.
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

  IF NOT EXISTS (SELECT 1 FROM public.time_punches t WHERE t.id = p_punch_id)
     AND EXISTS (SELECT 1 FROM public.time_punch_audit_log a WHERE a.punch_id = p_punch_id) THEN
    RETURN jsonb_build_object('status', 'deleted', 'punch_id', p_punch_id);
  END IF;

  INSERT INTO public.time_punches
    (id, restaurant_id, employee_id, punch_type, punch_time, notes, created_by, modified_by)
  VALUES
    (p_punch_id, p_restaurant_id, p_employee_id, p_punch_type, p_punch_time, p_notes, auth.uid(), auth.uid())
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('status', 'duplicate', 'punch_id', p_punch_id);
  END IF;

  INSERT INTO public.time_punch_audit_log
    (restaurant_id, punch_id, employee_id, action, before, after, reason, changed_by)
  VALUES
    (p_restaurant_id, v_row.id, v_row.employee_id, 'create', NULL,
     public.mcp_time_punch_snapshot(v_row), btrim(p_reason), auth.uid());

  RETURN jsonb_build_object('status', 'created', 'punch_id', v_row.id, 'updated_at', v_row.updated_at);
END;
$$;

-- ============================================================================
-- mcp_update_time_punch
-- ============================================================================
-- p_changes holds only the keys to change: punch_type, punch_time, notes.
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
  IF p_changes ? 'punch_type'
     AND (p_changes->>'punch_type') NOT IN ('clock_in', 'clock_out', 'break_start', 'break_end') THEN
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

-- ============================================================================
-- mcp_delete_time_punch
-- ============================================================================
CREATE OR REPLACE FUNCTION public.mcp_delete_time_punch(
  p_restaurant_id UUID,
  p_punch_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_before public.time_punches;
BEGIN
  PERFORM public.mcp_time_punch_check(p_restaurant_id, p_reason);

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

  DELETE FROM public.time_punches WHERE id = p_punch_id;

  INSERT INTO public.time_punch_audit_log
    (restaurant_id, punch_id, employee_id, action, before, after, reason, changed_by)
  VALUES
    (p_restaurant_id, p_punch_id, v_before.employee_id, 'delete',
     public.mcp_time_punch_snapshot(v_before), NULL, btrim(p_reason), auth.uid());

  RETURN jsonb_build_object('status', 'deleted', 'punch_id', p_punch_id);
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_create_time_punch(UUID, UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_update_time_punch(UUID, UUID, TIMESTAMPTZ, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_delete_time_punch(UUID, UUID, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_create_time_punch(UUID, UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_update_time_punch(UUID, UUID, TIMESTAMPTZ, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_delete_time_punch(UUID, UUID, TIMESTAMPTZ, TEXT) TO authenticated;
