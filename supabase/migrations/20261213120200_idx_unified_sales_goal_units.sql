-- supabase: no-transaction
-- Partial covering index for get_sales_goal_progress and
-- get_sales_goal_item_options (20261213120100_sales_goals.sql).
-- Both RPCs filter on restaurant_id and a sale_date range, and read
-- pos_system, item_name and quantity from each row. The old
-- (restaurant_id, sale_date, created_at, id) index finds the rows, but each
-- row needs a heap read. With the three columns in INCLUDE, the scan is
-- index-only.
-- The WHERE clause has the same text as the RPC predicate, so the planner
-- can prove that the query rows are in the index.
-- CONCURRENTLY cannot run inside a transaction, so this file holds only this
-- statement. The next migration checks that the index is valid.
-- Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md (5.3)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_unified_sales_goal_units
  ON public.unified_sales (restaurant_id, sale_date)
  INCLUDE (pos_system, item_name, quantity)
  WHERE adjustment_type IS NULL
    AND parent_sale_id IS NULL
    AND COALESCE(item_type, 'sale') = 'sale';
