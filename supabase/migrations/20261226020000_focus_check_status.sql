-- A Focus check counts one time, on its business day.
-- The daily file of Focus also holds checks that belong to a different day, for
-- example a check that stays open. The import counted such a check on each day.
-- Rule: docs/accounting/packages/02-sales.md, section 8.
-- Model: specs/tla/focus-check-days/FocusCheckDays.tla.

ALTER TABLE public.focus_orders
  ADD COLUMN station_opened_id text,
  -- The time of the file that wrote the row. An older file never changes it.
  ADD COLUMN feed_fetched_at timestamptz,
  -- counted:   the check is a sale of this day
  -- open:      it has no close time yet
  -- other_day: it closes on a different day, and the file of that day has it
  -- duplicate: the file of the day before or after also has it, and that row counts
  -- removed:   the last import of this day does not have it
  ADD COLUMN check_status text NOT NULL DEFAULT 'counted'
    CHECK (check_status IN ('counted', 'open', 'other_day', 'duplicate', 'removed')),
  ADD COLUMN check_status_at timestamptz;

-- updated_at is the time of the last import. The rollup compares it with the time
-- of the last file, so a change of the status must not move it.
DROP TRIGGER focus_orders_updated_at ON public.focus_orders;
CREATE TRIGGER focus_orders_updated_at BEFORE UPDATE ON public.focus_orders
  FOR EACH ROW WHEN (OLD.check_status_at IS NOT DISTINCT FROM NEW.check_status_at)
  EXECUTE FUNCTION public.set_focus_updated_at();

-- The first day of the rule. An existing connection keeps its old days until the
-- owner confirms the repair (repair_pos_import).
ALTER TABLE public.focus_connections ADD COLUMN check_rule_from date NOT NULL DEFAULT '-infinity';
UPDATE public.focus_connections SET check_rule_from = CURRENT_DATE;

-- The keys of the lines in the last file of each day.
CREATE TABLE public.focus_day_feeds (
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  business_date date NOT NULL,
  fetched_at    timestamptz NOT NULL,
  checks        jsonb NOT NULL,  -- {check id: {"items": [key], "payments": [key]}}
  PRIMARY KEY (restaurant_id, business_date)
);
ALTER TABLE public.focus_day_feeds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.focus_day_feeds FROM anon, authenticated;
COMMENT ON TABLE public.focus_day_feeds IS
  'Only the import and the rollup use this table. No client reads it.';

ALTER TABLE public.focus_order_items ADD COLUMN feed_fetched_at timestamptz;
ALTER TABLE public.focus_payments    ADD COLUMN feed_fetched_at timestamptz;

-- Two imports of one day can run at the same time. The last write wins without
-- this rule, also when its file is older. Then a closed check can open again, and
-- the fingerprint of the newer file stops each later import.
CREATE FUNCTION public.focus_keep_newer_file()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_new timestamptz := COALESCE(to_jsonb(NEW)->>'feed_fetched_at', to_jsonb(NEW)->>'fetched_at')::timestamptz;
  v_old timestamptz;
BEGIN
  IF v_new IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME IN ('focus_order_items', 'focus_payments') THEN
    SELECT feed_fetched_at INTO v_old FROM focus_orders
    WHERE restaurant_id = NEW.restaurant_id AND business_date = NEW.business_date AND focus_check_id = NEW.focus_check_id;
  ELSE
    v_old := COALESCE(to_jsonb(OLD)->>'feed_fetched_at', to_jsonb(OLD)->>'fetched_at')::timestamptz;
  END IF;
  RETURN CASE WHEN v_new < v_old THEN NULL ELSE NEW END;
END $$;
CREATE TRIGGER focus_keep_newer_file BEFORE UPDATE ON public.focus_orders
  FOR EACH ROW EXECUTE FUNCTION public.focus_keep_newer_file();
CREATE TRIGGER focus_keep_newer_file BEFORE UPDATE ON public.focus_day_feeds
  FOR EACH ROW EXECUTE FUNCTION public.focus_keep_newer_file();
