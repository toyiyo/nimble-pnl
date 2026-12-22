-- Shift trade gaps: holder checks for accept, approve and create (D3, D5).
--
-- Provenance (source migration for each body below):
--   accept_shift_trade                 <- 20260903034800_shift_protection_trade_functions.sql
--   approve_shift_trade(4 args)        <- 20260903034800_shift_protection_trade_functions.sql
--   create_shift_trade_for_employee    <- 20260821120000_trade_approval_area_grant.sql
--   shift_protection_trade_guard       <- 20260903034900_shift_protection_triggers.sql
--
-- Signatures do not change. CREATE OR REPLACE keeps the existing grants.
--
-- Lock order: the shift row first, then the trade row. A reassign takes the
-- same order (the shift UPDATE, then its trigger locks the trade).
--
-- 1. accept_shift_trade (D3):
--    - Reads the trade with no lock and does the "act as yourself" check
--      before any lock.
--    - Locks the shift FOR SHARE, then the trade FOR UPDATE, and checks that
--      offered_shift_id did not change.
--    - Calls shift_trade_pickup_findings_eval (D2a). A caller with
--      edit:scheduling skips a block-mode trade_deadline finding.
--    - A block finding upserts one refusal row (attempts + 1) and returns
--      code 'pickup_refused' with all findings in 'reasons'.
--    - Else the trade goes to pending_approval. The warn findings return as
--      'warnings'.
-- 2. approve_shift_trade (D5):
--    - The capability check stays before any lock.
--    - Locks the shift FOR UPDATE, then the trade FOR UPDATE.
--    - Returns code 'shift_reassigned' when the shift holder is not the
--      offerer. p_override does not skip it.
--    - Adds position_mismatch and weekly_overtime (D2a) to policy_warning.
--    - Sets the trade to approved before it changes shifts.employee_id.
-- 3. create_shift_trade_for_employee: locks the shift FOR SHARE before the
--    holder check.
-- 4. shift_protection_trade_guard: on INSERT, locks the shift FOR SHARE and
--    raises when the shift holder is not the offerer.
-- 5. Deletes the policy "Employees can update trades they're involved in".
--    Accept and cancel go through SECURITY DEFINER RPCs.
--
-- Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md

-- ----------------------------------------------------------------------------
-- 1. accept_shift_trade (D3)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accept_shift_trade(
  p_trade_id UUID,
  p_accepting_employee_id UUID
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_trade shift_trades;
  v_shift shifts;
  v_employee employees;
  v_settings staffing_settings;
  v_values record;
  v_shift_id UUID;
  v_findings jsonb;
  v_first_block jsonb;
BEGIN
  -- Read with no lock. The self check runs before any lock, so a caller
  -- cannot lock a row of another tenant.
  SELECT * INTO v_trade
  FROM shift_trades
  WHERE id = p_trade_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Trade not found');
  END IF;

  -- The accepting employee must belong to the caller, be active, and be in
  -- the trade's restaurant. This check runs BEFORE the status check so a
  -- probing outsider cannot read a trade's status from the error message.
  SELECT * INTO v_employee
  FROM employees e
  WHERE e.id = p_accepting_employee_id
    AND e.user_id = auth.uid()
    AND e.is_active = true
    AND e.restaurant_id = v_trade.restaurant_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'You can only accept a trade as yourself');
  END IF;

  -- Lock order: the shift, then the trade.
  v_shift_id := v_trade.offered_shift_id;

  SELECT * INTO v_shift
  FROM shifts
  WHERE id = v_shift_id
  FOR SHARE;

  SELECT * INTO v_trade
  FROM shift_trades
  WHERE id = p_trade_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Trade not found');
  END IF;

  IF v_trade.offered_shift_id IS DISTINCT FROM v_shift_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Trade is no longer available',
      'code', 'trade_changed'
    );
  END IF;

  -- A DIRECTED trade may be accepted only by its target.
  IF v_trade.target_employee_id IS NOT NULL
     AND p_accepting_employee_id <> v_trade.target_employee_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'This trade was offered to a specific employee');
  END IF;

  IF v_trade.status != 'open' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Trade is no longer available');
  END IF;

  IF v_shift.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Shift not found');
  END IF;

  SELECT * INTO v_settings
  FROM staffing_settings
  WHERE restaurant_id = v_trade.restaurant_id;

  SELECT * INTO v_values
  FROM shift_trade_pickup_restaurant_values(v_trade.restaurant_id);

  v_findings := shift_trade_pickup_findings_eval(
    v_trade, v_shift, v_employee, v_settings,
    v_values.tz, v_values.threshold_hours, true
  );

  -- A caller with edit:scheduling is exempt from a block-mode deadline, as
  -- in the trigger guards and the create RPC.
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_findings) f
       WHERE f->>'rule' = 'trade_deadline' AND f->>'mode' = 'block'
     )
     AND user_has_capability(v_trade.restaurant_id, 'edit:scheduling') THEN
    SELECT COALESCE(jsonb_agg(f ORDER BY ord), '[]'::jsonb) INTO v_findings
    FROM jsonb_array_elements(v_findings) WITH ORDINALITY AS t(f, ord)
    WHERE NOT (f->>'rule' = 'trade_deadline' AND f->>'mode' = 'block');
  END IF;

  SELECT f INTO v_first_block
  FROM jsonb_array_elements(v_findings) WITH ORDINALITY AS t(f, ord)
  WHERE f->>'mode' = 'block'
  ORDER BY ord
  LIMIT 1;

  IF v_first_block IS NOT NULL THEN
    INSERT INTO shift_trade_pickup_refusals (restaurant_id, trade_id, employee_id, reasons)
    VALUES (v_trade.restaurant_id, v_trade.id, p_accepting_employee_id, v_findings)
    ON CONFLICT ON CONSTRAINT shift_trade_pickup_refusals_trade_employee_key
    DO UPDATE SET
      reasons = EXCLUDED.reasons,
      attempts = shift_trade_pickup_refusals.attempts + 1,
      updated_at = now();

    RETURN jsonb_build_object(
      'success', false,
      'error', v_first_block->>'message',
      'code', 'pickup_refused',
      'reasons', v_findings
    );
  END IF;

  UPDATE shift_trades
  SET
    accepted_by_employee_id = p_accepting_employee_id,
    status = 'pending_approval',
    updated_at = NOW()
  WHERE id = p_trade_id;

  RETURN jsonb_build_object('success', true, 'warnings', v_findings);
