-- ============================================================================
-- POS item commissions: get_commission_lines (design D3)
--
-- The one calculation of commission amounts. Payroll, the preview, and the
-- commissions page all call it.
--
-- The function runs as the caller (SECURITY INVOKER). Any member can read
-- focus_order_items, but the amounts need commission_rules and
-- pos_employee_links, and RLS gates both on view:payroll. The function also
-- checks view:payroll first and raises 42501.
--
-- It returns one jsonb value, so the PostgREST cap of 1,000 rows does not
-- apply.
--
-- _focus_is_fee_item(text) is already granted to authenticated by
-- 20261210120100_get_item_sales.sql. This file does not repeat the grant.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_commission_lines(
  p_restaurant_id uuid,
  p_start         date,
  p_end           date,
  p_preview_rules jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_enabled         boolean;
  v_focus_connected boolean;
  v_focus_item_feed boolean;
  v_result          jsonb;
BEGIN
  -- 1. The capability check comes first, so a caller without access learns
  --    nothing from the other errors.
  IF NOT COALESCE(public.user_has_capability(p_restaurant_id, 'view:payroll'), false) THEN
    RAISE EXCEPTION 'get_commission_lines: view:payroll is required'
      USING ERRCODE = '42501';
  END IF;

  -- 2. The span rule. 93 is the same limit as get_item_sales.
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN
    RAISE EXCEPTION 'get_commission_lines: p_end must be on or after p_start'
      USING ERRCODE = '22023';
  END IF;
  IF p_end - p_start + 1 > 93 THEN
    RAISE EXCEPTION 'get_commission_lines: the date range must be 93 days or less'
      USING ERRCODE = '22023';
  END IF;

  -- 3. The preview rules: an array of 1 to 500 entries. Each entry has a
  --    valid item_name and obeys the rate rule of commission_rules. off is
  --    not a preview rate. Two entries with the same item key are an error,
  --    because they would pay the same sale two times.
  IF p_preview_rules IS NOT NULL THEN
    IF jsonb_typeof(p_preview_rules) <> 'array'
       OR jsonb_array_length(p_preview_rules) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'get_commission_lines: p_preview_rules must be an array of 1 to 500 rules'
        USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM jsonb_array_elements(p_preview_rules) e
       WHERE NOT COALESCE(
               CASE
                 WHEN jsonb_typeof(e) <> 'object'
                   OR jsonb_typeof(e->'item_name') IS DISTINCT FROM 'string'
                   OR jsonb_typeof(e->'rate') IS DISTINCT FROM 'number'
                   THEN false
                 ELSE length(btrim(e->>'item_name')) BETWEEN 1 AND 200
                  AND (   (e->>'rate_type' = 'flat'
                           AND (e->>'rate')::numeric > 0 AND (e->>'rate')::numeric <= 1000)
                       OR (e->>'rate_type' = 'percent'
                           AND (e->>'rate')::numeric > 0 AND (e->>'rate')::numeric <= 100))
               END,
               false)
    ) THEN
      RAISE EXCEPTION 'get_commission_lines: each preview rule needs an item_name and a valid flat or percent rate'
        USING ERRCODE = '22023';
    END IF;

    IF (SELECT count(DISTINCT public.commission_item_key(e->>'item_name'))
          FROM jsonb_array_elements(p_preview_rules) e)
       <> jsonb_array_length(p_preview_rules) THEN
      RAISE EXCEPTION 'get_commission_lines: two preview rules have the same item name'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- The flags. focus_connections has one row for each restaurant.
  v_enabled := EXISTS (
    SELECT 1 FROM public.commission_rules cr
     WHERE cr.restaurant_id = p_restaurant_id);
  SELECT COALESCE(bool_or(fc.is_active), false),
         COALESCE(bool_or(fc.is_active AND fc.api_key IS NOT NULL), false)
    INTO v_focus_connected, v_focus_item_feed
    FROM public.focus_connections fc
   WHERE fc.restaurant_id = p_restaurant_id;

  -- Early exit: a restaurant without commissions pays one index probe.
  -- The flags stay, because the page shows them before the setup.
  IF p_preview_rules IS NULL AND NOT v_enabled THEN
    RETURN jsonb_build_object(
      'enabled',         false,
      'focus_connected', v_focus_connected,
      'focus_item_feed', v_focus_item_feed,
      'lines',           '[]'::jsonb,
      'totals', jsonb_build_object(
        'paid_cents', 0, 'unmatched_cents', 0,
        'excluded_cents', 0, 'unknown_login_cents', 0));
  END IF;

  WITH rules AS (
    -- Each rule version with its range [effective_from, effective_to).
    SELECT cr.item_key,
           cr.item_name,
           cr.rate_type,
           cr.rate,
           cr.effective_from,
           lead(cr.effective_from) OVER (
             PARTITION BY cr.item_key ORDER BY cr.effective_from) AS effective_to
      FROM public.commission_rules cr
     WHERE cr.restaurant_id = p_restaurant_id
       AND p_preview_rules IS NULL
    UNION ALL
    -- The preview rules have no date limit.
    SELECT public.commission_item_key(e->>'item_name'),
           e->>'item_name',
           e->>'rate_type',
           (e->>'rate')::numeric,
           '-infinity'::date,
           NULL::date
      FROM jsonb_array_elements(p_preview_rules) e
     WHERE p_preview_rules IS NOT NULL
  ),
  links AS (
    -- Each link version with its range, the same way.
    SELECT pel.pos_employee_id,
           pel.employee_id,
           pel.earns_commission,
           pel.effective_from,
           lead(pel.effective_from) OVER (
             PARTITION BY pel.pos_employee_id ORDER BY pel.effective_from) AS effective_to
      FROM public.pos_employee_links pel
     WHERE pel.restaurant_id = p_restaurant_id
       AND pel.pos_system = 'focus'
  ),
  lines AS (
    -- Sold Focus item lines with a rule key. A negative price is a return,
    -- not a sale. Focus sends a discount with either sign, so abs().
    SELECT foi.business_date,
           foi.pos_employee_id,
           foi.pos_employee_name,
           public.commission_item_key(foi.name) AS item_key,
           GREATEST(foi.price - abs(COALESCE(foi.discount_amount, 0)), 0) AS net
      FROM public.focus_order_items foi
      JOIN public.focus_orders fo
        ON fo.restaurant_id  = foi.restaurant_id
       AND fo.business_date  = foi.business_date
       AND fo.focus_check_id = foi.focus_check_id
     WHERE foi.restaurant_id = p_restaurant_id
       AND foi.business_date BETWEEN p_start AND p_end
       AND public.commission_item_key(foi.name) IN (SELECT item_key FROM rules)
       AND NOT fo.is_voided
       AND NOT public._focus_is_fee_item(foi.name)
       AND lower(foi.name) IS DISTINCT FROM 'end of item'
       AND foi.parent_key IS NULL
       AND NOT foi.is_modifier
       AND foi.price IS NOT NULL
       AND foi.price > 0
  ),
  groups AS (
    -- Group before the join, so each range join runs once for each group.
    SELECT business_date,
           pos_employee_id,
           item_key,
           max(pos_employee_name)            AS pos_employee_name,
           count(*) FILTER (WHERE net > 0)   AS quantity,
           sum(net)                          AS net_sum
      FROM lines
     GROUP BY business_date, pos_employee_id, item_key
  ),
  priced AS (
    SELECT g.business_date,
           g.pos_employee_id,
           g.pos_employee_name,
           g.item_key,
           ru.item_name,
           g.quantity,
           g.net_sum,
           lk.employee_id,
           CASE
             WHEN g.pos_employee_id IS NULL                  THEN 'unknown_login'
             WHEN lk.pos_employee_id IS NOT NULL
              AND NOT lk.earns_commission                    THEN 'excluded'
             WHEN lk.pos_employee_id IS NULL
               OR lk.employee_id IS NULL                     THEN 'unmatched'
             ELSE 'paid'
           END AS status,
           round(
             CASE ru.rate_type
               WHEN 'flat' THEN ru.rate * g.quantity
               ELSE g.net_sum * ru.rate / 100
             END * 100)::int AS commission_cents
      FROM groups g
      JOIN rules ru
        ON ru.item_key = g.item_key
       AND g.business_date >= ru.effective_from
       AND (ru.effective_to IS NULL OR g.business_date < ru.effective_to)
       AND ru.rate_type <> 'off'
      LEFT JOIN links lk
        ON lk.pos_employee_id = g.pos_employee_id
       AND g.business_date >= lk.effective_from
       AND (lk.effective_to IS NULL OR g.business_date < lk.effective_to)
  )
  SELECT jsonb_build_object(
    'enabled',         v_enabled,
    'focus_connected', v_focus_connected,
    'focus_item_feed', v_focus_item_feed,
    'lines', COALESCE(
      (SELECT jsonb_agg(
                jsonb_build_object(
                  'business_date',     p.business_date,
                  'pos_employee_id',   p.pos_employee_id,
                  'pos_employee_name', p.pos_employee_name,
                  'employee_id',       p.employee_id,
                  'status',            p.status,
                  'item_name',         p.item_name,
                  'quantity',          p.quantity,
                  'net_sales',         round(p.net_sum, 2),
                  'commission_cents',  p.commission_cents)
                ORDER BY p.business_date,
                         p.pos_employee_id COLLATE "C" NULLS FIRST,
                         p.item_key        COLLATE "C")
         FROM priced p),
      '[]'::jsonb),
    'totals', (
      SELECT jsonb_build_object(
        'paid_cents',          COALESCE(sum(p.commission_cents) FILTER (WHERE p.status = 'paid'), 0),
        'unmatched_cents',     COALESCE(sum(p.commission_cents) FILTER (WHERE p.status = 'unmatched'), 0),
        'excluded_cents',      COALESCE(sum(p.commission_cents) FILTER (WHERE p.status = 'excluded'), 0),
        'unknown_login_cents', COALESCE(sum(p.commission_cents) FILTER (WHERE p.status = 'unknown_login'), 0))
        FROM priced p)
  )
  INTO v_result;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.get_commission_lines(uuid, date, date, jsonb) IS
  'Commission lines for Focus item sales in [p_start, p_end], at most 93 days. One line for each business date, POS login, and item key, with a status: paid, unmatched, excluded, or unknown_login. With p_preview_rules, the function uses the given rules with no date limit and does not read commission_rules. Needs view:payroll.';

REVOKE ALL ON FUNCTION public.get_commission_lines(uuid, date, date, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_commission_lines(uuid, date, date, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_commission_lines(uuid, date, date, jsonb) TO authenticated;
