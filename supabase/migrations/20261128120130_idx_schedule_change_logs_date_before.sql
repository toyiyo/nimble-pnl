-- supabase: no-transaction
-- CONCURRENTLY cannot run inside a transaction, so this file contains only
-- this statement. A plain CREATE INDEX blocks writes to schedule_change_logs
-- until the build ends, and every shift edit writes to it through
-- log_shift_change.
--
-- The change log, pending, and the claim read by date. Rows without dates
-- stay out of this partial index. `tracked` is not in the predicate: it is a
-- filter on the heap row.
-- Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_schedule_change_logs_restaurant_date_before
  ON public.schedule_change_logs (restaurant_id, shift_date_before)
  WHERE shift_date_before IS NOT NULL;
