-- Toast import: refunds in dollars, tip refunds, service charges, void orders,
-- and tips of a payment with no status. Then the report and the repair of old rows.
-- Reasons: docs/accounting/packages/02-sales.md, sections 5 and 8.

-- The service charges of all checks of an order.
CREATE FUNCTION public.toast_order_service_charge(p_order jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(sum((x->>'chargeAmount')::numeric), 0)
  FROM jsonb_path_query(p_order, 'lax $.checks[*] ? (!(@.voided == true) && !(@.deleted == true)).appliedServiceCharges[*]') x;
$$;

-- False for a payment that brings no money. A cash payment has no status. The
-- deposit match counts only CAPTURED cards (deposit_match_source_toast).
CREATE FUNCTION public.toast_payment_is_settled(p_status text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_status, '') NOT IN ('DENIED', 'VOIDED', 'AUTHORIZED', 'CANCELLED', 'ERROR', 'OPEN', 'PROCESSING_VOID');
$$;

-- The business day of a refund (20200219), or the day of the payment when Toast
-- gives no correct date. Toast takes the money from the deposit of the refund day.
CREATE FUNCTION public.toast_refund_date(p_payment jsonb, p_payment_date date)
RETURNS date LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_day text := p_payment->'refund'->>'refundBusinessDate';
BEGIN
  IF v_day !~ '^\d{8}$' OR v_day IS NULL THEN
    RETURN p_payment_date;
  END IF;
  RETURN make_date(left(v_day, 4)::int, substr(v_day, 5, 2)::int, right(v_day, 2)::int);
EXCEPTION WHEN datetime_field_overflow THEN
  RETURN p_payment_date;
END $$;

-- toast_orders.order_voided already reads the flags from raw_json. The two live
-- functions have the same text. The second one also has a date range.
DO $$
DECLARE
  f         regprocedure;
  v_order   text;
  v_payment text;
  v_refund  text;
BEGIN
  FOR f IN SELECT unnest(ARRAY[
    'public.sync_toast_to_unified_sales(uuid)'::regprocedure,
    'public.sync_toast_to_unified_sales(uuid, date, date)'::regprocedure])
  LOOP
    v_order := ''; v_payment := ''; v_refund := '';
    IF pg_get_function_identity_arguments(f) LIKE '%p_start_date%' THEN
      v_order   := ' AND too.order_date BETWEEN p_start_date AND p_end_date';
      v_payment := ' AND tp.payment_date BETWEEN p_start_date AND p_end_date';
      -- Also a refund of these days for an older payment. The sync wrote it again.
      v_refund  := $r$ AND (tp.payment_date BETWEEN p_start_date AND p_end_date OR (tp.synced_at >= p_start_date
        AND public.toast_refund_date(tp.raw_json, tp.payment_date) BETWEEN p_start_date AND p_end_date))$r$;
      PERFORM replace_in_function(f, $o$    AND tp.payment_date >= p_start_date
    AND tp.payment_date <= p_end_date
    AND tp.raw_json->>'refundStatus' IN$o$, '   ' || v_refund || $n$
    AND tp.raw_json->>'refundStatus' IN$n$);
    END IF;

    -- Toast sends dollars, also for a refund.
    PERFORM replace_in_function(f, $o$(tp.raw_json->'refund'->>'refundAmount')::NUMERIC / 100$o$,
                                   $n$(tp.raw_json->'refund'->>'refundAmount')::NUMERIC$n$);
    -- NULL NOT IN (...) is not true, so a payment with no status lost its tip.
    PERFORM replace_in_function(f, $o$tp.payment_status NOT IN ('DENIED', 'VOIDED')$o$,
                                   $n$public.toast_payment_is_settled(tp.payment_status)$n$);
    PERFORM replace_in_function(f, $o$tp.payment_status IN ('DENIED', 'VOIDED')$o$,
                                   $n$NOT public.toast_payment_is_settled(tp.payment_status)$n$);
    PERFORM replace_in_function(f, $o$tp.payment_date, NULL, 'refund', tp.raw_json$o$,
                                   $n$public.toast_refund_date(tp.raw_json, tp.payment_date), NULL, 'refund', tp.raw_json$n$);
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
    public.toast_refund_date(tp.raw_json, tp.payment_date), 'tip', 'tip', NOW()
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
$n$, v_order, v_refund));
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- The report and the repair. Both registers have old rows with the two errors.
-- ---------------------------------------------------------------------------

