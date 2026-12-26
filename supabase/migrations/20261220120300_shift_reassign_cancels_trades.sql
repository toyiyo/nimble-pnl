-- Shift trade gaps: a reassign cancels the trades of the old holder (D4),
-- then a cleanup cancels the trades that are stranded today (D6).
--
-- 1. cancel_trades_of_previous_holder() and the trigger
--    shifts_cancel_trades_of_previous_holder (D4):
--    - AFTER UPDATE OF employee_id on shifts, one time for each row.
--    - The WHEN clause skips an update that keeps the same employee, for
--      example a Sling upsert.
--    - The body cancels the 'open' and 'pending_approval' trades on the
--      shift that the old holder offered. cancel_reason is
--      'shift_reassigned'.
--    - reviewed_by is auth.uid(). It is NULL on the cron and Sling paths,
--      and the column is a nullable FK.
--    - The lookup uses idx_shift_trades_offered_shift.
--    - approve_shift_trade sets the trade to 'approved' before it moves the
--      shift (D5), so the trigger does not touch that trade.
--    - The trigger sends no email. The notifier needs a user JWT.
-- 2. Cleanup (D6): one UPDATE for all restaurants. It cancels each 'open'
--    or 'pending_approval' trade whose shift now belongs to another
--    employee. It is idempotent and sends no email.
--
-- Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md

CREATE OR REPLACE FUNCTION public.cancel_trades_of_previous_holder()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.shift_trades
     SET status = 'cancelled', cancel_reason = 'shift_reassigned',
         reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
   WHERE offered_shift_id = NEW.id
     AND offered_by_employee_id = OLD.employee_id
     AND status IN ('open', 'pending_approval');
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_trades_of_previous_holder() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.cancel_trades_of_previous_holder() IS
  'Trigger function. A change of shifts.employee_id cancels the open and pending_approval trades that the old holder offered on that shift (cancel_reason shift_reassigned).';

-- The new trigger takes a SHARE ROW EXCLUSIVE lock on shifts. Fail fast
-- instead of queueing every shift write behind a long query.
SET lock_timeout = '5s';

DROP TRIGGER IF EXISTS shifts_cancel_trades_of_previous_holder ON public.shifts;
CREATE TRIGGER shifts_cancel_trades_of_previous_holder
  AFTER UPDATE OF employee_id ON public.shifts
  FOR EACH ROW
  WHEN (OLD.employee_id IS DISTINCT FROM NEW.employee_id)
  EXECUTE FUNCTION public.cancel_trades_of_previous_holder();

-- D6: cancel the trades that are stranded before this migration.
UPDATE public.shift_trades t
   SET status = 'cancelled', cancel_reason = 'shift_reassigned',
       reviewed_at = now(), updated_at = now()
  FROM public.shifts s
 WHERE s.id = t.offered_shift_id
   AND t.status IN ('open', 'pending_approval')
   AND s.employee_id IS DISTINCT FROM t.offered_by_employee_id;
