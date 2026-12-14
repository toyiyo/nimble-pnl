-- mcp_create_draft_shift: the confirm step of the create_shift connector tool.
-- It runs the copy check and the INSERT in one transaction.
--
-- Why: two confirms from two different previews have two different shift ids
-- (each create preview has a random nonce, design D8). Without a lock, both
-- confirms can pass the copy check before either INSERT commits. Then the
-- same employee gets the same shift two times.
--
-- The function takes a transaction advisory lock for the restaurant and the
-- employee. A second confirm for that employee waits until the first one
-- commits. Its copy check then sees the first row.
--
-- SECURITY INVOKER, so RLS on shifts applies to the caller, and auth.uid()
-- resolves in the shift triggers.
--
-- Result: {"status": "created" | "duplicate", "shift_id": uuid}.
-- "duplicate" with p_id means a replay of the same token (shifts_pkey).
-- "duplicate" with another id means a not-cancelled copy exists.
-- A bad interval raises 22023. Other errors pass to the caller.
-- Design: docs/superpowers/specs/2026-11-28-mcp-shift-writes-design.md D8.

CREATE OR REPLACE FUNCTION public.mcp_create_draft_shift(
  p_id uuid,
  p_restaurant_id uuid,
  p_employee_id uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_break_duration integer,
  p_position text,
  p_notes text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = public, pg_catalog
AS $$
DECLARE
  v_copy uuid;
  v_constraint text;
BEGIN
  IF p_id IS NULL OR p_restaurant_id IS NULL OR p_employee_id IS NULL
     OR p_start IS NULL OR p_end IS NULL OR p_end <= p_start THEN
    RAISE EXCEPTION 'mcp_create_draft_shift: bad arguments'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('mcp_create_draft_shift:' || p_restaurant_id::text || ':' || p_employee_id::text, 0));

  SELECT s.id INTO v_copy
  FROM shifts s
  WHERE s.restaurant_id = p_restaurant_id
    AND s.employee_id = p_employee_id
    AND s.start_time = p_start
    AND s.end_time = p_end
    AND s.status <> 'cancelled'
  ORDER BY s.created_at, s.id
  LIMIT 1;
  IF v_copy IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'duplicate', 'shift_id', v_copy);
  END IF;

  BEGIN
    INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time,
                        break_duration, position, notes,
                        is_published, locked, source, status)
    VALUES (p_id, p_restaurant_id, p_employee_id, p_start, p_end,
            COALESCE(p_break_duration, 0), p_position, p_notes,
            false, false, 'manual', 'scheduled');
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint = 'shifts_pkey' THEN
      RETURN jsonb_build_object('status', 'duplicate', 'shift_id', p_id);
    END IF;
    RAISE;
  END;

  RETURN jsonb_build_object('status', 'created', 'shift_id', p_id);
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_create_draft_shift(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_create_draft_shift(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, text)
  TO authenticated, service_role;
