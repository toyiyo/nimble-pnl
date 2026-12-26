-- ============================================================================
-- Item sales goals: table, guard trigger, RLS, and the progress RPC.
-- Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md
-- sections 5.1, 5.2, 7, and 7.1.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales_goals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  -- Exact unified_sales.item_name values. The user picks them from a list.
  item_names    text[] NOT NULL
                CHECK (cardinality(item_names) BETWEEN 1 AND 50
                       AND array_position(item_names, NULL) IS NULL),
  -- NULL means all POS. No CHECK list, so a new POS needs no migration.
  pos_system    text NULL,
  target_type   text NOT NULL CHECK (target_type IN ('units', 'percent')),
  target_value  numeric(12,2) NOT NULL
                CHECK (target_value > 0
                       AND (target_type <> 'percent' OR target_value <= 100)),
  period        text NOT NULL CHECK (period IN ('week', 'month')),
  -- The UI archive sets is_active = false. There is no DELETE.
  is_active     boolean NOT NULL DEFAULT true,
  created_by    uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_goals_restaurant
  ON public.sales_goals (restaurant_id)
  WHERE is_active;

COMMENT ON TABLE public.sales_goals IS
  'Item sales goals per restaurant. An edit must guard on id, is_active, and the loaded updated_at (design section 11).';

-- ----------------------------------------------------------------------------
-- 2. Guard trigger. It replaces the generic update_updated_at_column().
--    INSERT: created_by is the caller. created_at and updated_at are now().
--    UPDATE: restaurant_id, created_by, created_at do not change, and
--    updated_at moves on every update (an archive too), so the version
--    check in the save WHERE clause works.
--    One exception: created_by can become NULL when the author is no longer
--    in auth.users. The FK action ON DELETE SET NULL is an UPDATE, so
--    without this exception the trigger puts back the deleted user id.
--    SECURITY DEFINER lets the trigger read auth.users for a client UPDATE.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sales_goals_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The client cannot set the author or the timestamps.
    NEW.created_by := auth.uid();
    NEW.created_at := now();
    NEW.updated_at := now();
  ELSE
    NEW.restaurant_id := OLD.restaurant_id;
    -- Keep the author, unless the FK action clears a deleted author.
    IF NEW.created_by IS DISTINCT FROM OLD.created_by
       AND NOT (NEW.created_by IS NULL
                AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.created_by)) THEN
      NEW.created_by := OLD.created_by;
    END IF;
    NEW.created_at    := OLD.created_at;
    NEW.updated_at    := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sales_goals_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_goals_guard ON public.sales_goals;
CREATE TRIGGER sales_goals_guard
  BEFORE INSERT OR UPDATE ON public.sales_goals
  FOR EACH ROW EXECUTE FUNCTION public.sales_goals_guard();

-- ----------------------------------------------------------------------------
-- 3. RLS. No DELETE policy: the UI archives.
-- ----------------------------------------------------------------------------
ALTER TABLE public.sales_goals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sales_goals_select ON public.sales_goals;
CREATE POLICY sales_goals_select ON public.sales_goals
  FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:goals'));

DROP POLICY IF EXISTS sales_goals_insert ON public.sales_goals;
CREATE POLICY sales_goals_insert ON public.sales_goals
  FOR INSERT TO authenticated
  WITH CHECK (public.user_has_capability(restaurant_id, 'manage:goals'));

DROP POLICY IF EXISTS sales_goals_update ON public.sales_goals;
CREATE POLICY sales_goals_update ON public.sales_goals
  FOR UPDATE TO authenticated
  USING (public.user_has_capability(restaurant_id, 'manage:goals'))
  WITH CHECK (public.user_has_capability(restaurant_id, 'manage:goals'));

REVOKE ALL ON public.sales_goals FROM anon;

