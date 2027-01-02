-- get_daily_sales_totals: total_revenue is net sales (after discounts).
--
-- The POS syncs write a discount as a separate row with adjustment_type
-- 'discount'. The function did not read that row, so the revenue was before
-- discounts. The signature does not change, so the grants stay.

CREATE OR REPLACE FUNCTION public.get_daily_sales_totals(
  p_restaurant_id UUID,
  p_date_from DATE,
  p_date_to DATE
)
RETURNS TABLE (
  sale_date DATE,
  total_revenue DECIMAL,
  transaction_count BIGINT,
  order_count BIGINT,
  line_item_count BIGINT
)
-- No SET clause: with one, Postgres cannot inline the function, and a year of
-- 150,000 sale rows takes 1.0 s and not 0.6 s. The full table names make it safe.
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT us.sale_date,
    -- A discount row can have either sign in the data, so ABS sets the sign.
    SUM(CASE WHEN us.adjustment_type = 'discount'
             THEN -ABS(COALESCE(us.total_price, 0))
             ELSE COALESCE(us.total_price, 0)
        END) AS total_revenue,
    -- The counts use sale rows only. A discount row is not a sale.
    COUNT(*) FILTER (WHERE us.adjustment_type IS NULL) AS transaction_count,
    -- The same rule as get_sales_trends. external_order_id is NOT NULL, and two
    -- POS systems can use the same id.
    COUNT(DISTINCT (us.pos_system, us.external_order_id))
      FILTER (WHERE us.adjustment_type IS NULL) AS order_count,
    -- A sale that a user split into categories is one line on the order.
    COUNT(DISTINCT COALESCE(us.parent_sale_id, us.id))
      FILTER (WHERE us.adjustment_type IS NULL) AS line_item_count
  FROM public.unified_sales us
  WHERE us.restaurant_id = p_restaurant_id
    AND us.sale_date >= p_date_from
    AND us.sale_date <= p_date_to
    -- A discount row does not have item_type 'sale'.
    AND (
      (us.adjustment_type IS NULL AND us.item_type = 'sale')
      OR us.adjustment_type = 'discount'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.unified_sales child
      WHERE child.restaurant_id = p_restaurant_id AND child.parent_sale_id = us.id
    )
  GROUP BY us.sale_date
  ORDER BY us.sale_date;
$$;

COMMENT ON FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE) IS
'Daily sales totals from unified_sales, one row for each date.
total_revenue: net sales. The sale rows minus the discount rows.
order_count: the number of orders (pos_system and external_order_id).
line_item_count: the number of lines on the orders. A split sale is one line.
transaction_count: the number of sale rows. A split sale has one row for each part. Do not show it as orders.
A day with discounts only has negative revenue and zero counts.
Leaves out the other adjustments (tax, tips, fees, voids), rows that are not sales, and the parent of a split sale.';

-- get_sales_trends: revenue is net sales (after discounts).
--
-- by_day and by_hour also return discounts, a positive amount. orders, day_count
-- and by_product use sale rows only. The signature does not change, so the
-- grants stay. Keep refuse_tax_preparer as the first statement:
-- 20261226110500_tax_preparer_limits.sql added it.

