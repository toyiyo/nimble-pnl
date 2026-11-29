-- Backfill of the change-log dates, and the date indexes.
--
-- Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
--
-- A separate file from 20261128120100, so the ACCESS EXCLUSIVE lock of the
-- column changes is not held through the UPDATE and the index builds. The
-- UPDATE takes row locks only. Idempotent: it writes the same dates again.

SET lock_timeout = '5s';

-- Backfill dates for the last 90 days only. The zone is resolved once per
-- restaurant with the same rule as the trigger (schedule_restaurant_tz), not
-- once per row. tracked stays false on these rows.
UPDATE public.schedule_change_logs l
SET shift_date_before = (public.schedule_try_timestamptz(l.before_data->>'start_time') AT TIME ZONE z.tz)::date,
    shift_date_after = (public.schedule_try_timestamptz(l.after_data->>'start_time') AT TIME ZONE z.tz)::date
FROM (
  SELECT r.id, public.schedule_restaurant_tz(r.id) AS tz
  FROM public.restaurants r
) z
WHERE z.id = l.restaurant_id
  AND l.changed_at >= now() - interval '90 days'
  AND (l.before_data ? 'start_time' OR l.after_data ? 'start_time');

-- The change log, pending, and the claim read by date. Rows without dates
-- stay out of these partial indexes. `tracked` is not in the predicate: it is
-- a filter on the heap row.
CREATE INDEX IF NOT EXISTS idx_schedule_change_logs_restaurant_date_after
  ON public.schedule_change_logs (restaurant_id, shift_date_after)
  WHERE shift_date_after IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_schedule_change_logs_restaurant_date_before
  ON public.schedule_change_logs (restaurant_id, shift_date_before)
  WHERE shift_date_before IS NOT NULL;