END;
$$;

COMMENT ON FUNCTION public.accept_shift_trade(UUID, UUID) IS
  'Employee accepts a shift trade as themselves; a block finding (D2a) returns code pickup_refused and records one refusal row';

-- ----------------------------------------------------------------------------
-- 2. approve_shift_trade (D5)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approve_shift_trade(
  p_trade_id UUID,
  p_manager_user_id UUID,
  p_manager_note TEXT DEFAULT NULL,
  p_override BOOLEAN DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_trade shift_trades;
  v_shift shifts;
  v_accepter employees;
  v_settings staffing_settings;
  v_values record;
  v_conflict shifts;
  v_timeoff RECORD;
  v_shift_id UUID;
  v_warnings jsonb := '[]'::jsonb;
  v_extra jsonb;
BEGIN
  -- Check that the caller is the manager in p_manager_user_id
  IF p_manager_user_id != auth.uid() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- Capability check before any lock (existence-oracle rule, see
  -- 20260821120000).
  IF NOT user_has_capability((SELECT restaurant_id FROM shift_trades WHERE id = p_trade_id), 'edit:scheduling') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: schedule manage access required');
  END IF;

  -- Lock order: the shift, then the trade.
  SELECT offered_shift_id INTO v_shift_id
  FROM shift_trades
  WHERE id = p_trade_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Trade not found');
  END IF;

  SELECT * INTO v_shift
  FROM shifts
  WHERE id = v_shift_id
  FOR UPDATE;

  SELECT * INTO v_trade
  FROM shift_trades
  WHERE id = p_trade_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Trade not found');
  END IF;

  IF v_trade.offered_shift_id IS DISTINCT FROM v_shift_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Trade is no longer pending approval',
      'code', 'trade_changed'
    );
  END IF;

  IF v_trade.status != 'pending_approval' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Trade is not pending approval');
  END IF;

  IF v_trade.accepted_by_employee_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'No employee has accepted this trade');
  END IF;

  IF v_shift.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Shift not found');
  END IF;

  -- The trade INSERT policy does not bind offered_shift_id to the trade's
  -- restaurant. Re-check here: this SECURITY DEFINER body must never
  -- transfer another tenant's shift.
  IF v_shift.restaurant_id != v_trade.restaurant_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Shift does not belong to this restaurant');
  END IF;

  -- Holder check. p_override does not skip it.
  IF v_shift.employee_id IS DISTINCT FROM v_trade.offered_by_employee_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'This shift now belongs to another employee.',
      'code', 'shift_reassigned'
    );
  END IF;

  -- ---- Policy findings (Shift Protection) ----

  IF now() >= v_shift.start_time THEN
    v_warnings := v_warnings || jsonb_build_object(
      'rule', 'shift_started', 'mode', 'warn',
      'message', 'This shift already started.'
    );
  END IF;

  SELECT * INTO v_settings
  FROM staffing_settings
  WHERE restaurant_id = v_trade.restaurant_id;

  IF COALESCE(v_settings.trade_deadline_mode, 'off') != 'off'
     AND now() >= v_shift.start_time
         - make_interval(hours => v_settings.trade_deadline_hours)
     AND now() < v_shift.start_time THEN
    v_warnings := v_warnings || jsonb_build_object(
      'rule', 'trade_deadline', 'mode', v_settings.trade_deadline_mode,
      'message', format(
        'This shift starts inside the %s-hour trade window.',
        v_settings.trade_deadline_hours
      )
    );
  END IF;

  -- Re-run the accept-time overlap check: the accepter can gain a shift
  -- between accept and approval.
  SELECT * INTO v_conflict
  FROM shifts
  WHERE employee_id = v_trade.accepted_by_employee_id
    AND id != v_trade.offered_shift_id
    AND status IN ('scheduled', 'confirmed')
    AND (start_time, end_time) OVERLAPS (v_shift.start_time, v_shift.end_time);

  IF FOUND THEN
    v_warnings := v_warnings || jsonb_build_object(
      'rule', 'overlap', 'mode', 'warn',
      'message', 'The accepting employee already has a shift during this time.'
    );
  END IF;

  SELECT * INTO v_timeoff
  FROM check_timeoff_conflict(
    v_trade.accepted_by_employee_id, v_shift.start_time, v_shift.end_time
  )
  LIMIT 1;

  IF FOUND THEN
    v_warnings := v_warnings || jsonb_build_object(
      'rule', 'timeoff_conflict', 'mode', 'warn',
      'message', 'The accepting employee has approved or pending time off during this shift.'
    );
  END IF;

  -- Position and weekly overtime for the accepter (D2a). The manager can
  -- override them, the same as the other warnings.
  SELECT * INTO v_accepter
  FROM employees
  WHERE id = v_trade.accepted_by_employee_id;

  IF FOUND THEN
    SELECT * INTO v_values
    FROM shift_trade_pickup_restaurant_values(v_trade.restaurant_id);

    SELECT COALESCE(jsonb_agg(f ORDER BY ord), '[]'::jsonb) INTO v_extra
    FROM jsonb_array_elements(shift_trade_pickup_findings_eval(
           v_trade, v_shift, v_accepter, v_settings,
           v_values.tz, v_values.threshold_hours, false
         )) WITH ORDINALITY AS t(f, ord)
    WHERE f->>'rule' IN ('position_mismatch', 'weekly_overtime');

    v_warnings := v_warnings || v_extra;
  END IF;

  IF jsonb_array_length(v_warnings) > 0 AND NOT p_override THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'policy_warning',
      'warnings', v_warnings
    );
  END IF;

  -- ---- End policy findings ----

  -- Write order: the trade first, then the shift. So the reassign trigger
  -- sees an approved trade and does not cancel it.
  UPDATE shift_trades
  SET
    status = 'approved',
    reviewed_by = p_manager_user_id,
    reviewed_at = NOW(),
    manager_note = p_manager_note,
    updated_at = NOW()
  WHERE id = p_trade_id;

  UPDATE shifts
  SET
    employee_id = v_trade.accepted_by_employee_id,
    updated_at = NOW()
  WHERE id = v_trade.offered_shift_id;

  RETURN jsonb_build_object('success', true);
