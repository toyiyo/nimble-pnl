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
