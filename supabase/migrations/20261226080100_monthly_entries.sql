-- Package 8, part 2: amortization, landlord allowance, and the monthly run of
-- depreciation and amortization.
-- Design: docs/accounting/packages/08-loan-assets.md.
-- Model: specs/tla/ledger-monthly-run/MonthlyRun.tla.

-- ---------------------------------------------------------------------------
-- 1. Tables and columns
-- ---------------------------------------------------------------------------

ALTER TABLE public.assets
  ADD COLUMN in_service_date date,
  ADD COLUMN depreciation_from_month date
    CHECK (depreciation_from_month = date_trunc('month', depreciation_from_month)::date);
-- The owner makes the journal entry of a disposal. These two fields end the warning.
ALTER TABLE public.assets
  ADD COLUMN disposal_entry_id uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  ADD COLUMN disposal_not_in_books boolean NOT NULL DEFAULT false;
CREATE INDEX idx_assets_disposal_entry ON public.assets (disposal_entry_id) WHERE disposal_entry_id IS NOT NULL;
COMMENT ON COLUMN public.assets.disposal_entry_id IS 'The journal entry that takes the disposed asset out of the books.';
COMMENT ON COLUMN public.assets.in_service_date IS
  'First day of use. Depreciation starts in this month. NULL: use purchase_date.';
COMMENT ON COLUMN public.assets.depreciation_from_month IS
  'First month that this record can post. Earlier depreciation is already in accumulated_depreciation. NULL: the first month of use.';

-- An older split made a new asset with an amount but with no posted months.
-- Without this date the monthly run would post the old months again.
UPDATE public.assets a
SET depreciation_from_month = (date_trunc('month', a.last_depreciation_date) + interval '1 month')::date
WHERE a.accumulated_depreciation > 0 AND a.last_depreciation_date IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.asset_depreciation_schedule s WHERE s.asset_id = a.id);

-- Only posting functions write the posted months. The run and the close check
-- trust these rows. NOT VALID: the key applies to new rows only.
DROP POLICY IF EXISTS "Owners managers and accountants can manage depreciation" ON public.asset_depreciation_schedule;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.asset_depreciation_schedule FROM anon, authenticated;
ALTER TABLE public.assets ADD CONSTRAINT assets_id_restaurant_uniq UNIQUE (id, restaurant_id);
ALTER TABLE public.asset_depreciation_schedule ADD CONSTRAINT asset_depreciation_schedule_tenant_fkey
  FOREIGN KEY (asset_id, restaurant_id) REFERENCES public.assets (id, restaurant_id) ON DELETE CASCADE NOT VALID;
CREATE INDEX idx_depreciation_schedule_entry ON public.asset_depreciation_schedule (journal_entry_id);

CREATE TABLE public.amortization_schedules (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id     uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('loan_costs', 'franchise_fee', 'landlord_allowance', 'other')),
  name              text NOT NULL CHECK (btrim(name) <> ''),
  loan_id           uuid REFERENCES public.loans(id) ON DELETE SET NULL,
  total_amount      numeric(15,2) NOT NULL CHECK (total_amount > 0),
  months            integer NOT NULL CHECK (months BETWEEN 1 AND 600),
  start_month       date NOT NULL CHECK (start_month = date_trunc('month', start_month)::date),
  last_month        date CHECK (last_month = date_trunc('month', last_month)::date),
  debit_account_id  uuid NOT NULL,
  credit_account_id uuid NOT NULL,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- Each month needs one cent or more.
  CHECK (total_amount >= months * 0.01),
  FOREIGN KEY (debit_account_id, restaurant_id)  REFERENCES public.chart_of_accounts (id, restaurant_id),
  FOREIGN KEY (credit_account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id)
);
COMMENT ON COLUMN public.amortization_schedules.last_month IS 'The user stopped the schedule after this month.';
CREATE INDEX idx_amortization_schedules_restaurant ON public.amortization_schedules (restaurant_id);
CREATE INDEX idx_amortization_schedules_loan ON public.amortization_schedules (loan_id) WHERE loan_id IS NOT NULL;

-- No row, or a NULL month: the cron job does nothing for this restaurant.
CREATE TABLE public.monthly_entry_settings (
  restaurant_id   uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  auto_from_month date CHECK (auto_from_month = date_trunc('month', auto_from_month)::date),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid
);

ALTER TABLE public.amortization_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_entry_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view amortization schedules" ON public.amortization_schedules FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view monthly entry settings" ON public.monthly_entry_settings FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:assets'));
REVOKE ALL ON public.amortization_schedules, public.monthly_entry_settings FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.amortization_schedules, public.monthly_entry_settings FROM authenticated;

-- ---------------------------------------------------------------------------
-- 2. The amount of a month
-- ---------------------------------------------------------------------------

