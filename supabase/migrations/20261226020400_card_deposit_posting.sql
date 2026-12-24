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
  SELECT x.day, SUM(x.amount)::numeric AS expected_amount, COUNT(*)::int AS row_count
  FROM (
    SELECT tp.payment_date AS day, tp.amount + COALESCE(tp.tip_amount, 0) AS amount
    FROM public.toast_payments tp
    WHERE tp.restaurant_id = p_restaurant_id
      AND tp.payment_date BETWEEN p_start AND p_end
      AND tp.payment_type = v_payment_type
      -- Only CAPTURED rows settle to the bank. DENIED, VOIDED, AUTHORIZED,
      -- CANCELLED, ERROR, OPEN, PROCESSING_VOID, and NULL rows do not.
      AND tp.payment_status = 'CAPTURED'
    UNION ALL
    -- A refund comes from the sales row. Its day is the day of the refund.
    SELECT us.sale_date, us.total_price
    FROM public.unified_sales us
    JOIN public.toast_payments tp ON tp.restaurant_id = us.restaurant_id AND tp.toast_order_guid = us.external_order_id
      AND us.external_item_id IN (tp.toast_payment_guid || '_refund', tp.toast_payment_guid || '_tip_refund')
    WHERE us.restaurant_id = p_restaurant_id AND us.pos_system = 'toast' AND us.parent_sale_id IS NULL
      AND us.sale_date BETWEEN p_start AND p_end
      AND tp.payment_type = v_payment_type AND tp.payment_status = 'CAPTURED'
  ) x
  GROUP BY x.day;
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

-- Another job of the same restaurant waits, so the match cannot change between the
-- read and the commit of a post (model: MatchLock). Take it before a bank row.
CREATE FUNCTION public.deposit_match_lock_key(p_restaurant_id uuid)
RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT hashtextextended('deposit_match:' || p_restaurant_id, 0);
$$;

