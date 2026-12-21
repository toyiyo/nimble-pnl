-- Shift trade gaps: a manager cancels an open trade (D7).
--
-- manager_cancel_shift_trade(p_trade_id, p_manager_note) returns jsonb:
-- 1. auth.uid() must not be NULL. Else code 'not_authenticated'.
-- 2. The function reads the trade restaurant_id with no lock. Then it
--    checks user_has_capability(restaurant_id, 'edit:scheduling') before
--    any lock. Else code 'trade_not_found' or 'unauthorized'.
-- 3. The note is NULLIF(btrim(p_manager_note), ''), cut to 500
--    characters. The value 'auto_expired' is the auto-expire marker, so
--    the function refuses it with code 'invalid_note'.
-- 4. The function locks the trade FOR UPDATE. The status must be 'open'.
--    Else code 'trade_not_open'.
-- 5. The function sets status 'cancelled', cancel_reason 'manager',
--    reviewed_by, reviewed_at and manager_note.
--
-- The function locks the trade row only. It does not touch the shift.
--
-- Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md

CREATE OR REPLACE FUNCTION public.manager_cancel_shift_trade(
  p_trade_id uuid,
  p_manager_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_restaurant_id uuid;
  v_note text;
  v_status text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false,
      'error', 'You must sign in to cancel a trade.',
      'code', 'not_authenticated');
  END IF;

  -- No lock here. The capability check runs before any lock.
  SELECT restaurant_id INTO v_restaurant_id
  FROM shift_trades
  WHERE id = p_trade_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Trade not found.',
      'code', 'trade_not_found');
  END IF;

  IF NOT user_has_capability(v_restaurant_id, 'edit:scheduling') THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Unauthorized: schedule manage access required',
      'code', 'unauthorized');
  END IF;

  v_note := left(NULLIF(btrim(p_manager_note), ''), 500);

  IF v_note = 'auto_expired' THEN
    RETURN jsonb_build_object('success', false,
      'error', 'This note is not allowed.',
      'code', 'invalid_note');
  END IF;

  SELECT status INTO v_status
  FROM shift_trades
  WHERE id = p_trade_id
  FOR UPDATE;

  IF v_status IS DISTINCT FROM 'open' THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Only an open trade can be cancelled.',
      'code', 'trade_not_open');
  END IF;

  UPDATE shift_trades
  SET status = 'cancelled',
      cancel_reason = 'manager',
      reviewed_by = v_uid,
      reviewed_at = now(),
      manager_note = v_note,
      updated_at = now()
  WHERE id = p_trade_id;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.manager_cancel_shift_trade(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manager_cancel_shift_trade(uuid, text) TO authenticated;

COMMENT ON FUNCTION public.manager_cancel_shift_trade(uuid, text) IS
  'A manager (a role with edit:scheduling) cancels an open shift trade. Sets cancel_reason manager. Does not touch the shift (D7).';
