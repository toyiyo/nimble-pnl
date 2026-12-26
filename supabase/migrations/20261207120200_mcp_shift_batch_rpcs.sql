-- mcp_swap_shifts and mcp_batch_update_shifts: the writes of the swap_shifts
-- and batch_update_shifts connector tools.
-- Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D10.
--
-- Each function changes all its shifts in one transaction, or none.
--
-- SECURITY INVOKER: the RLS of shifts applies. Each function also checks
-- edit:scheduling for the restaurant, the restaurant of each shift, and the
-- updated_at of each shift. The functions lock the shifts in id order, so two
-- calls that touch the same shifts cannot deadlock.
--
-- A changed shift that is part of a series is detached, as the update_shift
-- tool does (mcpScheduleWriteTools.ts DETACH). The log_shift_changes trigger
-- logs a change of a published shift. publish_week sends the notification.
--
-- Errors:
--   42501  no edit:scheduling for the restaurant
--   P0002  no such shift in the restaurant, or no such active employee
--   PT409  a shift changed after the preview
--   22023  a bad argument

-- ============================================================================
-- mcp_swap_shifts
-- ============================================================================
-- Fail fast instead of a queue behind a long transaction that holds a lock.
SET lock_timeout = '5s';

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

-- ============================================================================
-- mcp_batch_update_shifts
-- ============================================================================
-- p_changes is an array of 1 to 50 objects. Each object holds the full new
-- values of one shift: id, expected_updated_at, employee_id, start_time,
-- end_time, break_duration, position, notes. Each id can occur one time.
CREATE OR REPLACE FUNCTION public.mcp_batch_update_shifts(
  p_restaurant_id UUID,
  p_changes JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item JSONB;
  v_ids UUID[];
  v_id UUID;
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ;
  v_new TIMESTAMPTZ;
  v_out JSONB := '[]'::jsonb;
BEGIN
  IF public.user_has_capability(p_restaurant_id, 'edit:scheduling') IS NOT TRUE THEN
    RAISE EXCEPTION 'Changing shifts needs the edit:scheduling permission.' USING ERRCODE = '42501';
  END IF;
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'array'
     OR jsonb_array_length(p_changes) = 0 OR jsonb_array_length(p_changes) > 50 THEN
    RAISE EXCEPTION 'p_changes must hold 1 to 50 changes.' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg((e->>'id')::uuid) INTO v_ids FROM jsonb_array_elements(p_changes) e;
  IF EXISTS (SELECT 1 FROM unnest(v_ids) x WHERE x IS NULL)
     OR (SELECT count(DISTINCT x) FROM unnest(v_ids) x) <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'Each change needs an id, and each id can occur one time.' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.shifts s
  WHERE s.id = ANY (v_ids) AND s.restaurant_id = p_restaurant_id
  ORDER BY s.id
  FOR UPDATE;

  FOR v_item IN SELECT e FROM jsonb_array_elements(p_changes) e LOOP
    v_id := (v_item->>'id')::uuid;
    v_start := (v_item->>'start_time')::timestamptz;
    v_end := (v_item->>'end_time')::timestamptz;
    IF v_start IS NULL OR v_end IS NULL OR v_end <= v_start THEN
      RAISE EXCEPTION 'Shift %: end_time must be after start_time.', v_id USING ERRCODE = '22023';
    END IF;
    IF coalesce(btrim(v_item->>'position'), '') = '' THEN
      RAISE EXCEPTION 'Shift %: position must not be empty.', v_id USING ERRCODE = '22023';
    END IF;
    -- A new employee must be active. A shift that keeps its employee can
    -- change, also when that employee is inactive now. The preview applies
    -- the same rule (planPreview, setsEmployee).
    IF NOT EXISTS (
      SELECT 1 FROM public.shifts s
      WHERE s.id = v_id AND s.restaurant_id = p_restaurant_id
        AND s.employee_id = (v_item->>'employee_id')::uuid
    ) AND NOT EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = (v_item->>'employee_id')::uuid AND e.restaurant_id = p_restaurant_id AND e.is_active
    ) THEN
      RAISE EXCEPTION 'Shift %: no active employee %.', v_id, v_item->>'employee_id' USING ERRCODE = 'P0002';
    END IF;

    v_new := NULL;
    UPDATE public.shifts s SET
      employee_id = (v_item->>'employee_id')::uuid,
      start_time = v_start,
      end_time = v_end,
      break_duration = COALESCE((v_item->>'break_duration')::integer, 0),
      position = v_item->>'position',
      notes = v_item->>'notes',
      recurrence_parent_id = NULL, is_recurring = false, recurrence_pattern = NULL
    WHERE s.id = v_id
      AND s.restaurant_id = p_restaurant_id
      AND s.updated_at = (v_item->>'expected_updated_at')::timestamptz
    RETURNING s.updated_at INTO v_new;

    IF v_new IS NULL THEN
      IF EXISTS (SELECT 1 FROM public.shifts s WHERE s.id = v_id AND s.restaurant_id = p_restaurant_id) THEN
        RAISE EXCEPTION 'Shift % changed after the preview.', v_id USING ERRCODE = 'PT409';
      END IF;
      RAISE EXCEPTION 'Shift % not found.', v_id USING ERRCODE = 'P0002';
    END IF;
    v_out := v_out || jsonb_build_object('id', v_id, 'updated_at', v_new);
  END LOOP;

  RETURN jsonb_build_object('shifts', v_out);
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'A value in p_changes has the wrong type: %', SQLERRM USING ERRCODE = '22023';
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_swap_shifts(UUID, UUID, TIMESTAMPTZ, UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mcp_batch_update_shifts(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_swap_shifts(UUID, UUID, TIMESTAMPTZ, UUID, TIMESTAMPTZ) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_batch_update_shifts(UUID, JSONB) TO authenticated;

COMMENT ON FUNCTION public.mcp_swap_shifts(UUID, UUID, TIMESTAMPTZ, UUID, TIMESTAMPTZ) IS
  'The swap_shifts connector tool. Swaps the employees of two shifts in one transaction. '
  'SECURITY INVOKER. Needs edit:scheduling. PT409 on a stale updated_at.';
COMMENT ON FUNCTION public.mcp_batch_update_shifts(UUID, JSONB) IS
  'The batch_update_shifts connector tool. Updates 1 to 50 shifts in one transaction. '
  'SECURITY INVOKER. Needs edit:scheduling. PT409 on a stale updated_at.';
