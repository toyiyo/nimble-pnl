-- Daily sales posting: one entry for each restaurant, day and register source.
-- Design: docs/accounting/packages/02-sales.md. Model: specs/tla/ledger-sales-day.

-- ---------------------------------------------------------------------------
-- 1. Rules that read a name
-- ---------------------------------------------------------------------------

-- The default kind of a payment name. NULL means that the owner must choose.
CREATE FUNCTION public.default_pos_tender_kind(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE
    WHEN p_name ~* 'gift' THEN 'gift_card'
    WHEN p_name ~* '(door ?dash|uber|grub ?hub|postmates|ezcater|caviar)' THEN 'delivery'
    WHEN p_name ~* 'cash ?app' THEN NULL  -- An electronic payout, not cash
    WHEN p_name ~* '(\mcash\M|^\$\s*[0-9]+)' THEN 'cash'
    WHEN p_name ~* '(visa|master ?card|^mc$|amex|american express|discover|\mcredit\M|\mdebit\M|^card$|wallet|apple pay|google pay)' THEN 'card'
  END;
$$;

CREATE FUNCTION public.is_gift_card_item(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_name ~* '\m(e-?)?gift\s*-?\s*(cards?|certificates?|crd)\M'
              AND p_name !~* '\m(box|holder|sleeve|envelope)\M', false);
$$;

-- The amount that a store adds for a delivery marketplace. Focus names it
-- "RailsUpcharge" and Toast "Rails ...". It has one sale type for each source.
CREATE FUNCTION public.is_delivery_markup_item(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_name ~* '(\mrails|delivery (markup|upcharge))', false);
$$;

-- "Gift Card Redemptions" is an old default revenue account. A redemption is a
-- payment, so this account must get no sales.
CREATE FUNCTION public.is_gift_redemption_account(p_name text, p_type text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_type = 'revenue' AND p_name ~* 'gift.*redemption', false);
$$;

-- The roles of this package, the account types that each permits, and the
-- values for a suggestion.
CREATE FUNCTION public.sales_posting_roles()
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
    (12, 'card_fees', '', 'Card fees', ARRAY['expense'], '(credit )?card fee', 'Credit Card Fees', 'other_expenses', 6140),
    (13, 'cash_over_short', '', 'Cash over and short', ARRAY['expense', 'revenue'], 'over.*short|short.*over', 'Cash Over / Short', 'other_expenses', 6145);
$$;

-- A register category that has no row above can be revenue or a liability.
CREATE FUNCTION public.sales_role_allowed_types(p_role text, p_qualifier text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN p_role = 'sales' AND p_qualifier <> '' THEN ARRAY['revenue', 'liability']
    ELSE (SELECT s.allowed_types FROM sales_posting_roles() s WHERE s.role = p_role AND s.qualifier = '') END;
$$;

-- The account of a role, only when its type is permitted. This keeps tax, tips
-- and gift cards off the P&L (rule 7). The fee qualifier has no default.
CREATE FUNCTION public.sales_role_account(p_restaurant_id uuid, p_role text, p_qualifier text DEFAULT '')
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT a.id
  FROM ledger_account_roles r
  JOIN chart_of_accounts a ON a.id = r.account_id AND a.is_active
  WHERE r.restaurant_id = p_restaurant_id AND r.role = p_role
    AND r.account_id = CASE
      WHEN p_role = 'sales' AND p_qualifier = 'fee' THEN
        (SELECT f.account_id FROM ledger_account_roles f
         WHERE f.restaurant_id = p_restaurant_id AND f.role = 'sales' AND f.qualifier = 'fee')
      ELSE get_ledger_account(p_restaurant_id, p_role, p_qualifier, false) END
    AND NOT is_gift_redemption_account(a.account_name, a.account_type::text)
    AND a.account_type::text = ANY (sales_role_allowed_types(p_role, r.qualifier))
  LIMIT 1;
$$;

-- ---------------------------------------------------------------------------
-- 2. What the register says
-- ---------------------------------------------------------------------------

-- The Square refunds of one day. The sales side and the payment side must read
-- the same rows. unified_sales does not have them.
CREATE FUNCTION public.square_day_refunds(p_restaurant_id uuid, p_sale_date date)
RETURNS TABLE (payment_id text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT r.payment_id, r.amount_money
  FROM square_refunds r JOIN restaurants rs ON rs.id = r.restaurant_id
  WHERE r.restaurant_id = p_restaurant_id
    AND r.created_at >= p_sale_date - 1 AND r.created_at < p_sale_date + 3
    AND bank_txn_entry_day(r.created_at, rs.timezone) = p_sale_date
    AND COALESCE(r.status, '') NOT IN ('REJECTED', 'FAILED');
$$;

-- One row for each sale, tax, tip, discount, fee and refund that counts.
-- account_id is the category that a person or a rule chose. resolve_segment gives
-- the brand of an item. A restaurant with no brands gets NULL.
CREATE FUNCTION public.pos_sales_day_facts(p_restaurant_id uuid, p_sale_date date, p_pos_source text)
RETURNS TABLE (kind text, sale_type text, account_id uuid, segment_id uuid, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH base AS (
    SELECT us.id, us.item_name, COALESCE(us.pos_category, '') AS pos_category,
           CASE WHEN us.is_categorized THEN us.category_id END AS category_id,
           COALESCE(us.total_price, us.unit_price * us.quantity, 0) AS amount,
           COALESCE(us.adjustment_type, us.item_type, 'sale') AS raw_kind, us.is_split
    FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date = p_sale_date
      AND us.pos_system = p_pos_source AND us.parent_sale_id IS NULL
  ),
  children AS (
    SELECT c.parent_sale_id, c.category_id, COALESCE(c.total_price, 0) AS amount
    FROM unified_sales c JOIN base b ON b.id = c.parent_sale_id
    -- A staff member can insert a sale row, but only a manager can split one.
    WHERE b.is_split AND c.restaurant_id = p_restaurant_id
  ),
  -- A sync can change the parent after the split. Then the parent counts.
  good_splits AS (
    SELECT b.id FROM base b JOIN children c ON c.parent_sale_id = b.id
    GROUP BY b.id, b.amount HAVING abs(sum(c.amount) - b.amount) <= 0.01
  ),
  counted AS (
    SELECT b.raw_kind, b.item_name, b.pos_category, b.category_id, b.amount
    FROM base b WHERE b.id NOT IN (SELECT id FROM good_splits)
    UNION ALL
    SELECT b.raw_kind, b.item_name, b.pos_category, c.category_id, c.amount
    FROM good_splits g JOIN base b ON b.id = g.id JOIN children c ON c.parent_sale_id = g.id
  ),
  typed AS (
    SELECT CASE
        WHEN c.raw_kind IN ('sale', 'fee') AND is_driver_tip_item(c.item_name) THEN 'driver_tip'
        WHEN c.raw_kind IN ('sale', 'fee') AND is_delivery_markup_item(c.item_name) THEN 'delivery_markup'
        -- Information rows: the sale of a void is already gone.
        WHEN c.raw_kind IN ('void', 'other') THEN NULL
        WHEN c.raw_kind = 'comp' THEN 'discount'
        -- The Revel subtotal already excludes refunds.
        WHEN c.raw_kind = 'refund' THEN CASE WHEN p_pos_source <> 'revel' THEN 'refund' END
        WHEN c.raw_kind <> 'sale' THEN c.raw_kind
        WHEN p_pos_source = 'shift4' AND c.item_name = 'Refund' AND c.amount < 0 THEN 'refund'
        WHEN is_gift_card_item(c.item_name) OR is_gift_redemption_account(a.account_name, a.account_type::text)
          THEN 'gift_card_sold'
        ELSE 'sale' END AS kind,
      c.pos_category AS sale_type,
      -- A discount row has the name of its item after a prefix.
      regexp_replace(c.item_name, '^(Discount|Refund) - ', '') AS item_name,
      CASE WHEN a.is_active AND a.account_type::text IN ('revenue', 'liability') THEN a.id END AS account_id,
      c.amount
    FROM counted c
    LEFT JOIN chart_of_accounts a ON a.id = c.category_id AND a.restaurant_id = p_restaurant_id
  )
  SELECT i.kind, i.sale_type, i.account_id,
         CASE WHEN i.kind IN ('sale', 'service_charge', 'fee', 'delivery_markup', 'discount', 'refund') THEN
           -- resolve_segment gives no brand without an account, so each kind has one.
           resolve_segment(p_restaurant_id, COALESCE(i.account_id, CASE i.kind
               WHEN 'sale'     THEN sales_role_account(p_restaurant_id, 'sales', i.sale_type)
               WHEN 'discount' THEN sales_role_account(p_restaurant_id, 'discounts')
               WHEN 'refund'   THEN sales_role_account(p_restaurant_id, 'refunds')
               ELSE sales_role_account(p_restaurant_id, 'sales', i.kind) END),
             p_pos_system => p_pos_source, p_item_name => i.item_name, p_pos_category => NULLIF(i.sale_type, '')) END,
         -- The manual sale form writes a discount as a positive amount.
         CASE WHEN i.kind IN ('discount', 'refund') THEN -abs(i.amount) ELSE i.amount END
  FROM (
    -- One call of resolve_segment for each item, not for each sale.
    SELECT t.kind, t.sale_type, t.item_name, CASE WHEN t.kind = 'sale' THEN t.account_id END AS account_id,
           sum(t.amount) AS amount
    FROM typed t WHERE t.kind IS NOT NULL
    GROUP BY 1, 2, 3, 4, t.amount < 0
  ) i
  UNION ALL
  SELECT 'refund', '', NULL, NULL, -r.amount
  FROM square_day_refunds(p_restaurant_id, p_sale_date) r WHERE p_pos_source = 'square';
$$;

-- The payments of the day, with tips, less refunds. kind is NULL when the
-- owner must choose.
CREATE FUNCTION public.pos_sales_day_tenders(p_restaurant_id uuid, p_sale_date date, p_pos_source text)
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
  paid AS (
    SELECT COALESCE(NULLIF(p.raw_json->'otherPayment'->>'name', ''), p.payment_type, 'UNKNOWN') AS name,
           p.amount + COALESCE(p.tip_amount, 0) AS amount
    FROM toast_payments p
    WHERE p_pos_source = 'toast' AND p.restaurant_id = p_restaurant_id AND p.payment_date = p_sale_date
      AND toast_payment_is_settled(p.payment_status)
    UNION ALL
    -- The refund comes from the sales row, so the two sides use one amount and one day.
    SELECT COALESCE(NULLIF(p.raw_json->'otherPayment'->>'name', ''), p.payment_type, 'UNKNOWN'), u.total_price
    FROM unified_sales u
    JOIN toast_payments p ON p.restaurant_id = u.restaurant_id AND p.toast_order_guid = u.external_order_id
      AND u.external_item_id IN (p.toast_payment_guid || '_refund', p.toast_payment_guid || '_tip_refund')
    WHERE p_pos_source = 'toast' AND u.restaurant_id = p_restaurant_id AND u.sale_date = p_sale_date
      AND u.pos_system = 'toast' AND u.parent_sale_id IS NULL AND toast_payment_is_settled(p.payment_status)
    UNION ALL
    -- focus_payments.amount includes the tip.
    SELECT COALESCE(p.name, 'UNKNOWN'), p.amount
    FROM focus_payments p
    LEFT JOIN focus_orders o ON o.restaurant_id = p.restaurant_id AND o.business_date = p.business_date
      AND o.focus_check_id = p.focus_check_id
    WHERE p_pos_source = 'focus' AND p.restaurant_id = p_restaurant_id AND p.business_date = p_sale_date
      AND o.is_voided IS NOT TRUE AND COALESCE(o.check_status, 'counted') = 'counted'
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

-- The total that the register itself gives for the day, or NULL. It includes the
-- tax. Only Square includes the tips. It is information: it never stops a day.
CREATE FUNCTION public.pos_sales_day_register_total(p_restaurant_id uuid, p_sale_date date, p_pos_source text)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE p_pos_source
    WHEN 'focus' THEN (SELECT sum(o.total) FROM focus_orders o WHERE o.restaurant_id = p_restaurant_id
      AND o.business_date = p_sale_date AND NOT o.is_voided AND o.check_status = 'counted')
    WHEN 'toast' THEN (SELECT sum(o.total_amount) FROM toast_orders o WHERE o.restaurant_id = p_restaurant_id
      AND o.order_date = p_sale_date AND NOT o.order_voided)
    WHEN 'revel' THEN (SELECT sum(o.total_amount) FROM revel_orders o WHERE o.restaurant_id = p_restaurant_id
      AND o.order_date = p_sale_date)
    WHEN 'square' THEN (SELECT sum(o.gross_sales_money) FROM square_orders o WHERE o.restaurant_id = p_restaurant_id
      AND o.service_date = p_sale_date AND o.state = 'COMPLETED')
  END;
$$;

-- ---------------------------------------------------------------------------
-- 3. The line builder
-- ---------------------------------------------------------------------------

-- Returns {lines, difference, totals, missing}. It writes nothing.
-- p_segment_id is the brand of each P&L line that has no brand of its own. The
-- plan asks for it. The posting function does not use it.
CREATE FUNCTION public.build_pos_sales_day_lines(
  p_restaurant_id uuid, p_sale_date date, p_pos_source text, p_segment_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rows       jsonb;
  v_lines      jsonb;
  v_missing    text[];
  v_totals     jsonb;
  v_has_sales  boolean;
  v_has_tender boolean;
  v_fallback   text;
  v_diff       numeric;
  v_over_short uuid;
BEGIN
  -- signed: a debit is positive, a credit is negative.
  WITH facts AS (
    SELECT f.kind, f.sale_type, f.account_id,
           CASE WHEN f.kind IN ('sale', 'service_charge', 'fee', 'delivery_markup', 'discount', 'refund')
                THEN COALESCE(f.segment_id, p_segment_id) END AS segment_id,
           round(sum(-f.amount), 2) AS signed
    FROM pos_sales_day_facts(p_restaurant_id, p_sale_date, p_pos_source) f
    GROUP BY 1, 2, 3, 4
  ),
  sales_side AS (
    SELECT f.kind, f.segment_id, f.signed, m.role, m.qualifier,
           COALESCE(f.account_id, sales_role_account(p_restaurant_id, m.role, m.qualifier)) AS account_id
    FROM facts f
    CROSS JOIN LATERAL (SELECT
      CASE f.kind WHEN 'sale' THEN 'sales' WHEN 'service_charge' THEN 'sales' WHEN 'fee' THEN 'sales'
        WHEN 'delivery_markup' THEN 'sales' WHEN 'driver_tip' THEN 'tips_payable' WHEN 'discount' THEN 'discounts' WHEN 'refund' THEN 'refunds' WHEN 'tax' THEN 'sales_tax_payable'
        WHEN 'tip' THEN 'tips_payable' WHEN 'gift_card_sold' THEN 'gift_card_liability' END AS role,
      CASE f.kind WHEN 'sale' THEN f.sale_type WHEN 'service_charge' THEN 'service_charge' WHEN 'fee' THEN 'fee'
        WHEN 'delivery_markup' THEN 'delivery_markup' WHEN 'driver_tip' THEN 'driver' ELSE '' END AS qualifier) m
    WHERE f.signed <> 0
  ),
  tender_side AS (
    SELECT CASE t.kind WHEN 'gift_card' THEN 'gift_card_redeemed' ELSE t.kind END AS kind, NULL::uuid AS segment_id,
           round(t.amount, 2) AS signed, m.role,
           CASE t.kind WHEN 'delivery' THEN t.tender_name WHEN 'gift_card' THEN '' WHEN 'discount' THEN '' ELSE p_pos_source END AS qualifier,
           t.tender_name
    FROM pos_sales_day_tenders(p_restaurant_id, p_sale_date, p_pos_source) t
    CROSS JOIN LATERAL (SELECT CASE t.kind WHEN 'card' THEN 'card_receivable' WHEN 'cash' THEN 'cash_receivable'
      WHEN 'delivery' THEN 'delivery_receivable' WHEN 'gift_card' THEN 'gift_card_liability'
      WHEN 'discount' THEN 'discounts' END AS role) m
    WHERE round(t.amount, 2) <> 0
  )
  SELECT jsonb_agg(to_jsonb(x)) INTO v_rows FROM (
    SELECT 'sales' AS side, kind, role, qualifier, account_id, segment_id, signed, NULL::text AS tender_name FROM sales_side
    UNION ALL
    SELECT 'tender', kind, role, qualifier, sales_role_account(p_restaurant_id, role, qualifier), segment_id, signed, tender_name
    FROM tender_side
  ) x;

  IF v_rows IS NULL THEN
    RETURN jsonb_build_object('lines', '[]'::jsonb, 'difference', 0, 'totals', '{}'::jsonb, 'missing', '[]'::jsonb);
  END IF;

  SELECT bool_or(side = 'sales'), bool_or(side = 'tender'), sum(signed)
    INTO v_has_sales, v_has_tender, v_diff
  FROM jsonb_to_recordset(v_rows) AS x(side text, signed numeric);

  -- A register that sends no payments can have one kind for the full day.
  IF NOT v_has_tender AND v_diff <> 0 THEN
    SELECT kind INTO v_fallback FROM pos_tender_kinds
    WHERE restaurant_id = p_restaurant_id AND pos_source = p_pos_source AND tender_name = '';
    IF v_fallback IN ('card', 'cash', 'delivery') THEN
      v_rows := v_rows || jsonb_build_object('side', 'tender', 'kind', v_fallback, 'role', v_fallback || '_receivable',
        'qualifier', p_pos_source, 'signed', -v_diff,
        'account_id', sales_role_account(p_restaurant_id, v_fallback || '_receivable', p_pos_source));
      v_diff := 0;
    END IF;
  END IF;

  SELECT array_agg(DISTINCT CASE WHEN x.role IS NULL THEN 'payment name: ' || x.tender_name
                                 ELSE 'account: ' || concat_ws(' / ', x.role, NULLIF(x.qualifier, '')) END)
    INTO v_missing
  FROM jsonb_to_recordset(v_rows) AS x(role text, qualifier text, account_id uuid, tender_name text)
  WHERE x.account_id IS NULL;

  IF v_diff <> 0 THEN
    v_over_short := sales_role_account(p_restaurant_id, 'cash_over_short', p_pos_source);
    IF v_over_short IS NULL THEN
      v_missing := array_append(v_missing, 'account: cash_over_short');
    END IF;
    v_rows := v_rows || jsonb_build_object('side', 'difference', 'kind', 'difference', 'account_id', v_over_short, 'signed', -v_diff,
      'segment_id', COALESCE(resolve_segment(p_restaurant_id, v_over_short), p_segment_id));
  END IF;

  -- A fixed order, so that equal days give equal arrays.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'account_id', y.account_id, 'segment_id', y.segment_id, 'kind', y.kind,
           'debit', GREATEST(y.signed, 0), 'credit', GREATEST(-y.signed, 0),
           'description', CASE y.kind
             WHEN 'sale' THEN 'Sales' WHEN 'service_charge' THEN 'Service charges' WHEN 'fee' THEN 'Delivery fees'
             WHEN 'delivery_markup' THEN 'Delivery markup' WHEN 'driver_tip' THEN 'Driver tips owed'
             WHEN 'discount' THEN 'Discounts' WHEN 'refund' THEN 'Refunds' WHEN 'tax' THEN 'Sales tax owed'
             WHEN 'tip' THEN 'Tips owed' WHEN 'gift_card_sold' THEN 'Gift cards sold'
             WHEN 'gift_card_redeemed' THEN 'Gift cards redeemed' WHEN 'card' THEN 'Card money to collect'
             WHEN 'cash' THEN 'Cash to deposit' WHEN 'delivery' THEN 'Delivery partner money to collect'
             WHEN 'difference' THEN 'Difference between payments and sales' END)
           ORDER BY y.kind, y.account_id, y.segment_id), '[]'::jsonb)
    INTO v_lines
  FROM (
    SELECT x.kind, x.account_id, x.segment_id, sum(x.signed) AS signed
    FROM jsonb_to_recordset(v_rows) AS x(kind text, account_id uuid, segment_id uuid, signed numeric)
    WHERE x.account_id IS NOT NULL
    GROUP BY 1, 2, 3 HAVING sum(x.signed) <> 0
  ) y;

  SELECT jsonb_object_agg(z.kind, z.total) INTO v_totals
  FROM (
    SELECT COALESCE(x.kind, 'unknown_payment') AS kind,
           sum(CASE WHEN x.side = 'sales' AND x.kind NOT IN ('discount', 'refund') THEN -x.signed ELSE x.signed END) AS total
    FROM jsonb_to_recordset(v_rows) AS x(side text, kind text, signed numeric)
    WHERE x.side <> 'difference'
    GROUP BY 1
  ) z;

  RETURN jsonb_build_object('lines', v_lines, 'difference', v_diff, 'totals', v_totals,
                            'missing', COALESCE(to_jsonb(v_missing), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------------------
-- 4. Post one day
-- ---------------------------------------------------------------------------

-- Lock order: day row, period, reference, entry, accounts. A batch locks all its
-- day rows first. The caller refreshes the balances of the accounts in the result.
CREATE FUNCTION public.ledger_entry_is_reconciled(p_entry_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  -- The two tables come from package 6.
  RETURN EXISTS (
    SELECT 1 FROM bank_reconciliation_lines m
    JOIN bank_reconciliations r ON r.id = m.reconciliation_id AND r.status = 'completed'
    WHERE m.journal_entry_id = p_entry_id AND m.state = 'cleared');
END $$;

CREATE FUNCTION public._post_pos_sales_day(
  p_restaurant_id uuid, p_sale_date date, p_pos_source text, p_source text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_settings sales_posting_settings%ROWTYPE;
  v_day      pos_sales_days%ROWTYPE;
  v_built    jsonb;
  v_lines    jsonb;
  v_diff     numeric;
  v_status   text;
  v_message  text;
  v_entry    uuid;
  v_result   jsonb;
  v_open     boolean;
  v_same     boolean;
  v_is_on    boolean;
  v_card     uuid;
  v_accounts uuid[] := '{}';
  v_totals   jsonb;
BEGIN
  SELECT * INTO v_settings FROM sales_posting_settings WHERE restaurant_id = p_restaurant_id;
  IF v_settings.restaurant_id IS NULL OR p_sale_date < v_settings.start_date THEN
    RETURN jsonb_build_object('status', 'before_start');
  END IF;

  INSERT INTO pos_sales_days (restaurant_id, sale_date, pos_source, status)
  VALUES (p_restaurant_id, p_sale_date, p_pos_source, 'new') ON CONFLICT DO NOTHING;
  SELECT * INTO v_day FROM pos_sales_days
  WHERE restaurant_id = p_restaurant_id AND sale_date = p_sale_date AND pos_source = p_pos_source FOR UPDATE;

  -- Empty the queue BEFORE the read of the sales. A change that commits
  -- between the two keeps its queue row (model: DequeueFirst).
  DELETE FROM pos_sales_day_changes
  WHERE restaurant_id = p_restaurant_id AND sale_date = p_sale_date AND pos_source = p_pos_source;

  -- Read the settings after the delete of the queue rows and before the accounts. The
  -- save of the owner adds a queue row, so an old choice cannot stay (model:
  -- RegisterChoice). A later change of an account has a newer version.
  SELECT * INTO v_settings FROM sales_posting_settings WHERE restaurant_id = p_restaurant_id;

  v_built := build_pos_sales_day_lines(p_restaurant_id, p_sale_date, p_pos_source);
  -- NULL: the owner did not choose. A source that is off has no lines, so its old
  -- entry reverses.
  v_is_on := (v_settings.sources->>p_pos_source)::boolean;
  IF NOT v_is_on THEN
    v_built := v_built || '{"lines": [], "missing": [], "difference": 0}';
  END IF;
  v_lines := v_built->'lines';
  v_diff  := (v_built->>'difference')::numeric;

  -- A person can reverse the entry in a different screen. Then it is not active.
  SELECT id INTO v_entry FROM journal_entries
  WHERE id = v_day.journal_entry_id AND reversed_by_entry_id IS NULL;

  -- A new card account applies to new days. A deposit clears the account of its day,
  -- so a posted day keeps it while the account is active.
  SELECT x.account_id INTO v_card
  FROM jsonb_to_recordset(CASE WHEN v_entry IS NOT NULL THEN v_day.posted_lines END) AS x(kind text, account_id uuid)
  JOIN chart_of_accounts a ON a.id = x.account_id AND a.is_active AND a.account_type = 'asset'
  WHERE x.kind = 'card' LIMIT 1;
  IF v_card IS NOT NULL AND jsonb_array_length(v_lines) > 0 THEN
    SELECT jsonb_agg(CASE WHEN l->>'kind' = 'card' THEN jsonb_set(l, '{account_id}', to_jsonb(v_card)) ELSE l END ORDER BY n)
      INTO v_lines FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS t(l, n);
  END IF;
  v_same := jsonb_array_length(v_built->'missing') = 0
    AND CASE WHEN v_entry IS NULL THEN jsonb_array_length(v_lines) = 0 ELSE v_lines = v_day.posted_lines END;

  IF v_same THEN
    v_status := CASE WHEN v_entry IS NULL THEN 'empty' ELSE 'posted' END;
  ELSIF v_is_on IS NULL AND EXISTS (
    SELECT 1 FROM unified_sales us WHERE us.restaurant_id = p_restaurant_id AND us.sale_date = p_sale_date
      AND us.pos_system <> p_pos_source AND (v_settings.sources->>us.pos_system)::boolean IS NOT FALSE) THEN
    v_status  := 'waiting_source';
    v_message := 'Two registers have sales on this day. Choose which one goes in the books';
  ELSIF v_is_on IS NOT FALSE AND EXISTS (SELECT 1 FROM unified_sales us WHERE us.restaurant_id = p_restaurant_id
                  AND us.sale_date = p_sale_date AND us.pos_system = p_pos_source AND us.unaccepted_by IS NOT NULL) THEN
    v_status  := 'waiting_acceptance';
    v_message := 'A person who cannot edit transactions added sales to this day';
  ELSIF jsonb_array_length(v_built->'missing') > 0 THEN
    v_status  := 'waiting_setup';
    v_message := 'Choose these: ' || (SELECT string_agg(m, ', ' ORDER BY m) FROM jsonb_array_elements_text(v_built->'missing') m)
      || COALESCE('. These accounts are not active: ' || (
        SELECT string_agg(DISTINCT a.account_name, ', ') FROM ledger_account_roles lr JOIN chart_of_accounts a ON a.id = lr.account_id
        WHERE lr.restaurant_id = p_restaurant_id AND NOT a.is_active AND lr.role IN (SELECT role FROM sales_posting_roles())), '');
  ELSE
    -- The shared period lock stays until commit when the month is open.
    BEGIN
      PERFORM ledger_assert_open_date(p_restaurant_id, p_sale_date);
      v_open := true;
    EXCEPTION WHEN SQLSTATE 'LG002' THEN
      v_open := false;
    END;

    IF NOT v_open THEN
      v_status  := 'waiting_closed_month';
      v_message := 'The sales changed after the month closed';
    -- The period lock above stops a reconciliation that finishes now.
    ELSIF ledger_entry_is_reconciled(v_entry) THEN
      v_status  := 'waiting_reconciled';
      v_message := 'This day changed, but a bank reconciliation uses its entry. Undo the reconciliation first';
    ELSIF jsonb_array_length(v_lines) = 0 THEN
      PERFORM reverse_journal_entry(v_entry, 'The day has no sales now', NULL, p_source, true);
      v_status := 'empty';
      v_entry  := NULL;
    ELSIF abs(v_diff) > v_settings.difference_limit AND v_day.approved_difference IS DISTINCT FROM v_diff THEN
      v_status  := 'waiting_difference';
      v_message := 'The payments and the sales do not agree';
    ELSE
      v_result := replace_journal_entry(
        p_restaurant_id, p_sale_date, 'Register sales ' || p_sale_date || ' (' || p_pos_source || ')', v_lines,
        'pos_sales_day', NULL, p_sale_date || ':' || p_pos_source, p_source, 'standard',
        'The register sales changed', true);
      v_status := 'posted';
      v_entry  := (v_result->>'journal_entry_id')::uuid;
    END IF;
  END IF;

  IF v_status IN ('posted', 'empty') AND NOT v_same THEN
    SELECT COALESCE(array_agg(DISTINCT a), '{}') INTO v_accounts FROM (
      SELECT (l->>'account_id')::uuid AS a FROM jsonb_array_elements(v_lines || COALESCE(v_day.posted_lines, '[]')) l) x;
  END IF;

  IF v_status = 'empty' AND NOT v_is_on THEN
    v_status  := 'not_selected';
    v_message := 'You turned this register off';
  END IF;

  -- The expected deposit of this day can change too (model: MarkDue). A deposit that
  -- paid this day must read it again, also when its rule does not exist now.
  IF v_status IN ('posted', 'empty', 'not_selected') AND NOT v_same AND (EXISTS (
    SELECT 1 FROM deposit_match_rules r WHERE r.restaurant_id = p_restaurant_id AND r.pos_source = p_pos_source AND r.active)
    OR EXISTS (SELECT 1 FROM card_deposit_paid_days d WHERE d.restaurant_id = p_restaurant_id AND d.pos_source = p_pos_source
                 AND d.sale_date >= p_sale_date AND d.parts @> jsonb_build_array(jsonb_build_object('d', p_sale_date)))) THEN
    INSERT INTO deposit_match_due (restaurant_id, sale_date) VALUES (p_restaurant_id, p_sale_date);
  END IF;

  v_totals := v_built->'totals';
  UPDATE pos_sales_days SET
    status = v_status, message = v_message, difference = v_diff, totals = v_totals,
    register_total = round(pos_sales_day_register_total(p_restaurant_id, p_sale_date, p_pos_source), 2),
    -- The same parts as the register total. Discounts are positive in totals.
    our_total = (SELECT COALESCE(sum(CASE WHEN k = 'discount' THEN -v::numeric ELSE v::numeric END), 0)
      FROM jsonb_each_text(v_totals) AS t(k, v)
      WHERE k IN ('sale', 'gift_card_sold', 'fee', 'delivery_markup', 'driver_tip', 'service_charge', 'tax', 'discount')
         OR (k = 'tip' AND p_pos_source = 'square')),
    posted_lines = CASE WHEN v_status = 'posted' THEN v_lines WHEN v_status IN ('empty', 'not_selected') THEN NULL ELSE posted_lines END,
    journal_entry_id = v_entry, setup_version = v_settings.setup_version,
    last_attempt_at = clock_timestamp(), updated_at = now()
  WHERE restaurant_id = p_restaurant_id AND sale_date = p_sale_date AND pos_source = p_pos_source;

  RETURN jsonb_build_object('status', v_status, 'message', v_message, 'difference', v_diff,
                            'journal_entry_id', v_entry, 'accounts', to_jsonb(v_accounts));
END $$;

-- The last sales day that is complete: 6 hours after local midnight. The added
-- microsecond stops bank_txn_entry_day from a date-only reading of the time.
CREATE FUNCTION public.last_complete_sales_day(p_timezone text)
RETURNS date LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bank_txn_entry_day(date_trunc('second', now()) - interval '6 hours' + interval '1 microsecond', p_timezone) - 1;
$$;

-- The cron job. It posts the due days and returns the number of days that it read.
CREATE FUNCTION public.post_due_pos_sales_days(p_limit integer DEFAULT 200)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_due      record;
  v_days     jsonb := '[]';
  v_locked   jsonb := '[]';
  v_result   jsonb;
  v_accounts uuid[] := '{}';
  v_count    integer := 0;
  v_started  timestamptz := clock_timestamp();
BEGIN
  FOR v_due IN
    WITH due AS (
      SELECT c.restaurant_id, c.sale_date, c.pos_source
      FROM pos_sales_day_changes c
      GROUP BY 1, 2, 3
      -- Wait until the register sync is quiet, with a maximum of 2 hours.
      HAVING max(c.created_at) < now() - interval '10 minutes' OR min(c.created_at) < now() - interval '2 hours'
      UNION
      SELECT d.restaurant_id, d.sale_date, d.pos_source
      FROM pos_sales_days d JOIN sales_posting_settings s ON s.restaurant_id = d.restaurant_id
      WHERE (d.status IN ('waiting_source', 'waiting_setup', 'waiting_difference') AND d.setup_version IS DISTINCT FROM s.setup_version)
         -- A failed retry of a waiting day has no queue row. Try it again each hour.
         OR (d.status = 'error' AND d.last_attempt_at < now() - interval '1 hour')
         OR (d.status = 'waiting_reconciled' AND NOT ledger_entry_is_reconciled(d.journal_entry_id))
         OR (d.status = 'waiting_closed_month' AND NOT EXISTS (
              SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = d.restaurant_id AND f.is_closed
                AND d.sale_date BETWEEN f.period_start AND f.period_end))
    )
    SELECT due.*, row_number() OVER (PARTITION BY due.restaurant_id
             ORDER BY d.last_attempt_at NULLS FIRST, due.sale_date DESC, due.pos_source) AS turn
    FROM due
    JOIN sales_posting_settings s ON s.restaurant_id = due.restaurant_id AND due.sale_date >= s.start_date
    JOIN restaurants r ON r.id = due.restaurant_id
    LEFT JOIN pos_sales_days d ON d.restaurant_id = due.restaurant_id AND d.sale_date = due.sale_date
      AND d.pos_source = due.pos_source
    WHERE due.sale_date <= last_complete_sales_day(r.timezone)
    -- The restaurants take turns. A new restaurant with many days cannot block the
    -- others, and a day with an error goes to the end of its own list.
    ORDER BY turn, due.restaurant_id
    LIMIT p_limit
  LOOP
    v_days := v_days || jsonb_build_object('r', v_due.restaurant_id, 'd', v_due.sale_date, 's', v_due.pos_source, 'n', jsonb_array_length(v_days));
  END LOOP;

  -- Lock all source rows before the first post (CONTRACTS.md, "Batches"). The order
  -- is the same as in post_pos_sales_days: a new day also waits for a second insert.
  FOR v_due IN
    SELECT x.r AS restaurant_id, x.d AS sale_date, x.s AS pos_source, x.n
    FROM jsonb_to_recordset(v_days) AS x(r uuid, d date, s text, n int) ORDER BY x.r, x.d, x.s
  LOOP
    INSERT INTO pos_sales_days (restaurant_id, sale_date, pos_source, status)
    VALUES (v_due.restaurant_id, v_due.sale_date, v_due.pos_source, 'new') ON CONFLICT DO NOTHING;
    PERFORM 1 FROM pos_sales_days
    WHERE restaurant_id = v_due.restaurant_id AND sale_date = v_due.sale_date AND pos_source = v_due.pos_source
    FOR UPDATE SKIP LOCKED;
    IF FOUND THEN
      v_locked := v_locked || jsonb_build_object('r', v_due.restaurant_id, 'd', v_due.sale_date, 's', v_due.pos_source, 'n', v_due.n);
    END IF;
  END LOOP;

  FOR v_due IN
    SELECT (x->>'r')::uuid AS restaurant_id, (x->>'d')::date AS sale_date, x->>'s' AS pos_source
    FROM jsonb_array_elements(v_locked) AS l(x) ORDER BY (x->>'n')::int
  LOOP
    -- A user action waits for these locks, and the API stops after 8 seconds.
    EXIT WHEN clock_timestamp() - v_started > interval '5 seconds';
    v_count := v_count + 1;
    BEGIN
      v_result := _post_pos_sales_day(v_due.restaurant_id, v_due.sale_date, v_due.pos_source, 'system');
      v_accounts := v_accounts || ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_result->'accounts', '[]'))::uuid);
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      -- The queue rows come back with the rollback of this block.
      RAISE WARNING 'post_due_pos_sales_days: % % %: %', v_due.restaurant_id, v_due.sale_date, v_due.pos_source, SQLERRM;
      UPDATE pos_sales_days SET status = 'error', message = SQLERRM, last_attempt_at = clock_timestamp(), updated_at = now()
      WHERE restaurant_id = v_due.restaurant_id AND sale_date = v_due.sale_date AND pos_source = v_due.pos_source;
    END;
  END LOOP;

  IF cardinality(v_accounts) > 0 THEN
    PERFORM ledger_refresh_balances(ARRAY(SELECT DISTINCT unnest(v_accounts)));
  END IF;
  RETURN v_count;
END $$;

-- ---------------------------------------------------------------------------
-- 5. User actions
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.post_pos_sales_days(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (sale_date date, pos_source text, status text, message text, difference numeric)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_last     date;
  v_start    date;
  v_day      record;
  v_result   jsonb;
  v_accounts uuid[] := '{}';
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_start IS NULL OR p_end IS NULL OR p_end - p_start > 31 THEN
    RAISE EXCEPTION 'Choose a maximum of 32 days';
  END IF;
  SELECT s.start_date, last_complete_sales_day(r.timezone) INTO v_start, v_last
  FROM sales_posting_settings s JOIN restaurants r ON r.id = s.restaurant_id
  WHERE s.restaurant_id = p_restaurant_id;

  FOR v_day IN
    SELECT us.sale_date AS d, us.pos_system AS s FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date BETWEEN GREATEST(p_start, v_start) AND LEAST(p_end, v_last)
    UNION
    SELECT c.sale_date, c.pos_source FROM pos_sales_day_changes c
    WHERE c.restaurant_id = p_restaurant_id
      AND c.sale_date BETWEEN GREATEST(p_start, v_start) AND LEAST(p_end, v_last)
    ORDER BY 1, 2
  LOOP
    INSERT INTO pos_sales_days (restaurant_id, sale_date, pos_source, status)
    VALUES (p_restaurant_id, v_day.d, v_day.s, 'new') ON CONFLICT DO NOTHING;
  END LOOP;
  -- Lock all source rows, in one order, before the first post.
  PERFORM 1 FROM pos_sales_days d
  WHERE d.restaurant_id = p_restaurant_id AND d.sale_date BETWEEN GREATEST(p_start, v_start) AND LEAST(p_end, v_last)
  ORDER BY d.sale_date, d.pos_source FOR UPDATE;

  FOR v_day IN
    SELECT d.sale_date AS d, d.pos_source AS s FROM pos_sales_days d
    WHERE d.restaurant_id = p_restaurant_id AND d.sale_date BETWEEN GREATEST(p_start, v_start) AND LEAST(p_end, v_last)
    ORDER BY 1, 2
  LOOP
    BEGIN
      v_result := _post_pos_sales_day(p_restaurant_id, v_day.d, v_day.s, 'user');
      v_accounts := v_accounts || ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_result->'accounts', '[]'))::uuid);
    EXCEPTION WHEN OTHERS THEN
      -- One bad day does not stop the others.
      v_result := jsonb_build_object('status', 'error', 'message', SQLERRM);
      UPDATE pos_sales_days d SET status = 'error', message = SQLERRM, last_attempt_at = clock_timestamp(), updated_at = now()
      WHERE d.restaurant_id = p_restaurant_id AND d.sale_date = v_day.d AND d.pos_source = v_day.s;
    END;
    sale_date := v_day.d; pos_source := v_day.s; status := v_result->>'status';
    message := v_result->>'message'; difference := (v_result->>'difference')::numeric;
    RETURN NEXT;
  END LOOP;

  IF cardinality(v_accounts) > 0 THEN
    PERFORM ledger_refresh_balances(ARRAY(SELECT DISTINCT unnest(v_accounts)));
  END IF;
END $$;

-- p_difference is the amount that the person saw. A different amount is refused.
CREATE FUNCTION public.approve_pos_sales_day(
  p_restaurant_id uuid, p_sale_date date, p_pos_source text, p_difference numeric)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_day    pos_sales_days%ROWTYPE;
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  SELECT * INTO v_day FROM pos_sales_days
  WHERE restaurant_id = p_restaurant_id AND sale_date = p_sale_date AND pos_source = p_pos_source FOR UPDATE;
  IF v_day.status IS DISTINCT FROM 'waiting_difference' OR v_day.difference IS DISTINCT FROM p_difference THEN
    RAISE EXCEPTION 'The difference of this day changed. Read it again';
  END IF;
  UPDATE pos_sales_days
  SET approved_difference = p_difference, approved_by = auth.uid(), approved_at = now()
  WHERE restaurant_id = p_restaurant_id AND sale_date = p_sale_date AND pos_source = p_pos_source;
  PERFORM log_ledger_event(p_restaurant_id, 'difference_approved', 'pos_sales_day', NULL, NULL,
    jsonb_build_object('sale_date', p_sale_date, 'pos_source', p_pos_source, 'difference', p_difference));

  v_result := _post_pos_sales_day(p_restaurant_id, p_sale_date, p_pos_source, 'user');
  PERFORM ledger_refresh_balances(ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_result->'accounts', '[]'))::uuid));
  RETURN v_result - 'accounts';
