-- Two fixes for the Focus sales.
-- 1. A check that reaches a later file is a sale. The first rule left it out,
--    because it expected the check in the file of the day that it closes.
-- 2. The lines of a check can differ from the total of the register: the file has
--    no quantity, and a refund has the price of a sale. One line now corrects this.
-- Rule: docs/accounting/packages/02-sales.md, section 8.
-- Model: specs/tla/focus-check-days/FocusCheckDays.tla.

COMMENT ON COLUMN public.focus_orders.check_status IS
  'counted: a sale of this day. open: no close time yet. duplicate or other_day: a different file has the same check, and that row counts. removed: the last import of this day does not have it.';

-- The correct status of each check in a date range, and of the other copies of
-- these checks on any day. A copy has the same close time. It writes nothing. One file counts for each closed check:
--   1. the file of the business day of the close
--   2. if no file of that day has it, the first later file
--   3. if no later file has it, the last earlier file
CREATE OR REPLACE FUNCTION public.focus_check_statuses(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (order_id uuid, business_date date, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH store AS MATERIALIZED (
    SELECT focus_has_no_close_times(p_restaurant_id) AS no_close_times
  ),
  -- Two files can write one time in different formats, so compare the parsed time.
  parsed AS MATERIALIZED (
    SELECT fo.*, _focus_parse_local_ts(btrim(fo.closed_at_local)) AS closed
    FROM focus_orders fo
    WHERE fo.restaurant_id = p_restaurant_id
  ),
  -- One pass with a window, not a join: the time stays short without statistics.
  copies AS (
    SELECT fo.*, bool_or(r.in_range) OVER (PARTITION BY fo.closed, CASE WHEN fo.closed IS NULL THEN btrim(fo.closed_at_local) END) AS copy_in_range, r.in_range
    FROM parsed fo CROSS JOIN store
    CROSS JOIN LATERAL (SELECT store.no_close_times
        OR ((p_start IS NULL OR fo.business_date >= p_start)
        AND (p_end   IS NULL OR fo.business_date <= p_end)) AS in_range) r
  ),
  checks AS (
    SELECT fo.id, fo.business_date, fo.focus_check_id, fo.opened_at_local, fo.is_voided,
           NULLIF(btrim(fo.closed_at_local), '') AS closed_raw,
           fo.closed,
           COALESCE(_focus_parse_local_ts(btrim(fo.opened_at_local))::text, fo.opened_at_local) AS opened,
           f.fetched_at IS NOT NULL AND NOT f.checks ? fo.focus_check_id AND COALESCE(fo.feed_fetched_at, fo.updated_at) < f.fetched_at AS is_removed
    FROM copies fo
    LEFT JOIN focus_day_feeds f ON f.restaurant_id = fo.restaurant_id AND f.business_date = fo.business_date
    WHERE fo.in_range OR (fo.copy_in_range AND btrim(fo.closed_at_local) <> '')
  ),
  placed AS (
    SELECT c.*,
      CASE
        WHEN c.is_voided THEN 'counted'      -- The rollup writes the void marker
        WHEN c.is_removed THEN 'removed'
        WHEN (SELECT no_close_times FROM store) THEN
          CASE WHEN c.opened_at_local IS NULL OR row_number() OVER (
              PARTITION BY c.is_voided, c.is_removed, c.focus_check_id, c.opened
              ORDER BY c.business_date DESC) = 1
            THEN 'counted' ELSE 'duplicate' END
        WHEN c.closed_raw IS NULL THEN 'open'
        WHEN c.closed IS NULL THEN 'counted' -- Closed, but the time is not readable
      END AS fixed_status,
      -- The lowest rank counts. The day of the file is the second sort key.
      CASE
        -- A store whose day ends after midnight has an early close in the earlier file.
        WHEN c.closed::date = c.business_date + 1 AND c.closed::time < '06:00' THEN 1
        WHEN c.closed::date = c.business_date THEN 2
        WHEN c.closed::date = c.business_date + 1 THEN 3
        WHEN c.closed::date < c.business_date THEN 4
        ELSE 5 END AS file_rank
    FROM checks c
  )
  SELECT p.id, p.business_date, COALESCE(p.fixed_status, CASE
      -- Two checks inside one file always count as two.
      WHEN p.business_date = first_value(p.business_date) OVER (
        -- Focus can give an old check a new ID, so the ID is not part of the identity.
        PARTITION BY p.fixed_status, p.opened, p.closed
        ORDER BY p.file_rank, abs(p.business_date - p.closed::date), p.business_date) THEN 'counted'
      WHEN p.file_rank <= 3 THEN 'duplicate'
      ELSE 'other_day' END)
  FROM placed p;
$$;

-- Change one part of a function that exists, and stop when the part is not there.
CREATE FUNCTION pg_temp.replace_in_function(p_function regprocedure, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_old text := pg_get_functiondef(p_function);
BEGIN
  IF position(p_old IN v_old) = 0 THEN
    RAISE EXCEPTION '% does not have the expected text: %', p_function, p_old;
  END IF;
  EXECUTE replace(v_old, p_old, p_new);
END $$;

DO $$
DECLARE
  f constant regprocedure := 'public._sync_focus_transactions_to_unified_sales_impl(uuid, date, date)';
BEGIN
  -- A copy can be on a day before the rule start. That day keeps its status.
  PERFORM pg_temp.replace_in_function('public.focus_refresh_check_status(uuid, date, date)',
    'WHERE fo.id = s.order_id AND fo.check_status IS DISTINCT FROM s.status;',
    'WHERE fo.id = s.order_id AND fo.check_status IS DISTINCT FROM s.status
    AND (v_rule IS NULL OR s.business_date >= v_rule);');
  PERFORM pg_temp.replace_in_function('public.repair_pos_import(uuid, boolean, date, text)',
    'WHERE s.status <> ''counted'' AND fo.check_status = ''counted'';',
    'WHERE s.status <> ''counted'' AND fo.check_status = ''counted'' AND fo.business_date >= p_from;');

  -- The line that makes the check equal to the register: total less tax.
  PERFORM pg_temp.replace_in_function(f, $o$  v_void_amount    numeric;
$o$, $n$  v_void_amount    numeric;
  v_correction     numeric;
  v_rule_from      date;
$n$);
  PERFORM pg_temp.replace_in_function(f, $o$  PERFORM public.focus_refresh_check_status(p_restaurant_id, p_start_date, p_end_date);
$o$, $n$  PERFORM public.focus_refresh_check_status(p_restaurant_id, p_start_date, p_end_date);
  SELECT max(check_rule_from) INTO v_rule_from
  FROM public.focus_connections WHERE restaurant_id = p_restaurant_id AND is_active;
$n$);
  PERFORM pg_temp.replace_in_function(f, 'fo.closed_at_local, fo.tax_amount,', 'fo.closed_at_local, fo.tax_amount, fo.total,');
  PERFORM pg_temp.replace_in_function(f, $o$      -- ── Step 2b: Fee-reclassification cleanup$o$,
    $n$      -- ── Step 1b: The difference between the lines and the register ─────────
      -- The file has no quantity, and a refund line has the price of a sale.
      -- A total of 0 with no payment is a check with no total, so it does not count.
      v_correction := 0;
      IF v_order.business_date >= v_rule_from AND (v_order.total <> 0 OR EXISTS (
          SELECT 1 FROM public.focus_payments fp
          WHERE fp.restaurant_id = p_restaurant_id AND fp.business_date = v_order.business_date
            AND fp.focus_check_id = v_order.focus_check_id)) THEN
        SELECT round(v_order.total - v_order.tax_amount
                     - COALESCE(SUM(COALESCE(foi.price, 0) - ABS(COALESCE(foi.discount_amount, 0))), 0), 2)
        INTO v_correction
        FROM public.focus_order_items foi
        WHERE foi.restaurant_id  = p_restaurant_id
          AND foi.business_date  = v_order.business_date
          AND foi.focus_check_id = v_order.focus_check_id;
      END IF;
      IF v_correction <> 0 THEN
        -- Step 2 deletes this row again when the difference is gone.
        v_current_ids := v_current_ids || (v_order_id || '_register');
        INSERT INTO public.unified_sales (
          restaurant_id, pos_system, external_order_id, external_item_id,
          item_name, quantity, unit_price, total_price,
          sale_date, sale_time, pos_category, item_type, synced_at
        )
        VALUES (
          p_restaurant_id, 'focus', v_order_id, v_order_id || '_register',
          'Register correction', 1, v_correction, v_correction,
          v_order.business_date, v_sale_time,
          -- The group of the largest item, so the line gets its sale type and brand.
          (SELECT foi.report_group_id FROM public.focus_order_items foi
           WHERE foi.restaurant_id  = p_restaurant_id
             AND foi.business_date  = v_order.business_date
             AND foi.focus_check_id = v_order.focus_check_id
             AND foi.price <> 0 AND NOT public._focus_is_fee_item(foi.name)
           ORDER BY foi.price DESC, foi.item_key LIMIT 1),
          'sale', now()
        )
        ON CONFLICT (restaurant_id, pos_system, external_order_id, external_item_id)
          WHERE parent_sale_id IS NULL
        DO UPDATE SET
          unit_price   = EXCLUDED.unit_price,
          total_price  = EXCLUDED.total_price,
          sale_time    = EXCLUDED.sale_time,
          pos_category = EXCLUDED.pos_category,
          synced_at    = EXCLUDED.synced_at;
        v_count := v_count + 1;
      END IF;

      -- ── Step 2b: Fee-reclassification cleanup$n$);
END $$;

DROP FUNCTION pg_temp.replace_in_function(regprocedure, text, text);