-- ----------------------------------------------------------------------------
-- 4. _sales_goal_local_today: today in the restaurant time zone.
-- A blank or invalid zone falls back to 'America/Chicago' (the column
-- default). Only the RPC owner calls it (design section 7).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._sales_goal_local_today(p_restaurant_id uuid)
RETURNS date
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tz text;
BEGIN
  SELECT r.timezone INTO v_tz FROM public.restaurants r WHERE r.id = p_restaurant_id;
  v_tz := COALESCE(NULLIF(v_tz, ''), 'America/Chicago');
  BEGIN
    RETURN (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN invalid_parameter_value THEN
    RETURN (now() AT TIME ZONE 'America/Chicago')::date;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public._sales_goal_local_today(uuid) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. get_sales_goal_progress (design section 7.1).
-- The goal rows, the scan window, units, and total_units come from ONE
-- statement, so they share one snapshot (TLA+ guard SingleStatement,
-- design section 11). Do not move the window or the goal list into a
-- variable from an earlier statement.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_sales_goal_progress(
  p_restaurant_id uuid,
  p_periods int DEFAULT 6
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today  date;
  v_result jsonb;
BEGIN
  IF NOT public.user_has_capability(p_restaurant_id, 'view:goals') THEN
    RAISE EXCEPTION 'Access denied to goals of restaurant %', p_restaurant_id
      USING ERRCODE = '42501';
  END IF;

  IF p_periods IS NULL OR p_periods < 1 OR p_periods > 12 THEN
    RAISE EXCEPTION 'p_periods must be 1 to 12, got %', p_periods
      USING ERRCODE = '22023';
  END IF;

  v_today := public._sales_goal_local_today(p_restaurant_id);

  -- No active goals: return early with no unified_sales read.
  IF NOT EXISTS (
    SELECT 1 FROM public.sales_goals g
     WHERE g.restaurant_id = p_restaurant_id AND g.is_active
  ) THEN
    RETURN jsonb_build_object('today', v_today, 'goals', '[]'::jsonb);
  END IF;

  WITH goals AS (
    SELECT g.id, g.updated_at, g.created_at, g.name, g.item_names, g.pos_system,
           g.target_type, g.target_value, g.period
      FROM public.sales_goals g
     WHERE g.restaurant_id = p_restaurant_id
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
               date_trunc('week', v_today::timestamp)::date - 7 * (p_periods - 1) AS week_start,
               (date_trunc('month', v_today::timestamp)
                 - make_interval(months => p_periods - 1))::date AS month_start
          FROM goals gl
      ) f
  ),
  -- One scan. An item that is in no goal goes into one NULL item row for
  -- each day and POS: total_units still counts it, and no goal item can
  -- match NULL. So the hash stays small on a large menu, and the totals
  -- stay correct for every goal (design 7.1 step 8).
  sale_rows AS (
    SELECT us.sale_date, us.pos_system, gis.item_name,
           SUM(COALESCE(us.quantity, 0)) AS units
      FROM public.unified_sales us
      LEFT JOIN goal_item_set gis ON gis.item_name = us.item_name
     WHERE us.restaurant_id = p_restaurant_id
       AND us.sale_date >= (SELECT w.start_date FROM win w)
       AND us.sale_date <= v_today
       AND us.adjustment_type IS NULL
       AND us.parent_sale_id IS NULL
       AND COALESCE(us.item_type, 'sale') = 'sale'
     GROUP BY us.sale_date, us.pos_system, gis.item_name
  ),
  -- The scan starts at the earlier of week_start and month_start. Each
  -- branch filters on its own start, so it does not group days that no
  -- period of its kind uses.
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
     CROSS JOIN generate_series(0, p_periods - 1) AS s(n)
     CROSS JOIN LATERAL (
       SELECT CASE WHEN gl.period = 'week'
                   THEN date_trunc('week', v_today::timestamp)::date - 7 * s.n
                   ELSE (date_trunc('month', v_today::timestamp)
                         - make_interval(months => s.n))::date
              END AS period_start
     ) ps
  ),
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
                'days_elapsed', v_today - p.period_start,
                'days_total', p.period_end - p.period_start + 1,
                'expected_units', CASE WHEN gl.target_type = 'units'
                  THEN round(gl.target_value * (v_today - p.period_start)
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
           'today', v_today,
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
    INTO v_result
    FROM goals gl
    JOIN goal_periods gp ON gp.goal_id = gl.id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_sales_goal_progress(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_goal_progress(uuid, int) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. get_sales_goal_item_options (design section 7.2).
-- The item list for the goal form: units per (item_name, pos_system) in the
-- last 90 local days (today - 89 to today). The WHERE clause repeats the
-- predicate of idx_unified_sales_goal_units with the same text, so the
-- planner can use that partial index (design section 5.3).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_sales_goal_item_options(p_restaurant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today  date;
  v_result jsonb;
BEGIN
  IF NOT public.user_has_capability(p_restaurant_id, 'manage:goals') THEN
    RAISE EXCEPTION 'Access denied to goals of restaurant %', p_restaurant_id
      USING ERRCODE = '42501';
  END IF;

  v_today := public._sales_goal_local_today(p_restaurant_id);

  WITH opts AS (
    SELECT us.item_name, us.pos_system, SUM(COALESCE(us.quantity, 0)) AS units
      FROM public.unified_sales us
     WHERE us.restaurant_id = p_restaurant_id
       AND us.sale_date BETWEEN v_today - 89 AND v_today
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
    INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_sales_goal_item_options(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_goal_item_options(uuid) TO authenticated;