CREATE OR REPLACE FUNCTION public.get_sales_trends(
  p_restaurant_id UUID,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL,
  p_time_zone TEXT DEFAULT 'America/Chicago'
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start_date DATE;
  v_end_date DATE;
  v_time_zone TEXT := COALESCE(p_time_zone, 'America/Chicago');
  v_result JSONB;
BEGIN
  PERFORM public.refuse_tax_preparer(p_restaurant_id);
  IF NOT EXISTS (
    SELECT 1 FROM user_restaurants ur
    WHERE ur.restaurant_id = p_restaurant_id
      AND ur.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Access denied to restaurant';
  END IF;

  IF p_start_date IS NULL AND p_end_date IS NULL THEN
    v_start_date := CURRENT_DATE - 90;
    v_end_date := CURRENT_DATE;
  ELSE
    v_start_date := COALESCE(p_start_date, CURRENT_DATE - 90);
    v_end_date := COALESCE(p_end_date, CURRENT_DATE);
  END IF;

  WITH revenue_rows AS (
    SELECT
      us.id,
      us.sale_date,
      us.pos_system,
      us.adjustment_type IS NULL AS is_sale,
      -- A discount row can have either sign in the data, so ABS sets the sign.
      CASE WHEN us.adjustment_type = 'discount'
        THEN -ABS(COALESCE(us.total_price, 0))
        ELSE COALESCE(us.total_price, 0)
      END AS net_amount,
      us.item_name,
      us.quantity,
      us.external_order_id,
      CASE
        WHEN us.sold_at IS NOT NULL
          THEN EXTRACT(HOUR FROM (us.sold_at AT TIME ZONE v_time_zone))::int
        WHEN us.sale_time IS NOT NULL
          THEN EXTRACT(HOUR FROM us.sale_time)::int
        ELSE NULL
      END AS hour_bucket
    FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id
      AND us.parent_sale_id IS NULL
      -- A discount row does not have item_type 'sale'.
      AND (
        (us.adjustment_type IS NULL AND us.item_type = 'sale')
        OR us.adjustment_type = 'discount'
      )
      -- v_start_date / v_end_date are always non-NULL here (clamped above),
      -- so a straight range predicate is exact and lets the planner use
      -- idx_unified_sales_restaurant_date without an OR-branch (Copilot #629).
      AND us.sale_date >= v_start_date
      AND us.sale_date <= v_end_date
  )
  SELECT jsonb_build_object(
    'pos_systems', (
      SELECT COALESCE(jsonb_agg(s.pos_system ORDER BY s.rev DESC), '[]'::jsonb)
      FROM (
        SELECT pos_system, SUM(net_amount) AS rev
        FROM revenue_rows
        GROUP BY pos_system
      ) s
    ),
    'by_day', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'sale_date', d.sale_date,
        'pos_system', d.pos_system,
        'revenue', ROUND(d.rev, 2),
        'discounts', ROUND(d.disc, 2),
        'orders', d.orders
      ) ORDER BY d.sale_date, d.pos_system), '[]'::jsonb)
      FROM (
        SELECT
          sale_date,
          pos_system,
          SUM(net_amount) AS rev,
          COALESCE(-SUM(net_amount) FILTER (WHERE NOT is_sale), 0) AS disc,
          COUNT(DISTINCT COALESCE(external_order_id, id::text))
            FILTER (WHERE is_sale) AS orders
        FROM revenue_rows
        GROUP BY sale_date, pos_system
      ) d
    ),
    'by_hour', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'hour', h.hour_bucket,
        'pos_system', h.pos_system,
        'revenue', ROUND(h.rev, 2),
        'discounts', ROUND(h.disc, 2),
        'day_count', h.day_count
      ) ORDER BY h.hour_bucket, h.pos_system), '[]'::jsonb)
      FROM (
        SELECT
          hour_bucket,
          pos_system,
          SUM(net_amount) AS rev,
          COALESCE(-SUM(net_amount) FILTER (WHERE NOT is_sale), 0) AS disc,
          COUNT(DISTINCT sale_date) FILTER (WHERE is_sale) AS day_count
        FROM revenue_rows
        WHERE hour_bucket IS NOT NULL
        GROUP BY hour_bucket, pos_system
      ) h
    ),
    'by_weekday', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'dow', w.dow,
        'pos_system', w.pos_system,
        'revenue', ROUND(w.rev, 2)
      ) ORDER BY w.dow, w.pos_system), '[]'::jsonb)
      FROM (
        SELECT
          EXTRACT(DOW FROM sale_date)::int AS dow,
          pos_system,
          SUM(net_amount) AS rev
        FROM revenue_rows
        GROUP BY EXTRACT(DOW FROM sale_date)::int, pos_system
      ) w
    ),
    'by_product', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'item_name', p.item_name,
        'pos_system', p.pos_system,
        'revenue', ROUND(p.rev, 2),
        'quantity', p.qty
      ) ORDER BY p.rev DESC), '[]'::jsonb)
      FROM (
        SELECT
          item_name,
          pos_system,
          SUM(net_amount) AS rev,
          COALESCE(SUM(quantity), 0) AS qty
        FROM revenue_rows
        -- A discount row does not name the product that it applies to.
        WHERE is_sale
        GROUP BY item_name, pos_system
        ORDER BY SUM(net_amount) DESC
        LIMIT 300
      ) p
    )
  )
  INTO v_result;

  RETURN v_result;
END;
$$;
