-- Shift trade gaps: schema (D1).
--
-- 1. shift_trades.cancel_reason: why a trade is cancelled. NULL for an
--    employee cancel. The value is only legal on a cancelled trade. The
--    marker manager_note = 'auto_expired' (20260903035000) stays as it is.
--    We do not backfill it.
-- 2. staffing_settings.trade_position_mode and trade_overtime_mode: two new
--    rule knobs. They copy the mode columns of 20260903034500. NOT NULL,
--    because a NULL mode makes `mode != 'off'` NULL and hides the rule.
-- 3. shift_trade_pickup_refusals: one row for each trade and employee. A new
--    refusal replaces the old row, so a repeated tap cannot grow the table.
--    Only SECURITY DEFINER functions write it.
-- 4. get_shift_protection_settings returns the two new keys, in the object
--    and in the no-row fallback.
--
-- Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md (D1)

-- ---------------------------------------------------------------------------
-- 1. shift_trades.cancel_reason
-- ---------------------------------------------------------------------------
ALTER TABLE shift_trades
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT NULL
    CONSTRAINT shift_trades_cancel_reason_check
    CHECK (cancel_reason IN ('manager', 'shift_reassigned')),
  ADD CONSTRAINT shift_trades_cancel_reason_status_check
    CHECK (cancel_reason IS NULL OR status = 'cancelled');

COMMENT ON COLUMN shift_trades.cancel_reason IS
  'Why the trade is cancelled: manager or shift_reassigned. NULL for an employee cancel. Legal only when status = cancelled';

-- ---------------------------------------------------------------------------
-- 2. staffing_settings mode columns
-- ---------------------------------------------------------------------------
ALTER TABLE staffing_settings
  ADD COLUMN IF NOT EXISTS trade_position_mode TEXT NOT NULL DEFAULT 'off'
    CONSTRAINT staffing_settings_trade_position_mode_check
    CHECK (trade_position_mode IN ('off', 'warn', 'block')),
  ADD COLUMN IF NOT EXISTS trade_overtime_mode TEXT NOT NULL DEFAULT 'off'
    CONSTRAINT staffing_settings_trade_overtime_mode_check
    CHECK (trade_overtime_mode IN ('off', 'warn', 'block'));

COMMENT ON COLUMN staffing_settings.trade_position_mode IS
  'Shift Protection: rule for a trade pickup by an employee of a different position (off/warn/block)';
COMMENT ON COLUMN staffing_settings.trade_overtime_mode IS
  'Shift Protection: rule for a trade pickup that puts the employee into overtime (off/warn/block)';

-- ---------------------------------------------------------------------------
-- 3. shift_trade_pickup_refusals
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shift_trade_pickup_refusals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  trade_id UUID NOT NULL REFERENCES shift_trades(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  -- Array of {rule, mode, message}.
  reasons JSONB NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT shift_trade_pickup_refusals_trade_employee_key
    UNIQUE (trade_id, employee_id)
);

CREATE INDEX IF NOT EXISTS shift_trade_pickup_refusals_trade_updated_idx
  ON shift_trade_pickup_refusals (trade_id, updated_at DESC);

-- The RLS policy for the own rows and the employees FK cascade use this.
CREATE INDEX IF NOT EXISTS shift_trade_pickup_refusals_employee_idx
  ON shift_trade_pickup_refusals (employee_id);

ALTER TABLE shift_trade_pickup_refusals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Managers can view pickup refusals" ON shift_trade_pickup_refusals;
CREATE POLICY "Managers can view pickup refusals"
  ON shift_trade_pickup_refusals FOR SELECT
  USING (user_has_capability(shift_trade_pickup_refusals.restaurant_id, 'edit:scheduling'));

DROP POLICY IF EXISTS "Employees can view their own pickup refusals" ON shift_trade_pickup_refusals;
CREATE POLICY "Employees can view their own pickup refusals"
  ON shift_trade_pickup_refusals FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM employees e
      WHERE e.id = shift_trade_pickup_refusals.employee_id
        AND e.user_id = auth.uid()
    )
  );

-- Only SECURITY DEFINER functions write this table. Supabase grants ALL on
-- new tables to anon and authenticated by default (with TRUNCATE, REFERENCES
-- and TRIGGER). Take all of them back. Then give SELECT to authenticated
-- only: the RLS policies above filter the rows.
REVOKE ALL ON shift_trade_pickup_refusals FROM anon, authenticated;
GRANT SELECT ON shift_trade_pickup_refusals TO authenticated;

COMMENT ON TABLE shift_trade_pickup_refusals IS
  'One row for each trade and employee: the last pickup refusal and its reasons. Written only by SECURITY DEFINER functions';

-- ---------------------------------------------------------------------------
-- 4. get_shift_protection_settings with the two new keys
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_shift_protection_settings(p_restaurant_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result jsonb;
BEGIN
  -- Members and active employees of this restaurant may read the rules.
  IF NOT EXISTS (
    SELECT 1 FROM user_restaurants ur
    WHERE ur.restaurant_id = p_restaurant_id
      AND ur.user_id = auth.uid()
  ) AND NOT EXISTS (
    SELECT 1 FROM employees e
    WHERE e.restaurant_id = p_restaurant_id
      AND e.user_id = auth.uid()
      AND e.is_active = true
  ) THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT jsonb_build_object(
    'trade_deadline_mode', s.trade_deadline_mode,
    'trade_deadline_hours', s.trade_deadline_hours,
    'trade_auto_expire', s.trade_auto_expire,
    'timeoff_notice_mode', s.timeoff_notice_mode,
    'timeoff_notice_days', s.timeoff_notice_days,
    'timeoff_sameday_mode', s.timeoff_sameday_mode,
    'timeoff_sameday_limit', s.timeoff_sameday_limit,
    'coverage_floor_mode', s.coverage_floor_mode,
    'trade_position_mode', s.trade_position_mode,
    'trade_overtime_mode', s.trade_overtime_mode
  ) INTO v_result
  FROM staffing_settings s
  WHERE s.restaurant_id = p_restaurant_id;

  -- No settings row yet: return the column defaults. Keep this copy in
  -- sync with 20260903034500, this migration, and SHIFT_PROTECTION_DEFAULTS
  -- (src/lib/shiftProtection.ts).
  IF v_result IS NULL THEN
    v_result := jsonb_build_object(
      'trade_deadline_mode', 'off',
      'trade_deadline_hours', 24,
      'trade_auto_expire', false,
      'timeoff_notice_mode', 'off',
      'timeoff_notice_days', 7,
      'timeoff_sameday_mode', 'off',
      'timeoff_sameday_limit', 2,
      'coverage_floor_mode', 'off',
      'trade_position_mode', 'off',
      'trade_overtime_mode', 'off'
    );
  END IF;

  RETURN v_result;
END;
$$;

-- CREATE OR REPLACE keeps the grants of 20260903034600. Restate them so
-- this file stands alone (D0).
REVOKE ALL ON FUNCTION get_shift_protection_settings(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION get_shift_protection_settings(UUID) TO authenticated;

COMMENT ON FUNCTION get_shift_protection_settings(UUID) IS
  'Shift Protection: policy knobs for members and active employees of the restaurant';