-- True when nobody can change the entry of a bank line now.
CREATE FUNCTION public.card_deposit_is_frozen(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bt.is_reconciled OR EXISTS (
    SELECT 1 FROM fiscal_periods f JOIN restaurants r ON r.id = f.restaurant_id
    WHERE f.restaurant_id = bt.restaurant_id AND f.is_closed
      AND bank_txn_entry_day(bt.transaction_date, r.timezone) BETWEEN f.period_start AND f.period_end)
  FROM bank_transactions bt WHERE bt.id = p_transaction_id;
$$;

-- The lines that are not the bank line: {status, lines, fees}. status is 'ready' or
-- the reason why a person must look at the deposit.
CREATE FUNCTION public.card_deposit_lines(p_transaction_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn      record;
  v_linked   numeric;
  v_before   numeric;
  v_lines    jsonb;
  v_fees     jsonb;
  v_missing  boolean;
BEGIN
  SELECT bt.restaurant_id, bt.amount, s.start_date,
         bt.is_transfer IS TRUE OR bt.excluded_reason IS NOT NULL OR bt.status = 'void' AS is_out,
         bank_txn_entry_day(bt.transaction_date, r.timezone) AS entry_day
    INTO v_txn
  FROM bank_transactions bt
  JOIN restaurants r ON r.id = bt.restaurant_id
  LEFT JOIN sales_posting_settings s ON s.restaurant_id = bt.restaurant_id
  WHERE bt.id = p_transaction_id;
  IF v_txn.start_date IS NULL OR v_txn.entry_day < v_txn.start_date THEN
    RETURN jsonb_build_object('status', 'before_start');
  END IF;
  IF v_txn.is_out THEN
    RETURN jsonb_build_object('status', 'excluded');
  END IF;

  SELECT sum(l.allocated_amount), COALESCE(sum(l.allocated_amount) FILTER (WHERE i.business_date < v_txn.start_date), 0)
    INTO v_linked, v_before
  FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = p_transaction_id AND l.state = 'confirmed';
  IF v_linked IS NULL THEN
    RETURN jsonb_build_object('status', 'no_match');
  END IF;
  IF v_txn.amount <= 0 OR v_linked <> v_txn.amount THEN
    RETURN jsonb_build_object('status', 'check_match');
  END IF;
  IF v_before = v_linked THEN
    RETURN jsonb_build_object('status', 'before_start');
  END IF;
  IF v_before > 0 THEN
    RETURN jsonb_build_object('status', 'crosses_start', 'before_start_amount', v_before, 'after_start_amount', v_linked - v_before);
  END IF;

  -- The fee comes from a row that a person can edit, so check it with the rule.
  IF EXISTS (
    SELECT 1 FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
    JOIN deposit_match_rules r ON r.id = i.rule_id
    WHERE l.bank_transaction_id = p_transaction_id AND l.state = 'confirmed'
      AND (i.status IN ('short', 'over') OR i.fee_amount < 0 OR i.fee_amount > i.expected_amount * r.fee_pct_max / 100.0
             + GREATEST(r.amount_tolerance, i.expected_amount * r.amount_tolerance_pct))
  ) THEN
    RETURN jsonb_build_object('status', 'check_fee');
  END IF;

  -- One sales day can have two deposits. A deposit that is reconciled or in a closed
  -- month keeps the fee that it posted. The other deposits share the rest of the fee
  -- in proportion. The running total keeps the cents exact.
  WITH item_links AS (
    SELECT l.bank_transaction_id, l.item_id, l.allocated_amount, i.fee_amount, r.pos_source, f.is_frozen,
           CASE WHEN f.is_frozen THEN COALESCE((p.fees->>l.item_id::text)::numeric, 0) END AS frozen_fee
    FROM deposit_match_links l
    JOIN deposit_match_items i ON i.id = l.item_id
    JOIN deposit_match_rules r ON r.id = i.rule_id
    LEFT JOIN card_deposit_postings p ON p.bank_transaction_id = l.bank_transaction_id AND p.lines IS NOT NULL
    CROSS JOIN LATERAL (SELECT card_deposit_is_frozen(l.bank_transaction_id) AS is_frozen) f
    WHERE l.state = 'confirmed'
      AND l.item_id IN (SELECT m.item_id FROM deposit_match_links m
                        WHERE m.bank_transaction_id = p_transaction_id AND m.state = 'confirmed')
  ),
  shared AS (
    SELECT x.*,
           x.fee_amount - COALESCE(sum(x.frozen_fee) OVER (PARTITION BY x.item_id), 0) AS open_fee,
           sum(x.allocated_amount) FILTER (WHERE NOT x.is_frozen) OVER (PARTITION BY x.item_id) AS open_total,
           sum(x.allocated_amount) FILTER (WHERE NOT x.is_frozen) OVER
             (PARTITION BY x.item_id ORDER BY x.bank_transaction_id ROWS UNBOUNDED PRECEDING) AS to_here
    FROM item_links x
  ),
  mine AS (
    SELECT s.item_id, s.pos_source, s.allocated_amount AS amount,
           CASE WHEN s.is_frozen THEN s.frozen_fee
                ELSE round(s.open_fee * s.to_here / s.open_total, 2)
                   - round(s.open_fee * (s.to_here - s.allocated_amount) / s.open_total, 2) END AS fee
    FROM shared s WHERE s.bank_transaction_id = p_transaction_id
  ),
  parts AS (
    SELECT pos_source, sum(amount) AS amount, sum(fee) AS fee FROM mine GROUP BY pos_source
  ),
  lines AS (
    SELECT 1 AS n, pos_source, sales_role_account(v_txn.restaurant_id, 'card_receivable', pos_source) AS account_id,
           0::numeric AS debit, amount + fee AS credit, 'Card money collected' AS description
    FROM parts
    UNION ALL
    -- A fee below zero corrects a fee that a frozen deposit posted.
    SELECT 2, pos_source, sales_role_account(v_txn.restaurant_id, 'card_fees', pos_source),
           GREATEST(fee, 0), GREATEST(-fee, 0), 'Card fee'
    FROM parts WHERE fee <> 0
  )
  -- The card receivable must be the first line: it becomes the bank category.
  SELECT jsonb_agg(jsonb_build_object('account_id', account_id, 'debit', debit, 'credit', credit,
                     'segment_id', resolve_segment(v_txn.restaurant_id, account_id),
                     'description', description) ORDER BY n, pos_source),
         bool_or(account_id IS NULL), (SELECT jsonb_object_agg(item_id, fee) FROM mine)
    INTO v_lines, v_missing, v_fees
  FROM lines;
  IF v_missing THEN
    RETURN jsonb_build_object('status', 'no_account');
  END IF;
  RETURN jsonb_build_object('status', 'ready', 'lines', v_lines, 'fees', v_fees);
END $$;

-- What to do with one deposit: {action, status, lines, fees}. It writes nothing.
--   post     post, or replace the entry
--   reverse  the amounts no longer agree
--   flag     only store the status: a reconciled deposit does not agree now
--   forget   a person chose a category, or took it away
--   none
-- The rule: a posted deposit reverses only when its amounts no longer agree, and
-- never when it is reconciled. An absent link alone is no reason.
CREATE FUNCTION public.card_deposit_plan(p_transaction_id uuid, p_source text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn      bank_transactions%ROWTYPE;
  v_posting  card_deposit_postings%ROWTYPE;
  v_built    jsonb;
  v_status   text;
  v_action   text;
  v_ours     boolean;
  v_set      boolean;
  v_disagree boolean;
BEGIN
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id;
  SELECT * INTO v_posting FROM card_deposit_postings WHERE bank_transaction_id = p_transaction_id;
  v_set  := v_txn.is_categorized OR v_txn.is_split;
  v_ours := COALESCE(v_posting.lines IS NOT NULL AND v_txn.is_categorized AND NOT v_txn.is_split
                     AND v_txn.category_id = (v_posting.lines->0->>'account_id')::uuid, false);
  v_built  := card_deposit_lines(p_transaction_id);
  v_status := v_built->>'status';

  IF v_ours THEN
    -- In each other status the link is absent or an account is not set. Then the entry stays.
    v_disagree := v_status IN ('check_match', 'check_fee', 'excluded') OR (v_status = 'no_match' AND v_posting.released)
      OR (v_status = 'ready' AND v_built->'lines' <> v_posting.lines)
      OR v_txn.amount <> (SELECT sum(x.credit - x.debit) FROM jsonb_to_recordset(v_posting.lines) AS x(debit numeric, credit numeric));
    v_action := CASE
      WHEN v_txn.is_reconciled THEN CASE WHEN (v_posting.status = 'reconciled') = v_disagree THEN 'none' ELSE 'flag' END
      WHEN v_status = 'ready' THEN CASE WHEN v_disagree OR v_posting.status <> 'posted' THEN 'post' ELSE 'none' END
      WHEN v_disagree THEN 'reverse'
      WHEN v_posting.status = 'reconciled' THEN 'flag'
      ELSE 'none' END;
    v_status := CASE WHEN v_action = 'reverse' THEN 'amount_changed'
                     WHEN v_txn.is_reconciled AND v_disagree THEN 'reconciled' ELSE 'posted' END;
  ELSIF v_set AND p_source = 'system' AND NOT card_deposit_set_by_rule(p_transaction_id) THEN
    v_status := 'person_chose';
    v_action := CASE WHEN v_posting.bank_transaction_id IS NULL THEN 'none' ELSE 'forget' END;
  ELSIF v_status <> 'ready' OR v_txn.is_reconciled OR (v_txn.is_split AND p_source <> 'system') THEN
    v_status := CASE WHEN v_status <> 'ready' THEN v_status WHEN v_txn.is_reconciled THEN 'reconciled' ELSE 'split' END;
    v_action := CASE WHEN v_posting.lines IS NOT NULL OR (v_posting.status = 'amount_changed' AND v_set) THEN 'forget' ELSE 'none' END;
  ELSE
    v_action := 'post';
    v_status := 'posted';
  END IF;
  RETURN v_built || jsonb_build_object('action', v_action, 'status', v_status, 'reason', v_built->>'status');
END $$;

-- True when a bank rule or the AI, and not a person, made each active entry.
CREATE FUNCTION public.card_deposit_set_by_rule(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(bool_and(e.entry_source IN ('rule', 'ai')), false)
  FROM bank_transactions bt
  CROSS JOIN LATERAL ledger_bank_line_entries(bt.restaurant_id, bt.id, bt.transfer_pair_id) x
  JOIN journal_entries e ON e.id = x.entry_id
  WHERE bt.id = p_transaction_id;
$$;

-- Do the plan for one deposit. The caller holds the match lock, locks the bank rows
-- and refreshes the balances. p_source 'system' never changes the category that a
-- person chose.
CREATE FUNCTION public._post_card_deposit(p_transaction_id uuid, p_source text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn     bank_transactions%ROWTYPE;
  v_plan    jsonb;
  v_status  text;
  v_account uuid;
  v_entry   uuid;
BEGIN
  -- Read the plan after the lock: a person can reconcile or categorize the line first.
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id FOR UPDATE;
  v_plan   := card_deposit_plan(p_transaction_id, p_source);
  v_status := v_plan->>'status';

  CASE v_plan->>'action'
  WHEN 'post' THEN
    PERFORM post_bank_transaction_entry(p_transaction_id, v_plan->'lines', NULL, p_source, true);
    v_account := (v_plan->'lines'->0->>'account_id')::uuid;
    DELETE FROM bank_transaction_splits WHERE v_txn.is_split AND transaction_id = p_transaction_id;
    UPDATE bank_transactions SET category_id = v_account, is_categorized = true, is_split = false, updated_at = now()
    WHERE id = p_transaction_id AND (category_id IS DISTINCT FROM v_account OR is_categorized IS NOT TRUE OR is_split);
    INSERT INTO card_deposit_postings (bank_transaction_id, restaurant_id, status, lines, fees)
    VALUES (p_transaction_id, v_txn.restaurant_id, 'posted', v_plan->'lines', v_plan->'fees')
    ON CONFLICT (bank_transaction_id) DO UPDATE
      SET status = 'posted', lines = EXCLUDED.lines, fees = EXCLUDED.fees, released = false, message = NULL,
          last_attempt_at = clock_timestamp();
  WHEN 'reverse' THEN
    FOR v_entry IN
      SELECT e.entry_id FROM ledger_bank_line_entries(v_txn.restaurant_id, p_transaction_id, NULL) e ORDER BY 1
    LOOP
      PERFORM ledger_reverse_bank_entry(v_entry, 'The deposit and the sales no longer agree', p_source, true);
    END LOOP;
    UPDATE bank_transactions SET category_id = NULL, is_categorized = false, updated_at = now()
    WHERE id = p_transaction_id;
    -- The row stays without lines, so that the owner sees the deposit.
    UPDATE card_deposit_postings SET status = 'amount_changed', lines = NULL, released = false, message = NULL,
      last_attempt_at = clock_timestamp() WHERE bank_transaction_id = p_transaction_id;
  WHEN 'flag' THEN
    UPDATE card_deposit_postings SET status = v_status, message = NULL, last_attempt_at = clock_timestamp()
    WHERE bank_transaction_id = p_transaction_id;
  WHEN 'forget' THEN
    DELETE FROM card_deposit_postings WHERE bank_transaction_id = p_transaction_id;
  ELSE
    NULL;
  END CASE;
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
  BEGIN
    PERFORM set_config('lock_timeout', '3s', true);
    PERFORM pg_advisory_xact_lock_shared(deposit_match_lock_key(p_restaurant_id));
    PERFORM set_config('lock_timeout', '0', true);
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'The deposit match is busy. Try again in one minute';
  END;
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

-- The cron job. It posts a matched deposit that has no category, or the category of
-- a rule. It corrects or reverses a deposit of this package when the amounts changed.
CREATE FUNCTION public.post_due_card_deposits(p_limit integer DEFAULT 100)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id      uuid;
  v_ids     uuid[];
  v_locked  uuid[];
  v_done    uuid[] := '{}';
  v_started timestamptz := clock_timestamp();
BEGIN
  -- MATERIALIZED: the plan must run only for the few candidates.
  WITH candidates AS MATERIALIZED (
    SELECT bt.id, bt.restaurant_id, p.last_attempt_at
    FROM sales_posting_settings s
    JOIN restaurants r ON r.id = s.restaurant_id
    JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0
      AND bt.transaction_date >= s.start_date - 1
    LEFT JOIN card_deposit_postings p ON p.bank_transaction_id = bt.id
    WHERE (p.status IS DISTINCT FROM 'error' OR p.last_attempt_at < now() - interval '1 hour')
      AND NOT EXISTS (SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = bt.restaurant_id AND f.is_closed
                        AND bank_txn_entry_day(bt.transaction_date, r.timezone) BETWEEN f.period_start AND f.period_end)
      AND CASE WHEN p.lines IS NULL THEN
          EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed')
          -- No category, or the category of a rule. The plan checks the rule again.
          AND (bt.is_categorized IS NOT TRUE OR EXISTS (
                SELECT 1 FROM journal_entries e WHERE e.restaurant_id = bt.restaurant_id AND e.reference_type = 'bank_transaction'
                  AND e.reference_id = bt.id AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
                  AND e.entry_source IN ('rule', 'ai')))
        -- Read a posted deposit again only after a change. The hour covers a match
        -- transaction that started before the post.
        ELSE p.status <> 'posted' OR p.released
          OR bt.is_categorized IS NOT TRUE OR bt.category_id IS DISTINCT FROM (p.lines->0->>'account_id')::uuid
          OR EXISTS (SELECT 1 FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
                     WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed'
                       AND GREATEST(l.updated_at, i.updated_at) > p.last_attempt_at - interval '1 hour')
          -- A month closed: this deposit can take the fee that the other deposit did not post.
          OR EXISTS (SELECT 1 FROM deposit_match_links l JOIN deposit_match_links o ON o.item_id = l.item_id AND o.id <> l.id
                     JOIN fiscal_periods f ON f.restaurant_id = bt.restaurant_id AND f.is_closed AND f.closed_at > p.last_attempt_at
                     WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed')
        END
  ), planned AS MATERIALIZED (
    SELECT c.*, card_deposit_plan(c.id, 'system')->>'action' AS action FROM candidates c
  )
  SELECT array_agg(x.id ORDER BY x.turn, x.id) INTO v_ids FROM (
    SELECT b.id, row_number() OVER (PARTITION BY b.restaurant_id ORDER BY b.last_attempt_at NULLS FIRST, b.id) AS turn
    FROM planned b WHERE b.action <> 'none'
    ORDER BY 2, 1 LIMIT p_limit
  ) x;

  -- Leave a restaurant whose match refresh runs now. The next run takes it.
  v_ids := ARRAY(
    SELECT bt.id FROM bank_transactions bt
    JOIN (SELECT q.restaurant_id, pg_try_advisory_xact_lock_shared(deposit_match_lock_key(q.restaurant_id)) AS free
          FROM (SELECT DISTINCT b.restaurant_id FROM bank_transactions b WHERE b.id = ANY (v_ids) ORDER BY 1 OFFSET 0) q
          OFFSET 0) k ON k.restaurant_id = bt.restaurant_id AND k.free
    WHERE bt.id = ANY (v_ids));

  -- Lock all source rows before the first post. Leave a row that a person uses.
  v_locked := ARRAY(SELECT bt.id FROM bank_transactions bt WHERE bt.id = ANY (v_ids) ORDER BY bt.id FOR UPDATE SKIP LOCKED);
  FOREACH v_id IN ARRAY v_locked LOOP
    EXIT WHEN clock_timestamp() - v_started > interval '5 seconds';
    BEGIN
      IF _post_card_deposit(v_id, 'system') IN ('posted', 'amount_changed', 'reconciled') THEN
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
               account_id uuid, account_name text, match_status text, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT c.row_key, bt.id, x.day, bt.description, c.amount, a.id, a.account_name, card_deposit_lines(bt.id)->>'status',
         count(*) OVER ()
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

-- Deposits that the owner must check, with the reason and the amounts:
--   reconciled      the amounts changed after the reconcile. The entry stays.
--   amount_changed  the entry is reversed. The deposit needs a new match.
--   closed_month    a post or a correction waits for the month.
--   crosses_start   a part belongs to days before the start date.
--   check_fee, check_match, no_account
CREATE FUNCTION public.get_card_deposits_to_check(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_day date, description text, amount numeric, reason text,
               posted_amount numeric, expected_amount numeric, before_start_amount numeric, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH lines AS MATERIALIZED (
    SELECT bt.id, bt.transaction_date, bt.description, bt.amount, bt.is_categorized OR bt.is_split AS is_set, r.timezone,
           p.status, p.lines, p.fees, card_deposit_plan(bt.id, 'system') AS plan
    FROM sales_posting_settings s
    JOIN restaurants r ON r.id = s.restaurant_id
    JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0 AND bt.transaction_date >= s.start_date - 1
      AND bt.excluded_reason IS NULL
    LEFT JOIN card_deposit_postings p ON p.bank_transaction_id = bt.id
    WHERE s.restaurant_id = p_restaurant_id
      AND (p.status <> 'posted' OR p.released
        OR EXISTS (SELECT 1 FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
                   WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed'
                     AND (p.lines IS NULL OR i.updated_at > p.last_attempt_at - interval '1 hour')))
  ), reasons AS (
    SELECT x.*, CASE
        WHEN x.plan->>'status' = 'person_chose' THEN NULL
        WHEN x.plan->>'status' = 'reconciled' THEN 'reconciled'
        WHEN x.plan->>'action' IN ('post', 'reverse') THEN
          CASE WHEN card_deposit_is_frozen(x.id) THEN 'closed_month' WHEN x.status = 'error' THEN 'error' END
        WHEN x.status = 'amount_changed' AND NOT x.is_set THEN 'amount_changed'
        WHEN x.lines IS NULL AND x.plan->>'reason' IN ('crosses_start', 'check_fee', 'check_match', 'no_account') THEN x.plan->>'reason'
      END AS why
    FROM lines x
  )
  SELECT x.id, bank_txn_entry_day(x.transaction_date, x.timezone), x.description, x.amount, x.why,
         (SELECT sum(y.credit) FROM jsonb_to_recordset(x.lines) AS y(credit numeric)),
         (SELECT sum(i.expected_amount) FROM deposit_match_items i
          WHERE i.id IN (SELECT l.item_id FROM deposit_match_links l WHERE l.bank_transaction_id = x.id AND l.state = 'confirmed'
                         UNION SELECT k::uuid FROM jsonb_object_keys(COALESCE(x.fees, '{}')) k)),
         (x.plan->>'before_start_amount')::numeric, count(*) OVER ()
  FROM reasons x WHERE x.why IS NOT NULL
  ORDER BY x.transaction_date DESC, x.id
  LIMIT 90;
END $$;

-- ---------------------------------------------------------------------------
-- The match refresh and the bank rules must respect a posted deposit
-- ---------------------------------------------------------------------------

-- The links that the refresh must keep: the links of a posted deposit whose
-- amounts still agree, or that is reconciled. Deposits and days that share a link
-- stay together. A posted deposit that no longer agrees gets the mark released.
CREATE FUNCTION public.keep_posted_deposit_links(p_rule_id uuid, p_items uuid[])
RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_keep     uuid[];
  v_released uuid[];
BEGIN
  WITH RECURSIVE rule_links AS MATERIALIZED (
    SELECT l.id, l.item_id, l.bank_transaction_id, l.allocated_amount, l.method
    FROM deposit_match_links l WHERE l.item_id = ANY (p_items) AND l.state = 'confirmed'
  ), posted AS MATERIALIZED (
    SELECT bt.id, bt.is_reconciled, sum(l.allocated_amount) = bt.amount AS is_full, bool_or(l.method = 'manual') AS is_manual
    FROM rule_links l
    JOIN bank_transactions bt ON bt.id = l.bank_transaction_id
    JOIN card_deposit_postings p ON p.bank_transaction_id = bt.id AND bt.is_categorized
      AND bt.category_id = (p.lines->0->>'account_id')::uuid
    GROUP BY bt.id
  ), walk AS (
    SELECT p.id AS root, l.item_id FROM posted p JOIN rule_links l ON l.bank_transaction_id = p.id
    UNION
    SELECT w.root, b.item_id FROM walk w
    JOIN rule_links a ON a.item_id = w.item_id
    JOIN rule_links b ON b.bank_transaction_id = a.bank_transaction_id
  ), days AS (
    SELECT i.id, i.expected_amount - x.received
             BETWEEN i.expected_amount * r.fee_pct_min / 100.0 - x.tolerance AND i.expected_amount * r.fee_pct_max / 100.0 + x.tolerance AS agrees
    FROM deposit_match_items i
    JOIN deposit_match_rules r ON r.id = i.rule_id
    CROSS JOIN LATERAL (SELECT
      (SELECT sum(l.allocated_amount) FROM rule_links l WHERE l.item_id = i.id) AS received,
      GREATEST(r.amount_tolerance, i.expected_amount * r.amount_tolerance_pct) AS tolerance) x
    WHERE i.rule_id = p_rule_id AND i.id IN (SELECT item_id FROM walk)
  ), groups AS (
    SELECT w.root,
           bool_and(d.agrees) AND bool_and(COALESCE(p.is_full, true)) OR bool_or(COALESCE(p.is_reconciled, false)) AS is_kept
    FROM walk w
    JOIN days d ON d.id = w.item_id
    JOIN rule_links l ON l.item_id = w.item_id
    LEFT JOIN posted p ON p.id = l.bank_transaction_id
    GROUP BY w.root
  )
  SELECT ARRAY(SELECT DISTINCT l.id FROM groups g JOIN walk w ON w.root = g.root JOIN rule_links l ON l.item_id = w.item_id WHERE g.is_kept),
         ARRAY(SELECT g.root FROM groups g JOIN posted p ON p.id = g.root WHERE NOT g.is_kept AND NOT p.is_manual)
    INTO v_keep, v_released;
  UPDATE card_deposit_postings SET released = true WHERE bank_transaction_id = ANY (v_released) AND NOT released;
  RETURN v_keep;
END $$;

-- True while a deposit rule can still match this bank line. A bank rule and the AI
-- leave it: the sale is already in the books. The line waits when it fits an open
-- sales day, or 1 day at most when no match refresh read it.
CREATE FUNCTION public.bank_line_waits_for_deposit(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER COST 10000 SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM bank_transactions bt
    JOIN sales_posting_settings s ON s.restaurant_id = bt.restaurant_id
    JOIN restaurants rs ON rs.id = bt.restaurant_id
    JOIN deposit_match_rules r ON r.restaurant_id = bt.restaurant_id AND r.connected_bank_id = bt.connected_bank_id AND r.active
      AND (r.descriptor_pattern IS NULL OR bt.description ~* r.descriptor_pattern)
    WHERE bt.id = p_transaction_id AND bt.amount > 0 AND bt.is_transfer IS NOT TRUE
      AND bank_txn_entry_day(bt.transaction_date, rs.timezone) >= s.start_date
      AND (
        EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.bank_transaction_id = bt.id)
        OR (bt.created_at > now() - interval '1 day'
            AND NOT EXISTS (SELECT 1 FROM deposit_match_items i WHERE i.rule_id = r.id AND i.computed_at > bt.created_at))
        OR EXISTS (
          -- One open day, or 2 or 3 open days in a row: the same groups as the refresh.
          SELECT 1
          FROM deposit_match_items a
          CROSS JOIN generate_series(0, 2) AS n
          CROSS JOIN LATERAL (
            SELECT count(*) AS days, sum(b.expected_amount) AS total FROM deposit_match_items b
            WHERE b.rule_id = r.id AND b.business_date BETWEEN a.business_date AND a.business_date + n AND b.expected_amount > 0
              AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.item_id = b.id AND l.state = 'confirmed')) g
          CROSS JOIN LATERAL (SELECT GREATEST(r.amount_tolerance, g.total * r.amount_tolerance_pct) AS tolerance) t
          WHERE a.rule_id = r.id AND a.business_date BETWEEN bt.transaction_date::date - 30 AND bt.transaction_date::date
            AND g.days = n + 1
            AND bt.transaction_date >= deposit_match_lag_window_start(a.business_date, r.lag_days_min)
            AND bt.transaction_date < deposit_match_lag_window_end(a.business_date + n, r.lag_days_max)
            AND g.total - bt.amount BETWEEN g.total * r.fee_pct_min / 100.0 - t.tolerance AND g.total * r.fee_pct_max / 100.0 + t.tolerance)
      ));
$$;

DO $$
DECLARE
  f constant regprocedure := 'public.refresh_deposit_matches(uuid, date, date)';
BEGIN
  -- The refresh also runs as a cron job or as the service role. A user still needs
  -- both capabilities.
  PERFORM replace_in_function(f, $o$  IF NOT (
    public.user_has_capability(p_restaurant_id, 'view:banking')$o$, $n$  -- No user: ledger_assert_access permits only the service role and a cron job.
  IF auth.uid() IS NULL THEN
    PERFORM public.ledger_assert_access(p_restaurant_id, 'view:banking');
  ELSIF NOT (
    public.user_has_capability(p_restaurant_id, 'view:banking')$n$);
  PERFORM replace_in_function(f, $o$  FOR v_rule IN
    SELECT * FROM public.deposit_match_rules$o$, $n$  PERFORM pg_advisory_xact_lock(public.deposit_match_lock_key(p_restaurant_id));

  FOR v_rule IN
    SELECT * FROM public.deposit_match_rules$n$);
  PERFORM replace_in_function(f, $o$  v_piece           numeric;
$o$, $n$  v_piece           numeric;
  v_keep            uuid[];
$n$);
  PERFORM replace_in_function(f, $o$      DELETE FROM public.deposit_match_links l
      USING public.deposit_match_items i$o$, $n$      -- A bank that is offline sends no new lines, so its links stay. The links of a
      -- posted deposit stay while the amounts agree.
      v_keep := public.keep_posted_deposit_links(v_rule.id, v_scope_items);
      DELETE FROM public.deposit_match_links l
      USING public.deposit_match_items i$n$);
  PERFORM replace_in_function(f, $o$        AND i.id = ANY(v_scope_items)
        AND l.method = 'auto';$o$, $n$        AND i.id = ANY(v_scope_items)
        AND l.method = 'auto'
        AND v_bank.status = 'connected' AND v_bank.data_current_through IS NOT NULL
        AND NOT (l.id = ANY(v_keep));$n$);

  -- Package 1 owns these two functions. Only one condition is new in each.
  PERFORM replace_in_function('public.apply_rules_to_bank_transactions_internal(uuid, integer, boolean)'::regprocedure,
    $o$      AND bt.rules_evaluated_at < v_rules_changed_at
$o$, $n$      AND bt.rules_evaluated_at < v_rules_changed_at
      AND NOT public.bank_line_waits_for_deposit(bt.id)
$n$);
  PERFORM replace_in_function('public.post_bank_transaction_entry(uuid, jsonb, text, text, boolean)'::regprocedure,
    $o$  v_accounts := ledger_bank_line_accounts(ARRAY[p_transaction_id]);$o$,
    $n$  IF p_source IN ('rule', 'ai') AND bank_line_waits_for_deposit(p_transaction_id) THEN
    RAISE EXCEPTION 'This deposit waits for its match with the register sales. A person can change it' USING ERRCODE = 'LG042';
  END IF;

  v_accounts := ledger_bank_line_accounts(ARRAY[p_transaction_id]);$n$);
END $$;
DROP FUNCTION public.replace_in_function(regprocedure, text, text);

-- The cron job for new matches. It reads the last 14 sales days of each restaurant
-- that posts its sales, the days of an outage, and each day that posted again.
-- The oldest refresh goes first.
CREATE FUNCTION public.refresh_due_deposit_matches()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_from       date;
  v_day        date;
  v_days       date[];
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
      -- A person refreshes or posts now. The next run takes this restaurant.
      CONTINUE WHEN NOT pg_try_advisory_xact_lock(deposit_match_lock_key(v_restaurant));
      -- After an outage, go back to the oldest day that has no match and that the
      -- bank data now covers.
      SELECT LEAST(CURRENT_DATE - 14, min(i.business_date)) INTO v_from
      FROM deposit_match_items i
      JOIN sales_posting_settings s ON s.restaurant_id = i.restaurant_id AND i.business_date >= s.start_date
      JOIN deposit_match_rules r ON r.id = i.rule_id AND r.active
      JOIN connected_banks b ON b.id = r.connected_bank_id AND b.status = 'connected'
      WHERE i.restaurant_id = v_restaurant AND i.status = 'incomplete' AND i.status_reason = 'bank_stale'
        AND b.data_current_through >= (deposit_match_business_days_after(i.business_date, r.lag_days_max) + 1)::timestamp AT TIME ZONE 'UTC';
      -- Delete the queue before the read of the payments.
      WITH gone AS (DELETE FROM deposit_match_due d WHERE d.restaurant_id = v_restaurant RETURNING d.sale_date)
      SELECT array_agg(DISTINCT sale_date) INTO v_days FROM gone WHERE sale_date < v_from;
      FOREACH v_day IN ARRAY COALESCE(v_days, '{}') LOOP
        PERFORM refresh_deposit_matches(v_restaurant, v_day, v_day);
      END LOOP;
      PERFORM refresh_deposit_matches(v_restaurant, v_from, CURRENT_DATE);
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
             'deposit_match_lock_key', 'card_deposit_is_frozen', 'card_deposit_lines', 'card_deposit_plan', 'card_deposit_set_by_rule', '_post_card_deposit',
             'keep_posted_deposit_links', 'bank_line_waits_for_deposit', 'get_card_deposits_to_check', 'refresh_card_deposit_balances', 'refresh_due_deposit_matches', 'post_card_deposits', 'post_due_card_deposits',
             'get_deposits_categorized_as_sales')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('post_card_deposits', 'get_deposits_categorized_as_sales', 'get_card_deposits_to_check') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

SELECT cron.schedule('refresh-deposit-matches', '27 * * * *', 'SELECT public.refresh_due_deposit_matches()');
SELECT cron.schedule('post-card-deposits', '8-59/10 * * * *', 'SELECT public.post_due_card_deposits()');
