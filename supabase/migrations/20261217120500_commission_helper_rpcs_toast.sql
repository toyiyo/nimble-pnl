-- ============================================================================
-- Toast order server: helper RPCs read Toast as a second POS (design D6)
--
-- - list_pos_logins: returns Focus logins and Toast servers. The key is
--   (pos_system, pos_employee_id).
-- - list_commission_item_candidates: adds Toast item names.
--
-- Both functions replace the versions of 20261215120200. The grants stay.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- D4. list_pos_logins
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_pos_logins(
  p_restaurant_id uuid,
  p_since         date,
  p_item_names    text[] DEFAULT NULL,
  p_today         date   DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_today  date := p_today;
  v_tz     text;
  v_result jsonb;
BEGIN
  IF NOT COALESCE(public.user_has_capability(p_restaurant_id, 'view:payroll'), false) THEN
    RAISE EXCEPTION 'list_pos_logins: view:payroll is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_since IS NULL THEN
    RAISE EXCEPTION 'list_pos_logins: p_since is required'
      USING ERRCODE = '22023';
  END IF;

  -- The same limit as p_preview_rules of get_commission_lines.
  IF COALESCE(cardinality(p_item_names), 0) > 500 THEN
    RAISE EXCEPTION 'list_pos_logins: at most 500 item names'
      USING ERRCODE = '22023';
  END IF;

  -- With no p_today, today is the business date in the restaurant time zone.
  IF v_today IS NULL THEN
    SELECT r.timezone INTO v_tz FROM public.restaurants r WHERE r.id = p_restaurant_id;
    BEGIN
      v_today := (now() AT TIME ZONE COALESCE(NULLIF(v_tz, ''), 'America/Chicago'))::date;
    EXCEPTION WHEN invalid_parameter_value THEN
      v_today := (now() AT TIME ZONE 'America/Chicago')::date;
    END;
  END IF;

  WITH item_keys AS (
    SELECT DISTINCT public.commission_item_key(n) AS item_key
      FROM unnest(p_item_names) n
  ),
  lines AS (
    -- Sold Focus item lines with a login. With p_item_names, only the lines
    -- of those items.
    SELECT 'focus'::text AS pos_system,
           foi.pos_employee_id,
           foi.pos_employee_name,
           foi.business_date
      FROM public.focus_order_items foi
      JOIN public.focus_orders fo
        ON fo.restaurant_id  = foi.restaurant_id
       AND fo.business_date  = foi.business_date
       AND fo.focus_check_id = foi.focus_check_id
     WHERE foi.restaurant_id = p_restaurant_id
       AND foi.business_date >= p_since
       AND foi.pos_employee_id IS NOT NULL
       AND (p_item_names IS NULL
            OR public.commission_item_key(foi.name) IN (SELECT item_key FROM item_keys))
       AND NOT fo.is_voided
       AND NOT public._focus_is_fee_item(foi.name)
       AND lower(foi.name) IS DISTINCT FROM 'end of item'
       AND foi.parent_key IS NULL
       AND NOT foi.is_modifier
       AND foi.price IS NOT NULL
       AND foi.price > 0

    UNION ALL

    -- Sold Toast item lines with a server.
    SELECT 'toast'::text,
           tor.server_guid,
           te.display_name,
           tor.order_date
      FROM public.toast_order_items toi
      JOIN public.toast_orders tor
        ON tor.restaurant_id    = toi.restaurant_id
       AND tor.toast_order_guid = toi.toast_order_guid
      LEFT JOIN public.toast_employees te
        ON te.restaurant_id       = tor.restaurant_id
       AND te.toast_employee_guid = tor.server_guid
     WHERE toi.restaurant_id = p_restaurant_id
       AND tor.order_date >= p_since
       AND tor.server_guid IS NOT NULL
       AND (p_item_names IS NULL
            OR public.commission_item_key(toi.item_name) IN (SELECT item_key FROM item_keys))
       AND NOT COALESCE(toi.is_voided, false)
       AND NOT COALESCE(tor.order_voided, false)
       AND toi.total_price IS NOT NULL
       AND toi.total_price > 0
  ),
  sales AS (
    SELECT l.pos_system,
           l.pos_employee_id,
           -- The name on the latest line.
           (array_agg(l.pos_employee_name ORDER BY l.business_date DESC,
                                                   l.pos_employee_name COLLATE "C" DESC))[1]
                                  AS pos_employee_name,
           count(*)               AS line_count,
           max(l.business_date)   AS last_sale_date
      FROM lines l
     GROUP BY l.pos_system, l.pos_employee_id
  ),
  active_link AS (
    -- The version that is in effect today: the latest one that starts on or
    -- before today. The first version starts on -infinity, so each login
    -- with a version has one.
    SELECT DISTINCT ON (pel.pos_system, pel.pos_employee_id)
           pel.pos_system,
           pel.pos_employee_id,
           pel.pos_employee_name,
           pel.employee_id,
           pel.earns_commission,
           pel.effective_from
      FROM public.pos_employee_links pel
     WHERE pel.restaurant_id = p_restaurant_id
       AND pel.effective_from <= v_today
     ORDER BY pel.pos_system, pel.pos_employee_id, pel.effective_from DESC
  ),
  next_link AS (
    -- The first scheduled version: it starts after today.
    SELECT DISTINCT ON (pel.pos_system, pel.pos_employee_id)
           pel.pos_system,
           pel.pos_employee_id,
           jsonb_build_object(
             'employee_id',      pel.employee_id,
             'earns_commission', pel.earns_commission,
             'effective_from',   pel.effective_from) AS next_change
      FROM public.pos_employee_links pel
     WHERE pel.restaurant_id = p_restaurant_id
       AND pel.effective_from > v_today
     ORDER BY pel.pos_system, pel.pos_employee_id, pel.effective_from
  ),
  latest_link AS (
    SELECT a.pos_system,
           a.pos_employee_id,
           a.pos_employee_name,
           a.employee_id,
           a.earns_commission,
           a.effective_from,
           n.next_change
      FROM active_link a
      LEFT JOIN next_link n
        ON n.pos_system      = a.pos_system
       AND n.pos_employee_id = a.pos_employee_id
  ),
  entries AS (
    -- Each login with a sale, plus each login with a link version. With
    -- p_item_names, only logins that sold one of those items.
    SELECT COALESCE(s.pos_system, k.pos_system)               AS pos_system,
           COALESCE(s.pos_employee_id, k.pos_employee_id)     AS pos_employee_id,
           COALESCE(s.pos_employee_name, k.pos_employee_name) AS pos_employee_name,
           COALESCE(s.line_count, 0)                          AS line_count,
           s.last_sale_date,
           k.employee_id,
           k.earns_commission,
           k.effective_from,
           k.next_change
      FROM sales s
      FULL JOIN latest_link k
        ON k.pos_system      = s.pos_system
       AND k.pos_employee_id = s.pos_employee_id
     WHERE p_item_names IS NULL OR s.pos_employee_id IS NOT NULL
  )
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'pos_system',        e.pos_system,
               'pos_employee_id',   e.pos_employee_id,
               'pos_employee_name', e.pos_employee_name,
               'line_count',        e.line_count,
               'last_sale_date',    e.last_sale_date,
               'employee_id',       e.employee_id,
               'earns_commission',  e.earns_commission,
               'effective_from',    e.effective_from,
               'next_change',       e.next_change)
             ORDER BY e.line_count DESC, e.pos_employee_id COLLATE "C", e.pos_system COLLATE "C"),
           '[]'::jsonb)
    INTO v_result
    FROM entries e;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.list_pos_logins(uuid, date, text[], date) IS
  'Focus and Toast POS logins since p_since: each login with a sold item line, plus each login with a link version. Each entry has the latest POS name, line_count, last_sale_date, the link version in effect on p_today (default: the restaurant business date of today), and next_change, the first version after that date or null. With p_item_names, only logins that sold one of those items, and line_count counts those lines. Needs view:payroll.';

