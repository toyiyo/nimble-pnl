-- mcp_update_employee: the write of the update_employee connector tool.
-- Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D5.
--
-- The function updates one employee and, on a pay change, upserts the
-- employee_compensation_history row in the same transaction. The web UI does
-- these two writes in two requests (EmployeeDialog.tsx:780-803).
--
-- SECURITY INVOKER: RLS on employees and on the history table applies. The
-- function also checks the role (owner or manager, the roles of the history
-- write policies) and view:pay_rates for a pay change.
--
-- Warning: authenticated has no SELECT on the pay columns (20260806110000).
-- A SET expression that reads a pay column fails. Each pay column therefore
-- gets its own UPDATE, and only when the change holds that column.
--
-- Errors:
--   42501  not owner or manager, or a pay change without view:pay_rates
--   P0002  no such employee in the restaurant
--   PT409  updated_at is not p_expected_updated_at (stale preview)
--   22023  a bad value

-- Fail fast instead of a queue behind a long transaction that holds a lock.
SET lock_timeout = '5s';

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

REVOKE ALL ON FUNCTION public.mcp_update_employee(UUID, UUID, TIMESTAMPTZ, JSONB, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_update_employee(UUID, UUID, TIMESTAMPTZ, JSONB, DATE) TO authenticated;

COMMENT ON FUNCTION public.mcp_update_employee(UUID, UUID, TIMESTAMPTZ, JSONB, DATE) IS
  'The update_employee connector tool. Updates one employee and upserts the '
  'compensation history row of a pay change in one transaction. SECURITY INVOKER. '
  'Needs owner or manager, and view:pay_rates for a pay change.';