END $$;

-- Accept the sales that a chef added to one day, and post the day.
CREATE FUNCTION public.accept_added_sales(p_restaurant_id uuid, p_sale_date date, p_pos_source text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rows   jsonb;
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  PERFORM 1 FROM pos_sales_days
  WHERE restaurant_id = p_restaurant_id AND sale_date = p_sale_date AND pos_source = p_pos_source FOR UPDATE;
  WITH accepted AS (
    UPDATE unified_sales us SET unaccepted_by = NULL
    FROM (SELECT id, unaccepted_by FROM unified_sales WHERE restaurant_id = p_restaurant_id
            AND sale_date = p_sale_date AND pos_system = p_pos_source AND unaccepted_by IS NOT NULL) old
    WHERE us.id = old.id
    RETURNING us.id, us.item_name, us.total_price, old.unaccepted_by
  )
  SELECT jsonb_agg(jsonb_build_object('id', id, 'item', item_name, 'amount', total_price, 'added_by', unaccepted_by))
    INTO v_rows FROM accepted;
  PERFORM log_ledger_event(p_restaurant_id, 'added_sales_accepted', 'pos_sales_day', NULL, NULL,
    jsonb_build_object('sale_date', p_sale_date, 'pos_source', p_pos_source, 'sales', v_rows));

  v_result := _post_pos_sales_day(p_restaurant_id, p_sale_date, p_pos_source, 'user');
  PERFORM ledger_refresh_balances(ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_result->'accounts', '[]'))::uuid));
  RETURN v_result - 'accounts';