CREATE TRIGGER focus_keep_newer_file BEFORE INSERT OR UPDATE ON public.focus_order_items
  FOR EACH ROW EXECUTE FUNCTION public.focus_keep_newer_file();
CREATE TRIGGER focus_keep_newer_file BEFORE INSERT OR UPDATE ON public.focus_payments
  FOR EACH ROW EXECUTE FUNCTION public.focus_keep_newer_file();

CREATE FUNCTION public._focus_parse_local_ts(p_raw text)
RETURNS timestamp LANGUAGE plpgsql IMMUTABLE STRICT SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_raw ~ '^\d{1,2}/\d{1,2}/\d{4} \d{1,2}:\d{2}(:\d{2})?$' THEN
    RETURN to_timestamp(p_raw, 'MM/DD/YYYY HH24:MI:SS')::timestamp;
  ELSIF p_raw ~ '^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}(:\d{2})?' THEN
    RETURN replace(p_raw, 'T', ' ')::timestamp;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;  -- A bad value must not stop the sync
END $$;

-- True when no file of the store has a close time. Then "open" has no meaning.
CREATE FUNCTION public.focus_has_no_close_times(p_restaurant_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM focus_orders WHERE restaurant_id = p_restaurant_id)
     AND NOT EXISTS (SELECT 1 FROM focus_orders
                     WHERE restaurant_id = p_restaurant_id AND btrim(closed_at_local) <> '');
$$;

