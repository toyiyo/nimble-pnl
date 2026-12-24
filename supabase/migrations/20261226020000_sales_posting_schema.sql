-- Daily sales posting: tables and change detection.
-- Design: docs/accounting/packages/02-sales.md. Model: specs/tla/ledger-sales-day.

-- No row means that the feature is off for the restaurant.
CREATE TABLE public.sales_posting_settings (
  restaurant_id    uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  start_date       date NOT NULL,
  difference_limit numeric(12,2) NOT NULL DEFAULT 5.00 CHECK (difference_limit >= 0),
  setup_version    bigint NOT NULL DEFAULT 1,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid
);
COMMENT ON COLUMN public.sales_posting_settings.setup_version IS
  'Goes up on each change of the accounts or the settings. A day that waits is due again when it saw an older version.';

CREATE TABLE public.pos_tender_kinds (
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  pos_source    text NOT NULL,
  tender_name   text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('card', 'cash', 'delivery', 'gift_card', 'discount')),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, pos_source, tender_name)
);
COMMENT ON TABLE public.pos_tender_kinds IS
  'The kind of each register payment name. An empty tender_name is the kind for a register that sends no payments.';

-- The queue is append only, so a register sync never waits for the ledger.
-- No foreign key: a restaurant delete also fires the triggers below.
CREATE TABLE public.pos_sales_day_changes (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  restaurant_id uuid NOT NULL,
  sale_date     date NOT NULL,
  pos_source    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_pos_sales_day_changes_day
  ON public.pos_sales_day_changes (restaurant_id, sale_date, pos_source);

CREATE TABLE public.pos_sales_days (
  restaurant_id       uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  sale_date           date NOT NULL,
  pos_source          text NOT NULL,
  status              text NOT NULL CHECK (status IN
    ('new', 'posted', 'empty', 'waiting_setup', 'waiting_difference', 'waiting_closed_month', 'error')),
  message             text,
  difference          numeric(14,2) NOT NULL DEFAULT 0,
  totals              jsonb NOT NULL DEFAULT '{}'::jsonb,
  posted_lines        jsonb,
  -- SET NULL: a restaurant delete removes the entry and this row in any order.
  journal_entry_id    uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  setup_version       bigint,
  approved_difference numeric(14,2),
  approved_by         uuid,
  approved_at         timestamptz,
  last_attempt_at     timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, sale_date, pos_source)
);
CREATE INDEX idx_pos_sales_days_open ON public.pos_sales_days (restaurant_id, sale_date)
  WHERE status LIKE 'waiting%';
CREATE INDEX idx_pos_sales_days_entry ON public.pos_sales_days (journal_entry_id);
COMMENT ON COLUMN public.pos_sales_days.difference IS
  'Payments, discounts and refunds minus sales, tax, tips and gift cards sold. Negative: money is missing.';

