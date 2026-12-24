-- get_monthly_sales_metrics: SECURITY DEFINER with the explicit member check.
-- Design: docs/superpowers/specs/2026-12-24-monthly-sales-metrics-timeout-design.md
--
-- Why: the AI chat tool get_operating_costs failed for the current month with
-- "get_monthly_sales_metrics failed: canceling statement due to statement
-- timeout". For recent dates the planner estimates 1 row. It then runs the
-- unified_sales RLS EXISTS subplan one time per sales row, in each of the 4
-- scans. As a definer owned by postgres (rolbypassrls), the body has no RLS
-- subplan. PR #844 fixed get_recipe_sales_stats the same way.
--
-- The access set does not change. The unified_sales SELECT policy is "the caller
-- has a user_restaurants row", and that is the check at the top of the body.
-- Each chart_of_accounts join now filters restaurant_id, because RLS no longer
-- hides the accounts of other tenants.
--
-- One result changes, for a member without view:chart_of_accounts (staff, for
-- example). RLS hid the account type, so liability sales went into
-- gross_revenue and not into sales_tax, tips or other_liabilities. That member
-- now gets the same monthly totals as the owner. No account row is returned.
--
-- The rest of the body is the same as migration 20260814140000.

CREATE OR REPLACE FUNCTION public.get_monthly_sales_metrics(
  p_restaurant_id UUID,
  p_date_from DATE,
  p_date_to DATE
)
RETURNS TABLE (
  period TEXT,
  gross_revenue DECIMAL,
  sales_tax DECIMAL,
  tips DECIMAL,
  other_liabilities DECIMAL,
  discounts DECIMAL,
  refunds DECIMAL
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- Authorization check: the caller must be a member of the restaurant.
  -- WARNING: do not delete this check. The definer bypasses RLS, so this check
  -- and the restaurant_id filters are the only tenant isolation.
  IF NOT EXISTS (
    SELECT 1 FROM public.user_restaurants
    WHERE restaurant_id = p_restaurant_id
    AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Access denied: User does not have access to restaurant %', p_restaurant_id;
  END IF;

  RETURN QUERY
  WITH monthly_revenue AS (
    SELECT
      TO_CHAR(us.sale_date, 'YYYY-MM') as month_period,
      COALESCE(SUM(us.total_price), 0)::DECIMAL as amount
    FROM public.unified_sales us
    LEFT JOIN public.chart_of_accounts coa
      ON coa.id = us.category_id AND coa.restaurant_id = p_restaurant_id
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date >= p_date_from
      AND us.sale_date <= p_date_to
      AND us.adjustment_type IS NULL
      AND LOWER(COALESCE(us.item_type, 'sale')) = 'sale'
      -- Liability-categorized sales are accounted for in
      -- monthly_categorized_liabilities; counting them here too caused
      -- gross_revenue (and therefore total_collected_at_pos) to double-count.
      -- account_type_enum is (asset, liability, equity, revenue, expense);
      -- only liability is excluded here. asset/equity/expense are not
      -- expected on unified_sales rows but pass through if they ever appear.
      AND (coa.account_type IS NULL OR coa.account_type = 'revenue')
      AND NOT EXISTS (
        SELECT 1 FROM public.unified_sales child
        WHERE child.parent_sale_id = us.id
          AND child.restaurant_id = p_restaurant_id
      )
    GROUP BY TO_CHAR(us.sale_date, 'YYYY-MM')
  ),
  monthly_refunds AS (
    SELECT TO_CHAR(us.sale_date, 'YYYY-MM') as month_period,
      COALESCE(SUM(ABS(us.total_price)), 0)::DECIMAL as amount
    FROM public.unified_sales us
    LEFT JOIN public.chart_of_accounts coa
      ON coa.id = us.category_id AND coa.restaurant_id = p_restaurant_id
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date >= p_date_from AND us.sale_date <= p_date_to
      AND us.adjustment_type IS NULL
      AND LOWER(COALESCE(us.item_type, '')) = 'refund'
      -- Mirror monthly_revenue's liability exclusion: a refund categorized
      -- against a liability account (e.g. a tax adjustment) is accounted
      -- for elsewhere and must not also land in refunds.
      AND (coa.account_type IS NULL OR coa.account_type = 'revenue')
      AND NOT EXISTS (
        SELECT 1 FROM public.unified_sales child
        WHERE child.parent_sale_id = us.id
          AND child.restaurant_id = p_restaurant_id
      )
    GROUP BY TO_CHAR(us.sale_date, 'YYYY-MM')
  ),
  monthly_adjustments AS (
    SELECT
      TO_CHAR(us.sale_date, 'YYYY-MM') as month_period,
      us.adjustment_type,
      COALESCE(SUM(us.total_price), 0)::DECIMAL as amount
    FROM public.unified_sales us
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date >= p_date_from
      AND us.sale_date <= p_date_to
      AND us.adjustment_type IS NOT NULL
    GROUP BY TO_CHAR(us.sale_date, 'YYYY-MM'), us.adjustment_type
  ),
  monthly_categorized_liabilities AS (
    SELECT
      TO_CHAR(us.sale_date, 'YYYY-MM') as month_period,
      CASE
        WHEN LOWER(COALESCE(coa.account_subtype::TEXT, '')) LIKE '%tax%'
          OR LOWER(COALESCE(coa.account_name, '')) LIKE '%tax%'
        THEN 'tax'
        WHEN LOWER(COALESCE(coa.account_subtype::TEXT, '')) LIKE '%tip%'
          OR LOWER(COALESCE(coa.account_name, '')) LIKE '%tip%'
        THEN 'tip'
        ELSE 'other_liability'
      END as liability_type,
      COALESCE(SUM(us.total_price), 0)::DECIMAL as amount
    FROM public.unified_sales us
    INNER JOIN public.chart_of_accounts coa
      ON coa.id = us.category_id AND coa.restaurant_id = p_restaurant_id
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date >= p_date_from
      AND us.sale_date <= p_date_to
      AND us.adjustment_type IS NULL
      AND us.is_categorized = TRUE
      AND coa.account_type = 'liability'
      AND NOT EXISTS (
        SELECT 1 FROM public.unified_sales child
        WHERE child.parent_sale_id = us.id
          AND child.restaurant_id = p_restaurant_id
      )
    GROUP BY TO_CHAR(us.sale_date, 'YYYY-MM'),
      CASE
        WHEN LOWER(COALESCE(coa.account_subtype::TEXT, '')) LIKE '%tax%'
          OR LOWER(COALESCE(coa.account_name, '')) LIKE '%tax%'
        THEN 'tax'
        WHEN LOWER(COALESCE(coa.account_subtype::TEXT, '')) LIKE '%tip%'
          OR LOWER(COALESCE(coa.account_name, '')) LIKE '%tip%'
        THEN 'tip'
        ELSE 'other_liability'
      END
  ),
  all_periods AS (
    SELECT DISTINCT month_period FROM monthly_revenue
    UNION SELECT DISTINCT month_period FROM monthly_adjustments
    UNION SELECT DISTINCT month_period FROM monthly_categorized_liabilities
    UNION SELECT DISTINCT month_period FROM monthly_refunds
  )
  SELECT
    p.month_period as period,
    COALESCE(r.amount, 0) as gross_revenue,
    COALESCE((SELECT SUM(a.amount) FROM monthly_adjustments a WHERE a.month_period = p.month_period AND a.adjustment_type = 'tax'), 0) +
    COALESCE((SELECT SUM(l.amount) FROM monthly_categorized_liabilities l WHERE l.month_period = p.month_period AND l.liability_type = 'tax'), 0) as sales_tax,
    COALESCE((SELECT SUM(a.amount) FROM monthly_adjustments a WHERE a.month_period = p.month_period AND a.adjustment_type = 'tip'), 0) +
    COALESCE((SELECT SUM(l.amount) FROM monthly_categorized_liabilities l WHERE l.month_period = p.month_period AND l.liability_type = 'tip'), 0) as tips,
    COALESCE((SELECT SUM(a.amount) FROM monthly_adjustments a WHERE a.month_period = p.month_period AND a.adjustment_type IN ('service_charge', 'fee')), 0) +
    COALESCE((SELECT SUM(l.amount) FROM monthly_categorized_liabilities l WHERE l.month_period = p.month_period AND l.liability_type = 'other_liability'), 0) as other_liabilities,
    COALESCE((SELECT SUM(ABS(a.amount)) FROM monthly_adjustments a WHERE a.month_period = p.month_period AND a.adjustment_type = 'discount'), 0) as discounts,
    COALESCE(rf.amount, 0) as refunds
  FROM all_periods p
  LEFT JOIN monthly_revenue r ON r.month_period = p.month_period
  LEFT JOIN monthly_refunds rf ON rf.month_period = p.month_period
  ORDER BY p.month_period DESC;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_monthly_sales_metrics(UUID, DATE, DATE) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_monthly_sales_metrics(UUID, DATE, DATE) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_monthly_sales_metrics(UUID, DATE, DATE) TO authenticated;

COMMENT ON FUNCTION public.get_monthly_sales_metrics(UUID, DATE, DATE) IS
'Monthly sales metrics from unified_sales: gross_revenue, sales_tax, tips,
other_liabilities, discounts, refunds. Net sales = gross_revenue - discounts -
refunds. Runs as SECURITY DEFINER with a user_restaurants membership guard.
EXECUTE is granted to authenticated only.';
