-- ============================================================================
-- Shift trade gaps: pickup findings (D2a, D2b, D2c).
--
-- Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md
--
-- 1. shift_trade_pickup_findings_eval: internal. It applies the five pickup
--    rules to one trade, one shift and one employee. The caller gives the
--    settings, the overtime threshold and the time zone, so that a batch
--    reads them once for each restaurant.
-- 2. shift_trade_pickup_findings: internal. It reads the rows and the
--    restaurant values for one trade, then calls the eval function.
-- 3. get_trade_pickup_refusals: manager read RPC for refusal rows.
-- 4. get_my_trade_pickup_findings: employee read RPC for open trades.
--
-- Each finding is {rule, mode, message}. The functions do not apply the
-- edit:scheduling exemption. The accept RPC does (D3).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Restaurant values: time zone and weekly overtime threshold in minutes.
-- The time zone fallback copies 20260903034900_shift_protection_triggers.sql.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shift_trade_pickup_restaurant_values(
  p_restaurant_id uuid,
  OUT tz text,
  OUT threshold_hours numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  SELECT COALESCE(NULLIF(r.timezone, ''), 'UTC') INTO tz
  FROM restaurants r WHERE r.id = p_restaurant_id;
  tz := COALESCE(tz, 'UTC');
  BEGIN
    PERFORM now() AT TIME ZONE tz;
  EXCEPTION WHEN invalid_parameter_value THEN
    tz := 'UTC';
  END;

  SELECT o.weekly_threshold_hours INTO threshold_hours
  FROM overtime_rules o WHERE o.restaurant_id = p_restaurant_id;
  threshold_hours := COALESCE(threshold_hours, 40);
END;
$$;

REVOKE ALL ON FUNCTION public.shift_trade_pickup_restaurant_values(uuid)
  FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Rule evaluation for one trade. Internal.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shift_trade_pickup_findings_eval(
  p_trade shift_trades,
  p_shift shifts,
  p_employee employees,
  p_settings staffing_settings,
  p_tz text,
  p_threshold_hours numeric,
  p_include_deadline boolean
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_findings jsonb := '[]'::jsonb;
  v_deadline_mode text := COALESCE(p_settings.trade_deadline_mode, 'off');
  v_position_mode text := COALESCE(p_settings.trade_position_mode, 'off');
  v_overtime_mode text := COALESCE(p_settings.trade_overtime_mode, 'off');
  v_week_start timestamptz;
  v_week_end timestamptz;
  v_week_minutes numeric;
  v_shift_minutes numeric;
  v_total_minutes numeric;
BEGIN
  -- The shift now belongs to another employee. Always block.
  IF p_shift.employee_id IS DISTINCT FROM p_trade.offered_by_employee_id THEN
    v_findings := v_findings || jsonb_build_object(
      'rule', 'shift_reassigned',
      'mode', 'block',
      'message', 'This shift now belongs to another employee.'
    );
  END IF;

  -- Overlap with a scheduled or confirmed shift. Always block.
  -- The same check as accept_shift_trade in 20260903034800.
  IF EXISTS (
    SELECT 1 FROM shifts s
    WHERE s.employee_id = p_employee.id
      AND s.status IN ('scheduled', 'confirmed')
      AND (s.start_time, s.end_time) OVERLAPS (p_shift.start_time, p_shift.end_time)
  ) THEN
    v_findings := v_findings || jsonb_build_object(
      'rule', 'overlap',
      'mode', 'block',
      'message', 'You already have a shift scheduled during this time'
    );
  END IF;

  -- Trade deadline. The employee read RPC skips it: the client keeps it live.
  IF p_include_deadline
     AND v_deadline_mode <> 'off'
     AND now() >= p_shift.start_time
         - make_interval(hours => p_settings.trade_deadline_hours) THEN
    v_findings := v_findings || jsonb_build_object(
      'rule', 'trade_deadline',
      'mode', v_deadline_mode,
      'message', format(
        'This trade closed: the shift starts inside the %s-hour trade window.',
        p_settings.trade_deadline_hours
      )
    );
  END IF;

  -- Position. Case and outer spaces do not count.
  IF v_position_mode <> 'off'
     AND p_shift.position IS NOT NULL
     AND lower(btrim(p_shift.position)) IS DISTINCT FROM lower(btrim(p_employee.position)) THEN
    v_findings := v_findings || jsonb_build_object(
      'rule', 'position_mismatch',
      'mode', v_position_mode,
      'message', format(
        'This shift is for %s. Your position is %s.',
        btrim(p_shift.position), btrim(p_employee.position)
      )
    );
  END IF;

  -- Weekly overtime. The week starts on Monday in the restaurant zone. A
  -- shift counts in the week of its start time. Cancelled shifts do not count.
  IF v_overtime_mode <> 'off' AND NOT COALESCE(p_employee.is_exempt, false) THEN
    v_week_start := date_trunc('week', p_shift.start_time AT TIME ZONE p_tz) AT TIME ZONE p_tz;
    v_week_end := (date_trunc('week', p_shift.start_time AT TIME ZONE p_tz) + interval '7 days')
                  AT TIME ZONE p_tz;

    SELECT COALESCE(SUM(GREATEST(0,
             EXTRACT(EPOCH FROM (s.end_time - s.start_time)) / 60
             - COALESCE(s.break_duration, 0))), 0)
    INTO v_week_minutes
    FROM shifts s
    WHERE s.employee_id = p_employee.id
      AND s.id <> p_shift.id
      AND s.status <> 'cancelled'
      AND s.start_time >= v_week_start
      AND s.start_time < v_week_end;

    v_shift_minutes := GREATEST(0,
      EXTRACT(EPOCH FROM (p_shift.end_time - p_shift.start_time)) / 60
      - COALESCE(p_shift.break_duration, 0));
    v_total_minutes := v_week_minutes + v_shift_minutes;

    IF v_total_minutes > p_threshold_hours * 60 THEN
      v_findings := v_findings || jsonb_build_object(
        'rule', 'weekly_overtime',
        'mode', v_overtime_mode,
        'message', format(
          'This shift takes you to %s h this week. The overtime limit is %s h.',
          trim_scale(round(v_total_minutes / 60, 2)),
          trim_scale(p_threshold_hours)
        )
      );
    END IF;
  END IF;

  RETURN v_findings;
END;
$$;

REVOKE ALL ON FUNCTION public.shift_trade_pickup_findings_eval(
  shift_trades, shifts, employees, staffing_settings, text, numeric, boolean
) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- D2a. Findings for one trade and one employee. Internal.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shift_trade_pickup_findings(
  p_trade_id uuid,
  p_employee_id uuid,
  p_include_deadline boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_trade shift_trades;
  v_shift shifts;
  v_employee employees;
  v_settings staffing_settings;
  v_values record;
BEGIN
  SELECT * INTO v_trade FROM shift_trades WHERE id = p_trade_id;
  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT * INTO v_shift FROM shifts WHERE id = v_trade.offered_shift_id;
  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT * INTO v_employee FROM employees WHERE id = p_employee_id;
  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT * INTO v_settings FROM staffing_settings WHERE restaurant_id = v_trade.restaurant_id;
  SELECT * INTO v_values FROM shift_trade_pickup_restaurant_values(v_trade.restaurant_id);

  RETURN shift_trade_pickup_findings_eval(
    v_trade, v_shift, v_employee, v_settings,
    v_values.tz, v_values.threshold_hours, p_include_deadline
  );
END;
$$;

REVOKE ALL ON FUNCTION public.shift_trade_pickup_findings(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- D2b. Manager read RPC: the newest refusal rows for each trade.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_trade_pickup_refusals(
  p_trade_ids uuid[],
  p_per_trade int DEFAULT 5
)
RETURNS TABLE (
  trade_id uuid,
  employee_id uuid,
  employee_name text,
  reasons jsonb,
  attempts int,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF COALESCE(cardinality(p_trade_ids), 0) > 200 THEN
    RAISE EXCEPTION 'too_many_ids: the maximum is 200 trade ids'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH allowed AS (
    SELECT DISTINCT r.restaurant_id
    FROM shift_trade_pickup_refusals r
    WHERE r.trade_id = ANY (p_trade_ids)
  ),
  managed AS (
    SELECT a.restaurant_id
    FROM allowed a
    WHERE user_has_capability(a.restaurant_id, 'edit:scheduling')
  ),
  ranked AS (
    SELECT r.trade_id, r.employee_id, e.name AS employee_name, r.reasons,
           r.attempts, r.updated_at,
           row_number() OVER (PARTITION BY r.trade_id ORDER BY r.updated_at DESC, r.id) AS rn
    FROM shift_trade_pickup_refusals r
    JOIN managed m ON m.restaurant_id = r.restaurant_id
    JOIN employees e ON e.id = r.employee_id
    WHERE r.trade_id = ANY (p_trade_ids)
  )
  SELECT k.trade_id, k.employee_id, k.employee_name, k.reasons, k.attempts, k.updated_at
  FROM ranked k
  WHERE k.rn <= GREATEST(COALESCE(p_per_trade, 5), 0)
  ORDER BY k.trade_id, k.updated_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_trade_pickup_refusals(uuid[], int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_trade_pickup_refusals(uuid[], int) TO authenticated;

-- ----------------------------------------------------------------------------
-- D2c. Employee read RPC: findings for the open trades the caller can see.
-- A directed trade gives a row only to its target. The deadline rule is not
-- in the result: the client keeps it live.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_trade_pickup_findings(
  p_trade_ids uuid[]
)
RETURNS TABLE (
  trade_id uuid,
  findings jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_restaurant_id uuid;
  v_settings staffing_settings;
  v_values record;
  v_row record;
BEGIN
  IF COALESCE(cardinality(p_trade_ids), 0) > 100 THEN
    RAISE EXCEPTION 'too_many_ids: the maximum is 100 trade ids'
      USING ERRCODE = '22023';
  END IF;

  -- Read the settings and the restaurant values once for each restaurant.
  FOR v_restaurant_id IN
    SELECT DISTINCT t.restaurant_id
    FROM shift_trades t
    WHERE t.id = ANY (p_trade_ids)
      AND t.status = 'open'
  LOOP
    v_settings := NULL;
    SELECT * INTO v_settings FROM staffing_settings ss WHERE ss.restaurant_id = v_restaurant_id;
    SELECT * INTO v_values FROM shift_trade_pickup_restaurant_values(v_restaurant_id);

    FOR v_row IN
      SELECT t AS trade, s AS shift, e AS employee
      FROM shift_trades t
      JOIN shifts s ON s.id = t.offered_shift_id
      JOIN employees e
        ON e.restaurant_id = t.restaurant_id
       AND e.user_id = auth.uid()
       AND e.is_active = true
      WHERE t.id = ANY (p_trade_ids)
        AND t.restaurant_id = v_restaurant_id
        AND t.status = 'open'
        AND (t.target_employee_id IS NULL OR t.target_employee_id = e.id)
    LOOP
      trade_id := (v_row.trade).id;
      findings := shift_trade_pickup_findings_eval(
        v_row.trade, v_row.shift, v_row.employee, v_settings,
        v_values.tz, v_values.threshold_hours, false
      );
      RETURN NEXT;
    END LOOP;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_trade_pickup_findings(uuid[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_trade_pickup_findings(uuid[]) TO authenticated;