-- The correct status of each check in a date range. It writes nothing.
-- For a store with no close times, a check that repeats counts in its last file.
CREATE FUNCTION public.focus_check_statuses(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (order_id uuid, business_date date, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH store AS MATERIALIZED (
    SELECT focus_has_no_close_times(p_restaurant_id) AS no_close_times
  ),
  checks AS (
    SELECT fo.id, fo.business_date, fo.focus_check_id, fo.opened_at_local, fo.station_opened_id, fo.is_voided,
           NULLIF(btrim(fo.closed_at_local), '') AS closed_raw,
           _focus_parse_local_ts(btrim(fo.closed_at_local)) AS closed,
           f.fetched_at IS NOT NULL AND NOT f.checks ? fo.focus_check_id AND COALESCE(fo.feed_fetched_at, fo.updated_at) < f.fetched_at AS is_removed
    FROM focus_orders fo CROSS JOIN store
    LEFT JOIN focus_day_feeds f ON f.restaurant_id = fo.restaurant_id AND f.business_date = fo.business_date
    WHERE fo.restaurant_id = p_restaurant_id
      -- One more day on each side: a close after midnight can be in two files.
      AND (store.no_close_times
        OR ((p_start IS NULL OR fo.business_date >= p_start - 1)
        AND (p_end   IS NULL OR fo.business_date <= p_end + 1)))
  ),
  placed AS (
    SELECT c.*,
      CASE
        WHEN c.is_voided THEN 'counted'      -- The rollup writes the void marker
        WHEN c.is_removed THEN 'removed'
        WHEN (SELECT no_close_times FROM store) THEN
          CASE WHEN c.opened_at_local IS NULL OR row_number() OVER (
              PARTITION BY c.is_voided, c.is_removed, c.focus_check_id, c.opened_at_local
              ORDER BY c.business_date DESC) = 1
            THEN 'counted' ELSE 'duplicate' END
        WHEN c.closed_raw IS NULL THEN 'open'
        WHEN c.closed IS NULL THEN 'counted' -- Closed, but the time is not readable
        WHEN c.closed::date = c.business_date
          OR (c.closed::date = c.business_date + 1 AND (c.closed::time < '12:00'
            -- The next file is there and does not have the check: do not lose it.
            OR (c.business_date + 1 IN (SELECT k.business_date FROM checks k)
              AND (c.opened_at_local, c.closed_raw, c.business_date + 1) NOT IN (
                SELECT k.opened_at_local, k.closed_raw, k.business_date FROM checks k
                WHERE k.opened_at_local IS NOT NULL AND k.closed_raw IS NOT NULL)))) THEN 'counted'
        ELSE 'other_day' END AS status
    FROM checks c
  )
  SELECT r.id, r.business_date, r.final FROM (
  SELECT p.id, p.business_date,
    -- Two files next to each other with the same open time and close time hold the
    -- same check, also when Focus gave it a new ID. A close before 06:00 counts in
    -- the earlier file. A later close counts in the file of its own date.
    CASE WHEN p.status = 'counted' AND NOT p.is_voided AND p.closed IS NOT NULL
          AND count(*) FILTER (WHERE p.status = 'counted' AND NOT p.is_voided) OVER (
            PARTITION BY p.opened_at_local, p.closed ORDER BY p.business_date
            RANGE BETWEEN interval '1 day' PRECEDING AND interval '1 day' PRECEDING) > 0
          AND p.closed::time < '06:00' THEN 'duplicate'
         WHEN p.status = 'counted' AND NOT p.is_voided AND p.closed IS NOT NULL
          AND count(*) FILTER (WHERE p.status = 'counted' AND NOT p.is_voided) OVER (
            PARTITION BY p.opened_at_local, p.closed ORDER BY p.business_date
            RANGE BETWEEN interval '1 day' FOLLOWING AND interval '1 day' FOLLOWING) > 0
          AND p.closed::time >= '06:00' THEN 'duplicate'
         ELSE p.status END AS final
  FROM placed p) r
  WHERE (p_start IS NULL OR r.business_date >= p_start) AND (p_end IS NULL OR r.business_date <= p_end);
$$;

-- Delete the old lines of each file, and set the status of each check. The range
-- has one more day on each side, because a new file can change its neighbor.
CREATE FUNCTION public.focus_refresh_check_status(p_restaurant_id uuid, p_start date, p_end date)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rule  date;
  v_start date;
  v_end   date := COALESCE(p_end + 1, 'infinity');
BEGIN
  SELECT max(check_rule_from) INTO v_rule
  FROM focus_connections WHERE restaurant_id = p_restaurant_id AND is_active;
  v_start := GREATEST(COALESCE(p_start - 1, '-infinity'), v_rule);
  IF focus_has_no_close_times(p_restaurant_id) THEN
    -- A new file can change the row of a much older file.
    v_start := v_rule;
    v_end   := 'infinity';
  ELSE
    -- After the first close time of a store, its earlier open checks must change.
    SELECT LEAST(v_start, min(business_date)) INTO v_start FROM focus_orders
    WHERE restaurant_id = p_restaurant_id AND business_date >= v_rule
      AND check_status = 'counted' AND NOT is_voided AND COALESCE(btrim(closed_at_local), '') = '';
  END IF;

  DELETE FROM focus_order_items i USING focus_day_feeds f
  WHERE f.restaurant_id = p_restaurant_id AND f.business_date BETWEEN v_start AND v_end
    AND i.restaurant_id = f.restaurant_id AND i.business_date = f.business_date
    AND f.checks ? i.focus_check_id AND COALESCE(i.feed_fetched_at, i.updated_at) < f.fetched_at
    AND NOT f.checks->i.focus_check_id->'items' ? i.item_key;
  DELETE FROM focus_payments p USING focus_day_feeds f
  WHERE f.restaurant_id = p_restaurant_id AND f.business_date BETWEEN v_start AND v_end
    AND p.restaurant_id = f.restaurant_id AND p.business_date = f.business_date
    AND f.checks ? p.focus_check_id AND COALESCE(p.feed_fetched_at, p.updated_at) < f.fetched_at
    AND NOT f.checks->p.focus_check_id->'payments' ? p.payment_key;

  UPDATE focus_orders fo SET check_status = s.status, check_status_at = clock_timestamp()
  FROM focus_check_statuses(p_restaurant_id, NULLIF(v_start, '-infinity'), NULLIF(v_end, 'infinity')) s
  WHERE fo.id = s.order_id AND fo.check_status IS DISTINCT FROM s.status;
END $$;

-- A tip for the driver of a delivery partner is not a sale. It is also not a tip
-- for the staff, so it is a pass-through line, not item_type 'tip'. The daily
-- ledger entry puts it in tips owed.
CREATE FUNCTION public.is_driver_tip_item(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_name ~* '(\m(driver|dispatch)\M.*\mtips?\M|\mtips?\M.*\mdriver\M)', false);
$$;

CREATE OR REPLACE FUNCTION public._focus_is_fee_item(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_name IS NOT NULL AND (
       lower(p_name) LIKE '%dispatch%fee%'   -- Dispatch Fee, Dispatch Service Fee, Dispatch Fee2
    OR lower(p_name) LIKE '%rails%upcharge%'  -- RailsUpcharge, Rails Upcharge
    OR (lower(p_name) LIKE '%driver%' AND public.is_driver_tip_item(p_name))  -- Dispatch Tip - Driver
  );
$$;

-- Change one part of a function that exists, and stop when the part is not there.
CREATE FUNCTION public.replace_in_function(p_function regprocedure, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_old text := pg_get_functiondef(p_function);
BEGIN
  IF position(p_old IN v_old) = 0 THEN
    RAISE EXCEPTION '% does not have the expected text: %', p_function, p_old;
  END IF;
  EXECUTE replace(v_old, p_old, p_new);
END $$;
REVOKE ALL ON FUNCTION public.replace_in_function(regprocedure, text, text) FROM PUBLIC, anon, authenticated;

-- The rollup: set the status first, delete the rows of a check that does not
-- count, and also read the neighbor days whose status changed.
DO $$
DECLARE
  f constant regprocedure := 'public._sync_focus_transactions_to_unified_sales_impl(uuid, date, date)';
BEGIN
  PERFORM replace_in_function(f, $o$  -- GUC flag: skip per-row triggers during bulk sync (transaction-local).
$o$, $n$  PERFORM public.focus_refresh_check_status(p_restaurant_id, p_start_date, p_end_date);

  -- GUC flag: skip per-row triggers during bulk sync (transaction-local).
$n$);
  PERFORM replace_in_function(f, $o$           fo.is_voided
    FROM public.focus_orders fo$o$, $n$           fo.is_voided, fo.check_status
    FROM public.focus_orders fo$n$);
  PERFORM replace_in_function(f, $o$      AND (p_start_date IS NULL OR fo.business_date >= p_start_date)
      AND (p_end_date   IS NULL OR fo.business_date <= p_end_date)$o$,
    $n$      AND (fo.check_status_at >= v_sync_start
        OR ((p_start_date IS NULL OR fo.business_date >= p_start_date)
        AND (p_end_date   IS NULL OR fo.business_date <= p_end_date)))$n$);
  PERFORM replace_in_function(f, $o$    IF v_order.is_voided THEN
$o$, $n$    IF v_order.check_status <> 'counted' THEN
      -- The check is not a sale of this day. One statement deletes the base rows
      -- and their split children, as in the void branch below.
      DELETE FROM public.unified_sales us
      WHERE us.restaurant_id     = p_restaurant_id
        AND us.pos_system        = 'focus'
        AND us.external_order_id = v_order_id;
    ELSIF v_order.is_voided THEN
$n$);
END $$;

-- The other readers of the Focus tables have the same error.
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT oid FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('get_item_sales', 'get_commission_lines', 'list_pos_logins', 'list_commission_item_candidates')
  LOOP
    PERFORM replace_in_function(f, 'AND NOT fo.is_voided', 'AND NOT fo.is_voided AND fo.check_status = ''counted''');
  END LOOP;
  FOR f IN SELECT oid FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'get_returning_guest_trends' LOOP
    PERFORM replace_in_function(f, '    WHERE fp.restaurant_id = p_restaurant_id
      AND fp.amount > 0', '    WHERE fp.restaurant_id = p_restaurant_id
      AND NOT EXISTS (SELECT 1 FROM focus_orders fo WHERE fo.restaurant_id = fp.restaurant_id
        AND fo.business_date = fp.business_date AND fo.focus_check_id = fp.focus_check_id AND fo.check_status <> ''counted'')
      AND fp.amount > 0');
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.focus_has_no_close_times(uuid), public._focus_parse_local_ts(text), public.focus_check_statuses(uuid, date, date),
  public.focus_keep_newer_file(),
  public.focus_refresh_check_status(uuid, date, date) FROM PUBLIC, anon, authenticated;