END;
$$;

COMMENT ON FUNCTION public.approve_shift_trade(UUID, UUID, TEXT, BOOLEAN) IS
  'Manager (edit:scheduling) approves a shift trade; code shift_reassigned when the holder changed; policy findings return as policy_warning until p_override is true';

-- ----------------------------------------------------------------------------
-- 3. create_shift_trade_for_employee: shift lock before the holder check
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_shift_trade_for_employee(
  p_restaurant_id UUID,
  p_offered_shift_id UUID,
  p_offered_by_employee_id UUID,
  p_target_employee_id UUID DEFAULT NULL,
  p_reason TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_shift shifts;
  v_new_trade_id UUID;
BEGIN
  -- Authorization: the caller must hold edit:scheduling for this restaurant.
  IF NOT user_has_capability(p_restaurant_id, 'edit:scheduling') THEN
    RAISE EXCEPTION 'Unauthorized: schedule manage access required';
  END IF;

  -- Load and lock the offered shift. FOR SHARE waits for a reassign that
  -- is in progress, so the holder check below reads the committed holder.
  -- A cross-restaurant shift id raises the same 'Shift not found' as a
  -- missing one.
  SELECT * INTO v_shift
  FROM shifts
  WHERE id = p_offered_shift_id
    AND restaurant_id = p_restaurant_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shift not found';
  END IF;

  -- The shift must belong to the employee named as the offerer.
  IF v_shift.employee_id IS DISTINCT FROM p_offered_by_employee_id THEN
    RAISE EXCEPTION 'Shift does not belong to this employee';
  END IF;

  -- Only a live shift can be traded (allow-list, not deny-list).
  IF v_shift.status NOT IN ('scheduled', 'confirmed') THEN
    RAISE EXCEPTION 'Only a scheduled or confirmed shift can be traded';
  END IF;

  -- The offered employee must be active in this restaurant.
  IF NOT EXISTS (
    SELECT 1 FROM employees
    WHERE id = p_offered_by_employee_id
      AND restaurant_id = p_restaurant_id
      AND is_active = true
  ) THEN
    RAISE EXCEPTION 'Offered employee is not active';
  END IF;

  -- Directed trade: the target must be a different, active employee of this
  -- restaurant.
  IF p_target_employee_id IS NOT NULL THEN
    IF p_target_employee_id = p_offered_by_employee_id THEN
      RAISE EXCEPTION 'Cannot direct a trade to the same employee';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM employees
      WHERE id = p_target_employee_id
        AND restaurant_id = p_restaurant_id
        AND is_active = true
    ) THEN
      RAISE EXCEPTION 'Target employee not found or inactive';
    END IF;
  END IF;

  -- The partial unique index idx_unique_active_trade_per_shift blocks a
  -- second active trade on the same shift.
  BEGIN
    INSERT INTO shift_trades (
      restaurant_id,
      offered_shift_id,
      offered_by_employee_id,
      target_employee_id,
      reason,
      status
    ) VALUES (
      p_restaurant_id,
      p_offered_shift_id,
      p_offered_by_employee_id,
      p_target_employee_id,
      p_reason,
      'open'
    )
    RETURNING id INTO v_new_trade_id;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE EXCEPTION 'This shift already has an active trade';
  END;

  RETURN v_new_trade_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. shift_protection_trade_guard: holder check on INSERT
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shift_protection_trade_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_settings staffing_settings;
  v_start TIMESTAMPTZ;
  v_holder UUID;
