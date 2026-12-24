-- get_daily_sales_totals: add order_count (distinct orders per day).
-- transaction_count stays the sale row count, so old callers do not change.
-- A new OUT column changes the return type, so DROP the function first.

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
  order_count BIGINT
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public
AS $$
  SELECT us.sale_date,
    COALESCE(SUM(us.total_price), 0) AS total_revenue,
    COUNT(*) AS transaction_count,
    -- A split child with no order id counts under its parent, so a split sale is 1 order.
    COUNT(DISTINCT (us.pos_system, COALESCE(us.external_order_id, us.parent_sale_id::text, us.id::text))) AS order_count
  FROM unified_sales us
  WHERE us.restaurant_id = p_restaurant_id
    AND us.sale_date >= p_date_from
    AND us.sale_date <= p_date_to
    AND us.adjustment_type IS NULL
    AND us.item_type = 'sale'
    AND NOT EXISTS (SELECT 1 FROM unified_sales child WHERE child.parent_sale_id = us.id)
  GROUP BY us.sale_date
  ORDER BY us.sale_date;
$$;

REVOKE ALL ON FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE) TO authenticated;

COMMENT ON FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE) IS
'Aggregates daily sales totals from unified_sales for break-even analysis.
Returns one row per date with total revenue, transaction count, and order count.
transaction_count is the number of sale rows (line items).
order_count is the number of distinct orders: (pos_system, external_order_id). With no order id, a split child uses its parent id and other rows use the row id.
Excludes adjustments (tax/tips/discounts), non-sale items, and parent sales with splits.';
