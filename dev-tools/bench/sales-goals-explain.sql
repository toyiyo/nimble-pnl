-- Speed check for the item sales goal RPCs (design section 9). Not run in CI.
--
-- Run it on the LOCAL database only, as a superuser:
--   docker exec -i -e PGPASSWORD=postgres supabase_db_ncdujvdgqtaunuyigflp \
--     psql -h 127.0.0.1 -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
--     < dev-tools/bench/sales-goals-explain.sql
--
-- The script seeds one restaurant with 1,500 sale rows each day for 365 days
-- (547,500 rows), 400 item names, 3 POS values, and 3 monthly goals (one
-- percent goal). A small menu hides the cost of the sale_rows hash, so keep
-- 300 or more names. About
-- 10% of the rows fail the goal predicate (tax adjustments and tip rows).
-- It commits the seed and runs VACUUM ANALYZE, so the visibility map is set
-- and an index-only scan can skip the heap. The last step deletes the seed.
--
-- The PREPARE statements copy the main statement of get_sales_goal_progress
-- and get_sales_goal_item_options from
-- supabase/migrations/20261213120100_sales_goals.sql. The PL/pgSQL variables
-- become parameters: $1 = restaurant, $2 = periods, $3 = local today.
-- If the RPC changes, copy its statement here again.
--
-- Targets (design section 9): under 150 ms with 6 monthly periods, under
-- 300 ms with 12 monthly periods. The plan must show an Index Only Scan on
-- idx_unified_sales_goal_units.
--
-- Reference result (2026-12-14, local PG 17.6, 4 CPU, work_mem 4MB, warm
-- cache, median of 5 runs, 400 item names): 6 periods 112 ms, 12 periods
-- 236 ms. The earlier statement grouped every item name and gave 428 ms and
-- 964 ms with a hash spill to disk. Other goal sets on the same seed:
-- 1 weekly + 1 monthly goal of 30 items: 145 ms (6) and 352 ms (12).
-- 20 mixed goals that hold all 400 names: 411 ms (6) and 897 ms (12).
-- The run-to-run spread on a shared machine is about 1.7x.

\set bench_rid '\'b5a1e500-0000-4000-8000-00000000be0c\''
\timing off

-- 1. Delete the data of an earlier run. Replica mode skips the triggers.
SET session_replication_role = replica;
DELETE FROM public.sales_goals    WHERE restaurant_id = :bench_rid;
DELETE FROM public.unified_sales  WHERE restaurant_id = :bench_rid;
DELETE FROM public.restaurants    WHERE id = :bench_rid;

-- 2. Seed the restaurant, the sales, and the goals.
BEGIN;
INSERT INTO public.restaurants (id, name, timezone)
VALUES (:bench_rid, 'Bench restaurant (sales goals)', 'America/Chicago');

-- 1,500 rows each day. 400 items, 3 POS values. Row n % 20 = 0 is a tax
-- adjustment and row n % 20 = 1 is a tip row: both fail the goal predicate.
INSERT INTO public.unified_sales
  (restaurant_id, pos_system, external_order_id, item_name, quantity,
   sale_date, adjustment_type, item_type)
SELECT :bench_rid,
       (ARRAY['toast', 'square', 'clover'])[1 + (n % 3)],
       'bench-' || d || '-' || n,
       'Item ' || lpad(((n * 7) % 400)::text, 3, '0'),
       1 + (n % 4),
       CURRENT_DATE - d,
       CASE WHEN n % 20 = 0 THEN 'tax' END,
       CASE WHEN n % 20 = 1 THEN 'tip' WHEN n % 20 = 2 THEN NULL ELSE 'sale' END
  FROM generate_series(0, 364) AS d
 CROSS JOIN generate_series(1, 1500) AS n;

INSERT INTO public.sales_goals
  (restaurant_id, name, item_names, pos_system, target_type, target_value, period)
VALUES
  (:bench_rid, 'Burgers', ARRAY['Item 001', 'Item 002', 'Item 003'], NULL,    'units',   5000, 'month'),
  (:bench_rid, 'Toast drinks', ARRAY['Item 010', 'Item 011'],       'toast', 'units',   2000, 'month'),
  (:bench_rid, 'Dessert share', ARRAY['Item 020', 'Item 021', 'Item 022', 'Item 023'], NULL, 'percent', 8, 'month');
COMMIT;
SET session_replication_role = DEFAULT;

VACUUM ANALYZE public.unified_sales;
VACUUM ANALYZE public.sales_goals;

SELECT count(*) AS bench_rows FROM public.unified_sales WHERE restaurant_id = :bench_rid;

