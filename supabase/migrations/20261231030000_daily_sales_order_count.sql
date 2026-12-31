-- get_daily_sales_totals: add order_count and line_item_count.
--
-- transaction_count is the number of sale rows. The connector gave it to Claude
-- and ChatGPT as the number of transactions, so an order with three items
-- counted as three. It stays, because the break-even code reads it.
--
-- A new OUT column changes the return type, so the function must be dropped first.

DROP FUNCTION IF EXISTS public.get_daily_sales_totals(UUID, DATE, DATE);

CREATE FUNCTION public.get_daily_sales_totals(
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
    COALESCE(SUM(us.total_price), 0) AS total_revenue,
    COUNT(*) AS transaction_count,
    -- The same rule as get_sales_trends. external_order_id is NOT NULL, and two
    -- POS systems can use the same id.
    COUNT(DISTINCT (us.pos_system, us.external_order_id)) AS order_count,
    -- A sale that a user split into categories is one line on the order.
    COUNT(DISTINCT COALESCE(us.parent_sale_id, us.id)) AS line_item_count
  FROM public.unified_sales us
  WHERE us.restaurant_id = p_restaurant_id
    AND us.sale_date >= p_date_from
    AND us.sale_date <= p_date_to
    AND us.adjustment_type IS NULL
    AND us.item_type = 'sale'
    AND NOT EXISTS (
      SELECT 1 FROM public.unified_sales child
      WHERE child.restaurant_id = p_restaurant_id AND child.parent_sale_id = us.id
    )
  GROUP BY us.sale_date
  ORDER BY us.sale_date;
$$;

REVOKE ALL ON FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE) TO authenticated, service_role;

COMMENT ON FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE) IS
'Daily sales totals from unified_sales, one row for each date.
order_count: the number of orders (pos_system and external_order_id).
line_item_count: the number of lines on the orders. A split sale is one line.
transaction_count: the number of sale rows. A split sale has one row for each part. Do not show it as orders.
Leaves out adjustments (tax, tips, discounts), rows that are not sales, and the parent of a split sale.';
