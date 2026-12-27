-- Two false differences in the daily sales entry.
-- 1. Focus: the payment of a cash tender is the cash that the customer gave. The
--    entry now subtracts the cash change.
-- 2. Toast: a customer can pay an order on a different day. The money waits in an
--    account for customer deposits (paid before) or customer receivables (paid after).
-- It also counts a Toast gift card payment, which stays AUTHORIZED.
-- Rule: docs/accounting/packages/02-sales.md, section 9.
-- Model: specs/tla/ledger-sales-day/TwoDayPayment.tla.

BEGIN;
SET LOCAL lock_timeout = '5s';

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

-- ---------------------------------------------------------------------------
-- 1. Names and roles
-- ---------------------------------------------------------------------------

-- "Next $1" is the next full dollar, and "Tender Even" is the exact amount. Both are
-- buttons for cash.
CREATE OR REPLACE FUNCTION public.default_pos_tender_kind(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE
    WHEN p_name ~* 'gift' THEN 'gift_card'
    WHEN p_name ~* '(door ?dash|uber|grub ?hub|postmates|ezcater|caviar)' THEN 'delivery'
    WHEN p_name ~* 'cash ?app' THEN NULL  -- An electronic payout, not cash
    WHEN p_name ~* '(\mcash\M|^(next\s*)?\$\s*[0-9]+|^tender even$)' THEN 'cash'
    WHEN p_name ~* '(visa|master ?card|^mc$|amex|american express|discover|\mcredit\M|\mdebit\M|^card$|wallet|apple pay|google pay)' THEN 'card'
  END;
$$;

CREATE OR REPLACE FUNCTION public.sales_posting_roles()
RETURNS TABLE (sort_order int, role text, qualifier text, label text, allowed_types text[],
               name_pattern text, default_name text, default_subtype text, default_code int)
LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  VALUES
    (1,  'sales', '', 'Sales', ARRAY['revenue'], '(sales.*food|food.*sales)', 'Food Sales', 'food_sales', 4000),
    (2,  'sales', 'service_charge', 'Service charges', ARRAY['revenue', 'liability'], 'service charge', 'Service Charges', 'other_income', 4080),
    (3,  'sales', 'fee', 'Delivery fees on the register', ARRAY['liability', 'revenue'], 'delivery fees? payable', 'Delivery Fees Payable', 'other_liabilities', 2035),
    (3,  'sales', 'delivery_markup', 'Delivery markup', ARRAY['revenue', 'liability'], 'delivery markup', 'Delivery Markup', 'other_income', 4085),
    (4,  'discounts', '', 'Discounts', ARRAY['revenue'], 'discount', 'Discounts Given', 'other_income', 4100),
    (5,  'refunds', '', 'Refunds', ARRAY['revenue'], 'refund', 'Refunds & Returns', 'other_income', 4090),
    (6,  'sales_tax_payable', '', 'Sales tax owed', ARRAY['liability'], 'sales tax', 'Sales Tax Payable', 'other_liabilities', 2004),
    (7,  'tips_payable', '', 'Tips owed', ARRAY['liability'], '\mtips?\M', 'Tips Payable', 'payroll_liabilities', 2020),
    (8,  'gift_card_liability', '', 'Gift cards', ARRAY['liability'], 'gift', 'Gift Card Liability', 'deferred_revenue', 2003),
    (9,  'card_receivable', '', 'Card money to collect', ARRAY['asset'], 'card.*receivable', 'Card Payments Receivable', 'accounts_receivable', 1210),
    (10, 'cash_receivable', '', 'Cash to deposit', ARRAY['asset'], 'undeposited', 'Undeposited Funds', 'cash', 1040),
    (11, 'delivery_receivable', '', 'Delivery partner money to collect', ARRAY['asset'], 'delivery.*receivable', 'Delivery Partner Receivable', 'accounts_receivable', 1220),
    (11, 'customer_deposits', '', 'Orders paid before their day', ARRAY['liability'], 'customer deposit|unearned revenue', 'Customer Deposits', 'deferred_revenue', 2030),
    (11, 'customer_receivable', '', 'Orders paid after their day', ARRAY['asset'], 'customer.*receivable', 'Customer Receivable', 'accounts_receivable', 1230),
    (12, 'card_fees', '', 'Card fees', ARRAY['expense'], '(credit )?card fee', 'Credit Card Fees', 'other_expenses', 6140),
    (13, 'cash_over_short', '', 'Cash over and short', ARRAY['expense', 'revenue'], 'over.*short|short.*over', 'Cash Over / Short', 'other_expenses', 6145);
$$;

-- A Toast gift card payment never gets the status CAPTURED, because no bank pays it.
CREATE FUNCTION public.toast_payment_is_settled(p_status text, p_type text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT toast_payment_is_settled(p_status) OR (p_type = 'GIFTCARD' AND p_status = 'AUTHORIZED') IS TRUE;
$$;

-- ---------------------------------------------------------------------------
-- 2. The payments of the day
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.pos_sales_day_tenders(p_restaurant_id uuid, p_sale_date date, p_pos_source text)
RETURNS TABLE (tender_name text, kind text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH square_paid AS (
    SELECT p.payment_id, p.status, p.amount_money + COALESCE(p.tip_money, 0) AS amount,
      CASE WHEN p.raw_json->'card_details'->'card'->>'card_brand' = 'SQUARE_GIFT_CARD' THEN 'SQUARE_GIFT_CARD'
           ELSE COALESCE(p.raw_json->'external_details'->>'source', p.raw_json->>'source_type', 'UNKNOWN') END AS name,
      COALESCE(o.service_date, bank_txn_entry_day(p.created_at, rs.timezone)) AS day
    FROM square_payments p
    JOIN restaurants rs ON rs.id = p.restaurant_id
    LEFT JOIN square_orders o ON o.restaurant_id = p.restaurant_id AND o.order_id = p.order_id
    WHERE p_pos_source = 'square' AND p.restaurant_id = p_restaurant_id
      AND p.created_at >= p_sale_date - 60 AND p.created_at < p_sale_date + 7
      AND (o.service_date = p_sale_date OR o.service_date IS NULL)
  ),
  focus_paid AS (
    SELECT p.focus_check_id, COALESCE(p.name, 'UNKNOWN') AS name, p.amount, p.tip, o.total,
      COALESCE(k.kind, default_pos_tender_kind(p.name)) = 'cash' AS is_cash,
      -- Before the register correction, a total of 0 is a check with no total. Its
      -- lines count as sales, so the cash is for them. A refund check gives no change.
      o.total > 0 OR o.total = 0 AND p_sale_date >= (SELECT max(c.check_rule_from) FROM focus_connections c
        WHERE c.restaurant_id = p_restaurant_id AND c.is_active) AS has_total
    FROM focus_payments p
    LEFT JOIN focus_orders o ON o.restaurant_id = p.restaurant_id AND o.business_date = p.business_date
      AND o.focus_check_id = p.focus_check_id
    LEFT JOIN pos_tender_kinds k ON k.restaurant_id = p_restaurant_id AND k.pos_source = 'focus' AND k.tender_name = p.name
    WHERE p_pos_source = 'focus' AND p.restaurant_id = p_restaurant_id AND p.business_date = p_sale_date
      AND o.is_voided IS NOT TRUE AND COALESCE(o.check_status, 'counted') = 'counted'
  ),
  -- The feed gives the cash that the customer gave, not the change. The change is what
  -- the payments have above the total and the tips. It is never more than the cash of
  -- the check, so an over-payment on a card still shows.
  focus_change AS (
    SELECT (array_agg(f.name ORDER BY f.amount DESC, f.name) FILTER (WHERE f.is_cash))[1] AS name,
           LEAST(sum(f.amount) FILTER (WHERE f.is_cash), sum(f.amount) - max(f.total) - sum(f.tip)) AS amount
    FROM focus_paid f WHERE f.has_total
    GROUP BY f.focus_check_id
    HAVING bool_or(f.is_cash)
  ),
  paid AS (
    SELECT COALESCE(NULLIF(p.raw_json->'otherPayment'->>'name', ''), p.payment_type, 'UNKNOWN') AS name,
           p.amount + COALESCE(p.tip_amount, 0) AS amount
    FROM toast_payments p
    WHERE p_pos_source = 'toast' AND p.restaurant_id = p_restaurant_id AND p.payment_date = p_sale_date
      AND toast_payment_is_settled(p.payment_status, p.payment_type)
    UNION ALL
    -- The refund comes from the sales row, so the two sides use one amount and one day.
    SELECT COALESCE(NULLIF(p.raw_json->'otherPayment'->>'name', ''), p.payment_type, 'UNKNOWN'), u.total_price
    FROM unified_sales u
    JOIN toast_payments p ON p.restaurant_id = u.restaurant_id AND p.toast_order_guid = u.external_order_id
      AND u.external_item_id IN (p.toast_payment_guid || '_refund', p.toast_payment_guid || '_tip_refund')
    WHERE p_pos_source = 'toast' AND u.restaurant_id = p_restaurant_id AND u.sale_date = p_sale_date
      AND u.pos_system = 'toast' AND u.parent_sale_id IS NULL AND toast_payment_is_settled(p.payment_status, p.payment_type)
    UNION ALL
    -- focus_payments.amount includes the tip.
    SELECT f.name, f.amount FROM focus_paid f
    UNION ALL
    SELECT c.name, -c.amount FROM focus_change c WHERE c.amount > 0
    UNION ALL
    SELECT s.name, s.amount FROM square_paid s
    WHERE s.day = p_sale_date AND COALESCE(s.status, '') NOT IN ('FAILED', 'CANCELED')
    UNION ALL
    SELECT COALESCE(
        CASE WHEN p.raw_json->'card_details'->'card'->>'card_brand' = 'SQUARE_GIFT_CARD' THEN 'SQUARE_GIFT_CARD' END,
        p.raw_json->'external_details'->>'source', p.raw_json->>'source_type', 'UNKNOWN'), -r.amount
    FROM square_day_refunds(p_restaurant_id, p_sale_date) r
    LEFT JOIN square_payments p ON p.restaurant_id = p_restaurant_id AND p.payment_id = r.payment_id
    WHERE p_pos_source = 'square'
    UNION ALL
    -- raw_json has the kind of payment. The column payment_type holds the card
    -- brand when there is one, so it cannot separate cash from cards.
    SELECT CASE p.raw_json->>'payment_type' WHEN '1' THEN 'Cash' WHEN '2' THEN 'Credit'
             ELSE COALESCE(p.payment_type, 'UNKNOWN') END, p.amount + COALESCE(p.tip_amount, 0)
    FROM revel_payments p
    WHERE p_pos_source = 'revel' AND p.restaurant_id = p_restaurant_id AND p.payment_date = p_sale_date
      AND lower(COALESCE(p.payment_status, '')) <> 'declined'
    UNION ALL
    -- Shift4 is a card processor. Its amounts are in cents.
    SELECT 'CARD', c.amount / 100.0
    FROM shift4_charges c
    WHERE p_pos_source = 'shift4' AND c.restaurant_id = p_restaurant_id AND c.service_date = p_sale_date
      AND c.status = 'successful' AND c.captured
    UNION ALL
    SELECT 'CARD', -r.amount / 100.0
    FROM shift4_refunds r
    WHERE p_pos_source = 'shift4' AND r.restaurant_id = p_restaurant_id AND r.service_date = p_sale_date
  )
  SELECT p.name, COALESCE(k.kind, default_pos_tender_kind(p.name)), sum(p.amount)
  FROM paid p
  LEFT JOIN pos_tender_kinds k ON k.restaurant_id = p_restaurant_id AND k.pos_source = p_pos_source
    AND k.tender_name = p.name
  GROUP BY p.name, k.kind;
$$;

-- The Toast orders that are paid on a different day than the order day. Each one gives
-- one row on the payment day and the opposite row on the order day. A positive amount
-- is a credit. The tip stays on the payment day, because its sales row is there. A
-- void order gives no row, so its money shows as a difference.
CREATE FUNCTION public.toast_two_day_payments(p_restaurant_id uuid, p_sale_date date)
RETURNS TABLE (kind text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN o.order_date > p.payment_date THEN 'deposit_received' ELSE 'receivable_paid' END, p.amount
  FROM toast_payments p
  JOIN toast_orders o ON o.restaurant_id = p.restaurant_id AND o.toast_order_guid = p.toast_order_guid
  WHERE p.restaurant_id = p_restaurant_id AND p.payment_date = p_sale_date AND o.order_date <> p_sale_date
    AND NOT o.order_voided AND toast_payment_is_settled(p.payment_status, p.payment_type)
  UNION ALL
  SELECT CASE WHEN o.order_date > p.payment_date THEN 'deposit_used' ELSE 'receivable_opened' END, -p.amount
  FROM toast_orders o
  JOIN toast_payments p ON p.restaurant_id = o.restaurant_id AND p.toast_order_guid = o.toast_order_guid
  WHERE o.restaurant_id = p_restaurant_id AND o.order_date = p_sale_date AND p.payment_date <> p_sale_date
    AND NOT o.order_voided AND toast_payment_is_settled(p.payment_status, p.payment_type);
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  PERFORM pg_temp.replace_in_function('public.pos_sales_day_facts(uuid, date, text)',
    $o$FROM square_day_refunds(p_restaurant_id, p_sale_date) r WHERE p_pos_source = 'square';$o$,
    $n$FROM square_day_refunds(p_restaurant_id, p_sale_date) r WHERE p_pos_source = 'square'
  UNION ALL
  SELECT t.kind, '', NULL, NULL, t.amount
  FROM toast_two_day_payments(p_restaurant_id, p_sale_date) t WHERE p_pos_source = 'toast';$n$);

  f := 'public.build_pos_sales_day_lines(uuid, date, text, uuid)';
  PERFORM pg_temp.replace_in_function(f, $o$WHEN 'gift_card_sold' THEN 'gift_card_liability' END AS role$o$,
    $n$WHEN 'gift_card_sold' THEN 'gift_card_liability'
        WHEN 'deposit_received' THEN 'customer_deposits' WHEN 'deposit_used' THEN 'customer_deposits'
        WHEN 'receivable_opened' THEN 'customer_receivable' WHEN 'receivable_paid' THEN 'customer_receivable' END AS role$n$);
  PERFORM pg_temp.replace_in_function(f, $o$WHEN 'difference' THEN$o$,
    $n$WHEN 'deposit_received' THEN 'Paid for an order of a later day' WHEN 'deposit_used' THEN 'Order paid on an earlier day'
             WHEN 'receivable_opened' THEN 'Order paid on a later day' WHEN 'receivable_paid' THEN 'Paid for an order of an earlier day'
             WHEN 'difference' THEN$n$);

  -- A day can have a prepaid order and no sale. It is due from the start too.
  PERFORM pg_temp.replace_in_function('public.save_sales_posting_settings(uuid, date, numeric)',
    $o$    AND (v_old IS NULL OR us.sale_date < v_old);$o$,
    $n$    AND (v_old IS NULL OR us.sale_date < v_old)
  UNION
  SELECT p_restaurant_id, tp.payment_date, 'toast'
  FROM toast_payments tp
  WHERE tp.restaurant_id = p_restaurant_id AND tp.payment_date >= p_start_date
    AND (v_old IS NULL OR tp.payment_date < v_old);$n$);

  -- The owner chooses the kind of a payment name, also for a day with no sale.
  PERFORM pg_temp.replace_in_function('public.get_pos_tender_names(uuid)',
    $o$    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= CURRENT_DATE - 35
$o$,
    $n$    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= CURRENT_DATE - 35
    UNION
    SELECT 'toast', tp.payment_date FROM toast_payments tp
    WHERE tp.restaurant_id = p_restaurant_id AND tp.payment_date >= CURRENT_DATE - 35
      AND toast_payment_is_settled(tp.payment_status, tp.payment_type)
$n$);

  -- An amount that stays in one of the two accounts shows on the month-end checklist.
  PERFORM pg_temp.replace_in_function('public.ledger_close_checks(uuid, date[])',
    $o$'delivery_receivable', 'net_pay_payable'$o$,
    $n$'delivery_receivable', 'customer_deposits', 'customer_receivable', 'net_pay_payable'$n$);

  -- The rollup writes the tip of each payment that the entry counts.
  FOREACH f IN ARRAY ARRAY['public.sync_toast_to_unified_sales(uuid)',
                           'public.sync_toast_to_unified_sales(uuid, date, date)']::regprocedure[] LOOP
    PERFORM pg_temp.replace_in_function(f, 'toast_payment_is_settled(tp.payment_status)',
                                           'toast_payment_is_settled(tp.payment_status, tp.payment_type)');
  END LOOP;
END $$;

DROP FUNCTION pg_temp.replace_in_function(regprocedure, text, text);

-- ---------------------------------------------------------------------------
-- 3. Change detection: one change can make two days due
-- ---------------------------------------------------------------------------

-- pos_sales_day_change_* of this table already marks the payment day. This function
-- marks the order day. The lock on the order row makes a change of the order wait for
-- this commit, and then that change sees this payment (model: LockOrder).
CREATE FUNCTION public.mark_changed_toast_payments()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_orders jsonb;
  v_days   jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT jsonb_agg(DISTINCT jsonb_build_object('r', restaurant_id, 'g', toast_order_guid)) INTO v_orders FROM new_rows;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT jsonb_agg(DISTINCT jsonb_build_object('r', restaurant_id, 'g', toast_order_guid)) INTO v_orders FROM old_rows;
  ELSE
    SELECT jsonb_agg(DISTINCT jsonb_build_object('r', x.r, 'g', x.g)) INTO v_orders
    FROM old_rows o
    JOIN new_rows n ON n.id = o.id
    CROSS JOIN LATERAL (VALUES (o.restaurant_id, o.toast_order_guid), (n.restaurant_id, n.toast_order_guid)) AS x(r, g)
    WHERE (o.restaurant_id, o.toast_order_guid, o.payment_type, o.amount, o.payment_date, o.payment_status)
       IS DISTINCT FROM
          (n.restaurant_id, n.toast_order_guid, n.payment_type, n.amount, n.payment_date, n.payment_status);
  END IF;
  IF v_orders IS NULL THEN
    RETURN NULL;
  END IF;
  WITH locked AS (
    SELECT o.restaurant_id, o.order_date
    FROM jsonb_to_recordset(v_orders) AS x(r uuid, g text)
    JOIN toast_orders o ON o.restaurant_id = x.r AND o.toast_order_guid = x.g
    ORDER BY o.id FOR SHARE OF o
  )
  SELECT jsonb_agg(DISTINCT jsonb_build_object('r', restaurant_id, 's', 'toast', 'd', order_date)) INTO v_days FROM locked;
  PERFORM mark_pos_sales_days(v_days);
  RETURN NULL;
END $$;

-- A new order day, a void or a delete changes the entry of each payment day too.
CREATE FUNCTION public.mark_changed_toast_orders()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_orders jsonb;
  v_days   jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT jsonb_agg(jsonb_build_object('r', restaurant_id, 'g', toast_order_guid, 'd', order_date)) INTO v_orders FROM new_rows;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT jsonb_agg(jsonb_build_object('r', restaurant_id, 'g', toast_order_guid, 'd', order_date)) INTO v_orders FROM old_rows;
  ELSE
    SELECT jsonb_agg(jsonb_build_object('r', n.restaurant_id, 'g', n.toast_order_guid, 'd', x.d)) INTO v_orders
    FROM old_rows o
    JOIN new_rows n ON n.id = o.id
    CROSS JOIN LATERAL (VALUES (o.order_date), (n.order_date)) AS x(d)
    WHERE (o.order_date, o.order_voided) IS DISTINCT FROM (n.order_date, n.order_voided);
  END IF;
  SELECT jsonb_agg(DISTINCT jsonb_build_object('r', p.restaurant_id, 's', 'toast', 'd', y.d)) INTO v_days
  FROM jsonb_to_recordset(v_orders) AS x(r uuid, g text, d date)
  JOIN toast_payments p ON p.restaurant_id = x.r AND p.toast_order_guid = x.g
  CROSS JOIN LATERAL (VALUES (x.d), (p.payment_date)) AS y(d);
  PERFORM mark_pos_sales_days(v_days);
  RETURN NULL;
END $$;

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('toast_payments', 'pos_sales_order_day_change', 'mark_changed_toast_payments()'),
      ('toast_orders',   'pos_sales_day_change',       'mark_changed_toast_orders()')) AS v(tbl, name, fn)
  LOOP
    EXECUTE format('CREATE TRIGGER %s_insert AFTER INSERT ON public.%I
      REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%s', t.name, t.tbl, t.fn);
    EXECUTE format('CREATE TRIGGER %s_update AFTER UPDATE ON public.%I
      REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%s', t.name, t.tbl, t.fn);
    EXECUTE format('CREATE TRIGGER %s_delete AFTER DELETE ON public.%I
      REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%s', t.name, t.tbl, t.fn);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Rights and the days that exist
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.toast_two_day_payments(uuid, date), public.mark_changed_toast_payments(),
  public.mark_changed_toast_orders(), public.toast_payment_is_settled(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.toast_two_day_payments(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.toast_payment_is_settled(text, text) TO authenticated, service_role;

-- Each Focus and Toast day of an open month is due again. A day of a closed month is due
-- only when it has one side of a two-day payment. It then waits for the owner, so the
-- other day does not post alone with no message.
INSERT INTO public.pos_sales_day_changes (restaurant_id, sale_date, pos_source)
SELECT d.restaurant_id, d.sale_date, d.pos_source
FROM public.pos_sales_days d
WHERE d.pos_source IN ('focus', 'toast') AND (
  NOT EXISTS (SELECT 1 FROM public.fiscal_periods f WHERE f.restaurant_id = d.restaurant_id AND f.is_closed
    AND d.sale_date BETWEEN f.period_start AND f.period_end)
  OR d.pos_source = 'toast' AND EXISTS (SELECT 1 FROM public.toast_two_day_payments(d.restaurant_id, d.sale_date)))
UNION
-- A payment day with no sale has no row in pos_sales_days. In a closed month it waits too.
SELECT p.restaurant_id, p.payment_date, 'toast'
FROM public.sales_posting_settings s
JOIN public.toast_payments p ON p.restaurant_id = s.restaurant_id AND p.payment_date >= s.start_date
WHERE NOT EXISTS (SELECT 1 FROM public.pos_sales_days d WHERE d.restaurant_id = p.restaurant_id
  AND d.sale_date = p.payment_date AND d.pos_source = 'toast');

COMMIT;
