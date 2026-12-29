-- A brand for a full register, a bank account or a payee, and the data of the setup guide.
-- Design: docs/superpowers/specs/2026-12-28-brand-setup-guide-design.md.
-- Rules: docs/accounting/packages/09-brand.md. Model: specs/tla/ledger-brand/LedgerBrand.tla.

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
-- 1. The settings
-- ---------------------------------------------------------------------------

-- A row for a full register. segment_id NULL is the answer "It sells more than
-- one". It gives no brand, so the setting of the ledger account still counts.
ALTER TABLE public.ledger_segment_items
  DROP CONSTRAINT ledger_segment_items_match_type_check,
  ADD CONSTRAINT ledger_segment_items_match_type_check CHECK (match_type IN ('item', 'category', 'register')),
  ADD CONSTRAINT ledger_segment_items_register_check
    CHECK (match_type <> 'register' OR (match_value = '*' AND pos_system <> ''));

-- The brand of the lines of one bank account, or of one payee.
CREATE TABLE public.ledger_segment_bank_sources (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id     uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  connected_bank_id uuid,
  payee             text CHECK (payee <> ''),  -- The result of bank_vendor_key
  money_in_only     boolean NOT NULL DEFAULT false,
  segment_id        uuid,                      -- NULL means Shared
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_segment_bank_sources_one_source CHECK (num_nonnulls(connected_bank_id, payee) = 1),
  CONSTRAINT ledger_segment_bank_sources_money_in CHECK (NOT money_in_only OR connected_bank_id IS NOT NULL),
  CONSTRAINT ledger_segment_bank_sources_key UNIQUE NULLS NOT DISTINCT (restaurant_id, connected_bank_id, payee),
  FOREIGN KEY (connected_bank_id, restaurant_id) REFERENCES public.connected_banks (id, restaurant_id) ON DELETE CASCADE,
  FOREIGN KEY (segment_id, restaurant_id) REFERENCES public.ledger_segments (id, restaurant_id)
);
CREATE INDEX idx_ledger_segment_bank_sources_bank ON public.ledger_segment_bank_sources (connected_bank_id);
CREATE INDEX idx_ledger_segment_bank_sources_segment ON public.ledger_segment_bank_sources (segment_id);
COMMENT ON COLUMN public.ledger_segment_bank_sources.money_in_only IS
  'The account gets the deposits of this brand, but it also pays costs for all brands. A cost stays Shared.';