CREATE TABLE public.card_deposit_postings (
  bank_transaction_id uuid PRIMARY KEY REFERENCES public.bank_transactions(id) ON DELETE CASCADE,
  restaurant_id       uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  lines               jsonb NOT NULL,
  posted_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_card_deposit_postings_restaurant ON public.card_deposit_postings (restaurant_id);

ALTER TABLE public.sales_posting_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_tender_kinds       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_sales_day_changes  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_sales_days         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.card_deposit_postings  ENABLE ROW LEVEL SECURITY;

-- Clients read. Only the functions of this package write.
REVOKE ALL ON public.sales_posting_settings, public.pos_tender_kinds, public.pos_sales_day_changes,
  public.pos_sales_days, public.card_deposit_postings FROM anon, authenticated;
GRANT SELECT ON public.sales_posting_settings, public.pos_tender_kinds,
  public.pos_sales_days, public.card_deposit_postings TO authenticated;
CREATE POLICY "Members view sales posting settings" ON public.sales_posting_settings
  FOR SELECT TO authenticated USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view tender kinds" ON public.pos_tender_kinds
  FOR SELECT TO authenticated USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view sales days" ON public.pos_sales_days
  FOR SELECT TO authenticated USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view card deposit postings" ON public.card_deposit_postings
  FOR SELECT TO authenticated USING (public.user_has_capability(restaurant_id, 'view:transactions'));

-- ---------------------------------------------------------------------------
-- Change detection
-- ---------------------------------------------------------------------------

-- p_days: [{"r": restaurant, "d": date, "s": source}]. A new start date takes
-- this lock alone (save_sales_posting_settings), so it cannot run between the
-- read of the settings and the commit of the sync.
CREATE FUNCTION public.mark_pos_sales_days(p_days jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_days IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('sales_posting_setup:' || x.r, 0))
  FROM (SELECT DISTINCT r FROM jsonb_to_recordset(p_days) AS y(r uuid) WHERE r IS NOT NULL ORDER BY r) x;

  INSERT INTO pos_sales_day_changes (restaurant_id, sale_date, pos_source)
  SELECT DISTINCT x.r, x.d, x.s
  FROM jsonb_to_recordset(p_days) AS x(r uuid, d date, s text)
  JOIN sales_posting_settings sps ON sps.restaurant_id = x.r AND x.d >= sps.start_date;
END $$;

-- A register sync writes most rows again with the same values. Compare the
-- values that the entry uses, not synced_at.
CREATE FUNCTION public.mark_changed_unified_sales()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_days jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT jsonb_agg(DISTINCT jsonb_build_object('r', restaurant_id, 'd', sale_date, 's', pos_system)) INTO v_days
    FROM new_rows;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT jsonb_agg(DISTINCT jsonb_build_object('r', restaurant_id, 'd', sale_date, 's', pos_system)) INTO v_days
    FROM old_rows;
  ELSE
    SELECT jsonb_agg(DISTINCT x.day) INTO v_days
    FROM old_rows o
    JOIN new_rows n ON n.id = o.id
    CROSS JOIN LATERAL (VALUES
      (jsonb_build_object('r', o.restaurant_id, 'd', o.sale_date, 's', o.pos_system)),
      (jsonb_build_object('r', n.restaurant_id, 'd', n.sale_date, 's', n.pos_system))) AS x(day)
    WHERE (o.restaurant_id, o.pos_system, o.sale_date, o.item_type, o.adjustment_type, o.total_price, o.unit_price,
           o.quantity, o.category_id, o.item_name, o.pos_category, o.parent_sale_id, o.external_item_id)
       IS DISTINCT FROM
          (n.restaurant_id, n.pos_system, n.sale_date, n.item_type, n.adjustment_type, n.total_price, n.unit_price,
           n.quantity, n.category_id, n.item_name, n.pos_category, n.parent_sale_id, n.external_item_id);
  END IF;
  PERFORM mark_pos_sales_days(v_days);
  RETURN NULL;
END $$;

-- Square payments have no business date. Use the date of the order, because
-- the sales use it.
CREATE FUNCTION public.square_business_day(p_restaurant_id uuid, p_order_id text, p_created_at timestamptz)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(
    (SELECT o.service_date FROM square_orders o WHERE o.restaurant_id = p_restaurant_id AND o.order_id = p_order_id),
    (SELECT bank_txn_entry_day(p_created_at, r.timezone) FROM restaurants r WHERE r.id = p_restaurant_id));
$$;

-- TG_ARGV[0] is the register source.
CREATE FUNCTION public.mark_changed_pos_payments()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rows jsonb;
  v_days jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT jsonb_agg(to_jsonb(n)) INTO v_rows FROM new_rows n;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT jsonb_agg(to_jsonb(o)) INTO v_rows FROM old_rows o;
  ELSE
    SELECT jsonb_agg(x.row_data) INTO v_rows
    FROM old_rows o
    JOIN new_rows n ON n.id = o.id
    CROSS JOIN LATERAL (VALUES (to_jsonb(o)), (to_jsonb(n))) AS x(row_data)
    WHERE to_jsonb(o) - ARRAY['synced_at', 'updated_at'] IS DISTINCT FROM to_jsonb(n) - ARRAY['synced_at', 'updated_at'];
  END IF;
  IF v_rows IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_agg(DISTINCT jsonb_build_object('r', e->>'restaurant_id', 's', TG_ARGV[0], 'd',
    CASE TG_TABLE_NAME
      WHEN 'toast_payments'  THEN e->>'payment_date'
      WHEN 'revel_payments'  THEN e->>'payment_date'
      WHEN 'focus_payments'  THEN e->>'business_date'
      WHEN 'focus_orders'    THEN e->>'business_date'
      WHEN 'shift4_charges'  THEN e->>'service_date'
      WHEN 'shift4_refunds'  THEN e->>'service_date'
      WHEN 'square_payments' THEN
        square_business_day((e->>'restaurant_id')::uuid, e->>'order_id', (e->>'created_at')::timestamptz)::text
      WHEN 'square_refunds'  THEN
        square_business_day((e->>'restaurant_id')::uuid, NULL, (e->>'created_at')::timestamptz)::text
    END)) INTO v_days
  FROM jsonb_array_elements(v_rows) e;
  PERFORM mark_pos_sales_days(v_days);
  RETURN NULL;
END $$;

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('unified_sales',   'mark_changed_unified_sales()'),
      ('toast_payments',  'mark_changed_pos_payments(''toast'')'),
      ('focus_payments',  'mark_changed_pos_payments(''focus'')'),
      ('focus_orders',    'mark_changed_pos_payments(''focus'')'),
      ('square_payments', 'mark_changed_pos_payments(''square'')'),
      ('square_refunds',  'mark_changed_pos_payments(''square'')'),
      ('revel_payments',  'mark_changed_pos_payments(''revel'')'),
      ('shift4_charges',  'mark_changed_pos_payments(''shift4'')'),
      ('shift4_refunds',  'mark_changed_pos_payments(''shift4'')')) AS v(tbl, fn)
  LOOP
    EXECUTE format('CREATE TRIGGER pos_sales_day_change_insert AFTER INSERT ON public.%I
      REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%s', t.tbl, t.fn);
    EXECUTE format('CREATE TRIGGER pos_sales_day_change_update AFTER UPDATE ON public.%I
      REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%s', t.tbl, t.fn);
    EXECUTE format('CREATE TRIGGER pos_sales_day_change_delete AFTER DELETE ON public.%I
      REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%s', t.tbl, t.fn);
  END LOOP;
END $$;

-- An owner can also change ledger_account_roles directly.
CREATE FUNCTION public.bump_sales_setup_version()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  UPDATE sales_posting_settings SET setup_version = setup_version + 1
  WHERE restaurant_id = COALESCE(to_jsonb(NEW)->>'restaurant_id', to_jsonb(OLD)->>'restaurant_id')::uuid;
  RETURN NULL;
END $$;
CREATE TRIGGER bump_sales_setup_version AFTER INSERT OR UPDATE OR DELETE ON public.ledger_account_roles
  FOR EACH ROW EXECUTE FUNCTION public.bump_sales_setup_version();
CREATE TRIGGER bump_sales_setup_version AFTER INSERT OR UPDATE OR DELETE ON public.pos_tender_kinds
  FOR EACH ROW EXECUTE FUNCTION public.bump_sales_setup_version();

REVOKE ALL ON FUNCTION public.mark_pos_sales_days(jsonb), public.mark_changed_unified_sales(),
  public.square_business_day(uuid, text, timestamptz), public.mark_changed_pos_payments(),
  public.bump_sales_setup_version() FROM PUBLIC, anon, authenticated;
