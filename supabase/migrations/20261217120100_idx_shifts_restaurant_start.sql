-- supabase: no-transaction
-- CONCURRENTLY cannot run inside a transaction, so this file contains only
-- this statement. A plain CREATE INDEX blocks writes to shifts until the
-- build ends.
--
-- apply_week_template_plan locks and reads the shifts of one restaurant in
-- a time range. Today only idx_shifts_restaurant_id covers that read.
-- Design: docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md (3.2)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_shifts_restaurant_start
  ON public.shifts (restaurant_id, start_time);
