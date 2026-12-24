-- Toast import: refunds in dollars, tip refunds, service charges, void orders,
-- and tips of a payment with no status. Then the report and the repair of old rows.
-- Reasons: docs/accounting/packages/02-sales.md, sections 5 and 8.

-- The service charges of all checks of an order.
CREATE FUNCTION public.toast_order_service_charge(p_order jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(sum((x->>'chargeAmount')::numeric), 0)
  FROM jsonb_path_query(p_order, 'lax $.checks[*].appliedServiceCharges[*]') x;
$$;

-- toast_orders.order_voided already reads the flags from raw_json. The two live
-- functions have the same text. The second one also has a date range.
DO $$
DECLARE
  f         regprocedure;
  v_order   text;
  v_payment text;
BEGIN
  FOR f IN SELECT unnest(ARRAY[
    'public.sync_toast_to_unified_sales(uuid)'::regprocedure,
    'public.sync_toast_to_unified_sales(uuid, date, date)'::regprocedure])
  LOOP
    v_order := ''; v_payment := '';
    IF pg_get_function_identity_arguments(f) LIKE '%p_start_date%' THEN
      v_order   := ' AND too.order_date BETWEEN p_start_date AND p_end_date';
      v_payment := ' AND tp.payment_date BETWEEN p_start_date AND p_end_date';
    END IF;

    -- Toast sends dollars, also for a refund.
    PERFORM replace_in_function(f, $o$(tp.raw_json->'refund'->>'refundAmount')::NUMERIC / 100$o$,
                                   $n$(tp.raw_json->'refund'->>'refundAmount')::NUMERIC$n$);
    -- NULL NOT IN (...) is not true, so a payment with no status lost its tip.
    PERFORM replace_in_function(f, $o$tp.payment_status NOT IN ('DENIED', 'VOIDED')$o$,
                                   $n$COALESCE(tp.payment_status, '') NOT IN ('DENIED', 'VOIDED')$n$);
    -- The items and the tax of an order that is void or deleted.
    PERFORM replace_in_function(f, $o$AND toi.is_voided = false$o$,
                                   $n$AND toi.is_voided = false AND NOT too.order_voided$n$);
    PERFORM replace_in_function(f, $o$    AND too.tax_amount != 0
$o$, $n$    AND too.tax_amount != 0
    AND NOT too.order_voided
$n$);

    PERFORM replace_in_function(f, $o$  -- 1. REVENUE entries$o$, format($n$  -- 0d. DELETE the rows of an order that is void or deleted, and of a refund or
  -- a service charge that is not in the source now. Children go with the parent.
  WITH stale AS (
    SELECT us.id FROM public.unified_sales us
    JOIN public.toast_orders too ON too.restaurant_id = us.restaurant_id AND too.toast_order_guid = us.external_order_id
    WHERE us.restaurant_id = p_restaurant_id AND us.pos_system = 'toast' AND us.parent_sale_id IS NULL%1$s
      AND ((too.order_voided AND us.item_type IN ('sale', 'tax', 'discount', 'service_charge')
              AND us.adjustment_type IS DISTINCT FROM 'void')
        OR (us.external_item_id = too.toast_order_guid || '_service_charge'
              AND public.toast_order_service_charge(too.raw_json) = 0))
    UNION
    SELECT us.id FROM public.unified_sales us
    JOIN public.toast_payments tp ON tp.restaurant_id = us.restaurant_id AND tp.toast_order_guid = us.external_order_id
      AND us.external_item_id IN (tp.toast_payment_guid || '_refund', tp.toast_payment_guid || '_tip_refund')
    WHERE us.restaurant_id = p_restaurant_id AND us.pos_system = 'toast' AND us.parent_sale_id IS NULL%2$s
      AND COALESCE(tp.raw_json->>'refundStatus', '') NOT IN ('PARTIAL', 'FULL')
  )
  DELETE FROM public.unified_sales us USING stale
  WHERE us.restaurant_id = p_restaurant_id AND (us.id = stale.id OR us.parent_sale_id = stale.id);

  -- 1. REVENUE entries$n$, v_order, v_payment));

    PERFORM replace_in_function(f, $o$  -- Reset GUC flag to re-enable per-row triggers
$o$, format($n$  -- 7. SERVICE CHARGE and TIP REFUND entries. refundAmount does not include the tip.
  INSERT INTO public.unified_sales (
    restaurant_id, pos_system, external_order_id, external_item_id,
    item_name, quantity, unit_price, total_price,
    sale_date, item_type, adjustment_type, synced_at
  )
  SELECT too.restaurant_id, 'toast', too.toast_order_guid, too.toast_order_guid || '_service_charge',
    'Service Charge', 1, public.toast_order_service_charge(too.raw_json), public.toast_order_service_charge(too.raw_json),
    too.order_date, 'service_charge', 'service_charge', NOW()
  FROM public.toast_orders too
  WHERE too.restaurant_id = p_restaurant_id%1$s
    AND NOT too.order_voided AND public.toast_order_service_charge(too.raw_json) <> 0
  UNION ALL
  SELECT tp.restaurant_id, 'toast', tp.toast_order_guid, tp.toast_payment_guid || '_tip_refund',
    'Tip refund', 1, -(tp.raw_json->'refund'->>'tipRefundAmount')::NUMERIC, -(tp.raw_json->'refund'->>'tipRefundAmount')::NUMERIC,
    tp.payment_date, 'tip', 'tip', NOW()
  FROM public.toast_payments tp
  WHERE tp.restaurant_id = p_restaurant_id%2$s
    AND tp.raw_json->>'refundStatus' IN ('PARTIAL', 'FULL')
    AND (tp.raw_json->'refund'->>'tipRefundAmount')::NUMERIC > 0
  ON CONFLICT (restaurant_id, pos_system, external_order_id, external_item_id)
    WHERE parent_sale_id IS NULL
  DO UPDATE SET
    total_price = EXCLUDED.total_price,
    unit_price = EXCLUDED.unit_price,
    sale_date = EXCLUDED.sale_date,
    synced_at = EXCLUDED.synced_at;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_synced_count := v_synced_count + v_row_count;

  -- Reset GUC flag to re-enable per-row triggers
$n$, v_order, v_payment));
  END LOOP;
END $$;
DROP FUNCTION public.replace_in_function(regprocedure, text, text);

-- ---------------------------------------------------------------------------
-- The report and the repair. Both registers have old rows with the two errors.
-- ---------------------------------------------------------------------------

-- Focus checks that are in the files of two or more days. total adds each file.
-- extra_total is the part that counts now and must not. It is 0 after the repair.
CREATE FUNCTION public.get_focus_repeated_checks(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (opened_at_local text, closed_at_local text, check_ids text[], day_count int,
               first_day date, last_day date, total numeric, extra_total numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH amounts AS (
    SELECT fo.opened_at_local AS opened, fo.closed_at_local AS closed, fo.focus_check_id, fo.business_date,
           s.status <> 'counted' AND fo.check_status = 'counted' AS is_extra,
      COALESCE((SELECT sum(i.price) FROM focus_order_items i WHERE i.restaurant_id = fo.restaurant_id
        AND i.business_date = fo.business_date AND i.focus_check_id = fo.focus_check_id
        AND NOT _focus_is_fee_item(i.name)), 0) AS amount
    FROM focus_check_statuses(p_restaurant_id, p_start, p_end) s
    JOIN focus_orders fo ON fo.id = s.order_id
    WHERE NOT fo.is_voided AND fo.opened_at_local IS NOT NULL
  )
  SELECT a.opened, max(a.closed), array_agg(DISTINCT a.focus_check_id), count(DISTINCT a.business_date)::int,
         min(a.business_date), max(a.business_date), round(sum(a.amount), 2),
         round(COALESCE(sum(a.amount) FILTER (WHERE a.is_extra), 0), 2)
  FROM amounts a
  GROUP BY a.opened
  HAVING count(DISTINCT a.business_date) > 1
  ORDER BY 8 DESC, 1;
END $$;

-- Refunds that do not agree with their payment. A FULL refund must equal the
-- payment, so this list also proves the unit of the amounts.
CREATE FUNCTION public.get_toast_refund_differences(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (payment_date date, toast_payment_guid text, refund_status text, payment_amount numeric,
               refund_amount numeric, booked_amount numeric, problem text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT r.* FROM (
    SELECT tp.payment_date, tp.toast_payment_guid, tp.raw_json->>'refundStatus', tp.amount,
           x.refund, -us.total_price AS booked,
           CASE WHEN tp.raw_json->>'refundStatus' = 'FULL' AND x.refund IS DISTINCT FROM tp.amount
                  THEN 'full_refund_is_not_the_payment'
                WHEN round(-us.total_price, 2) IS DISTINCT FROM round(x.refund, 2) THEN 'booked_amount' END AS why
    FROM toast_payments tp
    CROSS JOIN LATERAL (SELECT (tp.raw_json->'refund'->>'refundAmount')::numeric AS refund) x
    LEFT JOIN unified_sales us ON us.restaurant_id = tp.restaurant_id AND us.pos_system = 'toast'
      AND us.external_order_id = tp.toast_order_guid AND us.external_item_id = tp.toast_payment_guid || '_refund'
      AND us.parent_sale_id IS NULL
    WHERE tp.restaurant_id = p_restaurant_id AND tp.payment_date BETWEEN p_start AND p_end
      AND tp.raw_json->>'refundStatus' IN ('PARTIAL', 'FULL') AND x.refund > 0
  ) r WHERE r.why IS NOT NULL
  ORDER BY 1, 2;
END $$;

-- p_confirm => false is a preview. It changes nothing.
CREATE FUNCTION public.repair_pos_import(p_restaurant_id uuid, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_focus  record;
  v_toast  record;
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:transactions');
  SELECT count(*) AS n, min(fo.business_date) AS first_day, max(fo.business_date) AS last_day,
         COALESCE(sum((SELECT sum(us.total_price) FROM unified_sales us WHERE us.restaurant_id = p_restaurant_id
           AND us.pos_system = 'focus' AND us.sale_date = fo.business_date AND us.item_type = 'sale' AND us.parent_sale_id IS NULL
           AND us.external_order_id LIKE 'focus-%-' || to_char(fo.business_date, 'YYYYMMDD') || '-' || fo.focus_check_id)), 0) AS sales
    INTO v_focus
  FROM focus_check_statuses(p_restaurant_id, NULL, NULL) s
  JOIN focus_orders fo ON fo.id = s.order_id
  WHERE s.status <> 'counted' AND fo.check_status = 'counted';
  SELECT count(*) AS n, min(d.payment_date) AS first_day, max(d.payment_date) AS last_day,
         COALESCE(sum(d.refund_amount - COALESCE(d.booked_amount, 0)), 0) AS refunds
    INTO v_toast
  FROM get_toast_refund_differences(p_restaurant_id, '-infinity', 'infinity') d WHERE d.problem = 'booked_amount';

  v_result := jsonb_build_object(
    'focus_checks', v_focus.n, 'focus_sales', v_focus.sales, 'focus_first_day', v_focus.first_day, 'focus_last_day', v_focus.last_day,
    'toast_refunds', v_toast.n, 'toast_refund_total', v_toast.refunds, 'toast_first_day', v_toast.first_day, 'toast_last_day', v_toast.last_day,
    'changed', COALESCE(p_confirm, false));
  IF NOT COALESCE(p_confirm, false) THEN
    RETURN v_result;
  END IF;

  IF v_focus.n > 0 THEN
    UPDATE focus_connections SET check_rule_from = '-infinity' WHERE restaurant_id = p_restaurant_id;
    PERFORM _sync_focus_transactions_to_unified_sales_impl(p_restaurant_id, v_focus.first_day, v_focus.last_day);
  END IF;
  IF v_toast.n > 0 THEN
    PERFORM sync_toast_to_unified_sales(p_restaurant_id, v_toast.first_day, v_toast.last_day);
  END IF;
  PERFORM log_ledger_event(p_restaurant_id, 'import_repaired', 'unified_sales', NULL, NULL, v_result);
  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.toast_order_service_charge(jsonb), public.is_driver_tip_item(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toast_order_service_charge(jsonb), public.is_driver_tip_item(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_focus_repeated_checks(uuid, date, date),
  public.get_toast_refund_differences(uuid, date, date), public.repair_pos_import(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_focus_repeated_checks(uuid, date, date),
  public.get_toast_refund_differences(uuid, date, date), public.repair_pos_import(uuid, boolean) TO authenticated, service_role;