-- The next monthly amount. The sum of all months is always p_total.
--   One month left: the full remaining amount.
--   No edit: the same rounded amount as the months before.
--   After an edit, a split or an opening amount: the remaining amount, divided
--   by the months left.
CREATE FUNCTION public.ledger_spread_amount(
  p_total numeric, p_months integer, p_posted_months integer, p_posted_amount numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT GREATEST(0, LEAST(r.remaining, CASE
    WHEN p_months - p_posted_months <= 1 THEN r.remaining
    WHEN p_posted_amount = r.base * p_posted_months THEN r.base
    ELSE GREATEST(round(r.remaining / (p_months - p_posted_months), 2), 0.01)
  END))
  FROM (SELECT round(p_total - p_posted_amount, 2) AS remaining,
               GREATEST(round(p_total / GREATEST(p_months, 1), 2), 0.01) AS base) r;
$$;

-- The months with no entry, through p_through. Each amount assumes that the
-- months before it post first.
CREATE FUNCTION public.ledger_open_months(
  p_from date, p_last date, p_posted date[], p_total numeric, p_posted_amount numeric, p_through date)
RETURNS TABLE (entry_month date, amount numeric)
LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_months integer := (extract(year FROM age(p_last, p_from)) * 12 + extract(month FROM age(p_last, p_from)) + 1)::integer;
  v_count  integer := cardinality(p_posted);
  v_sum    numeric := p_posted_amount;
  v_month  date := p_from;
BEGIN
  WHILE v_month <= LEAST(p_last, p_through) LOOP
    IF NOT v_month = ANY (p_posted) THEN
      amount := ledger_spread_amount(p_total, v_months, v_count, v_sum);
      EXIT WHEN amount = 0;
      entry_month := v_month;
      RETURN NEXT;
      v_count := v_count + 1;
      v_sum := v_sum + amount;
    END IF;
    v_month := (v_month + interval '1 month')::date;
  END LOOP;
END $$;

-- The posting window of an asset. A schedule row can cover more than one month.
CREATE FUNCTION public.asset_depreciation_window(
  p_asset_id uuid, OUT from_month date, OUT last_month date, OUT posted date[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT w.from_month, w.last_month, ARRAY(
    SELECT DISTINCT m::date
    FROM asset_depreciation_schedule s
    CROSS JOIN LATERAL generate_series(date_trunc('month', s.period_start_date::timestamp),
                                       date_trunc('month', s.period_end_date::timestamp), interval '1 month') m
    WHERE s.asset_id = p_asset_id AND s.restaurant_id = w.restaurant_id AND m::date >= w.from_month)
  FROM (
    SELECT a.restaurant_id, GREATEST(f.first_month, a.depreciation_from_month) AS from_month,
           (f.first_month + make_interval(months => a.useful_life_months - 1))::date AS last_month
    FROM assets a
    CROSS JOIN LATERAL (SELECT date_trunc('month', COALESCE(a.in_service_date, a.purchase_date)::timestamp)::date AS first_month) f
    WHERE a.id = p_asset_id) w;
$$;

-- The same signature as before. The amount is now in whole cents, and the sum
-- of all months is exact. post_asset_depreciation reads its amount here.
CREATE OR REPLACE FUNCTION public.calculate_asset_depreciation(
  p_asset_id uuid, p_period_start date, p_period_end date)
RETURNS TABLE (
  monthly_depreciation numeric, months_in_period integer, depreciation_amount numeric,
  new_accumulated numeric, net_book_value numeric, is_fully_depreciated boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_asset  assets%ROWTYPE;
  v_window record;
  v_total  numeric;
  v_life   integer;
  v_count  integer;
  v_months integer;
  v_sum    numeric;
BEGIN
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Asset not found'; END IF;
  PERFORM ledger_assert_access(v_asset.restaurant_id, 'view:assets');
  IF v_asset.status = 'disposed' AND p_period_end > v_asset.disposal_date THEN
    RAISE EXCEPTION 'Cannot calculate depreciation for disposed asset';
  END IF;
  IF p_period_end < p_period_start THEN
    RAISE EXCEPTION 'The period end is before the period start';
  END IF;

  SELECT * INTO v_window FROM asset_depreciation_window(p_asset_id);
  v_total  := v_asset.purchase_cost - v_asset.salvage_value;
  v_life   := ((extract(year FROM v_window.last_month) - extract(year FROM v_window.from_month)) * 12
              + extract(month FROM v_window.last_month) - extract(month FROM v_window.from_month) + 1)::integer;
  v_count  := cardinality(v_window.posted);
  v_months := ((extract(year FROM p_period_end) - extract(year FROM p_period_start)) * 12
              + extract(month FROM p_period_end) - extract(month FROM p_period_start) + 1)::integer;
  v_sum    := v_asset.accumulated_depreciation;
  FOR i IN 0 .. v_months - 1 LOOP
    v_sum := v_sum + ledger_spread_amount(v_total, v_life, v_count + i, v_sum);
  END LOOP;

  RETURN QUERY SELECT
    round(v_total / v_asset.useful_life_months, 2), v_months, v_sum - v_asset.accumulated_depreciation,
    v_sum, v_asset.purchase_cost - v_sum, v_sum >= v_total;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Guards on the equipment list
-- ---------------------------------------------------------------------------

-- A purchase goes to the asset account, never to accumulated depreciation.
-- The check reads only the accounts that change, so old rows can still change.
CREATE FUNCTION public.assets_check_accounts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NEW.asset_account_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.asset_account_id IS DISTINCT FROM OLD.asset_account_id) THEN
    PERFORM ledger_check_account(NEW.restaurant_id, NEW.asset_account_id, ARRAY['asset'], 'the asset cost');
  END IF;
  IF NEW.depreciation_expense_account_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.depreciation_expense_account_id IS DISTINCT FROM OLD.depreciation_expense_account_id) THEN
    PERFORM ledger_check_account(NEW.restaurant_id, NEW.depreciation_expense_account_id, ARRAY['expense'], 'the depreciation expense');
  END IF;
  IF NEW.accumulated_depreciation_account_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.accumulated_depreciation_account_id IS DISTINCT FROM OLD.accumulated_depreciation_account_id)
     AND NOT EXISTS (
       SELECT 1 FROM chart_of_accounts c
       WHERE c.id = NEW.accumulated_depreciation_account_id AND c.restaurant_id = NEW.restaurant_id
         AND c.is_active AND is_accumulated_account(c)) THEN
    RAISE EXCEPTION 'The accumulated depreciation account must be an active asset account with a credit balance' USING ERRCODE = 'LG004';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assets_check_accounts
  BEFORE INSERT OR UPDATE OF asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id
  ON public.assets FOR EACH ROW EXECUTE FUNCTION public.assets_check_accounts();

-- An edit after the first entry must leave a month for the remaining amount.
-- The name sorts after sync_asset_purchase_cost_trigger, which sets purchase_cost.
CREATE FUNCTION public.assets_check_remaining()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_first     date := date_trunc('month', COALESCE(NEW.in_service_date, NEW.purchase_date)::timestamp)::date;
  v_from      date := GREATEST(v_first, NEW.depreciation_from_month);
  v_last      date := (v_first + make_interval(months => NEW.useful_life_months - 1))::date;
  v_remaining numeric := NEW.purchase_cost - NEW.salvage_value - NEW.accumulated_depreciation;
BEGIN
  IF NEW.status = 'disposed'
     OR (NEW.purchase_cost, NEW.salvage_value, NEW.useful_life_months, NEW.purchase_date, NEW.in_service_date, NEW.depreciation_from_month)
        IS NOT DISTINCT FROM
        (OLD.purchase_cost, OLD.salvage_value, OLD.useful_life_months, OLD.purchase_date, OLD.in_service_date, OLD.depreciation_from_month) THEN
    RETURN NEW;
  END IF;
  IF v_remaining < 0 THEN
    RAISE EXCEPTION 'The posted depreciation is more than the new cost less the salvage value. Undo some months first'
      USING ERRCODE = 'LG006';
  END IF;
  IF v_remaining > 0 AND NOT EXISTS (
    SELECT 1 FROM generate_series(v_from::timestamp, v_last::timestamp, interval '1 month') m
    WHERE NOT EXISTS (
      SELECT 1 FROM asset_depreciation_schedule s
      WHERE s.asset_id = NEW.id AND s.restaurant_id = NEW.restaurant_id
        AND s.period_start_date <= (m + interval '1 month - 1 day')::date AND s.period_end_date >= m::date)) THEN
    RAISE EXCEPTION 'No month is left for the remaining amount of %. Use a longer useful life', v_remaining
      USING ERRCODE = 'LG006';
  END IF;
  NEW.status := CASE WHEN v_remaining = 0 THEN 'fully_depreciated' ELSE 'active' END;
  RETURN NEW;
END $$;
CREATE TRIGGER zz_assets_check_remaining
  BEFORE UPDATE OF unit_cost, quantity, purchase_cost, salvage_value, useful_life_months, purchase_date,
                   in_service_date, depreciation_from_month
  ON public.assets FOR EACH ROW EXECUTE FUNCTION public.assets_check_remaining();

-- The last month of a disposed asset completes its depreciation. The asset stays
-- disposed.
CREATE FUNCTION public.assets_keep_disposed()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  NEW.status := OLD.status;
  RETURN NEW;
END $$;
CREATE TRIGGER assets_keep_disposed
  BEFORE UPDATE OF status ON public.assets FOR EACH ROW
  WHEN (OLD.status = 'disposed' AND NEW.status = 'fully_depreciated')
  EXECUTE FUNCTION public.assets_keep_disposed();

-- The entries stay in the books. A deleted asset would leave them with no source.
CREATE FUNCTION public.assets_keep_posted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  -- The restaurant row is gone when the delete comes from the restaurant.
  IF EXISTS (SELECT 1 FROM restaurants WHERE id = OLD.restaurant_id) AND (
       EXISTS (SELECT 1 FROM asset_depreciation_schedule WHERE asset_id = OLD.id AND restaurant_id = OLD.restaurant_id)
    OR EXISTS (SELECT 1 FROM active_asset_purchases p WHERE p.asset_id = OLD.id)) THEN
    RAISE EXCEPTION 'This asset has entries in the books. Dispose of it instead' USING ERRCODE = 'LG006';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER assets_keep_posted
  BEFORE DELETE ON public.assets FOR EACH ROW EXECUTE FUNCTION public.assets_keep_posted();

-- A reversal opens the month again. After a split, one entry can have a row of
-- each part.
CREATE FUNCTION public.asset_depreciation_reversed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row record;
BEGIN
  PERFORM 1 FROM assets a
  WHERE a.restaurant_id = NEW.restaurant_id
    AND a.id IN (SELECT s.asset_id FROM asset_depreciation_schedule s WHERE s.journal_entry_id = NEW.id)
  ORDER BY a.id FOR UPDATE;
  FOR v_row IN
    SELECT s.asset_id, s.depreciation_amount, a.accumulated_depreciation,
           (SELECT sum(x.depreciation_amount) FROM asset_depreciation_schedule x WHERE x.asset_id = a.id) AS posted
    FROM asset_depreciation_schedule s
    JOIN assets a ON a.id = s.asset_id AND a.restaurant_id = NEW.restaurant_id
    WHERE s.journal_entry_id = NEW.id AND s.restaurant_id = NEW.restaurant_id
  LOOP
    -- An older split divided the total but not the months.
    IF v_row.posted > v_row.accumulated_depreciation THEN
      RAISE EXCEPTION 'This month is from before an older split of the asset. Use a manual entry' USING ERRCODE = 'LG006';
    END IF;
    DELETE FROM asset_depreciation_schedule WHERE journal_entry_id = NEW.id AND asset_id = v_row.asset_id;
    UPDATE assets SET
      accumulated_depreciation = accumulated_depreciation - v_row.depreciation_amount,
      status = CASE WHEN status = 'fully_depreciated' THEN 'active' ELSE status END,
      last_depreciation_date = (SELECT max(s.period_end_date) FROM asset_depreciation_schedule s WHERE s.asset_id = v_row.asset_id)
    WHERE id = v_row.asset_id;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER journal_entries_depreciation_reversed
  AFTER UPDATE OF reversed_by_entry_id ON public.journal_entries
  FOR EACH ROW
  WHEN (NEW.reference_type = 'asset_depreciation'
        AND OLD.reversed_by_entry_id IS NULL AND NEW.reversed_by_entry_id IS NOT NULL)
  EXECUTE FUNCTION public.asset_depreciation_reversed();

-- Set the start of depreciation, before the first entry.
--   p_in_service_date: the first day of use. NULL: the purchase date.
--   p_from_month and p_accumulated: for an asset from before the books. The
--   opening balance has the amount p_accumulated for the earlier months.
CREATE FUNCTION public.set_asset_depreciation_basis(
  p_asset_id uuid, p_from_month date, p_accumulated numeric, p_in_service_date date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_asset assets%ROWTYPE;
  v_first date;
  v_from  date := date_trunc('month', p_from_month::timestamp)::date;
  v_last  date;
BEGIN
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Asset not found'; END IF;
  PERFORM ledger_assert_access(v_asset.restaurant_id, 'edit:assets');
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM asset_depreciation_schedule WHERE asset_id = p_asset_id) THEN
    RAISE EXCEPTION 'This asset has posted months. Reverse them first' USING ERRCODE = 'LG006';
  END IF;
  v_first := date_trunc('month', COALESCE(p_in_service_date, v_asset.purchase_date)::timestamp)::date;
  IF p_accumulated > 0 AND (v_from IS NULL OR v_from <= v_first) THEN
    RAISE EXCEPTION 'Select a first month after the month of first use' USING ERRCODE = 'LG001';
  END IF;
  IF p_accumulated IS NULL OR p_accumulated < 0
     OR p_accumulated > v_asset.purchase_cost - v_asset.salvage_value THEN
    RAISE EXCEPTION 'The earlier depreciation must be between zero and the cost less the salvage value'
      USING ERRCODE = 'LG001';
  END IF;
  v_last := (v_first + make_interval(months => v_asset.useful_life_months - 1))::date;
  IF v_from > v_last AND p_accumulated < v_asset.purchase_cost - v_asset.salvage_value THEN
    RAISE EXCEPTION 'The useful life ends in %. Change the useful life first', to_char(v_last, 'YYYY-MM')
      USING ERRCODE = 'LG001';
  END IF;
  UPDATE assets SET
    in_service_date = p_in_service_date,
    depreciation_from_month = v_from,
    accumulated_depreciation = p_accumulated,
    status = CASE WHEN p_accumulated = purchase_cost - salvage_value
      THEN 'fully_depreciated'::asset_status_enum ELSE 'active'::asset_status_enum END
  WHERE id = p_asset_id AND status <> 'disposed';
END $$;

-- The split divides the cost, the salvage value, the posted months and the
-- purchases. The two parts always add up to the original.
CREATE OR REPLACE FUNCTION public.split_asset(p_asset_id uuid, p_split_quantity integer, p_restaurant_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_asset       assets%ROWTYPE;
  v_new_id      uuid;
  v_months      numeric;
  v_moved       numeric;
  v_accumulated numeric;
  v_salvage     numeric;
BEGIN
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Asset not found'; END IF;
  IF v_asset.restaurant_id IS DISTINCT FROM p_restaurant_id THEN
    RAISE EXCEPTION 'Asset does not belong to this restaurant';
  END IF;
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:assets');
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id FOR UPDATE;

  IF v_asset.status = 'disposed' THEN RAISE EXCEPTION 'Cannot split a disposed asset'; END IF;
  IF p_split_quantity IS NULL OR p_split_quantity < 1 THEN
    RAISE EXCEPTION 'Split quantity must be at least 1';
  END IF;
  IF p_split_quantity >= v_asset.quantity THEN
    RAISE EXCEPTION 'Split quantity must be less than total quantity (%)', v_asset.quantity;
  END IF;

  -- Each share is round(amount * split quantity / quantity, 2). The original part
  -- keeps the rest, so no cent is lost.
  v_salvage := round(v_asset.salvage_value * p_split_quantity / v_asset.quantity, 2);
  SELECT COALESCE(sum(depreciation_amount), 0),
         COALESCE(sum(round(depreciation_amount * p_split_quantity / v_asset.quantity, 2)), 0)
    INTO v_months, v_moved
  FROM asset_depreciation_schedule WHERE asset_id = p_asset_id AND restaurant_id = p_restaurant_id;
  -- An older split divided the total but not the months. Those months stay.
  IF v_months > v_asset.accumulated_depreciation THEN
    v_accumulated := round(v_asset.accumulated_depreciation * p_split_quantity / v_asset.quantity, 2);
  ELSE
    v_accumulated := v_moved + round((v_asset.accumulated_depreciation - v_months) * p_split_quantity / v_asset.quantity, 2);
  END IF;

  INSERT INTO assets (
    restaurant_id, name, description, category, serial_number, purchase_date, in_service_date,
    unit_cost, quantity, purchase_cost, salvage_value, useful_life_months, location_id,
    asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id,
    accumulated_depreciation, last_depreciation_date, depreciation_from_month, status, notes)
  VALUES (
    v_asset.restaurant_id, v_asset.name || ' (split)', v_asset.description, v_asset.category, NULL,
    v_asset.purchase_date, v_asset.in_service_date, v_asset.unit_cost, p_split_quantity,
    v_asset.unit_cost * p_split_quantity, v_salvage, v_asset.useful_life_months, v_asset.location_id,
    v_asset.asset_account_id, v_asset.accumulated_depreciation_account_id, v_asset.depreciation_expense_account_id,
    v_accumulated, v_asset.last_depreciation_date,
    CASE WHEN v_months > v_asset.accumulated_depreciation
      THEN GREATEST((date_trunc('month', v_asset.last_depreciation_date::timestamp) + interval '1 month')::date,
                    v_asset.depreciation_from_month)
      ELSE v_asset.depreciation_from_month END,
    v_asset.status, 'Split from asset: ' || v_asset.name)
  RETURNING id INTO v_new_id;

  IF v_months <= v_asset.accumulated_depreciation THEN
    INSERT INTO asset_depreciation_schedule (
      asset_id, restaurant_id, period_start_date, period_end_date, depreciation_amount,
      accumulated_after, net_book_value, journal_entry_id, posted_by, posted_at)
    SELECT v_new_id, restaurant_id, period_start_date, period_end_date, round(depreciation_amount * p_split_quantity / v_asset.quantity, 2),
           round(accumulated_after * p_split_quantity / v_asset.quantity, 2), round(net_book_value * p_split_quantity / v_asset.quantity, 2), journal_entry_id, posted_by, posted_at
    FROM asset_depreciation_schedule WHERE asset_id = p_asset_id AND restaurant_id = p_restaurant_id;
    UPDATE asset_depreciation_schedule o SET
      depreciation_amount = o.depreciation_amount - n.depreciation_amount,
      accumulated_after   = o.accumulated_after - n.accumulated_after,
      net_book_value      = o.net_book_value - n.net_book_value
    FROM asset_depreciation_schedule n
    WHERE o.asset_id = p_asset_id AND n.asset_id = v_new_id AND n.period_start_date = o.period_start_date;
  END IF;

  WITH shares AS (
    SELECT p.id, round(p.amount * p_split_quantity / v_asset.quantity, 2) AS share
    FROM asset_purchases p
    WHERE p.asset_id = p_asset_id AND p.restaurant_id = p_restaurant_id
      AND round(p.amount * p_split_quantity / v_asset.quantity, 2) BETWEEN 0.01 AND p.amount - 0.01
  ), moved AS (
    INSERT INTO asset_purchases (restaurant_id, asset_id, account_id, amount, bank_transaction_id, disbursement_id, journal_entry_id)
    SELECT p.restaurant_id, v_new_id, p.account_id, x.share, p.bank_transaction_id, p.disbursement_id, p.journal_entry_id
    FROM asset_purchases p JOIN shares x ON x.id = p.id
  )
  UPDATE asset_purchases p SET amount = p.amount - x.share FROM shares x WHERE x.id = p.id;

  UPDATE assets SET
    quantity = v_asset.quantity - p_split_quantity,
    salvage_value = v_asset.salvage_value - v_salvage,
    accumulated_depreciation = v_asset.accumulated_depreciation - v_accumulated
  WHERE id = p_asset_id;
  RETURN v_new_id;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Disposals and the asset list
-- ---------------------------------------------------------------------------

-- A disposal posts no entry. The owner makes a journal entry and links it. The
-- warning shows while no active entry is linked.
CREATE FUNCTION public.asset_needs_disposal_entry(p_asset assets)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT p_asset.status = 'disposed' AND NOT p_asset.disposal_not_in_books AND NOT EXISTS (
    SELECT 1 FROM journal_entries e
    WHERE e.id = p_asset.disposal_entry_id AND e.restaurant_id = p_asset.restaurant_id
      AND e.reversed_by_entry_id IS NULL);
$$;

-- The entries that can be the disposal: from the disposal month on, with a
-- credit on the account of the asset.
CREATE FUNCTION public.get_asset_disposal_entries(p_asset_id uuid)
RETURNS TABLE (journal_entry_id uuid, entry_date date, entry_number text, description text, credit numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_asset assets%ROWTYPE;
BEGIN
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Asset not found'; END IF;
  PERFORM ledger_assert_access(v_asset.restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT e.id, e.entry_date, e.entry_number, e.description, sum(l.credit_amount)
  FROM journal_entries e
  JOIN journal_entry_lines l ON l.journal_entry_id = e.id AND l.account_id = v_asset.asset_account_id AND l.credit_amount > 0
  WHERE e.restaurant_id = v_asset.restaurant_id AND v_asset.status = 'disposed'
    AND e.entry_date >= date_trunc('month', v_asset.disposal_date::timestamp)::date
    AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
  GROUP BY e.id ORDER BY e.entry_date, e.id LIMIT 100;
END $$;

-- p_entry_id empty: the books never had this asset. The function refuses this
-- when a purchase or a posted month exists.
CREATE FUNCTION public.resolve_asset_disposal(p_asset_id uuid, p_entry_id uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_asset assets%ROWTYPE;
BEGIN
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Asset not found'; END IF;
  PERFORM ledger_assert_access(v_asset.restaurant_id, 'edit:assets');
  PERFORM ledger_assert_access(v_asset.restaurant_id, 'edit:transactions');
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id FOR UPDATE;
  IF v_asset.status <> 'disposed' THEN
    RAISE EXCEPTION 'This asset is not disposed' USING ERRCODE = 'LG006';
  END IF;
  IF p_entry_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM asset_depreciation_schedule WHERE asset_id = p_asset_id)
       OR EXISTS (SELECT 1 FROM active_asset_purchases p WHERE p.asset_id = p_asset_id) THEN
      RAISE EXCEPTION 'This asset has entries in the books. Make a journal entry for the disposal' USING ERRCODE = 'LG006';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM get_asset_disposal_entries(p_asset_id) d WHERE d.journal_entry_id = p_entry_id) THEN
    RAISE EXCEPTION 'This entry does not credit the account of the asset' USING ERRCODE = 'LG006';
  END IF;
  UPDATE assets SET disposal_entry_id = p_entry_id, disposal_not_in_books = p_entry_id IS NULL WHERE id = p_asset_id;
  PERFORM log_ledger_event(v_asset.restaurant_id, 'resolved', 'asset_disposal', p_asset_id, NULL,
    jsonb_build_object('journal_entry_id', p_entry_id));
END $$;

-- Each asset on a date, with the disposed assets. The date of the entry
-- decides, so the amounts agree with the balance sheet of that date.
CREATE FUNCTION public.get_asset_register(p_restaurant_id uuid, p_as_of date DEFAULT NULL)
RETURNS TABLE (
  asset_id uuid, asset_name text, category text, quantity integer, purchase_date date, in_service_date date,
  useful_life_months integer, cost numeric, salvage_value numeric, accumulated_depreciation numeric, net_value numeric,
  is_disposed boolean, disposal_date date, disposal_proceeds numeric, needs_disposal_entry boolean, asset_account_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_as_of date := COALESCE(p_as_of, 'infinity');
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:assets');
  RETURN QUERY
  SELECT a.id, a.name, a.category, a.quantity, a.purchase_date, COALESCE(a.in_service_date, a.purchase_date),
         a.useful_life_months, a.purchase_cost, a.salvage_value, x.accumulated, a.purchase_cost - x.accumulated,
         d.is_disposed, CASE WHEN d.is_disposed THEN a.disposal_date END,
         CASE WHEN d.is_disposed THEN a.disposal_proceeds END,
         d.is_disposed AND asset_needs_disposal_entry(a), a.asset_account_id
  FROM assets a
  CROSS JOIN LATERAL (
    SELECT a.accumulated_depreciation
      -- posted after the date
      - COALESCE((SELECT sum(s.depreciation_amount)
          FROM asset_depreciation_schedule s LEFT JOIN journal_entries e ON e.id = s.journal_entry_id
          WHERE s.asset_id = a.id AND COALESCE(e.entry_date, s.period_end_date) > v_as_of), 0)
      -- posted before the date and undone after it
      + COALESCE((SELECT sum(e.total_debit)
          FROM journal_entries e JOIN journal_entries back ON back.id = e.reversed_by_entry_id
          WHERE e.restaurant_id = a.restaurant_id AND e.reference_type = 'asset_depreciation' AND e.reference_id = a.id
            AND e.entry_date <= v_as_of AND back.entry_date > v_as_of), 0) AS accumulated) x
  CROSS JOIN LATERAL (SELECT a.status = 'disposed' AND a.disposal_date <= v_as_of AS is_disposed) d
  WHERE a.restaurant_id = p_restaurant_id AND a.purchase_date <= v_as_of
  ORDER BY a.purchase_date, a.name, a.id;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Schedules
-- ---------------------------------------------------------------------------

-- The user chooses both accounts. For amortization, an empty account uses the
-- role of the restaurant. The tax treatment is not a decision of this code.
CREATE FUNCTION public.save_amortization_schedule(p_restaurant_id uuid, p_schedule jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_new amortization_schedules%ROWTYPE;
  v_old amortization_schedules%ROWTYPE;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:transactions');
  v_new := jsonb_populate_record(NULL::amortization_schedules, p_schedule);
  v_new.id := COALESCE(v_new.id, gen_random_uuid());
  v_new.start_month := date_trunc('month', v_new.start_month::timestamp)::date;
  IF v_new.kind <> 'landlord_allowance' THEN
    v_new.debit_account_id := COALESCE(v_new.debit_account_id,
      get_ledger_account(p_restaurant_id, 'amortization_expense'));
    v_new.credit_account_id := COALESCE(v_new.credit_account_id,
      get_ledger_account(p_restaurant_id, 'accumulated_amortization'));
  END IF;
  IF v_new.debit_account_id IS NULL OR v_new.credit_account_id IS NULL THEN
    RAISE EXCEPTION 'Select both accounts' USING ERRCODE = 'LG007';
  END IF;
  IF v_new.debit_account_id = v_new.credit_account_id THEN
    RAISE EXCEPTION 'The two accounts must be different' USING ERRCODE = 'LG001';
  END IF;
  IF (SELECT count(*) FROM chart_of_accounts
      WHERE id IN (v_new.debit_account_id, v_new.credit_account_id)
        AND restaurant_id = p_restaurant_id AND is_active) <> 2 THEN
    RAISE EXCEPTION 'Category not found or inactive' USING ERRCODE = 'LG004';
  END IF;
  IF v_new.loan_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM loans WHERE id = v_new.loan_id AND restaurant_id = p_restaurant_id) THEN
    RAISE EXCEPTION 'Loan not found';
  END IF;

  SELECT * INTO v_old FROM amortization_schedules WHERE id = v_new.id FOR UPDATE;
  IF v_old.id IS NOT NULL THEN
    IF v_old.restaurant_id <> p_restaurant_id THEN RAISE EXCEPTION 'Schedule not found'; END IF;
    IF (v_old.kind, v_old.total_amount, v_old.months, v_old.start_month, v_old.debit_account_id, v_old.credit_account_id)
       IS DISTINCT FROM
       (v_new.kind, v_new.total_amount, v_new.months, v_new.start_month, v_new.debit_account_id, v_new.credit_account_id)
       AND EXISTS (
         SELECT 1 FROM journal_entries
         WHERE restaurant_id = p_restaurant_id AND reference_type = 'amortization' AND reference_id = v_old.id
           AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL) THEN
      RAISE EXCEPTION 'This schedule has entries. Stop it and make a new one' USING ERRCODE = 'LG006';
    END IF;
  END IF;

  INSERT INTO amortization_schedules AS s (
    id, restaurant_id, kind, name, loan_id, total_amount, months, start_month,
    debit_account_id, credit_account_id, notes)
  VALUES (
    v_new.id, p_restaurant_id, v_new.kind, btrim(v_new.name), v_new.loan_id, v_new.total_amount, v_new.months,
    v_new.start_month, v_new.debit_account_id, v_new.credit_account_id, v_new.notes)
  ON CONFLICT (id) DO UPDATE SET
    kind = EXCLUDED.kind, name = EXCLUDED.name, loan_id = EXCLUDED.loan_id, total_amount = EXCLUDED.total_amount,
    months = EXCLUDED.months, start_month = EXCLUDED.start_month, debit_account_id = EXCLUDED.debit_account_id,
    credit_account_id = EXCLUDED.credit_account_id, notes = EXCLUDED.notes, updated_at = now()
  WHERE s.restaurant_id = p_restaurant_id;

  PERFORM log_ledger_event(p_restaurant_id, 'saved', 'amortization_schedule', v_new.id,
    CASE WHEN v_old.id IS NOT NULL THEN to_jsonb(v_old) END, p_schedule);
  RETURN v_new.id;
END $$;

-- No month after p_last_month posts. NULL starts the schedule again.
CREATE FUNCTION public.stop_amortization_schedule(p_schedule_id uuid, p_last_month date)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM amortization_schedules WHERE id = p_schedule_id;
  IF v_restaurant IS NULL THEN RAISE EXCEPTION 'Schedule not found'; END IF;
  PERFORM ledger_assert_access(v_restaurant, 'edit:transactions');
  UPDATE amortization_schedules
  SET last_month = date_trunc('month', p_last_month::timestamp)::date, updated_at = now()
  WHERE id = p_schedule_id;
  PERFORM log_ledger_event(v_restaurant, 'stopped', 'amortization_schedule', p_schedule_id, NULL,
    jsonb_build_object('last_month', p_last_month));
END $$;

CREATE FUNCTION public.get_amortization_schedules(p_restaurant_id uuid)
RETURNS TABLE (
  schedule_id uuid, kind text, name text, loan_id uuid, total_amount numeric, months integer, start_month date,
  last_month date, debit_account_id uuid, credit_account_id uuid, notes text,
  posted_months integer, posted_amount numeric, remaining_amount numeric, last_posted_month date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT s.id, s.kind, s.name, s.loan_id, s.total_amount, s.months, s.start_month, s.last_month,
         s.debit_account_id, s.credit_account_id, s.notes, p.n, p.amt, s.total_amount - p.amt, p.last_month
  FROM amortization_schedules s
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS n, COALESCE(sum(e.total_debit), 0) AS amt,
           max(to_date(e.reference_key, 'YYYY-MM')) AS last_month
    FROM journal_entries e
    WHERE e.restaurant_id = p_restaurant_id AND e.reference_type = 'amortization' AND e.reference_id = s.id
      AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL) p
  WHERE s.restaurant_id = p_restaurant_id
  ORDER BY s.start_month, s.name, s.id;
END $$;

-- ---------------------------------------------------------------------------
-- 6. The list and the run
-- ---------------------------------------------------------------------------

-- Each asset or schedule and month that has no entry. It does not check the
-- access: only functions that did the check call it.
CREATE FUNCTION public.ledger_open_monthly_items(p_restaurant_id uuid, p_through_month date)
RETURNS TABLE (item_type text, item_id uuid, item_name text, entry_month date, amount numeric,
               status text, message text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_through date := date_trunc('month', p_through_month::timestamp)::date;
BEGIN
  RETURN QUERY
  WITH items AS (
    SELECT 'asset' AS item_type, a.id, a.name, m.entry_month, m.amount,
           a.depreciation_expense_account_id IS NOT NULL
             AND a.accumulated_depreciation_account_id IS NOT NULL AS ready
    FROM assets a
    CROSS JOIN LATERAL asset_depreciation_window(a.id) w
    CROSS JOIN LATERAL ledger_open_months(w.from_month, w.last_month, w.posted,
      a.purchase_cost - a.salvage_value, a.accumulated_depreciation,
      -- A disposed asset has the full months before its disposal, until the
      -- owner links the journal entry of the disposal.
      CASE WHEN a.status = 'disposed'
        THEN LEAST(v_through, (date_trunc('month', (a.disposal_date + 1)::timestamp) - interval '1 month')::date)
        ELSE v_through END) m
    WHERE a.restaurant_id = p_restaurant_id AND (a.status = 'active' OR asset_needs_disposal_entry(a))
    UNION ALL
    SELECT 'schedule', s.id, s.name, m.entry_month, m.amount, true
    FROM amortization_schedules s
    CROSS JOIN LATERAL (
      SELECT COALESCE(array_agg(to_date(e.reference_key, 'YYYY-MM')), '{}') AS posted,
             COALESCE(sum(e.total_debit), 0) AS amt
      FROM journal_entries e
      WHERE e.restaurant_id = p_restaurant_id AND e.reference_type = 'amortization' AND e.reference_id = s.id
        AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL) p
    CROSS JOIN LATERAL ledger_open_months(s.start_month,
      (s.start_month + make_interval(months => s.months - 1))::date, p.posted,
      s.total_amount, p.amt, LEAST(v_through, s.last_month)) m
    WHERE s.restaurant_id = p_restaurant_id
  )
  SELECT i.item_type, i.id, i.name, i.entry_month, i.amount,
         CASE WHEN NOT i.ready THEN 'not_ready' WHEN c.is_closed THEN 'closed' ELSE 'due' END,
         CASE WHEN NOT i.ready THEN 'Set the depreciation accounts of this asset'
              WHEN c.is_closed THEN 'This month is closed' END
  FROM items i
  CROSS JOIN LATERAL (
    SELECT EXISTS (
      SELECT 1 FROM fiscal_periods f
      WHERE f.restaurant_id = p_restaurant_id AND f.is_closed
        AND (i.entry_month + interval '1 month - 1 day')::date BETWEEN f.period_start AND f.period_end) AS is_closed) c
  ORDER BY i.entry_month, i.item_type, i.name, i.id;
END $$;

-- The last complete month of the restaurant.
CREATE FUNCTION public.ledger_last_complete_month(p_restaurant_id uuid)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT (date_trunc('month', now() AT TIME ZONE timezone) - interval '1 month')::date
  FROM restaurants WHERE id = p_restaurant_id;
$$;

-- p_through_month: the default is the last complete month.
-- p_from_month: the first month to show. Empty: all.
-- A schedule needs view:transactions, as its own table does.
CREATE FUNCTION public.get_monthly_entries(
  p_restaurant_id uuid, p_through_month date DEFAULT NULL, p_from_month date DEFAULT NULL)
RETURNS TABLE (item_type text, item_id uuid, item_name text, entry_month date, amount numeric,
               status text, message text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_schedules boolean := auth.uid() IS NULL OR user_has_capability(p_restaurant_id, 'view:transactions');
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:assets');
  RETURN QUERY
  SELECT i.* FROM ledger_open_monthly_items(
    p_restaurant_id, COALESCE(p_through_month, ledger_last_complete_month(p_restaurant_id))) i
  WHERE (v_schedules OR i.item_type = 'asset')
    AND (p_from_month IS NULL OR i.entry_month >= p_from_month);
END $$;

-- One row for each month with a missing entry.
CREATE FUNCTION public.get_monthly_entry_summary(p_restaurant_id uuid)
RETURNS TABLE (entry_month date, item_count integer, total_amount numeric,
               due_count integer, closed_count integer, not_ready_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  RETURN QUERY
  SELECT i.entry_month, count(*)::integer, sum(i.amount),
         (count(*) FILTER (WHERE i.status = 'due'))::integer,
         (count(*) FILTER (WHERE i.status = 'closed'))::integer,
         (count(*) FILTER (WHERE i.status = 'not_ready'))::integer
  FROM get_monthly_entries(p_restaurant_id) i GROUP BY i.entry_month ORDER BY i.entry_month;
END $$;

-- The number of assets that have a complete month with no entry.
CREATE FUNCTION public.count_assets_due(p_restaurant_id uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT count(DISTINCT i.item_id)::integer FROM get_monthly_entries(p_restaurant_id) i WHERE i.item_type = 'asset';
$$;

-- The step of the month-end close. Package 6 calls it and does the access check.
CREATE OR REPLACE FUNCTION public.ledger_close_check_depreciation(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (check_key text, status text, count integer, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_open     integer;
  v_disposed integer;
  v_any      boolean;
BEGIN
  SELECT count(*)::integer INTO v_disposed FROM assets a
  WHERE a.restaurant_id = p_restaurant_id AND a.disposal_date BETWEEN p_start AND p_end AND asset_needs_disposal_entry(a);
  SELECT count(*)::integer INTO v_open
  FROM ledger_open_monthly_items(p_restaurant_id, p_start) i
  WHERE i.entry_month BETWEEN p_start AND p_end;
  SELECT EXISTS (
    SELECT 1 FROM assets a
    WHERE a.restaurant_id = p_restaurant_id AND a.status <> 'disposed'
      AND date_trunc('month', COALESCE(a.in_service_date, a.purchase_date)::timestamp) <= p_start
    UNION ALL
    SELECT 1 FROM amortization_schedules s WHERE s.restaurant_id = p_restaurant_id AND s.start_month <= p_start
  ) INTO v_any;
  RETURN QUERY SELECT 'depreciation',
    CASE WHEN v_open + v_disposed > 0 THEN 'open' WHEN v_any THEN 'ok' ELSE 'not_applicable' END,
    v_open + v_disposed,
    CASE WHEN v_open + v_disposed > 0 THEN concat_ws(' ',
           CASE WHEN v_open = 1 THEN '1 asset or schedule has no entry for ' || to_char(p_start, 'YYYY-MM') || '.'
                WHEN v_open > 1 THEN v_open || ' assets or schedules have no entry for ' || to_char(p_start, 'YYYY-MM') || '.' END,
           CASE WHEN v_disposed = 1 THEN '1 disposed asset has no journal entry.'
                WHEN v_disposed > 1 THEN v_disposed || ' disposed assets have no journal entry.' END)
         WHEN v_any THEN 'Each asset and schedule has its entry for ' || to_char(p_start, 'YYYY-MM') || '.'
         ELSE 'No asset and no schedule needs an entry for ' || to_char(p_start, 'YYYY-MM') || '.' END;
END $$;

-- Post one month of one restaurant. Clients cannot call this. The model shows why the order of the steps matters:
--   1. Lock ALL source rows in id order, before the first period lock.
--   2. Take the shared period lock.
--   3. Read the list again. The rows cannot change now.
--   4. Post each item in its own subtransaction.
--   5. Refresh the account balances one time.
CREATE FUNCTION public.ledger_post_month(
  p_restaurant_id uuid, p_month date, p_items uuid[] DEFAULT NULL, p_entry_date date DEFAULT NULL)
RETURNS TABLE (item_type text, item_id uuid, item_name text, entry_month date, amount numeric,
               status text, journal_entry_id uuid, message text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_source   text := CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'user' END;
  v_month    date := date_trunc('month', p_month::timestamp)::date;
  v_end      date := (v_month + interval '1 month - 1 day')::date;
  v_date     date;
  v_row      record;
  v_schedule amortization_schedules%ROWTYPE;
  v_entries  uuid[] := '{}';
  v_accounts uuid[];
  v_code     text;
  -- The items of the first read. A different run can post some of them while
  -- this run waits for the row locks.
  v_wanted   uuid[] := p_items;
BEGIN
  IF v_wanted IS NULL THEN
    SELECT array_agg(DISTINCT m.item_id) INTO v_wanted
    FROM ledger_open_monthly_items(p_restaurant_id, v_month) m
    WHERE m.entry_month = v_month;
  END IF;
  IF v_wanted IS NULL THEN RETURN; END IF;

  PERFORM 1 FROM assets a WHERE a.restaurant_id = p_restaurant_id AND a.id = ANY (v_wanted) ORDER BY a.id FOR UPDATE;
  PERFORM 1 FROM amortization_schedules s
  WHERE s.restaurant_id = p_restaurant_id AND s.id = ANY (v_wanted) ORDER BY s.id FOR UPDATE;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ledger_period:' || p_restaurant_id, 0));

  FOR v_row IN
    SELECT k.kind, k.id, k.name, m.amount, m.status, m.message
    FROM (
      SELECT 'asset' AS kind, a.id, a.name FROM assets a
      WHERE a.restaurant_id = p_restaurant_id AND a.id = ANY (v_wanted)
      UNION ALL
      SELECT 'schedule', s.id, s.name FROM amortization_schedules s
      WHERE s.restaurant_id = p_restaurant_id AND s.id = ANY (v_wanted)
    ) k
    LEFT JOIN ledger_open_monthly_items(p_restaurant_id, v_month) m ON m.item_id = k.id AND m.entry_month = v_month
    -- Without named items, an item with nothing to post is not a result.
    WHERE p_items IS NOT NULL OR m.item_id IS NOT NULL
    ORDER BY k.kind, k.name, k.id
  LOOP
    item_type := v_row.kind;  item_id := v_row.id;  item_name := v_row.name;  entry_month := v_month;
    amount := v_row.amount;   status := v_row.status;  message := v_row.message;  journal_entry_id := NULL;

    IF v_row.status IS NULL THEN
      SELECT e.id, e.total_debit INTO journal_entry_id, amount FROM journal_entries e
      WHERE e.restaurant_id = p_restaurant_id AND e.reference_id = v_row.id
        AND e.reference_type = CASE v_row.kind WHEN 'asset' THEN 'asset_depreciation' ELSE 'amortization' END
        AND e.reference_key = to_char(v_month, 'YYYY-MM')
        AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL;
      status := CASE WHEN journal_entry_id IS NULL THEN 'not_ready' ELSE 'already_posted' END;
      message := CASE WHEN journal_entry_id IS NULL THEN 'Nothing to post for this month' END;
    ELSIF v_row.status = 'due' OR (v_row.status = 'closed' AND p_entry_date IS NOT NULL) THEN
      -- Only the user moves a closed month to a different date.
      v_date := CASE WHEN v_row.status = 'closed' THEN p_entry_date ELSE v_end END;
      BEGIN
        IF v_row.kind = 'asset' THEN
          journal_entry_id := post_asset_depreciation(v_row.id, v_month, v_end, v_date, v_source, true);
        ELSE
          SELECT * INTO v_schedule FROM amortization_schedules s WHERE s.id = v_row.id;
          journal_entry_id := post_journal_entry(
            p_restaurant_id, v_date, v_schedule.name || ' (' || to_char(v_month, 'YYYY-MM') || ')',
            jsonb_build_array(
              jsonb_build_object('account_id', v_schedule.debit_account_id, 'debit', v_row.amount, 'credit', 0,
                                 'description', v_schedule.name,
                                 'segment_id', resolve_segment(p_restaurant_id, v_schedule.debit_account_id)),
              jsonb_build_object('account_id', v_schedule.credit_account_id, 'debit', 0, 'credit', v_row.amount,
                                 'description', v_schedule.name,
                                 'segment_id', resolve_segment(p_restaurant_id, v_schedule.credit_account_id))),
            'amortization', v_row.id, to_char(v_month, 'YYYY-MM'), v_source, 'recurring', true);
        END IF;
        v_entries := v_entries || journal_entry_id;
        status := 'posted';
        message := NULL;
      EXCEPTION WHEN OTHERS THEN
        -- One failed item does not stop the others.
        GET STACKED DIAGNOSTICS v_code = RETURNED_SQLSTATE, message = MESSAGE_TEXT;
        status := CASE v_code WHEN 'LG002' THEN 'closed' WHEN 'LG005' THEN 'already_posted' ELSE 'failed' END;
        journal_entry_id := NULL;
      END;
    END IF;
    RETURN NEXT;
  END LOOP;

  SELECT array_agg(DISTINCT l.account_id) INTO v_accounts
  FROM journal_entry_lines l WHERE l.journal_entry_id = ANY (v_entries);
  IF v_accounts IS NOT NULL THEN
    PERFORM ledger_refresh_balances(v_accounts);
  END IF;
END $$;

-- The user posts one month. p_items: only these items. p_entry_date: the date
-- in an open month that the user chose for items of a closed month.
CREATE FUNCTION public.run_monthly_entries(
  p_restaurant_id uuid, p_month date, p_items uuid[] DEFAULT NULL, p_entry_date date DEFAULT NULL)
RETURNS TABLE (item_type text, item_id uuid, item_name text, entry_month date, amount numeric,
               status text, journal_entry_id uuid, message text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_month   date := date_trunc('month', p_month::timestamp)::date;
  v_current date;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:assets');
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:transactions');
  SELECT date_trunc('month', now() AT TIME ZONE r.timezone)::date INTO v_current
  FROM restaurants r WHERE r.id = p_restaurant_id;
  IF v_month IS NULL OR v_month > v_current THEN
    RAISE EXCEPTION 'Select the current month or an earlier month' USING ERRCODE = 'LG001';
  END IF;
  IF p_entry_date IS NOT NULL THEN
    IF p_items IS NULL THEN
      RAISE EXCEPTION 'Select the items that use a different date' USING ERRCODE = 'LG001';
    END IF;
    IF p_entry_date < v_month OR p_entry_date >= (v_current + interval '1 month')::date THEN
      RAISE EXCEPTION 'Select a date after the closed month and not after the current month' USING ERRCODE = 'LG001';
    END IF;
  END IF;
  RETURN QUERY SELECT * FROM ledger_post_month(p_restaurant_id, v_month, p_items, p_entry_date);
END $$;

-- Reverse the entry of one item and month. The month is then open again.
-- p_reversal_date: only when the date of the entry is in a closed month.
CREATE FUNCTION public.undo_monthly_entry(
  p_item_type text, p_item_id uuid, p_month date, p_reason text, p_reversal_date date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_month      date := date_trunc('month', p_month::timestamp)::date;
  v_entry      uuid;
BEGIN
  IF p_item_type = 'asset' THEN
    SELECT restaurant_id INTO v_restaurant FROM assets WHERE id = p_item_id;
  ELSE
    SELECT restaurant_id INTO v_restaurant FROM amortization_schedules WHERE id = p_item_id;
  END IF;
  IF v_restaurant IS NULL THEN RAISE EXCEPTION 'Item not found'; END IF;
  PERFORM ledger_assert_access(v_restaurant, 'edit:assets');
  PERFORM ledger_assert_access(v_restaurant, 'edit:transactions');

  IF p_item_type = 'asset' THEN
    -- After a split, one entry belongs to both parts. Lock them in id order.
    PERFORM 1 FROM assets a
    WHERE a.restaurant_id = v_restaurant AND (a.id = p_item_id OR a.id IN (
      SELECT o.asset_id FROM asset_depreciation_schedule s
      JOIN asset_depreciation_schedule o ON o.journal_entry_id = s.journal_entry_id
      WHERE s.asset_id = p_item_id AND s.period_start_date < (v_month + interval '1 month')::date AND s.period_end_date >= v_month))
    ORDER BY a.id FOR UPDATE;
    -- One older entry can cover more than one month.
    SELECT s.journal_entry_id INTO v_entry FROM asset_depreciation_schedule s
    WHERE s.asset_id = p_item_id AND s.restaurant_id = v_restaurant
      AND s.period_start_date < (v_month + interval '1 month')::date AND s.period_end_date >= v_month;
  ELSE
    PERFORM 1 FROM amortization_schedules WHERE id = p_item_id FOR UPDATE;
    SELECT e.id INTO v_entry FROM journal_entries e
    WHERE e.restaurant_id = v_restaurant AND e.reference_type = 'amortization' AND e.reference_id = p_item_id
      AND e.reference_key = to_char(v_month, 'YYYY-MM')
      AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL;
  END IF;
  IF v_entry IS NULL THEN
    RAISE EXCEPTION 'This month has no entry' USING ERRCODE = 'LG006';
  END IF;
  PERFORM reverse_journal_entry(v_entry, p_reason, p_reversal_date);
END $$;

-- p_from_month: the first month that the cron job can post. NULL turns it off.
CREATE FUNCTION public.set_monthly_entries_auto(p_restaurant_id uuid, p_from_month date)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_month date := date_trunc('month', p_from_month::timestamp)::date;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:assets');
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:transactions');
  INSERT INTO monthly_entry_settings (restaurant_id, auto_from_month, updated_at, updated_by)
  VALUES (p_restaurant_id, v_month, now(), auth.uid())
  ON CONFLICT (restaurant_id) DO UPDATE
  SET auto_from_month = EXCLUDED.auto_from_month, updated_at = now(), updated_by = auth.uid();
  PERFORM log_ledger_event(p_restaurant_id, 'saved', 'monthly_entry_settings', p_restaurant_id, NULL,
    jsonb_build_object('auto_from_month', v_month));
END $$;

-- The open months of each restaurant that turned the cron job on. It reads the
-- ledger each time, so a missed day or a failed item needs no other step.
CREATE FUNCTION public.ledger_auto_months_due()
RETURNS TABLE (restaurant_id uuid, entry_month date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT DISTINCT s.restaurant_id, i.entry_month
  FROM monthly_entry_settings s
  CROSS JOIN LATERAL ledger_open_monthly_items(s.restaurant_id, ledger_last_complete_month(s.restaurant_id)) i
  WHERE i.status = 'due' AND i.entry_month >= s.auto_from_month
  ORDER BY s.restaurant_id, i.entry_month;
$$;

-- The cron job. It commits after each month of each restaurant. The locks are
-- thus short, and a timeout keeps the work that is complete. A procedure that
-- commits cannot have SECURITY DEFINER or SET, so each name has its schema.
CREATE PROCEDURE public.run_all_monthly_entries()
LANGUAGE plpgsql AS $$
DECLARE
  v_due record;
BEGIN
  FOR v_due IN SELECT d.restaurant_id, d.entry_month FROM public.ledger_auto_months_due() d LOOP
    BEGIN
      PERFORM public.ledger_post_month(v_due.restaurant_id, v_due.entry_month);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Monthly entries failed for restaurant %, month %: %', v_due.restaurant_id, v_due.entry_month, SQLERRM;
    END;
    COMMIT;
  END LOOP;
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('ledger_spread_amount', 'ledger_open_months', 'asset_depreciation_window',
               'ledger_open_monthly_items', 'ledger_post_month', 'ledger_auto_months_due',
               'ledger_last_complete_month', 'assets_check_remaining', 'assets_keep_disposed', 'asset_needs_disposal_entry',
               'ledger_close_check_depreciation', 'run_all_monthly_entries', 'assets_check_accounts', 'assets_keep_posted',
               'asset_depreciation_reversed')
  LOOP
    EXECUTE format('REVOKE ALL ON ROUTINE %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO service_role', f);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('calculate_asset_depreciation', 'split_asset', 'set_asset_depreciation_basis',
               'get_asset_register', 'get_asset_disposal_entries', 'resolve_asset_disposal',
               'save_amortization_schedule', 'stop_amortization_schedule', 'get_amortization_schedules',
               'get_monthly_entries', 'get_monthly_entry_summary', 'count_assets_due', 'undo_monthly_entry',
               'run_monthly_entries', 'set_monthly_entries_auto')
  LOOP
    EXECUTE format('REVOKE ALL ON ROUTINE %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO authenticated, service_role', f);
  END LOOP;
END $$;

DO $$
BEGIN
  PERFORM cron.unschedule('monthly-depreciation-and-amortization');
EXCEPTION WHEN OTHERS THEN
  -- The job does not exist yet (first run of this migration).
  NULL;
END $$;
SELECT cron.schedule(
  'monthly-depreciation-and-amortization',
  '40 9 * * *',
  $$CALL public.run_all_monthly_entries();$$
);