-- Focus checks that are in the files of two or more days. total adds each file.
-- extra_total is the part that counts now and must not. It is 0 after the repair.
CREATE FUNCTION public.get_focus_repeated_checks(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (opened_at_local text, closed_at_local text, check_ids text[], day_count int,
               first_day date, last_day date, total numeric, extra_total numeric, is_lost boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH amounts AS (
    SELECT fo.opened_at_local AS opened, fo.closed_at_local AS closed, fo.focus_check_id, fo.business_date,
           s.status <> 'counted' AND fo.check_status = 'counted' AS is_extra, s.status = 'other_day' AS is_lost,
      COALESCE((SELECT sum(i.price) FROM focus_order_items i WHERE i.restaurant_id = fo.restaurant_id
        AND i.business_date = fo.business_date AND i.focus_check_id = fo.focus_check_id
        AND NOT _focus_is_fee_item(i.name)), 0) AS amount
    FROM focus_check_statuses(p_restaurant_id, p_start, p_end) s
    JOIN focus_orders fo ON fo.id = s.order_id
    WHERE NOT fo.is_voided AND fo.opened_at_local IS NOT NULL
  )
  SELECT a.opened, max(a.closed), array_agg(DISTINCT a.focus_check_id), count(DISTINCT a.business_date)::int,
         min(a.business_date), max(a.business_date), round(sum(a.amount), 2),
         round(COALESCE(sum(a.amount) FILTER (WHERE a.is_extra), 0), 2),
         bool_and(a.is_lost)  -- a closed check that counts on no day
  FROM amounts a
  GROUP BY a.opened
  HAVING count(DISTINCT a.business_date) > 1 OR bool_and(a.is_lost)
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

-- The total of each sale type of one restaurant from one day.
CREATE FUNCTION public.pos_import_totals(p_restaurant_id uuid, p_from date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(jsonb_object_agg(k, total), '{}') FROM (
    SELECT pos_system || ' ' || COALESCE(adjustment_type, item_type) AS k, round(sum(total_price), 2) AS total
    FROM unified_sales
    WHERE restaurant_id = p_restaurant_id AND sale_date >= p_from AND parent_sale_id IS NULL
      AND pos_system IN ('focus', 'toast')
    GROUP BY 1) t;
$$;

-- p_confirm => false is a preview. It makes the change, reads the totals, and rolls
-- the change back. So the preview always shows what the confirm does. For a large
-- restaurant, start with a late p_from and go back in steps. The confirm needs the
-- preview_token of the preview. After a change of the data it raises LG043.
CREATE FUNCTION public.repair_pos_import(
  p_restaurant_id uuid, p_confirm boolean DEFAULT false, p_from date DEFAULT '2000-01-01',
  p_preview_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_focus  integer;
  v_toast  integer;
  v_active boolean;
  v_before jsonb;
  v_after  jsonb;
  v_token  text;
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  v_active := EXISTS (SELECT 1 FROM focus_connections WHERE restaurant_id = p_restaurant_id AND is_active);
  SELECT count(*) INTO v_focus
  FROM focus_check_statuses(p_restaurant_id, p_from, NULL) s JOIN focus_orders fo ON fo.id = s.order_id
  WHERE s.status <> 'counted' AND fo.check_status = 'counted';
  SELECT count(*) INTO v_toast
  FROM get_toast_refund_differences(p_restaurant_id, p_from, 'infinity') d WHERE d.problem = 'booked_amount';

  v_before := pos_import_totals(p_restaurant_id, p_from);
  BEGIN
    -- The rollup needs an active connection.
    IF v_active THEN
      UPDATE focus_connections SET check_rule_from = LEAST(check_rule_from, p_from)
      WHERE restaurant_id = p_restaurant_id;
      PERFORM _sync_focus_transactions_to_unified_sales_impl(p_restaurant_id, p_from, NULL);
    END IF;
    IF EXISTS (SELECT 1 FROM toast_orders WHERE restaurant_id = p_restaurant_id AND order_date >= p_from) THEN
      PERFORM sync_toast_to_unified_sales(p_restaurant_id, p_from, CURRENT_DATE + 1);
    END IF;
    v_after := pos_import_totals(p_restaurant_id, p_from);
    v_token := md5(concat_ws('|', p_restaurant_id, p_from, v_focus, v_toast, v_before, v_after));
    IF p_confirm AND p_preview_token IS DISTINCT FROM v_token THEN
      RAISE EXCEPTION 'The data changed after the preview, or there was no preview. Look at the preview again'
        USING ERRCODE = 'LG043';
    END IF;
    IF NOT COALESCE(p_confirm, false) THEN
      RAISE EXCEPTION 'preview' USING ERRCODE = 'LGPRV';
    END IF;
  EXCEPTION WHEN SQLSTATE 'LGPRV' THEN
    NULL;  -- The block is rolled back. v_after keeps its value.
  END;

  v_result := jsonb_build_object(
    'focus_checks', v_focus, 'focus_connection_active', v_active,
    'focus_no_close_times', focus_has_no_close_times(p_restaurant_id),
    'toast_refunds', v_toast, 'from', p_from, 'preview_token', v_token, 'changed', COALESCE(p_confirm, false),
    'changes', (SELECT COALESCE(jsonb_object_agg(k, jsonb_build_object(
                  'before', COALESCE(v_before->k, '0'), 'after', COALESCE(v_after->k, '0'))), '{}')
                FROM jsonb_object_keys(v_before || v_after) k
                WHERE v_before->k IS DISTINCT FROM v_after->k));
  IF p_confirm THEN
    PERFORM log_ledger_event(p_restaurant_id, 'import_repaired', 'unified_sales', NULL, NULL, v_result);
  END IF;
  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.pos_import_totals(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.toast_order_service_charge(jsonb), public.toast_payment_is_settled(text), public.toast_refund_date(jsonb, date), public.is_driver_tip_item(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toast_order_service_charge(jsonb), public.toast_payment_is_settled(text), public.toast_refund_date(jsonb, date), public.is_driver_tip_item(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_focus_repeated_checks(uuid, date, date),
  public.get_toast_refund_differences(uuid, date, date), public.repair_pos_import(uuid, boolean, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_focus_repeated_checks(uuid, date, date),
  public.get_toast_refund_differences(uuid, date, date), public.repair_pos_import(uuid, boolean, date, text) TO authenticated, service_role;
