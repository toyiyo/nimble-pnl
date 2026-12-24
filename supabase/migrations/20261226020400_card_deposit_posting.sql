-- Card deposits: a deposit clears the card money to collect, and the card fee
-- goes to the fee account. It reuses the links of refresh_deposit_matches.
-- post_bank_transaction_entry comes from package 1 (docs/accounting/CONTRACTS.md).

-- The expected amount must use the same payments as the daily sales entry. If not,
-- the card fee holds a refund or a declined payment. Only these filters change:
-- Toast subtracts refunds, Revel leaves out declined payments, Focus leaves out
-- void checks and checks that are not a sale of the day. The grants stay, because the signature is the same.
CREATE OR REPLACE FUNCTION public.deposit_match_source_toast(p_restaurant_id uuid, p_start date, p_end date, p_config jsonb)
 RETURNS TABLE(business_date date, expected_amount numeric, row_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_payment_type text;
BEGIN
  IF NOT (p_config ? 'card_payment_type') THEN
    RAISE EXCEPTION 'deposit_match_source_toast: source_config is missing required key "card_payment_type"';
  END IF;
  -- source_config is arbitrary JSON, so a JSON null or an all-whitespace
  -- string can reach this point. Either one would make the filter below
  -- match zero rows and silently report an expected total of zero, rather
  -- than raising, so normalize and reject blank up front.
  v_payment_type := NULLIF(btrim(p_config->>'card_payment_type'), '');
  IF v_payment_type IS NULL THEN
    RAISE EXCEPTION 'deposit_match_source_toast: source_config key "card_payment_type" cannot be null or blank';
  END IF;

  RETURN QUERY
  SELECT tp.payment_date, SUM(tp.amount + COALESCE(tp.tip_amount, 0) + COALESCE(r.total_price, 0) + COALESCE(t.total_price, 0))::numeric AS expected_amount,
         COUNT(*)::int AS row_count
  FROM public.toast_payments tp
  LEFT JOIN public.unified_sales r ON r.restaurant_id = tp.restaurant_id AND r.pos_system = 'toast'
    AND r.external_order_id = tp.toast_order_guid AND r.external_item_id = tp.toast_payment_guid || '_refund'
    AND r.parent_sale_id IS NULL AND r.sale_date = tp.payment_date
  LEFT JOIN public.unified_sales t ON t.restaurant_id = tp.restaurant_id AND t.pos_system = 'toast'
    AND t.external_order_id = tp.toast_order_guid AND t.external_item_id = tp.toast_payment_guid || '_tip_refund'
    AND t.parent_sale_id IS NULL AND t.sale_date = tp.payment_date
  WHERE tp.restaurant_id = p_restaurant_id
    AND tp.payment_date BETWEEN p_start AND p_end
    AND tp.payment_type = v_payment_type
    -- Only CAPTURED rows settle to the bank. DENIED, VOIDED, AUTHORIZED,
    -- CANCELLED, ERROR, OPEN, PROCESSING_VOID, and NULL rows do not.
    AND tp.payment_status = 'CAPTURED'
  GROUP BY tp.payment_date;
END;
$function$;

CREATE OR REPLACE FUNCTION public.deposit_match_source_revel(p_restaurant_id uuid, p_start date, p_end date, p_config jsonb)
 RETURNS TABLE(business_date date, expected_amount numeric, row_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_payment_types text[];
BEGIN
  v_payment_types := public.deposit_match_require_nonempty_array(
    p_config, 'card_payment_types', 'deposit_match_source_revel'
  );

  RETURN QUERY
  SELECT rp.payment_date, SUM(rp.amount + COALESCE(rp.tip_amount, 0))::numeric AS expected_amount,
         COUNT(*)::int AS row_count
  FROM public.revel_payments rp
  WHERE rp.restaurant_id = p_restaurant_id
    AND rp.payment_date BETWEEN p_start AND p_end
    AND (rp.raw_json->>'payment_type') = ANY(v_payment_types)
    AND lower(COALESCE(rp.payment_status, '')) <> 'declined'
  GROUP BY rp.payment_date;
END;
$function$;

CREATE OR REPLACE FUNCTION public.deposit_match_source_focus(p_restaurant_id uuid, p_start date, p_end date, p_config jsonb)
 RETURNS TABLE(business_date date, expected_amount numeric, row_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tender_names text[];
BEGIN
  v_tender_names := public.deposit_match_require_nonempty_array(
    p_config, 'card_tender_names', 'deposit_match_source_focus'
  );

  RETURN QUERY
  SELECT fp.business_date, SUM(fp.amount)::numeric AS expected_amount, COUNT(*)::int AS row_count
  FROM public.focus_payments fp
  WHERE fp.restaurant_id = p_restaurant_id
    AND fp.business_date BETWEEN p_start AND p_end
    AND fp.name = ANY(v_tender_names)
    AND NOT EXISTS (SELECT 1 FROM public.focus_orders o
      WHERE o.restaurant_id = fp.restaurant_id AND o.business_date = fp.business_date
        AND o.focus_check_id = fp.focus_check_id AND (o.is_voided OR o.check_status <> 'counted'))
  GROUP BY fp.business_date;
END;
$function$;

-- The lines that are not the bank line: {status, lines}. status is 'ready' or
-- the reason why a person must look at the deposit.
CREATE FUNCTION public.card_deposit_lines(p_transaction_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn      record;
  v_linked   numeric;
  v_first    date;
  v_lines    jsonb;
  v_missing  boolean;
BEGIN
  SELECT bt.restaurant_id, bt.amount, bt.is_split, s.start_date, cb.status::text AS bank_status,
         bt.is_transfer IS TRUE OR bt.excluded_reason IS NOT NULL OR bt.status = 'void' AS is_out,
         bank_txn_entry_day(bt.transaction_date, r.timezone) AS entry_day
    INTO v_txn
  FROM bank_transactions bt
  JOIN restaurants r ON r.id = bt.restaurant_id
  LEFT JOIN connected_banks cb ON cb.id = bt.connected_bank_id
  LEFT JOIN sales_posting_settings s ON s.restaurant_id = bt.restaurant_id
  WHERE bt.id = p_transaction_id;
  IF v_txn.start_date IS NULL OR v_txn.entry_day < v_txn.start_date THEN
    RETURN jsonb_build_object('status', 'before_start');
  END IF;
  IF v_txn.is_out THEN
    RETURN jsonb_build_object('status', 'excluded');
  END IF;
  IF v_txn.is_split THEN
    RETURN jsonb_build_object('status', 'split');
  END IF;

  SELECT sum(l.allocated_amount), min(i.business_date) INTO v_linked, v_first
  FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = p_transaction_id AND l.state = 'confirmed';
  -- A match refresh deletes the links of a bank that is not connected. That does
  -- not mean that a posted deposit is wrong.
  IF v_linked IS NULL AND v_txn.bank_status IS DISTINCT FROM 'connected' THEN
    RETURN jsonb_build_object('status', 'bank_offline');
  END IF;
  IF v_txn.amount <= 0 OR v_linked IS DISTINCT FROM v_txn.amount THEN
    RETURN jsonb_build_object('status', 'no_match');
  END IF;
  IF v_first < v_txn.start_date THEN
    RETURN jsonb_build_object('status', 'before_start');
  END IF;

  -- The fee comes from a row that a person can edit, so check it with the rule.
  IF EXISTS (
    SELECT 1 FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
    JOIN deposit_match_rules r ON r.id = i.rule_id
    WHERE l.bank_transaction_id = p_transaction_id AND l.state = 'confirmed'
      AND (i.fee_amount < 0 OR i.fee_amount > i.expected_amount * r.fee_pct_max / 100.0
             + GREATEST(r.amount_tolerance, i.expected_amount * r.amount_tolerance_pct))
  ) THEN
    RETURN jsonb_build_object('status', 'check_fee');
  END IF;

  -- One sales day can have two deposits. Each deposit takes a part of the fee
  -- in proportion. The running total keeps the cents exact.
  WITH item_links AS (
    SELECT l.bank_transaction_id, l.item_id, l.allocated_amount, i.fee_amount, r.pos_source,
           round(i.fee_amount * sum(l.allocated_amount) OVER w / sum(l.allocated_amount) OVER (PARTITION BY l.item_id), 2)
             AS fee_to_here,
           lag(l.allocated_amount) OVER w IS NULL AS is_first,
           sum(l.allocated_amount) OVER w - l.allocated_amount AS before_here,
           sum(l.allocated_amount) OVER (PARTITION BY l.item_id) AS item_total
    FROM deposit_match_links l
    JOIN deposit_match_items i ON i.id = l.item_id
    JOIN deposit_match_rules r ON r.id = i.rule_id
    WHERE l.state = 'confirmed'
      AND l.item_id IN (SELECT m.item_id FROM deposit_match_links m
                        WHERE m.bank_transaction_id = p_transaction_id AND m.state = 'confirmed')
    WINDOW w AS (PARTITION BY l.item_id ORDER BY l.bank_transaction_id ROWS UNBOUNDED PRECEDING)
  ),
  parts AS (
    SELECT pos_source, sum(allocated_amount) AS amount,
           sum(fee_to_here - round(fee_amount * before_here / item_total, 2)) AS fee
    FROM item_links WHERE bank_transaction_id = p_transaction_id
    GROUP BY pos_source
  ),
  lines AS (
    SELECT 1 AS n, pos_source, sales_role_account(v_txn.restaurant_id, 'card_receivable', pos_source) AS account_id,
           0::numeric AS debit, amount + fee AS credit, 'Card money collected' AS description
    FROM parts
    UNION ALL
    SELECT 2, pos_source, sales_role_account(v_txn.restaurant_id, 'card_fees', pos_source), fee, 0, 'Card fee'
    FROM parts WHERE fee > 0
  )
  -- The card receivable must be the first line: it becomes the bank category.
  SELECT jsonb_agg(jsonb_build_object('account_id', account_id, 'debit', debit, 'credit', credit,
                                      'description', description) ORDER BY n, pos_source),
         bool_or(account_id IS NULL)
    INTO v_lines, v_missing
  FROM lines;
  IF v_missing THEN
    RETURN jsonb_build_object('status', 'no_account');
  END IF;
  RETURN jsonb_build_object('status', 'ready', 'lines', v_lines);
END $$;

-- Post one deposit, or reverse the entry of this package when its match is gone.
-- The caller locks the bank rows and refreshes the balances. p_source 'system'
-- never changes the category that a person chose.
CREATE FUNCTION public._post_card_deposit(p_transaction_id uuid, p_source text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn     bank_transactions%ROWTYPE;
  v_posting card_deposit_postings%ROWTYPE;
  v_built   jsonb;
  v_ours    boolean;
  v_account uuid;
  v_entry   uuid;
  v_status  text;
BEGIN
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id FOR UPDATE;
  SELECT * INTO v_posting FROM card_deposit_postings WHERE bank_transaction_id = p_transaction_id;
  v_ours := COALESCE(v_posting.lines IS NOT NULL AND v_txn.is_categorized
                     AND v_txn.category_id = (v_posting.lines->0->>'account_id')::uuid, false);
  IF p_source = 'system' AND v_txn.is_categorized AND NOT v_ours THEN
    DELETE FROM card_deposit_postings WHERE bank_transaction_id = p_transaction_id;
    RETURN 'person_chose';
  END IF;

  v_built  := card_deposit_lines(p_transaction_id);
  v_status := v_built->>'status';
  IF v_status = 'ready' THEN
    PERFORM post_bank_transaction_entry(p_transaction_id, v_built->'lines', NULL, p_source, true);
    v_account := (v_built->'lines'->0->>'account_id')::uuid;
    UPDATE bank_transactions SET category_id = v_account, is_categorized = true, updated_at = now()
    WHERE id = p_transaction_id AND (category_id IS DISTINCT FROM v_account OR is_categorized IS NOT TRUE);
    v_status := 'posted';
  ELSIF v_ours AND v_status <> 'bank_offline' THEN
    FOR v_entry IN
      SELECT e.entry_id FROM ledger_bank_line_entries(v_txn.restaurant_id, p_transaction_id, NULL) e ORDER BY 1
    LOOP
      PERFORM ledger_reverse_bank_entry(v_entry, 'The deposit match changed', p_source, true);
    END LOOP;
    UPDATE bank_transactions SET category_id = NULL, is_categorized = false, updated_at = now()
    WHERE id = p_transaction_id;
  ELSE
    IF NOT v_ours THEN
      DELETE FROM card_deposit_postings WHERE bank_transaction_id = p_transaction_id;
    END IF;
    RETURN v_status;
  END IF;

  INSERT INTO card_deposit_postings (bank_transaction_id, restaurant_id, status, lines)
  VALUES (p_transaction_id, v_txn.restaurant_id, v_status, CASE WHEN v_status = 'posted' THEN v_built->'lines' END)
  ON CONFLICT (bank_transaction_id) DO UPDATE
    SET status = EXCLUDED.status, lines = EXCLUDED.lines, message = NULL, last_attempt_at = clock_timestamp();
  RETURN v_status;
END $$;

-- Each account that an entry of these bank lines ever used.
CREATE FUNCTION public.refresh_card_deposit_balances(p_transaction_ids uuid[])
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT ledger_refresh_balances(ARRAY(
    SELECT DISTINCT l.account_id FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.reference_type = 'bank_transaction' AND e.reference_id = ANY (p_transaction_ids)));
$$;

-- The user action. The labels of each status are in src/lib/salesPostingUi.ts.
CREATE FUNCTION public.post_card_deposits(p_restaurant_id uuid, p_transaction_ids uuid[])
RETURNS TABLE (bank_transaction_id uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id  uuid;
  v_ids uuid[];
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF cardinality(p_transaction_ids) > 100 THEN
    RAISE EXCEPTION 'Choose a maximum of 100 deposits';
  END IF;
  v_ids := ARRAY(SELECT bt.id FROM bank_transactions bt
                 WHERE bt.id = ANY (p_transaction_ids) AND bt.restaurant_id = p_restaurant_id);
  PERFORM ledger_lock_bank_lines(v_ids);
  FOR v_id IN SELECT DISTINCT x FROM unnest(p_transaction_ids) x ORDER BY x LOOP
    bank_transaction_id := v_id;
    IF NOT v_id = ANY (v_ids) THEN
      status := 'not_found';
    ELSE
      BEGIN
        status := _post_card_deposit(v_id, 'user');
      EXCEPTION WHEN SQLSTATE 'LG002' THEN
        status := 'closed_month';
      END;
    END IF;
    RETURN NEXT;
  END LOOP;
  PERFORM refresh_card_deposit_balances(v_ids);
END $$;

-- The cron job. It posts a matched deposit that has no category. It corrects or
-- reverses a deposit of this package when the match changed.
CREATE FUNCTION public.post_due_card_deposits(p_limit integer DEFAULT 100)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id      uuid;
  v_ids     uuid[];
  v_locked  uuid[];
  v_done    uuid[] := '{}';
  v_started timestamptz := clock_timestamp();
BEGIN
  -- MATERIALIZED: card_deposit_lines must run only for the few candidates.
  WITH candidates AS MATERIALIZED (
    SELECT bt.id, bt.restaurant_id, p.lines, p.last_attempt_at,
           -- The category of this package is still on the bank line.
           bt.is_categorized AND bt.category_id IS NOT DISTINCT FROM (p.lines->0->>'account_id')::uuid AS is_ours
    FROM sales_posting_settings s
    JOIN restaurants r ON r.id = s.restaurant_id
    JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0
      AND bt.transaction_date >= s.start_date - 1
    LEFT JOIN card_deposit_postings p ON p.bank_transaction_id = bt.id
    WHERE (p.lines IS NOT NULL OR (
             bt.is_categorized IS NOT TRUE
             AND EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed')))
      AND (p.status IS DISTINCT FROM 'error' OR p.last_attempt_at < now() - interval '1 hour')
      AND NOT EXISTS (SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = bt.restaurant_id AND f.is_closed
                        AND bank_txn_entry_day(bt.transaction_date, r.timezone) BETWEEN f.period_start AND f.period_end)
      -- Read a posted deposit again only after a change of its match. The hour
      -- covers a match transaction that started before the post. A posted deposit
      -- with no confirmed link is always a candidate.
      AND (p.lines IS NULL OR p.status = 'error'
        OR bt.is_categorized IS NOT TRUE OR bt.category_id IS DISTINCT FROM (p.lines->0->>'account_id')::uuid
        OR NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed')
        OR EXISTS (SELECT 1 FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
                   WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed'
                     AND GREATEST(l.updated_at, i.updated_at) > p.last_attempt_at - interval '1 hour'))
  ), built AS MATERIALIZED (
    SELECT c.*, card_deposit_lines(c.id) AS result FROM candidates c
  )
  SELECT array_agg(x.id ORDER BY x.turn, x.id) INTO v_ids FROM (
    SELECT b.id, row_number() OVER (PARTITION BY b.restaurant_id ORDER BY b.last_attempt_at NULLS FIRST, b.id) AS turn
    FROM built b
    WHERE (b.result->>'status' = 'ready' AND (b.lines IS DISTINCT FROM b.result->'lines' OR NOT b.is_ours))
       OR (b.result->>'status' NOT IN ('ready', 'bank_offline') AND b.lines IS NOT NULL)
    ORDER BY 2, 1 LIMIT p_limit
  ) x;

  -- Lock all source rows before the first post. Leave a row that a person uses.
  v_locked := ARRAY(SELECT bt.id FROM bank_transactions bt WHERE bt.id = ANY (v_ids) ORDER BY bt.id FOR UPDATE SKIP LOCKED);
  FOREACH v_id IN ARRAY v_locked LOOP
    EXIT WHEN clock_timestamp() - v_started > interval '5 seconds';
    BEGIN
      IF _post_card_deposit(v_id, 'system') <> 'person_chose' THEN
        v_done := v_done || v_id;
      END IF;
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE WARNING 'post_due_card_deposits: %: %', v_id, SQLERRM;
      INSERT INTO card_deposit_postings (bank_transaction_id, restaurant_id, status, message)
      SELECT v_id, bt.restaurant_id, 'error', SQLERRM FROM bank_transactions bt WHERE bt.id = v_id
      ON CONFLICT ON CONSTRAINT card_deposit_postings_pkey DO UPDATE
        SET status = 'error', message = EXCLUDED.message, last_attempt_at = clock_timestamp();
    END;
  END LOOP;
  IF cardinality(v_done) > 0 THEN
    PERFORM refresh_card_deposit_balances(v_done);
  END IF;
  RETURN cardinality(v_done);
END $$;

-- Deposits after the start date that a person or a rule put in a sales account.
CREATE FUNCTION public.get_deposits_categorized_as_sales(p_restaurant_id uuid)
RETURNS TABLE (row_key uuid, bank_transaction_id uuid, entry_day date, description text, amount numeric,
               account_id uuid, account_name text, match_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT c.row_key, bt.id, x.day, bt.description, c.amount, a.id, a.account_name, card_deposit_lines(bt.id)->>'status'
  FROM sales_posting_settings s
  JOIN restaurants r ON r.id = s.restaurant_id
  JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0
    AND bt.transaction_date >= s.start_date - 1
  CROSS JOIN LATERAL (SELECT bank_txn_entry_day(bt.transaction_date, r.timezone) AS day) x
  CROSS JOIN LATERAL (
    SELECT bt.id AS row_key, bt.category_id AS category_id, bt.amount AS amount WHERE bt.is_split IS NOT TRUE
    UNION ALL
    SELECT sp.id, sp.category_id, sp.amount FROM bank_transaction_splits sp WHERE bt.is_split AND sp.transaction_id = bt.id
  ) c
  JOIN chart_of_accounts a ON a.id = c.category_id AND a.account_type = 'revenue'
  WHERE s.restaurant_id = p_restaurant_id AND x.day >= s.start_date
    AND bt.excluded_reason IS NULL AND bt.status <> 'void'
    -- Interest and rebates are income, but they are not sales.
    AND (a.account_subtype::text IN ('sales', 'food_sales', 'beverage_sales', 'alcohol_sales', 'catering_income')
      OR is_gift_redemption_account(a.account_name, a.account_type::text)
      OR EXISTS (SELECT 1 FROM ledger_account_roles lr
                 WHERE lr.restaurant_id = p_restaurant_id AND lr.role = 'sales' AND lr.account_id = a.id))
  ORDER BY x.day DESC, bt.id
  LIMIT 90;
END $$;

-- The match refresh also runs as a cron job or as the service role. A user still
-- needs both capabilities.
DO $$
BEGIN
  PERFORM replace_in_function('public.refresh_deposit_matches(uuid, date, date)'::regprocedure, $o$  IF NOT (
    public.user_has_capability(p_restaurant_id, 'view:banking')$o$, $n$  -- No user: ledger_assert_access permits only the service role and a cron job.
  IF auth.uid() IS NULL THEN
    PERFORM public.ledger_assert_access(p_restaurant_id, 'view:banking');
  ELSIF NOT (
    public.user_has_capability(p_restaurant_id, 'view:banking')$n$);
END $$;
DROP FUNCTION public.replace_in_function(regprocedure, text, text);

-- The cron job for new matches. It reads the last 14 sales days of each
-- restaurant that posts its sales. The oldest refresh goes first.
CREATE FUNCTION public.refresh_due_deposit_matches()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_count      integer := 0;
  v_started    timestamptz := clock_timestamp();
BEGIN
  FOR v_restaurant IN
    SELECT s.restaurant_id FROM sales_posting_settings s
    WHERE EXISTS (SELECT 1 FROM deposit_match_rules r WHERE r.restaurant_id = s.restaurant_id AND r.active)
    ORDER BY (SELECT max(i.computed_at) FROM deposit_match_items i WHERE i.restaurant_id = s.restaurant_id) NULLS FIRST
  LOOP
    EXIT WHEN clock_timestamp() - v_started > interval '20 seconds';
    BEGIN
      PERFORM refresh_deposit_matches(v_restaurant, CURRENT_DATE - 14, CURRENT_DATE);
      v_count := v_count + 1;
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE WARNING 'refresh_due_deposit_matches: %: %', v_restaurant, SQLERRM;
    END;
  END LOOP;
  RETURN v_count;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
             'card_deposit_lines', '_post_card_deposit', 'refresh_card_deposit_balances', 'refresh_due_deposit_matches', 'post_card_deposits', 'post_due_card_deposits',
             'get_deposits_categorized_as_sales')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('post_card_deposits', 'get_deposits_categorized_as_sales') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

SELECT cron.schedule('refresh-deposit-matches', '27 * * * *', 'SELECT public.refresh_due_deposit_matches()');
SELECT cron.schedule('post-card-deposits', '8-59/10 * * * *', 'SELECT public.post_due_card_deposits()');
