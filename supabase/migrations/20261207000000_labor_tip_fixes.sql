-- ============================================================================
-- Labor and tip fixes (PR 1)
--
-- 1. employees: when compensation_type changes away from 'salary', clear the
--    stale salary fields. The web form sends `undefined` for them, and
--    supabase-js drops undefined keys, so the old salary stayed on the row and
--    a stale history row could charge it again.
--    Before pay_period_type changes or is cleared (on any save), the old
--    value is copied onto the salary history rows that have none, so the
--    earlier salary days keep a period.
--    Contractor, daily-rate, and hourly fields stay: the record is their only
--    source (history has no interval column), and no other type reads them.
-- 2. tip_split_exclusions: the reason a manager left a tip-eligible employee
--    with hours out of a split. A separate table, because staff can read
--    approved tip_splits rows (20260220000000_add_staff_tip_read_policies.sql).
-- 3. tip_splits: an archived split is locked for payroll. Its status cannot
--    change. The web UI only hides the reopen button.
-- ============================================================================

-- The triggers and foreign keys below lock live tables (employees,
-- tip_splits). Fail fast instead of queueing behind a long transaction.
SET lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Clear stale salary fields on a change of compensation type
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER: an operations_manager can update employees, but the
-- history UPDATE policy allows only owner and manager. As INVOKER, the copy
-- changes 0 rows for that role with no error, and the salary days lose their
-- pay period. The UPDATE is limited to the history rows of OLD.id.
CREATE OR REPLACE FUNCTION public.clear_stale_salary_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.compensation_type = 'salary'
     AND NEW.compensation_type IS DISTINCT FROM OLD.compensation_type THEN
    NEW.salary_amount := NULL;
    NEW.pay_period_type := NULL;
    NEW.allocate_daily := NULL;
  END IF;
  -- A salary history row with no pay_period_type reads the employee's
  -- field. When the field changes or is cleared (also on a save that keeps
  -- the type, for example an hourly employee with an older salary row), copy
  -- the old value onto those rows first. The earlier salary days then keep
  -- their pay period.
  IF OLD.pay_period_type IS NOT NULL
     AND NEW.pay_period_type IS DISTINCT FROM OLD.pay_period_type THEN
    UPDATE public.employee_compensation_history
    SET pay_period_type = OLD.pay_period_type
    WHERE employee_id = OLD.id
      AND compensation_type = 'salary'
      AND pay_period_type IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.clear_stale_salary_fields() IS
  'Clears salary_amount, pay_period_type and allocate_daily when an employee changes away from salary, so a stale salary cannot accrue.';

DROP TRIGGER IF EXISTS employees_clear_stale_salary_fields ON public.employees;
CREATE TRIGGER employees_clear_stale_salary_fields
  BEFORE UPDATE OF compensation_type, pay_period_type ON public.employees
  FOR EACH ROW
  EXECUTE FUNCTION public.clear_stale_salary_fields();

-- ---------------------------------------------------------------------------
-- 2. tip_split_exclusions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tip_split_exclusions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tip_split_id UUID NOT NULL REFERENCES public.tip_splits(id) ON DELETE CASCADE,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0 AND length(reason) <= 500),
  excluded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT tip_split_exclusions_one_per_employee UNIQUE (tip_split_id, employee_id)
);

COMMENT ON TABLE public.tip_split_exclusions IS
  'Why a tip-eligible employee with hours was left out of a tip split. Who and when are set by the server.';

CREATE INDEX IF NOT EXISTS idx_tip_split_exclusions_restaurant
  ON public.tip_split_exclusions (restaurant_id);

-- For the ON DELETE CASCADE from employees.
CREATE INDEX IF NOT EXISTS idx_tip_split_exclusions_employee
  ON public.tip_split_exclusions (employee_id);

ALTER TABLE public.tip_split_exclusions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tip managers can view tip split exclusions" ON public.tip_split_exclusions;
CREATE POLICY "Tip managers can view tip split exclusions"
  ON public.tip_split_exclusions FOR SELECT
  USING (user_has_capability(restaurant_id, 'view:tips'));

DROP POLICY IF EXISTS "Tip editors can insert tip split exclusions" ON public.tip_split_exclusions;
CREATE POLICY "Tip editors can insert tip split exclusions"
  ON public.tip_split_exclusions FOR INSERT
  WITH CHECK (
    user_has_capability(restaurant_id, 'edit:tips')
    -- The split is in this restaurant and is not locked for payroll.
    AND EXISTS (
      SELECT 1 FROM public.tip_splits ts
      WHERE ts.id = tip_split_exclusions.tip_split_id
        AND ts.restaurant_id = tip_split_exclusions.restaurant_id
        AND ts.status <> 'archived'
    )
    -- The employee is in this restaurant.
    AND EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = tip_split_exclusions.employee_id
        AND e.restaurant_id = tip_split_exclusions.restaurant_id
    )
  );

DROP POLICY IF EXISTS "Tip editors can delete tip split exclusions" ON public.tip_split_exclusions;
CREATE POLICY "Tip editors can delete tip split exclusions"
  ON public.tip_split_exclusions FOR DELETE
  USING (
    user_has_capability(restaurant_id, 'edit:tips')
    -- The record of a split locked for payroll stays.
    AND EXISTS (
      SELECT 1 FROM public.tip_splits ts
      WHERE ts.id = tip_split_exclusions.tip_split_id
        AND ts.status <> 'archived'
    )
  );

-- No UPDATE policy: a changed reason is a delete plus an insert, so each row
-- keeps the person and time that wrote it.

CREATE OR REPLACE FUNCTION public.stamp_tip_split_exclusion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  NEW.excluded_by := auth.uid();
  NEW.created_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tip_split_exclusions_stamp ON public.tip_split_exclusions;
CREATE TRIGGER tip_split_exclusions_stamp
  BEFORE INSERT ON public.tip_split_exclusions
  FOR EACH ROW
  EXECUTE FUNCTION public.stamp_tip_split_exclusion();

GRANT SELECT, INSERT, DELETE ON public.tip_split_exclusions TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. An archived (payroll-locked) split keeps its status
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_archived_tip_split()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'archived' AND NEW.status IS DISTINCT FROM 'archived' THEN
    RAISE EXCEPTION 'Tip split % is locked for payroll and cannot be reopened', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tip_splits_guard_archived ON public.tip_splits;
CREATE TRIGGER tip_splits_guard_archived
  BEFORE UPDATE OF status ON public.tip_splits
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_archived_tip_split();