-- 3. The main statement of get_sales_goal_progress.
PREPARE goal_progress(uuid, int, date) AS
  WITH goals AS (
    SELECT g.id, g.updated_at, g.created_at, g.name, g.item_names, g.pos_system,
           g.target_type, g.target_value, g.period
      FROM public.sales_goals g
     WHERE g.restaurant_id = $1
       AND g.is_active
  ),
  -- One row per goal and item. DISTINCT keeps the ANY semantics when an
  -- array holds a name two times.
  goal_items AS (
    SELECT DISTINCT gl.id AS goal_id, n.item_name
      FROM goals gl
     CROSS JOIN LATERAL unnest(gl.item_names) AS n(item_name)
  ),
  goal_item_set AS (
    SELECT DISTINCT gi.item_name FROM goal_items gi
  ),
  -- The earliest period start for each period kind, and the scan start.
  win AS (
    SELECT f.has_week, f.has_month, f.week_start, f.month_start,
           LEAST(CASE WHEN f.has_week  THEN f.week_start  END,
                 CASE WHEN f.has_month THEN f.month_start END) AS start_date
      FROM (
        SELECT COALESCE(bool_or(gl.period = 'week'), false)  AS has_week,
               COALESCE(bool_or(gl.period = 'month'), false) AS has_month,
               date_trunc('week', $3::timestamp)::date - 7 * ($2 - 1) AS week_start,
               (date_trunc('month', $3::timestamp)
                 - make_interval(months => $2 - 1))::date AS month_start
          FROM goals gl
      ) f
  ),
  -- One scan. An item that is in no goal folds into one NULL item row for
  -- each day and POS: total_units still counts it, and no goal item can
  -- match NULL. So the hash stays small on a large menu, and the totals
  -- stay correct for every goal (design 7.1 step 8).
  sale_rows AS (
    SELECT us.sale_date, us.pos_system, gis.item_name,
           SUM(COALESCE(us.quantity, 0)) AS units
      FROM public.unified_sales us
      LEFT JOIN goal_item_set gis ON gis.item_name = us.item_name
     WHERE us.restaurant_id = $1
       AND us.sale_date >= (SELECT w.start_date FROM win w)
       AND us.sale_date <= $3
       AND us.adjustment_type IS NULL
       AND us.parent_sale_id IS NULL
       AND COALESCE(us.item_type, 'sale') = 'sale'
     GROUP BY us.sale_date, us.pos_system, gis.item_name
  ),
  -- Each branch reads only the days of its own period kind.
  buckets AS (
    SELECT 'week'::text AS period,
           date_trunc('week', r.sale_date::timestamp)::date AS period_start,
           r.pos_system, r.item_name, SUM(r.units) AS units
      FROM sale_rows r
     WHERE (SELECT w.has_week FROM win w)
       AND r.sale_date >= (SELECT w.week_start FROM win w)
     GROUP BY 2, r.pos_system, r.item_name
    UNION ALL
    SELECT 'month'::text,
           date_trunc('month', r.sale_date::timestamp)::date,
           r.pos_system, r.item_name, SUM(r.units)
      FROM sale_rows r
     WHERE (SELECT w.has_month FROM win w)
       AND r.sale_date >= (SELECT w.month_start FROM win w)
     GROUP BY 2, r.pos_system, r.item_name
  ),
  totals AS (
    SELECT b.period, b.period_start, b.pos_system, SUM(b.units) AS units
      FROM buckets b
     GROUP BY b.period, b.period_start, b.pos_system
  ),
  periods AS (
    SELECT gl.id AS goal_id, s.n, ps.period_start,
           CASE WHEN gl.period = 'week' THEN ps.period_start + 6
                ELSE (ps.period_start + interval '1 month' - interval '1 day')::date
           END AS period_end
      FROM goals gl
     CROSS JOIN generate_series(0, $2 - 1) AS s(n)
     CROSS JOIN LATERAL (
       SELECT CASE WHEN gl.period = 'week'
                   THEN date_trunc('week', $3::timestamp)::date - 7 * s.n
                   ELSE (date_trunc('month', $3::timestamp)
                         - make_interval(months => s.n))::date
              END AS period_start
     ) ps
  ),
  -- A hash join on item_name, not a per-row ANY filter.
  unit_sums AS (
    SELECT p.goal_id, p.period_start, SUM(b.units) AS units
      FROM periods p
      JOIN goals gl ON gl.id = p.goal_id
      JOIN goal_items gi ON gi.goal_id = p.goal_id
      JOIN buckets b
        ON b.period = gl.period
       AND b.period_start = p.period_start
       AND b.item_name = gi.item_name
       AND (gl.pos_system IS NULL OR b.pos_system = gl.pos_system)
     GROUP BY p.goal_id, p.period_start
  ),
  total_sums AS (
    SELECT p.goal_id, p.period_start, SUM(t.units) AS units
      FROM periods p
      JOIN goals gl ON gl.id = p.goal_id
      JOIN totals t
        ON t.period = gl.period
       AND t.period_start = p.period_start
       AND (gl.pos_system IS NULL OR t.pos_system = gl.pos_system)
     GROUP BY p.goal_id, p.period_start
  ),
  per_period AS (
    SELECT p.goal_id, p.n,
           jsonb_build_object(
             'start', p.period_start,
             'end', p.period_end,
             'is_current', p.n = 0,
             'units', x.units,
             'total_units', x.total_units,
             'target_units', CASE WHEN gl.target_type = 'units' THEN gl.target_value
                                  ELSE ceil(x.total_units * gl.target_value / 100) END,
             'share_pct', round(x.units * 100 / NULLIF(x.total_units, 0), 1),
             'met', CASE WHEN gl.target_type = 'units' THEN x.units >= gl.target_value
                         ELSE x.total_units > 0
                              AND x.units * 100 >= x.total_units * gl.target_value END
           )
           || CASE WHEN p.n = 0 THEN jsonb_build_object(
                'days_elapsed', $3 - p.period_start,
                'days_total', p.period_end - p.period_start + 1,
                'expected_units', CASE WHEN gl.target_type = 'units'
                  THEN round(gl.target_value * ($3 - p.period_start)
                             / (p.period_end - p.period_start + 1), 1) END
              ) ELSE '{}'::jsonb END AS obj
      FROM periods p
      JOIN goals gl ON gl.id = p.goal_id
      LEFT JOIN unit_sums u  ON u.goal_id = p.goal_id AND u.period_start = p.period_start
      LEFT JOIN total_sums t ON t.goal_id = p.goal_id AND t.period_start = p.period_start
     CROSS JOIN LATERAL (
       SELECT COALESCE(u.units, 0)::numeric AS units,
              COALESCE(t.units, 0)::numeric AS total_units
     ) x
  ),
  goal_periods AS (
    SELECT pp.goal_id, jsonb_agg(pp.obj ORDER BY pp.n) AS periods
      FROM per_period pp
     GROUP BY pp.goal_id
  )
  SELECT jsonb_build_object(
           'today', $3,
           'goals', COALESCE(jsonb_agg(
             jsonb_build_object(
               'id', gl.id,
               'updated_at', gl.updated_at,
               'name', gl.name,
               'item_names', to_jsonb(gl.item_names),
               'pos_system', gl.pos_system,
               'target_type', gl.target_type,
               'target_value', gl.target_value,
               'period', gl.period,
               'periods', gp.periods
             ) ORDER BY gl.created_at, gl.id
           ), '[]'::jsonb)
         )
    FROM goals gl
    JOIN goal_periods gp ON gp.goal_id = gl.id