BEGIN
  -- Tenant bind first, unconditionally. A NULL read means a missing OR
  -- cross-restaurant shift id. Both get the same message.
  IF TG_OP = 'INSERT' THEN
    -- FOR SHARE waits for a reassign that is in progress. The UPDATE path
    -- does not lock here: the accept RPC holds the shift lock already.
    SELECT start_time, employee_id INTO v_start, v_holder
    FROM shifts
    WHERE id = NEW.offered_shift_id
      AND restaurant_id = NEW.restaurant_id
    FOR SHARE;
  ELSE
    SELECT start_time, employee_id INTO v_start, v_holder
    FROM shifts
    WHERE id = NEW.offered_shift_id
      AND restaurant_id = NEW.restaurant_id;
  END IF;

  IF v_start IS NULL THEN
    RAISE EXCEPTION 'shift_protection:invalid_trade The offered shift is not in this restaurant.';
  END IF;

  -- A trade must come from the shift holder. This covers the direct INSERT
  -- path, which has no holder check in its RLS policy.
  IF TG_OP = 'INSERT' AND v_holder IS DISTINCT FROM NEW.offered_by_employee_id THEN
    RAISE EXCEPTION 'shift_protection:shift_reassigned This shift now belongs to another employee.';
  END IF;

  -- Settings before the capability lookup: almost every tenant runs with
  -- the default 'off', so skip the costlier check when no block applies.
  SELECT * INTO v_settings
  FROM staffing_settings
  WHERE restaurant_id = NEW.restaurant_id;

  IF COALESCE(v_settings.trade_deadline_mode, 'off') != 'block' THEN
    RETURN NEW;
  END IF;

  IF user_has_capability(NEW.restaurant_id, 'edit:scheduling') THEN
    RETURN NEW;
  END IF;

  IF now() >= v_start - make_interval(hours => v_settings.trade_deadline_hours) THEN
    RAISE EXCEPTION 'shift_protection:trade_deadline Trades close % hours before a shift starts.',
      v_settings.trade_deadline_hours;
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Delete the employee UPDATE policy. The manager UPDATE policy stays.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Employees can update trades they're involved in" ON shift_trades;
