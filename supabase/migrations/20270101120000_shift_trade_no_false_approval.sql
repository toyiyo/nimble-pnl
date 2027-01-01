-- Nobody can write a false approval of a shift trade.
--
-- 1. An employee can post a shift trade only as a new, open trade.
--
-- The self-service INSERT policy (20260105000000_fix_shift_trades_rls.sql)
-- checked only the employee and the restaurant. An employee could write a
-- trade with status 'approved', an accepter, and review fields. Then
-- send-shift-trade-notification sent a false approval to both employees.
--
-- The accept, approve, reject, and cancel RPCs are SECURITY DEFINER, and so is
-- create_shift_trade_for_employee, so this policy does not limit them. The app
-- posts a trade without these columns (useCreateShiftTrade).
--
-- Design: docs/superpowers/specs/2027-01-01-shift-trade-false-approval-design.md
ALTER POLICY "Employees can create trades for their own shifts" ON public.shift_trades
  WITH CHECK (
    offered_by_employee_id IN (
      SELECT id FROM public.employees
      WHERE user_id = (SELECT auth.uid())
        AND is_active = true
    )
    AND restaurant_id IN (
      SELECT restaurant_id FROM public.employees
      WHERE user_id = (SELECT auth.uid())
        AND is_active = true
    )
    AND status = 'open'
    AND accepted_by_employee_id IS NULL
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
    AND manager_note IS NULL
    AND cancel_reason IS NULL
  );

COMMENT ON POLICY "Employees can create trades for their own shifts" ON public.shift_trades IS
  'Employees can create shift trades for their own shifts. Both employee and restaurant must match. The trade must be open, with no accepter and no review fields.';

-- 2. A manager can change a trade only inside a restaurant that they manage.
--
-- The policy of 20260821120000_trade_approval_area_grant.sql had
-- WITH CHECK (true). The owner of one restaurant could change restaurant_id
-- and move a trade with status 'approved' into another restaurant.
ALTER POLICY "Managers can approve or reject trades" ON public.shift_trades
  WITH CHECK (public.user_has_capability(restaurant_id, 'edit:scheduling'));