;

-- 4. The main statement of get_sales_goal_item_options.
PREPARE goal_item_options(uuid, date) AS
  WITH opts AS (
    SELECT us.item_name, us.pos_system, SUM(COALESCE(us.quantity, 0)) AS units
      FROM public.unified_sales us
     WHERE us.restaurant_id = $1
       AND us.sale_date BETWEEN $2 - 89 AND $2
       AND us.adjustment_type IS NULL
       AND us.parent_sale_id IS NULL
       AND COALESCE(us.item_type, 'sale') = 'sale'
     GROUP BY us.item_name, us.pos_system
     ORDER BY units DESC, us.item_name
     LIMIT 2000
  )
  SELECT jsonb_build_object(
           'items', COALESCE(
             (SELECT jsonb_agg(jsonb_build_object(
                       'item_name', o.item_name,
                       'pos_system', o.pos_system,
                       'units', o.units)
                     ORDER BY o.units DESC, o.item_name)
                FROM opts o),
             '[]'::jsonb),
           'pos_systems', COALESCE(
             (SELECT jsonb_agg(DISTINCT o.pos_system ORDER BY o.pos_system)
                FROM opts o),
             '[]'::jsonb))
;

-- 5. Warm the cache once, then measure. Look for "Index Only Scan using
-- idx_unified_sales_goal_units", "Heap Fetches: 0", and the Execution Time.
\o /dev/null
EXECUTE goal_progress(:bench_rid, 12, CURRENT_DATE);
EXECUTE goal_item_options(:bench_rid, CURRENT_DATE);
\o

\echo '=== get_sales_goal_progress, 6 monthly periods ==='
EXPLAIN (ANALYZE, BUFFERS) EXECUTE goal_progress(:bench_rid, 6, CURRENT_DATE);

\echo '=== get_sales_goal_progress, 12 monthly periods ==='
EXPLAIN (ANALYZE, BUFFERS) EXECUTE goal_progress(:bench_rid, 12, CURRENT_DATE);

\echo '=== get_sales_goal_item_options (90 days) ==='
EXPLAIN (ANALYZE, BUFFERS) EXECUTE goal_item_options(:bench_rid, CURRENT_DATE);

DEALLOCATE goal_progress;
DEALLOCATE goal_item_options;

-- 6. Delete the seed.
SET session_replication_role = replica;
DELETE FROM public.sales_goals    WHERE restaurant_id = :bench_rid;
DELETE FROM public.unified_sales  WHERE restaurant_id = :bench_rid;
DELETE FROM public.restaurants    WHERE id = :bench_rid;
SET session_replication_role = DEFAULT;