END $$;

-- The days of the deposits that wait with these statuses go in the match queue. The
-- queue is append only, so a save never waits for a deposit row, and no deadlock is
-- possible with a refresh or a post.
CREATE FUNCTION public.queue_deposit_days(p_restaurant_id uuid, p_statuses text[])
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  INSERT INTO deposit_match_due (restaurant_id, sale_date)
  SELECT DISTINCT p_restaurant_id, i.business_date
  FROM card_deposit_postings p
  JOIN deposit_match_links l ON l.bank_transaction_id = p.bank_transaction_id
  JOIN deposit_match_items i ON i.id = l.item_id
  WHERE p.restaurant_id = p_restaurant_id AND p.status = ANY (p_statuses);
$$;
REVOKE ALL ON FUNCTION public.queue_deposit_days(uuid, text[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.save_sales_posting_settings(
  p_restaurant_id uuid, p_start_date date, p_difference_limit numeric DEFAULT 5.00)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_old  date;
  v_tips uuid;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  -- The settings start entries, so the person must also be able to post.
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_start_date IS NULL OR COALESCE(p_difference_limit, -1) < 0 THEN
    RAISE EXCEPTION 'Give a start date and a limit of zero or more';
  END IF;
  -- Wait for each open register sync (model: UseSetupLock).
  -- New syncs queue behind this lock, so give up after 3 seconds.
  BEGIN
    PERFORM set_config('lock_timeout', '3s', true);
    PERFORM pg_advisory_xact_lock(hashtextextended('sales_posting_setup:' || p_restaurant_id, 0));
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'The register sync is busy. Try again in one minute';
  END;
  SELECT start_date INTO v_old FROM sales_posting_settings WHERE restaurant_id = p_restaurant_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM pos_sales_days
             WHERE restaurant_id = p_restaurant_id AND sale_date < p_start_date AND journal_entry_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A day before this start date already has an entry. Choose an earlier date';
  END IF;

  -- A later start date leaves out the days that never posted.
  DELETE FROM pos_sales_days WHERE restaurant_id = p_restaurant_id AND sale_date < p_start_date;

  INSERT INTO sales_posting_settings (restaurant_id, start_date, difference_limit, updated_by)
  VALUES (p_restaurant_id, p_start_date, p_difference_limit, auth.uid())
  ON CONFLICT (restaurant_id) DO UPDATE SET
    start_date = EXCLUDED.start_date, difference_limit = EXCLUDED.difference_limit,
    setup_version = sales_posting_settings.setup_version + 1, updated_at = now(), updated_by = auth.uid();

  INSERT INTO pos_sales_day_changes (restaurant_id, sale_date, pos_source)
  SELECT DISTINCT p_restaurant_id, us.sale_date, us.pos_system
  FROM unified_sales us
  WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= p_start_date
    AND (v_old IS NULL OR us.sale_date < v_old);

  -- Payroll also reads this role, and stops without it (LG007). Use the account that
  -- the name suggests, or add one. The owner can change it on the Accounts tab.
  IF v_old IS NULL AND sales_role_account(p_restaurant_id, 'tips_payable') IS NULL THEN
    SELECT s.suggested_account_id INTO v_tips FROM suggest_sales_posting_accounts(p_restaurant_id) s WHERE s.role = 'tips_payable';
    IF v_tips IS NULL THEN
      PERFORM add_sales_posting_account(p_restaurant_id, 'tips_payable');
    ELSE
      PERFORM save_sales_posting_account(p_restaurant_id, 'tips_payable', '', v_tips);
    END IF;
  END IF;

  PERFORM queue_deposit_days(p_restaurant_id, ARRAY['before_start', 'crosses_start']);

  PERFORM log_ledger_event(p_restaurant_id, 'settings_changed', 'sales_posting_settings', NULL,
    CASE WHEN v_old IS NOT NULL THEN jsonb_build_object('start_date', v_old) END,
    jsonb_build_object('start_date', p_start_date, 'difference_limit', p_difference_limit));
END $$;

-- The owner selects if one register goes in the books. Two registers can send the
-- same sales, for example a register and its card processor.
CREATE FUNCTION public.save_sales_posting_source(p_restaurant_id uuid, p_pos_source text, p_is_on boolean)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_old jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_is_on IS NULL OR COALESCE(p_pos_source, '') = '' THEN
    RAISE EXCEPTION 'Give a register and a choice';
  END IF;
  SELECT sources INTO v_old FROM sales_posting_settings WHERE restaurant_id = p_restaurant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Start sales posting first';
  END IF;
  -- The new version makes each waiting day due. The queue makes the other days due.
  UPDATE sales_posting_settings
  SET sources = sources || jsonb_build_object(p_pos_source, p_is_on), setup_version = setup_version + 1,
      updated_at = now(), updated_by = auth.uid()
  WHERE restaurant_id = p_restaurant_id;
  INSERT INTO pos_sales_day_changes (restaurant_id, sale_date, pos_source)
  -- The sales, not only the day rows: a poster can have a day row that is not committed.
  SELECT restaurant_id, sale_date, pos_source FROM pos_sales_days
  WHERE restaurant_id = p_restaurant_id AND pos_source = p_pos_source
  UNION
  SELECT us.restaurant_id, us.sale_date, us.pos_system FROM unified_sales us
  JOIN sales_posting_settings s ON s.restaurant_id = us.restaurant_id AND us.sale_date >= s.start_date
  WHERE us.restaurant_id = p_restaurant_id AND us.pos_system = p_pos_source;
  PERFORM queue_deposit_days(p_restaurant_id, ARRAY['source_off']);
  PERFORM log_ledger_event(p_restaurant_id, 'settings_changed', 'sales_posting_settings', NULL,
    jsonb_build_object('sources', v_old), jsonb_build_object('sources', v_old || jsonb_build_object(p_pos_source, p_is_on)));
END $$;

-- Each register with sales from the start date. is_on is NULL without a choice.
-- shared_days counts the days on which a different register also has sales.
CREATE FUNCTION public.get_sales_posting_sources(p_restaurant_id uuid)
RETURNS TABLE (pos_source text, is_on boolean, days integer, shared_days integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH sold AS (
    SELECT us.pos_system AS src, us.sale_date AS d, s.sources
    FROM sales_posting_settings s
    JOIN unified_sales us ON us.restaurant_id = s.restaurant_id AND us.sale_date >= GREATEST(s.start_date, CURRENT_DATE - 365)
    WHERE s.restaurant_id = p_restaurant_id
    GROUP BY 1, 2, 3
  )
  SELECT x.src, (x.sources->>x.src)::boolean, count(*)::int, (count(*) FILTER (WHERE x.n > 1))::int
  FROM (SELECT sold.*, count(*) OVER (PARTITION BY sold.d) AS n FROM sold) x
  GROUP BY x.src, x.sources ORDER BY x.src;
END $$;

CREATE FUNCTION public.save_sales_posting_account(
  p_restaurant_id uuid, p_role text, p_qualifier text, p_account_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_account chart_of_accounts%ROWTYPE;
  v_types   text[];
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  v_types := sales_role_allowed_types(p_role, COALESCE(p_qualifier, ''));
  IF v_types IS NULL THEN
    RAISE EXCEPTION 'The role % is not a sales role', p_role;
  END IF;
  IF p_account_id IS NULL THEN
    DELETE FROM ledger_account_roles
    WHERE restaurant_id = p_restaurant_id AND role = p_role AND qualifier = COALESCE(p_qualifier, '');
    RETURN;
  END IF;
  SELECT * INTO v_account FROM chart_of_accounts
  WHERE id = p_account_id AND restaurant_id = p_restaurant_id AND is_active;
  IF v_account.id IS NULL THEN
    RAISE EXCEPTION 'Category not found or inactive' USING ERRCODE = 'LG004';
  END IF;
  IF NOT v_account.account_type::text = ANY (v_types) THEN
    RAISE EXCEPTION 'This account must be of type %', array_to_string(v_types, ' or ');
  END IF;
  IF is_gift_redemption_account(v_account.account_name, v_account.account_type::text) THEN
    RAISE EXCEPTION 'A redeemed gift card is a payment, not a sale. Choose a different account';
  END IF;
  INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id, updated_by)
  VALUES (p_restaurant_id, p_role, COALESCE(p_qualifier, ''), p_account_id, auth.uid())
  ON CONFLICT (restaurant_id, role, qualifier) DO UPDATE
    SET account_id = EXCLUDED.account_id, updated_at = now(), updated_by = EXCLUDED.updated_by;
END $$;

-- Make the suggested account when the chart does not have it, and set the role.
CREATE FUNCTION public.add_sales_posting_account(p_restaurant_id uuid, p_role text, p_qualifier text DEFAULT '')
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_role record;
  v_code integer;
  v_id   uuid;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  SELECT * INTO v_role FROM sales_posting_roles() s WHERE s.role = p_role AND s.qualifier = COALESCE(p_qualifier, '');
  IF v_role.role IS NULL THEN
    RAISE EXCEPTION 'The role % has no default account', p_role;
  END IF;
  -- The first free number. The unique key stops a second caller.
  SELECT min(n) INTO v_code FROM generate_series(v_role.default_code, v_role.default_code + 200) n
  WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts a WHERE a.restaurant_id = p_restaurant_id AND a.account_code = n::text);
  INSERT INTO chart_of_accounts (restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
  VALUES (p_restaurant_id, v_code::text, v_role.default_name,
          v_role.allowed_types[1]::account_type_enum,
          v_role.default_subtype::account_subtype_enum,
          CASE WHEN v_role.allowed_types[1] IN ('asset', 'expense') OR p_role IN ('discounts', 'refunds')
               THEN 'debit' ELSE 'credit' END)
  RETURNING id INTO v_id;
  PERFORM save_sales_posting_account(p_restaurant_id, p_role, COALESCE(p_qualifier, ''), v_id);
  RETURN v_id;
END $$;

CREATE FUNCTION public.save_pos_tender_kind(
  p_restaurant_id uuid, p_pos_source text, p_tender_name text, p_kind text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  IF p_kind IS NULL THEN
    DELETE FROM pos_tender_kinds
    WHERE restaurant_id = p_restaurant_id AND pos_source = p_pos_source AND tender_name = COALESCE(p_tender_name, '');
    RETURN;
  END IF;
  INSERT INTO pos_tender_kinds (restaurant_id, pos_source, tender_name, kind)
  VALUES (p_restaurant_id, p_pos_source, COALESCE(p_tender_name, ''), p_kind)
  ON CONFLICT (restaurant_id, pos_source, tender_name) DO UPDATE SET kind = EXCLUDED.kind, updated_at = now();
END $$;

-- Each role and each register category of the last 90 days, with the account
-- that is set and the account that the names suggest.
CREATE FUNCTION public.suggest_sales_posting_accounts(p_restaurant_id uuid)
RETURNS TABLE (sort_order int, role text, qualifier text, label text, allowed_types text[],
               account_id uuid, suggested_account_id uuid, can_add boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:chart_of_accounts');
  RETURN QUERY
  WITH wanted AS (
    SELECT s.sort_order, s.role, s.qualifier, s.label, s.allowed_types, s.name_pattern, NULL::text AS subtype, true AS can_add
    FROM sales_posting_roles() s
    UNION ALL
    SELECT 100, 'sales', c.pos_category, c.pos_category, sales_role_allowed_types('sales', c.pos_category),
      CASE WHEN c.pos_category ~* 'gift' THEN 'gift' END,
      CASE WHEN c.pos_category ~* '(alcohol|beer|wine|liquor|cocktail)' THEN 'alcohol_sales'
           WHEN c.pos_category ~* '(beverage|drink|soda|coffee)' THEN 'beverage_sales'
           WHEN c.pos_category ~* 'cater' THEN 'catering_income' END, false
    FROM (SELECT DISTINCT us.pos_category FROM unified_sales us
          WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= CURRENT_DATE - 90
            AND us.pos_category <> '' AND us.adjustment_type IS NULL) c
  )
  SELECT w.sort_order, w.role, w.qualifier, w.label, w.allowed_types, r.account_id,
    (SELECT a.id FROM chart_of_accounts a
     WHERE a.restaurant_id = p_restaurant_id AND a.is_active AND a.account_type::text = ANY (w.allowed_types)
       AND (a.account_name ~* w.name_pattern OR a.account_subtype::text = w.subtype)
       AND NOT is_gift_redemption_account(a.account_name, a.account_type::text)
     ORDER BY a.account_code LIMIT 1),
    w.can_add
  FROM wanted w
  LEFT JOIN ledger_account_roles r ON r.restaurant_id = p_restaurant_id AND r.role = w.role AND r.qualifier = w.qualifier
  ORDER BY w.sort_order, w.label;
END $$;

-- The payment names of the last 35 days, with their kind.
CREATE FUNCTION public.get_pos_tender_names(p_restaurant_id uuid)
RETURNS TABLE (pos_source text, tender_name text, kind text, is_default boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH days AS (
    SELECT DISTINCT us.pos_system AS src, us.sale_date AS d FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= CURRENT_DATE - 35
  ),
  names AS (
    SELECT DISTINCT days.src, COALESCE(t.tender_name, '') AS tender
    FROM (SELECT src FROM days GROUP BY src) s
    JOIN days ON days.src = s.src
    LEFT JOIN LATERAL pos_sales_day_tenders(p_restaurant_id, days.d, days.src) t ON true
  )
  SELECT n.src, n.tender, COALESCE(k.kind, default_pos_tender_kind(n.tender)), k.kind IS NULL
  FROM names n
  LEFT JOIN pos_tender_kinds k ON k.restaurant_id = p_restaurant_id AND k.pos_source = n.src AND k.tender_name = n.tender
  -- The empty name matters only when the register sends no payments at all.
  WHERE n.tender <> '' OR NOT EXISTS (SELECT 1 FROM names m WHERE m.src = n.src AND m.tender <> '')
  ORDER BY 1, 2;
END $$;

-- p_confirm => false is a preview. It changes nothing. The confirm needs the
-- preview_token of the preview. After a change of the data it raises LG043.
CREATE FUNCTION public.retire_gift_card_redemption_account(
  p_restaurant_id uuid, p_confirm boolean DEFAULT false, p_preview_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids    uuid[];
  v_token  text;
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  SELECT array_agg(id) INTO v_ids FROM chart_of_accounts
  WHERE restaurant_id = p_restaurant_id AND is_active AND is_gift_redemption_account(account_name, account_type::text);
  v_result := jsonb_build_object(
    'accounts', COALESCE(cardinality(v_ids), 0),
    'ledger_lines', (SELECT count(*) FROM journal_entry_lines WHERE account_id = ANY (v_ids)),
    'ledger_balance', (SELECT COALESCE(sum(credit_amount - debit_amount), 0) FROM journal_entry_lines WHERE account_id = ANY (v_ids)),
    'categorized_sales', (SELECT count(*) FROM unified_sales WHERE restaurant_id = p_restaurant_id AND category_id = ANY (v_ids)),
    'sales_total', (SELECT COALESCE(sum(total_price), 0) FROM unified_sales WHERE restaurant_id = p_restaurant_id AND category_id = ANY (v_ids)),
    'bank_total', (SELECT COALESCE(sum(amount), 0) FROM bank_transactions WHERE restaurant_id = p_restaurant_id AND category_id = ANY (v_ids)),
    'categorized_bank_lines', (SELECT count(*) FROM bank_transactions WHERE restaurant_id = p_restaurant_id AND category_id = ANY (v_ids)));
  v_token := md5(concat_ws('|', p_restaurant_id, v_ids, v_result));
  IF p_confirm AND p_preview_token IS DISTINCT FROM v_token THEN
    RAISE EXCEPTION 'The data changed after the preview, or there was no preview. Look at the preview again'
      USING ERRCODE = 'LG043';
  END IF;
  v_result := v_result || jsonb_build_object('preview_token', v_token, 'changed', COALESCE(p_confirm, false) AND v_ids IS NOT NULL);
  IF p_confirm AND v_ids IS NOT NULL THEN
    UPDATE chart_of_accounts SET is_active = false, updated_at = now() WHERE id = ANY (v_ids);
    PERFORM log_ledger_event(p_restaurant_id, 'account_retired', 'chart_of_accounts', v_ids[1], NULL, v_result);
  END IF;
  RETURN v_result;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Grants and the cron job
-- ---------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
             'default_pos_tender_kind', 'is_gift_card_item', 'is_gift_redemption_account', 'sales_posting_roles',
             'sales_role_account', 'sales_role_allowed_types', 'square_day_refunds', 'is_delivery_markup_item', 'pos_sales_day_register_total', 'pos_sales_day_facts', 'pos_sales_day_tenders', 'build_pos_sales_day_lines',
             'ledger_entry_is_reconciled', '_post_pos_sales_day', 'last_complete_sales_day', 'post_due_pos_sales_days', 'post_pos_sales_days',
             'approve_pos_sales_day', 'accept_added_sales', 'save_sales_posting_settings', 'save_sales_posting_account',
             'add_sales_posting_account', 'save_pos_tender_kind', 'suggest_sales_posting_accounts',
             'save_sales_posting_source', 'get_sales_posting_sources', 'get_pos_tender_names', 'retire_gift_card_redemption_account')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('post_pos_sales_days', 'approve_pos_sales_day', 'accept_added_sales', 'save_sales_posting_settings',
                     'save_sales_posting_account', 'add_sales_posting_account', 'save_pos_tender_kind',
                     'save_sales_posting_source', 'get_sales_posting_sources',
                     'suggest_sales_posting_accounts', 'get_pos_tender_names', 'retire_gift_card_redemption_account') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

SELECT cron.schedule('post-pos-sales-days', '3-59/10 * * * *', 'SELECT public.post_due_pos_sales_days()');
