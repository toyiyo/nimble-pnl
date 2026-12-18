-- D4: get_item_sales — Toast server as the employee, and three counts.
--
-- Same signature and grants as 20261210120100_get_item_sales.sql. A Toast
-- order has one server. Every line on the order gets that server. The name
-- comes from toast_employees. Sales totals have no void filter (design D4).
-- unknown_employee_lines: Focus lines with no login, and Toast lines whose
-- order has no server. unnamed_employee_lines: a server GUID with no name.
-- unmatched_order_lines: no toast_orders row for the line.

CREATE OR REPLACE FUNCTION public.get_item_sales(
  p_restaurant_id     uuid,
  p_start_date        date,
  p_end_date          date,
  p_filters           text[],
  p_group_by          text,
  p_include_modifiers boolean,
  p_include_employee  boolean,
  p_offset            int,
  p_limit             int
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_patterns text[];
  v_result   jsonb;
BEGIN
  -- Without this check, any member could read the sales of each login,
  -- because the table RLS lets every member read.
  IF NOT COALESCE(public.user_has_capability(p_restaurant_id, 'view:pos_sales'), false) THEN
    RAISE EXCEPTION 'get_item_sales: view:pos_sales is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_group_by IS NULL OR p_group_by NOT IN ('day', 'week') THEN
    RAISE EXCEPTION 'get_item_sales: group_by must be day or week'
      USING ERRCODE = '22023';
  END IF;
  IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
    RAISE EXCEPTION 'get_item_sales: end_date must be on or after start_date'
      USING ERRCODE = '22023';
  END IF;
  -- 93 is ITEM_SALES_MAX_SPAN_DAYS in
  -- supabase/functions/_shared/mcpWebToolLimits.ts. Change both together.
  IF p_end_date - p_start_date + 1 > 93 THEN
    RAISE EXCEPTION 'get_item_sales: the date range must be 93 days or less'
      USING ERRCODE = '22023';
  END IF;
  IF p_offset IS NULL OR p_offset < 0 THEN
    RAISE EXCEPTION 'get_item_sales: offset must be 0 or more'
      USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'get_item_sales: limit must be from 1 to 1000'
      USING ERRCODE = '22023';
  END IF;

  -- Escape \, %, and _ so that each filter is a plain substring.
  SELECT array_agg(
           '%' || replace(replace(replace(f, '\', '\\'), '%', '\%'), '_', '\_') || '%'
         )
    INTO v_patterns
    FROM unnest(p_filters) AS f
   WHERE f IS NOT NULL;

  WITH lines AS (
    SELECT
      CASE WHEN p_group_by = 'week'
           THEN date_trunc('week', foi.business_date::timestamp)::date
           ELSE foi.business_date END                              AS period_start,
      'focus'::text                                                AS source,
      CASE WHEN foi.parent_key IS NOT NULL OR foi.is_modifier
           THEN 'modifier' ELSE 'item' END                         AS line_type,
      foi.name                                                     AS item_name,
      CASE WHEN foi.parent_key IS NOT NULL OR foi.is_modifier
           THEN par.name END                                       AS parent_item_name,
      CASE WHEN p_include_employee THEN foi.pos_employee_id END    AS pos_employee_id,
      CASE WHEN p_include_employee THEN foi.pos_employee_name END  AS pos_employee_name,
      1::numeric                                                   AS quantity,
      COALESCE(foi.price, 0)                                       AS sales,
      foi.discount_amount                                          AS discounts,
      (foi.pos_employee_id IS NULL)                                AS unknown_employee,
      false                                                        AS unnamed_employee,
      false                                                        AS unmatched_order
    FROM public.focus_order_items foi
    JOIN public.focus_orders fo
      ON fo.restaurant_id  = foi.restaurant_id
     AND fo.business_date  = foi.business_date
     AND fo.focus_check_id = foi.focus_check_id
    LEFT JOIN public.focus_order_items par
      ON par.restaurant_id  = foi.restaurant_id
     AND par.business_date  = foi.business_date
     AND par.focus_check_id = foi.focus_check_id
     AND par.item_key       = foi.parent_key
    WHERE foi.restaurant_id = p_restaurant_id
      AND foi.business_date BETWEEN p_start_date AND p_end_date
      AND NOT fo.is_voided
      AND NOT public._focus_is_fee_item(foi.name)
      AND lower(foi.name) IS DISTINCT FROM 'end of item'
      AND CASE WHEN foi.parent_key IS NOT NULL OR foi.is_modifier
               THEN COALESCE(p_include_modifiers, false)
               ELSE foi.price IS NOT NULL AND foi.price <> 0 END
      AND (v_patterns IS NULL OR foi.name ILIKE ANY (v_patterns))

    UNION ALL

    SELECT
      CASE WHEN p_group_by = 'week'
           THEN date_trunc('week', us.sale_date::timestamp)::date
           ELSE us.sale_date END,
      us.pos_system,
      'item'::text,
      us.item_name,
      NULL::text,
      CASE WHEN p_include_employee THEN tor.server_guid END,
      CASE WHEN p_include_employee THEN te.display_name END,
      us.quantity,
      us.total_price,
      0::numeric,
      (us.pos_system = 'toast' AND tor.id IS NOT NULL AND tor.server_guid IS NULL),
      (us.pos_system = 'toast' AND tor.server_guid IS NOT NULL AND te.display_name IS NULL),
      (us.pos_system = 'toast' AND tor.id IS NULL)
    FROM public.unified_sales us
    LEFT JOIN public.toast_orders tor
      ON us.pos_system = 'toast'
     AND tor.restaurant_id = us.restaurant_id
     AND tor.toast_order_guid = us.external_order_id
    LEFT JOIN public.toast_employees te
      ON te.restaurant_id = tor.restaurant_id
     AND te.toast_employee_guid = tor.server_guid
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date BETWEEN p_start_date AND p_end_date
      AND us.pos_system <> 'focus'
      AND us.adjustment_type IS NULL
      AND lower(COALESCE(us.item_type, 'sale')) = 'sale'
      AND us.parent_sale_id IS NULL
      AND (v_patterns IS NULL OR us.item_name ILIKE ANY (v_patterns))
  ),
  groups AS (
    SELECT period_start, source, line_type, item_name, parent_item_name,
           pos_employee_id, pos_employee_name,
           SUM(quantity)  AS quantity,
           SUM(sales)     AS sales,
           SUM(discounts) AS discounts
      FROM lines
     GROUP BY period_start, source, line_type, item_name, parent_item_name,
              pos_employee_id, pos_employee_name
  ),
  numbered AS (
    SELECT g.*,
           row_number() OVER (
             ORDER BY g.period_start            NULLS FIRST,
                      g.source            COLLATE "C" NULLS FIRST,
                      g.line_type         COLLATE "C" NULLS FIRST,
                      g.item_name         COLLATE "C" NULLS FIRST,
                      g.parent_item_name  COLLATE "C" NULLS FIRST,
                      g.pos_employee_name COLLATE "C" NULLS FIRST,
                      g.pos_employee_id   COLLATE "C" NULLS FIRST
           ) - 1 AS rn
      FROM groups g
  )
  SELECT jsonb_build_object(
    'total_rows', (SELECT count(*) FROM groups),
    'totals', (
      SELECT jsonb_build_object(
        'quantity',  COALESCE(SUM(quantity), 0),
        'sales',     COALESCE(SUM(sales), 0),
        'discounts', COALESCE(SUM(discounts), 0),
        'unknown_employee_lines',
          count(*) FILTER (WHERE unknown_employee),
        'unnamed_employee_lines',
          count(*) FILTER (WHERE unnamed_employee),
        'unmatched_order_lines',
          count(*) FILTER (WHERE unmatched_order)
      )
      FROM lines
    ),
    -- A Focus connection on the daily-report path (api_key IS NULL)
    -- gives no Focus rows. The tool adds a note when this is true.
    'daily_report_focus', EXISTS (
      SELECT 1
        FROM public.focus_connections fc
       WHERE fc.restaurant_id = p_restaurant_id
         AND fc.is_active
         AND fc.api_key IS NULL),
    -- The Toast employee sync status. The tool adds a scope note for no_access.
    'toast_employees_sync_status', (
      SELECT tc.employees_sync_status
        FROM public.toast_connections tc
       WHERE tc.restaurant_id = p_restaurant_id
       LIMIT 1),
    'sources', COALESCE(
      (SELECT jsonb_agg(s.source ORDER BY s.source COLLATE "C")
         FROM (SELECT DISTINCT source FROM lines) s),
      '[]'::jsonb),
    'rows', COALESCE(
      (SELECT jsonb_agg(
                jsonb_build_object(
                  'period_start',      n.period_start,
                  'source',            n.source,
                  'line_type',         n.line_type,
                  'item_name',         n.item_name,
                  'parent_item_name',  n.parent_item_name,
                  'pos_employee_id',   n.pos_employee_id,
                  'pos_employee_name', n.pos_employee_name,
                  'quantity',          n.quantity,
                  'sales',             n.sales,
                  'discounts',         n.discounts
                ) ORDER BY n.rn)
         FROM numbered n
        WHERE n.rn >= p_offset
          AND n.rn <  p_offset::bigint + p_limit),
      '[]'::jsonb)
  )
  INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_item_sales(uuid, date, date, text[], text, boolean, boolean, int, int)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_item_sales(uuid, date, date, text[], text, boolean, boolean, int, int)
  TO authenticated;

COMMENT ON FUNCTION public.get_item_sales(uuid, date, date, text[], text, boolean, boolean, int, int) IS
  'Item sales by day or ISO week, for Focus (items, modifiers, POS login) and other POS (items). '
  'Needs view:pos_sales. Returns total_rows, totals, daily_report_focus, sources, and one page of rows.';
