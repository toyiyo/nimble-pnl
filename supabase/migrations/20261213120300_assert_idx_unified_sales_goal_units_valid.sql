-- Guard after the goal index build (20261213120200).
-- A failed CREATE INDEX CONCURRENTLY leaves an INVALID index behind. A retry
-- with IF NOT EXISTS then skips the build, and the goal RPCs fall back to
-- heap reads. Stop the migration run here instead.
-- The definition check also catches a valid index with the right name but a
-- different table, keys, INCLUDE list or predicate. IF NOT EXISTS skips the
-- build for that index too.
-- Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md (5.3)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.idx_unified_sales_goal_units')
      AND i.indisvalid
      AND i.indisready
      AND pg_get_indexdef(i.indexrelid) =
        'CREATE INDEX idx_unified_sales_goal_units '
        'ON public.unified_sales USING btree (restaurant_id, sale_date) '
        'INCLUDE (pos_system, item_name, quantity) '
        'WHERE ((adjustment_type IS NULL) AND (parent_sale_id IS NULL) '
        'AND (COALESCE(item_type, ''sale''::text) = ''sale''::text))'
  ) THEN
    -- The CLI records 20261213120200 as applied even when IF NOT EXISTS
    -- skipped an INVALID index, so a second push does not run it again. The
    -- operator must build the index by hand.
    RAISE EXCEPTION 'idx_unified_sales_goal_units is missing, INVALID or has a different definition; '
      'run DROP INDEX CONCURRENTLY IF EXISTS public.idx_unified_sales_goal_units; '
      'then CREATE INDEX CONCURRENTLY idx_unified_sales_goal_units '
      'ON public.unified_sales (restaurant_id, sale_date) '
      'INCLUDE (pos_system, item_name, quantity) '
      'WHERE adjustment_type IS NULL AND parent_sale_id IS NULL '
      'AND COALESCE(item_type, ''sale'') = ''sale''; '
      'then push again';
  END IF;
END $$;