-- The step where the owner stopped the setup guide.
CREATE TABLE public.ledger_segment_setup (
  restaurant_id uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  step          text NOT NULL CHECK (step IN ('names', 'registers', 'banks', 'costs', 'check')),
  finished_at   timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ledger_segment_bank_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_segment_setup        ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  -- The rule of 20261226110500_tax_preparer_limits.sql.
  v_preparer constant text := '(restaurant_id <> ALL ((SELECT public.tax_preparer_restaurant_ids())::uuid[])) IS NOT FALSE';
  t text;
BEGIN
  -- A payee comes from the bank lines, so its table needs the right to see them.
  CREATE POLICY "Members view brand bank sources" ON public.ledger_segment_bank_sources FOR SELECT TO authenticated
    USING (public.user_has_capability(restaurant_id, 'view:transactions'));
  CREATE POLICY "Editors manage brand bank sources" ON public.ledger_segment_bank_sources FOR ALL TO authenticated
    USING (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts') AND public.user_has_capability(restaurant_id, 'view:transactions'))
    WITH CHECK (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts') AND public.user_has_capability(restaurant_id, 'view:transactions'));
  CREATE POLICY "Members view the brand setup" ON public.ledger_segment_setup FOR SELECT TO authenticated
    USING (public.user_has_capability(restaurant_id, 'view:financial_statements'));
  CREATE POLICY "Editors manage the brand setup" ON public.ledger_segment_setup FOR ALL TO authenticated
    USING (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'))
    WITH CHECK (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'));
  FOREACH t IN ARRAY ARRAY['ledger_segment_bank_sources', 'ledger_segment_setup'] LOOP
    -- The guide is not for the tax preparer, also not for a read.
    EXECUTE format('CREATE POLICY tax_preparer_no_access ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (%s)', t, v_preparer);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('REVOKE TRUNCATE ON public.%I FROM authenticated', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. The order: user, rule, source of the line, account default, Shared
-- ---------------------------------------------------------------------------

-- The body of 20261226090000 plus the source of the line: the full register for
-- a sale, and the payee or the bank account for a bank line. A sale needs no
-- more queries than before, because this function runs for each item of a day.
CREATE OR REPLACE FUNCTION public.resolve_segment(
  p_restaurant_id  uuid,
  p_account_id     uuid,
  p_transaction_id uuid DEFAULT NULL,
  p_rule_id        uuid DEFAULT NULL,
  p_pos_system     text DEFAULT NULL,
  p_item_name      text DEFAULT NULL,
  p_pos_category   text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_type    account_type_enum;
  v_default uuid;
  v_segment uuid;
BEGIN
  SELECT account_type, default_segment_id INTO v_type, v_default
  FROM chart_of_accounts WHERE id = p_account_id AND restaurant_id = p_restaurant_id;
  -- Only a P&L line has a brand.
  IF v_type IS NULL OR v_type NOT IN ('revenue', 'cogs', 'expense') THEN
    RETURN NULL;
  END IF;

  IF p_transaction_id IS NOT NULL THEN
    SELECT segment_id INTO v_segment FROM ledger_segment_choices
    WHERE restaurant_id = p_restaurant_id AND transaction_id = p_transaction_id
      AND (account_id = p_account_id OR account_id IS NULL)
    ORDER BY account_id NULLS LAST LIMIT 1;
    IF FOUND THEN
      RETURN v_segment;
    END IF;
  END IF;

  IF p_rule_id IS NOT NULL THEN
    SELECT segment_id INTO v_segment FROM categorization_rules
    WHERE id = p_rule_id AND restaurant_id = p_restaurant_id;
  ELSIF (p_transaction_id IS NOT NULL OR p_item_name IS NOT NULL OR p_pos_category IS NOT NULL)
    AND EXISTS (SELECT 1 FROM categorization_rules
                WHERE restaurant_id = p_restaurant_id AND segment_id IS NOT NULL AND is_active
                  -- A bank rule must not start the search of the register rules for each item.
                  AND applies_to IN (CASE WHEN p_transaction_id IS NULL THEN 'pos_sales' ELSE 'bank_transactions' END, 'both')) THEN
    IF p_transaction_id IS NOT NULL THEN
      -- The rule counts only for the category that it sets.
      SELECT cr.segment_id INTO v_segment
      FROM bank_transactions bt
      CROSS JOIN LATERAL find_matching_rules_for_bank_transaction(p_restaurant_id, jsonb_build_object(
        'description', bt.description, 'amount', bt.amount, 'supplier_id', bt.supplier_id,
        'merchant_name', bt.merchant_name, 'connected_bank_id', bt.connected_bank_id)) m
      JOIN categorization_rules cr ON cr.id = m.rule_id
      WHERE bt.id = p_transaction_id AND bt.restaurant_id = p_restaurant_id
        AND CASE WHEN m.is_split_rule
              THEN m.split_categories @> jsonb_build_array(jsonb_build_object('category_id', p_account_id))
              ELSE m.category_id = p_account_id END;
    ELSE
      SELECT cr.segment_id INTO v_segment
      FROM find_matching_rules_for_pos_sale(p_restaurant_id, jsonb_build_object(
        'item_name', p_item_name, 'pos_category', p_pos_category)) m
      JOIN categorization_rules cr ON cr.id = m.rule_id;
    END IF;
  END IF;
  IF v_segment IS NOT NULL THEN
    RETURN v_segment;
  END IF;

  IF p_transaction_id IS NOT NULL THEN
    -- The payee says more about the line than the bank account.
    SELECT s.segment_id INTO v_segment
    FROM bank_transactions bt
    JOIN ledger_segment_bank_sources s ON s.restaurant_id = p_restaurant_id
     AND (s.payee = bank_vendor_key(bt.merchant_name, bt.description)
       OR (s.connected_bank_id = bt.connected_bank_id AND (bt.amount > 0 OR NOT s.money_in_only)))
    WHERE bt.id = p_transaction_id AND bt.restaurant_id = p_restaurant_id
    ORDER BY (s.payee IS NOT NULL) DESC
    LIMIT 1;
    IF FOUND THEN
      RETURN v_segment;
    END IF;
  ELSIF p_item_name IS NOT NULL OR p_pos_category IS NOT NULL OR p_pos_system IS NOT NULL THEN
    SELECT segment_id INTO v_segment FROM ledger_segment_items
    WHERE restaurant_id = p_restaurant_id
      AND ((match_type = 'item' AND match_value = lower(btrim(p_item_name)))
        OR (match_type = 'category' AND match_value = lower(btrim(p_pos_category)))
        OR (match_type = 'register' AND match_value = '*' AND segment_id IS NOT NULL))
      AND pos_system IN (COALESCE(p_pos_system, ''), '')
    ORDER BY CASE match_type WHEN 'item' THEN 1 WHEN 'category' THEN 2 ELSE 3 END, (pos_system <> '') DESC
    LIMIT 1;
    IF FOUND THEN
      RETURN v_segment;
    END IF;
  END IF;

  RETURN v_default;
END $$;

DO $$
BEGIN
  -- A Square refund has no item. The sub-select runs one time for each day.
  PERFORM pg_temp.replace_in_function('public.pos_sales_day_facts(uuid, date, text)',
    $o$  SELECT 'refund', '', NULL, NULL, -r.amount$o$,
    $n$  SELECT 'refund', '', NULL, (SELECT resolve_segment(p_restaurant_id, sales_role_account(p_restaurant_id, 'refunds'), p_pos_system => p_pos_source)),
         -r.amount$n$);
  -- The account of a kind and a category, one time for each category and not for each
  -- item. The accounts are the same as before. The preview of a month reads each day,
  -- so without this change it takes longer than the 8 seconds of the API.
  PERFORM pg_temp.replace_in_function('public.pos_sales_day_facts(uuid, date, text)',
    $o$    LEFT JOIN chart_of_accounts a ON a.id = c.category_id AND a.restaurant_id = p_restaurant_id
  )$o$,
    $n$    LEFT JOIN chart_of_accounts a ON a.id = c.category_id AND a.restaurant_id = p_restaurant_id
  ),
  role_accounts AS MATERIALIZED (
    SELECT k.kind, k.sale_type, CASE k.kind
             WHEN 'sale'     THEN sales_role_account(p_restaurant_id, 'sales', k.sale_type)
             WHEN 'discount' THEN sales_role_account(p_restaurant_id, 'discounts')
             WHEN 'refund'   THEN sales_role_account(p_restaurant_id, 'refunds')
             ELSE sales_role_account(p_restaurant_id, 'sales', k.kind) END AS id
    FROM (SELECT DISTINCT t.kind, t.sale_type FROM typed t
          WHERE t.kind IN ('sale', 'service_charge', 'fee', 'delivery_markup', 'discount', 'refund')) k
  )$n$);
  PERFORM pg_temp.replace_in_function('public.pos_sales_day_facts(uuid, date, text)',
    $o$COALESCE(i.account_id, CASE i.kind
               WHEN 'sale'     THEN sales_role_account(p_restaurant_id, 'sales', i.sale_type)
               WHEN 'discount' THEN sales_role_account(p_restaurant_id, 'discounts')
               WHEN 'refund'   THEN sales_role_account(p_restaurant_id, 'refunds')
               ELSE sales_role_account(p_restaurant_id, 'sales', i.kind) END),$o$,
    $n$COALESCE(i.account_id, (SELECT r.id FROM role_accounts r WHERE r.kind = i.kind AND r.sale_type = i.sale_type)),$n$);
  PERFORM pg_temp.replace_in_function('public.build_pos_sales_day_lines(uuid, date, text, uuid)',
    $o$resolve_segment(p_restaurant_id, v_over_short)$o$,
    $n$resolve_segment(p_restaurant_id, v_over_short, p_pos_system => p_pos_source)$n$);
  -- The change of past entries gives the transaction too, so both give the same brand.
  PERFORM pg_temp.replace_in_function('public.card_deposit_lines(uuid)',
    $o$resolve_segment(v_txn.restaurant_id, l.account_id)$o$,
    $n$resolve_segment(v_txn.restaurant_id, l.account_id, p_transaction_id)$n$);
END $$;

-- ---------------------------------------------------------------------------
-- 3. The past entries
-- ---------------------------------------------------------------------------

-- The bank entries that get a new brand. state is 'open', 'closed' (the month is
-- closed) or 'blocked' (the kernel refuses the entry).
CREATE FUNCTION public.ledger_segment_changes(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (transaction_id uuid, entry_id uuid, state text, new_lines jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bt.id, p.entry_id,
         CASE WHEN EXISTS (SELECT 1 FROM fiscal_periods fp WHERE fp.restaurant_id = p_restaurant_id AND fp.is_closed
                             AND je.entry_date BETWEEN fp.period_start AND fp.period_end) THEN 'closed'
              WHEN p.can_post THEN 'open' ELSE 'blocked' END,
         p.new_lines
  FROM journal_entries je
  JOIN bank_transactions bt ON bt.id = je.reference_id AND bt.restaurant_id = p_restaurant_id
  CROSS JOIN LATERAL ledger_segment_plan(p_restaurant_id, bt.id) p
  WHERE je.restaurant_id = p_restaurant_id AND je.reference_type = 'bank_transaction' AND je.reference_key = ''
    AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
    AND je.entry_date BETWEEN p_start AND p_end AND p.needs_change;
$$;

-- The body of 20261226090000, with the shared list of changes.
CREATE OR REPLACE FUNCTION public.retag_ledger_segments(
  p_restaurant_id uuid, p_start date, p_end date, p_confirm boolean DEFAULT false, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_open    uuid[];
  v_closed  integer;
  v_blocked integer;
  v_id      uuid;
  v_changed integer := 0;
  v_limit   integer := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_start IS NULL OR p_end IS NULL THEN
    RAISE EXCEPTION 'The period is missing' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(c.transaction_id ORDER BY c.transaction_id) FILTER (WHERE c.state = 'open'), '{}'),
         count(*) FILTER (WHERE c.state = 'closed'), count(*) FILTER (WHERE c.state = 'blocked')
    INTO v_open, v_closed, v_blocked
  FROM ledger_segment_changes(p_restaurant_id, p_start, p_end) c;

  IF p_confirm THEN
    -- Lock all rows of the batch before the first kernel call. A row lock
    -- after the period lock can deadlock (LedgerBrand_LockPerEntry.cfg).
    PERFORM ledger_lock_bank_lines(v_open[1:v_limit]);
    FOREACH v_id IN ARRAY v_open[1:v_limit] LOOP
      IF ledger_repost_segments(v_id, 'The brand settings changed') ->> 'action' = 'replaced' THEN
        v_changed := v_changed + 1;
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'confirm', p_confirm, 'to_change', cardinality(v_open), 'changed', v_changed,
    'remaining', cardinality(v_open) - CASE WHEN p_confirm THEN LEAST(cardinality(v_open), v_limit) ELSE 0 END,
    'closed', v_closed, 'blocked', v_blocked);
END $$;

-- The posted register days that get a new brand. A day is 'open' only when the
-- brand is the only difference. If something else also changed, the day is
-- 'blocked': Sales Posting shows it or posts it, with the new brands.
CREATE FUNCTION public.sales_day_segment_changes(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (sale_date date, pos_source text, entry_id uuid, state text, new_lines jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH days AS MATERIALIZED (
    SELECT d.sale_date, d.pos_source, d.journal_entry_id, d.status, d.approved_difference, d.posted_lines, s.difference_limit, s.sources,
           build_pos_sales_day_lines(p_restaurant_id, d.sale_date, d.pos_source) AS built,
           EXISTS (SELECT 1 FROM jsonb_to_recordset(d.posted_lines) AS l(kind text, account_id uuid)
                   JOIN chart_of_accounts a ON a.id = l.account_id AND a.is_active AND a.account_type = 'asset'
                   WHERE l.kind = 'card') AS keeps_card
    FROM pos_sales_days d
    JOIN journal_entries je ON je.id = d.journal_entry_id AND je.reversed_by_entry_id IS NULL
    JOIN sales_posting_settings s ON s.restaurant_id = d.restaurant_id
    WHERE d.restaurant_id = p_restaurant_id AND d.sale_date BETWEEN p_start AND p_end
      AND (s.sources->>d.pos_source)::boolean IS NOT FALSE
  ), sums AS (
    -- A positive amount is new, a negative amount is posted. A posted day keeps its
    -- card account while that account is active (_post_pos_sales_day), so a new choice
    -- is no difference then.
    SELECT d.sale_date, d.pos_source, x.kind, CASE WHEN x.kind <> 'card' OR NOT d.keeps_card THEN x.account_id END AS account_id, x.segment_id,
           sum(x.credit - x.debit) AS amount
    FROM days d
    CROSS JOIN LATERAL (
      SELECT l.kind, l.account_id, l.segment_id, l.debit, l.credit
      FROM jsonb_to_recordset(d.built->'lines') AS l(kind text, account_id uuid, segment_id uuid, debit numeric, credit numeric)
      UNION ALL
      SELECT l.kind, l.account_id, l.segment_id, l.credit, l.debit
      FROM jsonb_to_recordset(d.posted_lines) AS l(kind text, account_id uuid, segment_id uuid, debit numeric, credit numeric)) x
    GROUP BY 1, 2, 3, 4, 5
  ), diffs AS (
    SELECT y.sale_date, y.pos_source, bool_or(y.other) AS other_change
    FROM (SELECT s.sale_date, s.pos_source, sum(s.amount) <> 0 AS other,
                 -- A brand change moves an amount from one brand to another.
                 count(*) FILTER (WHERE s.amount <> 0) > 1 AS brand
          FROM sums s GROUP BY s.sale_date, s.pos_source, s.kind, s.account_id) y
    GROUP BY 1, 2 HAVING bool_or(y.brand)
  )
  SELECT d.sale_date, d.pos_source, d.journal_entry_id,
         CASE WHEN EXISTS (SELECT 1 FROM fiscal_periods fp WHERE fp.restaurant_id = p_restaurant_id AND fp.is_closed
                             AND d.sale_date BETWEEN fp.period_start AND fp.period_end) THEN 'closed'
              WHEN f.other_change OR d.status <> 'posted' OR jsonb_array_length(d.built->'missing') > 0
                OR ledger_entry_is_reconciled(d.journal_entry_id)
                OR (abs((d.built->>'difference')::numeric) > d.difference_limit
                    AND d.approved_difference IS DISTINCT FROM (d.built->>'difference')::numeric)
                -- A different register has sales, and the owner did not choose one.
                OR ((d.sources->>d.pos_source) IS NULL AND EXISTS (
                      SELECT 1 FROM unified_sales us WHERE us.restaurant_id = p_restaurant_id AND us.sale_date = d.sale_date
                        AND us.pos_system <> d.pos_source AND (d.sources->>us.pos_system)::boolean IS NOT FALSE))
                OR EXISTS (SELECT 1 FROM unified_sales us WHERE us.restaurant_id = p_restaurant_id AND us.sale_date = d.sale_date
                             AND us.pos_system = d.pos_source AND us.unaccepted_by IS NOT NULL) THEN 'blocked'
              ELSE 'open' END,
         d.built->'lines'
  FROM days d JOIN diffs f USING (sale_date, pos_source);
$$;

-- The same contract as retag_ledger_segments, for register days. _post_pos_sales_day
-- reads the sales and the brands again under the lock of the day. The month can
-- close after the list, and a sync can add a sale. So each day has its own block:
-- a day that cannot post, or that gets a different total in an account, keeps its
-- status, its entry and its queue rows (specs/tla/ledger-brand/SalesDayRetag_NoRollback.cfg
-- and SalesDayRetag_AnyChange.cfg). Sales Posting then posts the new sale.
CREATE FUNCTION public.retag_sales_days(
  p_restaurant_id uuid, p_start date, p_end date, p_confirm boolean DEFAULT false, p_limit integer DEFAULT 31)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_open     jsonb;
  v_count    integer;
  v_closed   integer;
  v_blocked  integer;
  v_day      record;
  v_result   jsonb;
  v_before   jsonb;
  v_accounts uuid[] := '{}';
  v_changed  integer := 0;
  v_done     integer := 0;
  v_started  timestamptz := clock_timestamp();
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_start IS NULL OR p_end IS NULL OR p_end - p_start > 31 THEN
    RAISE EXCEPTION 'Choose a maximum of 32 days' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('d', c.sale_date, 's', c.pos_source) ORDER BY c.sale_date, c.pos_source)
                    FILTER (WHERE c.state = 'open'), '[]'),
         count(*) FILTER (WHERE c.state = 'open'), count(*) FILTER (WHERE c.state = 'closed'), count(*) FILTER (WHERE c.state = 'blocked')
    INTO v_open, v_count, v_closed, v_blocked
  FROM sales_day_segment_changes(p_restaurant_id, p_start, p_end) c;

  IF p_confirm THEN
    SELECT COALESCE(jsonb_agg(x ORDER BY n), '[]') INTO v_open
    FROM jsonb_array_elements(v_open) WITH ORDINALITY AS t(x, n) WHERE n <= LEAST(GREATEST(COALESCE(p_limit, 31), 1), 100);
    -- Lock all rows of the batch before the first post, in the order of post_pos_sales_days.
    PERFORM 1 FROM pos_sales_days d
    JOIN jsonb_to_recordset(v_open) AS x(d date, s text) ON x.d = d.sale_date AND x.s = d.pos_source
    WHERE d.restaurant_id = p_restaurant_id
    ORDER BY d.sale_date, d.pos_source FOR UPDATE OF d;
    FOR v_day IN SELECT x.d, x.s FROM jsonb_to_recordset(v_open) AS x(d date, s text) ORDER BY x.d, x.s LOOP
      -- The API stops after 8 seconds. The next call does the other days.
      EXIT WHEN v_done > 0 AND clock_timestamp() - v_started > interval '4 seconds';
      v_done := v_done + 1;
      BEGIN
        SELECT d.posted_lines INTO v_before FROM pos_sales_days d
        WHERE d.restaurant_id = p_restaurant_id AND d.sale_date = v_day.d AND d.pos_source = v_day.s;
        v_result := _post_pos_sales_day(p_restaurant_id, v_day.d, v_day.s, 'user');
        IF v_result->>'status' <> 'posted' THEN
          RAISE EXCEPTION 'The day did not post: %', v_result->>'status' USING ERRCODE = 'LG006';
        END IF;
        IF EXISTS (
          SELECT 1 FROM (
            SELECT l.account_id, l.credit - l.debit AS amount
            FROM pos_sales_days d
            CROSS JOIN LATERAL jsonb_to_recordset(d.posted_lines) AS l(account_id uuid, debit numeric, credit numeric)
            WHERE d.restaurant_id = p_restaurant_id AND d.sale_date = v_day.d AND d.pos_source = v_day.s
            UNION ALL
            SELECT l.account_id, l.debit - l.credit
            FROM jsonb_to_recordset(v_before) AS l(account_id uuid, debit numeric, credit numeric)) x
          GROUP BY x.account_id HAVING sum(x.amount) <> 0) THEN
          RAISE EXCEPTION 'The sales of the day changed' USING ERRCODE = 'LG006';
        END IF;
        v_accounts := v_accounts || ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_result->'accounts', '[]'))::uuid);
        v_changed := v_changed + 1;
      EXCEPTION WHEN SQLSTATE 'LG001' OR SQLSTATE 'LG002' OR SQLSTATE 'LG004' OR SQLSTATE 'LG006' THEN
        v_blocked := v_blocked + 1;
      END;
    END LOOP;
    IF cardinality(v_accounts) > 0 THEN
      PERFORM ledger_refresh_balances(ARRAY(SELECT DISTINCT unnest(v_accounts)));
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'confirm', p_confirm, 'to_change', v_count, 'changed', v_changed,
    'remaining', v_count - v_done, 'closed', v_closed, 'blocked', v_blocked);
END $$;

-- What the change of past entries does to one month. It writes nothing. The
-- amounts are before the division of the Shared column.
CREATE FUNCTION public.preview_ledger_segments(p_restaurant_id uuid, p_start date, p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start OR p_end >= p_start + interval '1 month' THEN
    RAISE EXCEPTION 'Choose a maximum of one month' USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH bank AS MATERIALIZED (
      SELECT * FROM ledger_segment_changes(p_restaurant_id, p_start, p_end)
    ), days AS MATERIALIZED (
      SELECT * FROM sales_day_segment_changes(p_restaurant_id, p_start, p_end)
    ), changes AS (
      SELECT entry_id, new_lines FROM bank WHERE state = 'open'
      UNION ALL SELECT entry_id, new_lines FROM days WHERE state = 'open'
    ), lines AS (
      SELECT l.account_id, l.segment_id, l.credit_amount - l.debit_amount AS amount, true AS is_now, c.entry_id IS NULL AS is_after
      FROM journal_entries je
      JOIN journal_entry_lines l ON l.journal_entry_id = je.id
      LEFT JOIN changes c ON c.entry_id = je.id
      WHERE je.restaurant_id = p_restaurant_id AND je.entry_date BETWEEN p_start AND p_end
      UNION ALL
      SELECT x.account_id, x.segment_id, x.credit - x.debit, false, true
      FROM changes c
      CROSS JOIN LATERAL jsonb_to_recordset(c.new_lines) AS x(account_id uuid, segment_id uuid, debit numeric, credit numeric)
    ), sums AS MATERIALIZED (
      SELECT l.segment_id,
             COALESCE(sum(l.amount) FILTER (WHERE a.section = 'sales' AND l.is_now), 0) AS sales_now,
             COALESCE(sum(l.amount) FILTER (WHERE a.section = 'sales' AND l.is_after), 0) AS sales_after,
             COALESCE(-sum(l.amount) FILTER (WHERE a.section <> 'sales' AND l.is_now), 0) AS costs_now,
             COALESCE(-sum(l.amount) FILTER (WHERE a.section <> 'sales' AND l.is_after), 0) AS costs_after
      FROM lines l JOIN get_income_statement_accounts(p_restaurant_id) a ON a.account_id = l.account_id
      GROUP BY l.segment_id
    ), cols AS (
      SELECT 1 AS part, s.sort_order, s.id AS segment_id, s.name, 'segment' AS type,
             COALESCE(x.sales_now, 0) AS sales_now, COALESCE(x.sales_after, 0) AS sales_after,
             COALESCE(x.costs_now, 0) AS costs_now, COALESCE(x.costs_after, 0) AS costs_after
      FROM ledger_segments s LEFT JOIN sums x ON x.segment_id = s.id
      WHERE s.restaurant_id = p_restaurant_id AND (s.is_active OR x.segment_id IS NOT NULL)
      UNION ALL
      SELECT 2, 0, NULL, 'Shared', 'shared', COALESCE(sum(sales_now), 0), COALESCE(sum(sales_after), 0),
             COALESCE(sum(costs_now), 0), COALESCE(sum(costs_after), 0) FROM sums WHERE segment_id IS NULL
      UNION ALL
      SELECT 3, 0, NULL, 'Total', 'total', COALESCE(sum(sales_now), 0), COALESCE(sum(sales_after), 0),
             COALESCE(sum(costs_now), 0), COALESCE(sum(costs_after), 0) FROM sums
    )
    SELECT jsonb_build_object(
      'bank', (SELECT jsonb_build_object('to_change', count(*) FILTER (WHERE state = 'open'),
                 'closed', count(*) FILTER (WHERE state = 'closed'), 'blocked', count(*) FILTER (WHERE state = 'blocked')) FROM bank),
      'sales', (SELECT jsonb_build_object('to_change', count(*) FILTER (WHERE state = 'open'),
                 'closed', count(*) FILTER (WHERE state = 'closed'), 'blocked', count(*) FILTER (WHERE state = 'blocked')) FROM days),
      'columns', (SELECT jsonb_agg(to_jsonb(c) - 'part' - 'sort_order' ORDER BY c.part, c.sort_order, c.name, c.segment_id) FROM cols c)));
END $$;

-- ---------------------------------------------------------------------------
-- 4. The lists of the guide
-- ---------------------------------------------------------------------------

-- The one active brand whose name is in the text. NULL: no brand, or more than one.
CREATE FUNCTION public.segment_in_text(p_restaurant_id uuid, p_text text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN count(*) = 1 THEN min(s.id::text)::uuid END
  FROM ledger_segments s
  CROSS JOIN LATERAL (SELECT btrim(regexp_replace(lower(s.name), '[^a-z0-9]+', ' ', 'g')) AS name) n
  WHERE s.restaurant_id = p_restaurant_id AND s.is_active AND length(n.name) > 2
    AND strpos(' ' || regexp_replace(lower(p_text), '[^a-z0-9]+', ' ', 'g') || ' ', ' ' || n.name || ' ') > 0;
$$;

-- Each register with sales in the last 90 days, or with an answer.
CREATE FUNCTION public.get_segment_registers(p_restaurant_id uuid)
RETURNS TABLE (pos_system text, sale_count bigint, exception_count bigint,
               is_set boolean, segment_id uuid, is_in_books boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  RETURN QUERY
  WITH sold AS (
    SELECT us.pos_system, count(*) AS n
    FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= current_date - 90
      AND us.adjustment_type IS NULL AND us.parent_sale_id IS NULL
    GROUP BY us.pos_system
  ), answers AS (
    SELECT i.pos_system, count(*) FILTER (WHERE i.match_type <> 'register') AS exceptions,
           bool_or(i.match_type = 'register') AS is_set,
           min(i.segment_id::text) FILTER (WHERE i.match_type = 'register') AS segment
    FROM ledger_segment_items i
    WHERE i.restaurant_id = p_restaurant_id AND i.pos_system <> ''
    GROUP BY i.pos_system
  )
  SELECT pos_system, COALESCE(s.n, 0), COALESCE(a.exceptions, 0), COALESCE(a.is_set, false), a.segment::uuid,
         EXISTS (SELECT 1 FROM sales_posting_settings x WHERE x.restaurant_id = p_restaurant_id
                   AND (x.sources->>pos_system)::boolean IS NOT FALSE)
  FROM sold s FULL JOIN answers a USING (pos_system)
  ORDER BY COALESCE(s.n, 0) DESC, pos_system;
END $$;

-- The categories and the items of one register in the last 90 days, with their
-- brand. p_pos_system '' gives all registers, with the choices for all registers.
-- applies_to: 'register' or 'all', for a row that has a choice. has_all_choice: a row for
-- all registers exists, also below a row for this register.
-- get_segment_pos_candidates stays for one release, because an open browser calls it.
CREATE FUNCTION public.get_segment_register_items(
  p_restaurant_id uuid, p_pos_system text DEFAULT '', p_search text DEFAULT NULL, p_limit integer DEFAULT 100)
RETURNS TABLE (match_type text, match_value text, label text, pos_category text, sale_count bigint,
               example_items text[], is_set boolean, segment_id uuid, applies_to text, has_all_choice boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  RETURN QUERY
  WITH sales AS MATERIALIZED (
    SELECT us.item_name AS item, us.pos_category AS cat, count(*) AS n
    FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= current_date - 90
      AND (p_pos_system = '' OR us.pos_system = p_pos_system)
      AND us.adjustment_type IS NULL AND us.parent_sale_id IS NULL
    GROUP BY us.item_name, us.pos_category
  ), ranked AS (
    SELECT lower(btrim(cat)) AS val, btrim(item) AS item,
           row_number() OVER (PARTITION BY lower(btrim(cat)) ORDER BY sum(n) DESC, btrim(item)) AS rank
    FROM sales WHERE btrim(cat) <> '' AND btrim(item) <> '' GROUP BY 1, 2
  ), found AS (
    SELECT 'category'::text AS kind, lower(btrim(cat)) AS val, min(btrim(cat)) AS lbl, NULL::text AS cat, sum(n)::bigint AS n
    FROM sales WHERE btrim(cat) <> '' GROUP BY 2
    UNION ALL
    SELECT 'item', lower(btrim(item)), min(btrim(item)), min(btrim(sales.cat)), sum(n)::bigint
    FROM sales WHERE btrim(item) <> '' GROUP BY 2
  )
  SELECT f.kind, f.val, f.lbl, f.cat, f.n,
         (SELECT array_agg(r.item ORDER BY r.rank) FROM ranked r WHERE r.val = CASE f.kind WHEN 'category' THEN f.val ELSE lower(f.cat) END AND r.rank <= 3),
         i.id IS NOT NULL, i.segment_id, CASE WHEN i.id IS NULL THEN NULL WHEN i.pos_system = '' THEN 'all' ELSE 'register' END,
         COALESCE(i.has_all, false)
  FROM found f
  LEFT JOIN LATERAL (
    SELECT x.id, x.segment_id, x.pos_system, bool_or(x.pos_system = '') OVER () AS has_all FROM ledger_segment_items x
    WHERE x.restaurant_id = p_restaurant_id AND x.match_type = f.kind AND x.match_value = f.val AND x.pos_system IN (p_pos_system, '')
    ORDER BY (x.pos_system <> '') DESC LIMIT 1) i ON true
  WHERE COALESCE(btrim(p_search), '') = '' OR strpos(f.val, lower(btrim(p_search))) > 0
     OR (f.kind = 'category' AND EXISTS (SELECT 1 FROM ranked r WHERE r.val = f.val AND strpos(lower(r.item), lower(btrim(p_search))) > 0))
  ORDER BY f.kind, f.n DESC, f.val
  LIMIT LEAST(GREATEST(p_limit, 1), 500);
END $$;

-- Each bank account with lines in the last 12 months, or with an answer.
CREATE FUNCTION public.get_segment_bank_accounts(p_restaurant_id uuid)
RETURNS TABLE (connected_bank_id uuid, label text, is_connected boolean, line_count bigint,
               is_set boolean, segment_id uuid, money_in_only boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT b.id, bank_row_label(b), b.status = 'connected', t.n, s.id IS NOT NULL, s.segment_id, COALESCE(s.money_in_only, false)
  FROM connected_banks b
  CROSS JOIN LATERAL (SELECT count(*) AS n FROM bank_transactions bt
    WHERE bt.connected_bank_id = b.id AND bt.restaurant_id = b.restaurant_id AND bt.transaction_date >= current_date - 365) t
  LEFT JOIN ledger_segment_bank_sources s ON s.connected_bank_id = b.id AND s.restaurant_id = b.restaurant_id
  WHERE b.restaurant_id = p_restaurant_id AND (t.n > 0 OR s.id IS NOT NULL)
  ORDER BY b.status = 'connected' DESC, bank_row_label(b), b.id;
END $$;

-- The payees of the last 12 months, and the rules that have a brand or name one.
-- can_edit: only an owner or a manager can change a rule (the policy of the table).
-- First the rows with a brand, then the suggestions, then the largest payees.
CREATE FUNCTION public.get_segment_cost_candidates(p_restaurant_id uuid, p_search text DEFAULT NULL, p_limit integer DEFAULT 30)
RETURNS TABLE (source text, source_key text, label text, line_count bigint, money_in numeric, money_out numeric,
               is_set boolean, segment_id uuid, suggested_segment_id uuid, can_edit boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_edits_rules boolean := auth.uid() IS NULL OR user_has_role(p_restaurant_id, ARRAY['owner', 'manager']);
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH paid AS MATERIALIZED (
    SELECT bank_vendor_key(bt.merchant_name, bt.description) AS payee, count(*) AS n,
           COALESCE(sum(bt.amount) FILTER (WHERE bt.amount > 0), 0) AS money_in,
           COALESCE(-sum(bt.amount) FILTER (WHERE bt.amount < 0), 0) AS money_out
    FROM bank_transactions bt
    WHERE bt.restaurant_id = p_restaurant_id AND bt.transaction_date >= current_date - 365
      AND NOT bt.is_transfer AND bt.excluded_reason IS NULL
    GROUP BY 1
  ), found AS (
    SELECT 'payee'::text AS src, COALESCE(p.payee, s.payee) AS src_key, initcap(COALESCE(p.payee, s.payee)) AS lbl,
           COALESCE(p.n, 0) AS n, COALESCE(p.money_in, 0) AS money_in, COALESCE(p.money_out, 0) AS money_out,
           s.id IS NOT NULL AS is_set, s.segment_id AS segment,
           CASE WHEN s.id IS NULL THEN segment_in_text(p_restaurant_id, p.payee) END AS suggested,
           true AS can_edit
    FROM (SELECT * FROM paid WHERE paid.payee IS NOT NULL) p
    FULL JOIN (SELECT x.id, x.payee, x.segment_id FROM ledger_segment_bank_sources x WHERE x.restaurant_id = p_restaurant_id AND x.payee IS NOT NULL) s ON s.payee = p.payee
    UNION ALL
    SELECT 'rule', r.id::text, r.rule_name, 0, 0, 0, r.segment_id IS NOT NULL, r.segment_id, r.suggested, v_edits_rules
    FROM (SELECT cr.id, cr.rule_name, cr.segment_id,
                 CASE WHEN cr.segment_id IS NULL AND v_edits_rules THEN segment_in_text(p_restaurant_id, cr.rule_name) END AS suggested
          FROM categorization_rules cr
          WHERE cr.restaurant_id = p_restaurant_id AND cr.is_active AND cr.applies_to IN ('bank_transactions', 'both')) r
    WHERE r.segment_id IS NOT NULL OR r.suggested IS NOT NULL
  )
  SELECT f.src, f.src_key, f.lbl, f.n, f.money_in, f.money_out, f.is_set, f.segment, f.suggested, f.can_edit
  FROM found f
  WHERE COALESCE(btrim(p_search), '') = '' OR strpos(lower(f.lbl), lower(btrim(p_search))) > 0
  ORDER BY f.is_set DESC, f.suggested IS NOT NULL DESC, f.money_in + f.money_out DESC, f.lbl, f.src_key
  LIMIT LEAST(GREATEST(p_limit, 1), 200);
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('ledger_segment_changes', 'sales_day_segment_changes', 'segment_in_text', 'retag_sales_days', 'preview_ledger_segments',
               'get_segment_registers', 'get_segment_register_items', 'get_segment_bank_accounts', 'get_segment_cost_candidates')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION
  public.retag_sales_days(uuid, date, date, boolean, integer),
  public.preview_ledger_segments(uuid, date, date),
  public.get_segment_registers(uuid),
  public.get_segment_register_items(uuid, text, text, integer),
  public.get_segment_bank_accounts(uuid),
  public.get_segment_cost_candidates(uuid, text, integer)
TO authenticated;

COMMIT;