REVOKE ALL ON FUNCTION public.list_pos_logins(uuid, date, text[], date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_pos_logins(uuid, date, text[], date) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_pos_logins(uuid, date, text[], date) TO authenticated;

-- ----------------------------------------------------------------------------
-- D5. list_commission_item_candidates
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_commission_item_candidates(
  p_restaurant_id uuid,
  p_since         date,
  p_search        text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_pattern text;
  v_result  jsonb;
BEGIN
  IF NOT COALESCE(public.user_has_capability(p_restaurant_id, 'edit:payroll'), false) THEN
    RAISE EXCEPTION 'list_commission_item_candidates: edit:payroll is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_since IS NULL THEN
    RAISE EXCEPTION 'list_commission_item_candidates: p_since is required'
      USING ERRCODE = '22023';
  END IF;

  -- An item name has at most 200 characters (commission_rules CHECK).
  IF length(p_search) > 200 THEN
    RAISE EXCEPTION 'list_commission_item_candidates: p_search has at most 200 characters'
      USING ERRCODE = '22023';
  END IF;

  -- p_search is a plain substring. Escape \ first, then % and _.
  IF p_search IS NOT NULL AND btrim(p_search) <> '' THEN
    v_pattern := '%' || replace(replace(replace(p_search,
                   '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  WITH lines AS (
    SELECT public.commission_item_key(foi.name) AS item_key,
           btrim(foi.name)                      AS item_name,
           1::numeric                           AS quantity,
           GREATEST(foi.price - abs(COALESCE(foi.discount_amount, 0)), 0) AS net
      FROM public.focus_order_items foi
      JOIN public.focus_orders fo
        ON fo.restaurant_id  = foi.restaurant_id
       AND fo.business_date  = foi.business_date
       AND fo.focus_check_id = foi.focus_check_id
     WHERE foi.restaurant_id = p_restaurant_id
       AND foi.business_date >= p_since
       -- Only a name that a rule can use (commission_rules CHECK: 1 to 200
       -- characters after btrim). A line with no name has no item.
       AND length(btrim(foi.name)) BETWEEN 1 AND 200
       AND (v_pattern IS NULL OR foi.name ILIKE v_pattern ESCAPE '\')
       AND NOT fo.is_voided
       AND NOT public._focus_is_fee_item(foi.name)
       AND lower(foi.name) IS DISTINCT FROM 'end of item'
       AND foi.parent_key IS NULL
       AND NOT foi.is_modifier
       AND foi.price IS NOT NULL
       AND foi.price > 0

    UNION ALL

    SELECT public.commission_item_key(toi.item_name),
           btrim(toi.item_name),
           toi.quantity,
           GREATEST(toi.total_price, 0)  -- Toast total_price is already net of discounts
      FROM public.toast_order_items toi
      JOIN public.toast_orders tor
        ON tor.restaurant_id    = toi.restaurant_id
       AND tor.toast_order_guid = toi.toast_order_guid
     WHERE toi.restaurant_id = p_restaurant_id
       AND tor.order_date >= p_since
       AND length(btrim(toi.item_name)) BETWEEN 1 AND 200
       AND (v_pattern IS NULL OR toi.item_name ILIKE v_pattern ESCAPE '\')
       AND NOT COALESCE(toi.is_voided, false)
       AND NOT COALESCE(tor.order_voided, false)
       AND toi.total_price IS NOT NULL
       AND toi.total_price > 0
  ),
  items AS (
    -- One entry for each item key. The name is the most common spelling.
    SELECT mode() WITHIN GROUP (ORDER BY item_name COLLATE "C") AS item_name,
           COALESCE(sum(quantity) FILTER (WHERE net > 0), 0)    AS quantity,
           round(sum(net), 2)                                    AS net_sales
      FROM lines
     GROUP BY item_key
  ),
  top_items AS (
    SELECT *
      FROM items
     ORDER BY quantity DESC, item_name COLLATE "C"
     LIMIT 50
  )
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'item_name', i.item_name,
               'quantity',  i.quantity,
               'net_sales', i.net_sales)
             ORDER BY i.quantity DESC, i.item_name COLLATE "C"),
           '[]'::jsonb)
    INTO v_result
    FROM top_items i;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.list_commission_item_candidates(uuid, date, text) IS
  'Sold Focus and Toast item names since p_since, one for each item key, with quantity and net_sales. Highest quantity first, at most 50. p_search is a plain substring that ignores case. Needs edit:payroll.';

REVOKE ALL ON FUNCTION public.list_commission_item_candidates(uuid, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_commission_item_candidates(uuid, date, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_commission_item_candidates(uuid, date, text) TO authenticated;
