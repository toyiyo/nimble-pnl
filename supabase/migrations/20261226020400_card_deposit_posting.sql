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
  v_gone     boolean;
BEGIN
  SELECT bt.restaurant_id, bt.amount, s.start_date, s.sources,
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

  -- A register that is off, or a day that waits for the choice of the register. gone:
  -- the sales day has no entry, so there is no card money to clear.
  SELECT bool_or(e.id IS NULL) INTO v_gone
  FROM deposit_match_links l
  JOIN deposit_match_items i ON i.id = l.item_id
  JOIN deposit_match_rules r ON r.id = i.rule_id
  LEFT JOIN pos_sales_days d ON d.restaurant_id = v_txn.restaurant_id AND d.sale_date = i.business_date AND d.pos_source = r.pos_source
  LEFT JOIN journal_entries e ON e.id = d.journal_entry_id AND e.reversed_by_entry_id IS NULL
  WHERE l.bank_transaction_id = p_transaction_id AND l.state = 'confirmed'
    AND ((v_txn.sources->>r.pos_source)::boolean IS FALSE OR (d.status = 'waiting_source' AND e.id IS NULL));
  IF v_gone IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'source_off', 'gone', v_gone);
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
    SELECT l.bank_transaction_id, l.item_id, l.allocated_amount, i.fee_amount, i.business_date, r.pos_source, f.is_frozen,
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
    -- The account that the sales day used. A new account applies to new days.
    SELECT s.item_id, s.pos_source, s.allocated_amount AS amount,
           COALESCE((SELECT x.account_id FROM pos_sales_days d
                     JOIN journal_entries e ON e.id = d.journal_entry_id AND e.reversed_by_entry_id IS NULL
                     CROSS JOIN jsonb_to_recordset(d.posted_lines) AS x(kind text, account_id uuid)
                     WHERE d.restaurant_id = v_txn.restaurant_id AND d.sale_date = s.business_date
                       AND d.pos_source = s.pos_source AND x.kind = 'card' LIMIT 1),
                    sales_role_account(v_txn.restaurant_id, 'card_receivable', s.pos_source)) AS card_account,
           CASE WHEN s.is_frozen THEN s.frozen_fee
                ELSE round(s.open_fee * s.to_here / s.open_total, 2)
                   - round(s.open_fee * (s.to_here - s.allocated_amount) / s.open_total, 2) END AS fee
    FROM shared s WHERE s.bank_transaction_id = p_transaction_id
  ),
  parts AS (
    SELECT pos_source, sum(fee) AS fee FROM mine GROUP BY pos_source
  ),
  lines AS (
    SELECT 1 AS n, 'card' AS kind, pos_source, card_account AS account_id,
           0::numeric AS debit, sum(amount + fee) AS credit, 'Card money collected' AS description
    FROM mine GROUP BY pos_source, card_account
    UNION ALL
    -- A fee below zero corrects a fee that a frozen deposit posted.
    SELECT 2, 'fee', pos_source, sales_role_account(v_txn.restaurant_id, 'card_fees', pos_source),
           GREATEST(fee, 0), GREATEST(-fee, 0), 'Card fee'
    FROM parts WHERE fee <> 0
  )
  -- The card receivable must be the first line: it becomes the bank category.
  SELECT jsonb_agg(jsonb_build_object('kind', kind, 'pos_source', pos_source, 'account_id', account_id, 'debit', debit, 'credit', credit,
                     'segment_id', resolve_segment(v_txn.restaurant_id, account_id),
                     'description', description) ORDER BY n, pos_source, account_id),
         bool_or(account_id IS NULL), (SELECT jsonb_object_agg(item_id, fee) FROM mine)
    INTO v_lines, v_missing, v_fees
  FROM lines;
  IF v_missing THEN
    RETURN jsonb_build_object('status', 'no_account');
  END IF;
  RETURN jsonb_build_object('status', 'ready', 'lines', v_lines, 'fees', v_fees);
END $$;

-- The parts of the lines that must agree: the source, the kind, the amounts and the
-- card account of the sales day. A new fee account or a new brand is no reason to
-- change a posted entry.
CREATE FUNCTION public.card_deposit_amounts(p_lines jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_agg(x.part ORDER BY x.part)
  FROM jsonb_to_recordset(p_lines) AS l(kind text, pos_source text, account_id uuid, debit numeric, credit numeric)
  CROSS JOIN LATERAL (SELECT jsonb_build_array(l.kind, l.pos_source, CASE WHEN l.kind = 'card' THEN l.account_id END,
    round(l.debit, 2), round(l.credit, 2)) AS part) x;
$$;

-- What to do with one deposit: {action, status, reason, lines, fees}. It writes nothing.
--   post     post, or replace the entry
--   reverse  the amounts no longer agree
--   forget   a person chose a category, or took it away
--   none     store the status only
-- The rule: a posted deposit reverses only when its amounts no longer agree, and
-- never when it is reconciled. An absent link alone is no reason. A choice of a
-- person stays, also the choice to clear the category.
CREATE FUNCTION public.card_deposit_plan(p_transaction_id uuid, p_source text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn      bank_transactions%ROWTYPE;
  v_posting  card_deposit_postings%ROWTYPE;
  v_built    jsonb;
  v_status   text;
  v_action   text := 'none';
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
      OR (v_status = 'source_off' AND (v_built->>'gone')::boolean)
      OR (v_status = 'ready' AND card_deposit_amounts(v_built->'lines') <> card_deposit_amounts(v_posting.lines))
      OR v_txn.amount <> (SELECT sum(x.credit - x.debit) FROM jsonb_to_recordset(v_posting.lines) AS x(debit numeric, credit numeric));
    IF v_disagree AND NOT v_txn.is_reconciled THEN
      v_action := CASE WHEN v_status = 'ready' THEN 'post' ELSE 'reverse' END;
    END IF;
    v_status := CASE WHEN v_action = 'reverse' THEN 'amount_changed' WHEN v_disagree AND v_txn.is_reconciled THEN 'reconciled' ELSE 'posted' END;
  ELSIF v_set AND p_source = 'system' AND NOT card_deposit_set_by_rule(p_transaction_id) THEN
    v_status := 'person_chose';
    v_action := 'forget';
  ELSIF NOT v_set AND p_source = 'system'
    AND (v_txn.automation_hold OR v_posting.lines IS NOT NULL OR v_posting.status = 'person_cleared') THEN
    v_status := 'person_cleared';
    v_action := 'forget';
  ELSIF v_status = 'ready' AND NOT v_txn.is_reconciled AND (NOT v_txn.is_split OR p_source = 'system') THEN
    v_status := 'posted';
    v_action := 'post';
  ELSIF v_status = 'ready' THEN
    v_status := CASE WHEN v_txn.is_reconciled THEN 'reconciled' ELSE 'split' END;
  END IF;
  RETURN v_built || jsonb_build_object('action', v_action, 'status', v_status, 'reason', v_built->>'status',
    -- A click that does not post must not hide why the line waits.
    'keep_status', NOT v_set AND v_action = 'none' AND v_posting.status IN ('amount_changed', 'person_cleared'));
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
    v_status := 'posted';
  WHEN 'reverse' THEN
    FOR v_entry IN
      SELECT e.entry_id FROM ledger_bank_line_entries(v_txn.restaurant_id, p_transaction_id, NULL) e ORDER BY 1
    LOOP
      PERFORM ledger_reverse_bank_entry(v_entry, 'The deposit and the sales no longer agree', p_source, true);
    END LOOP;
    UPDATE bank_transactions SET category_id = NULL, is_categorized = false, updated_at = now()
    WHERE id = p_transaction_id;
  ELSE
    NULL;
  END CASE;

  -- One row for each deposit that a run read. needs_check goes last: the update of the
  -- bank line above sets it. The locks of the caller stop each other change.
  INSERT INTO card_deposit_postings AS p (bank_transaction_id, restaurant_id, status, lines, fees)
  VALUES (p_transaction_id, v_txn.restaurant_id, v_status,
          CASE WHEN v_plan->>'action' = 'post' THEN v_plan->'lines' END, COALESCE(v_plan->'fees', '{}'))
  ON CONFLICT (bank_transaction_id) DO UPDATE SET
    status = CASE WHEN (v_plan->>'keep_status')::boolean THEN p.status ELSE EXCLUDED.status END,
    -- 'none' keeps the lines. After a reversal the row stays, so that the owner sees the deposit.
    lines = CASE v_plan->>'action' WHEN 'post' THEN EXCLUDED.lines WHEN 'none' THEN p.lines END,
    fees = CASE WHEN v_plan->>'action' = 'post' THEN EXCLUDED.fees ELSE p.fees END,
    released = p.released AND v_plan->>'action' = 'none',
    needs_check = false, message = NULL, last_attempt_at = clock_timestamp();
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

-- The person confirms the match that the refresh suggested, and the deposit posts.
-- The link becomes manual, so a later refresh keeps it. A group of days and deposits
-- is one suggestion, so all its links become confirmed.
CREATE FUNCTION public.confirm_card_deposit_match(p_restaurant_id uuid, p_transaction_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_links uuid[];
  v_first date;
  v_last  date;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:banking');
  BEGIN
    PERFORM set_config('lock_timeout', '3s', true);
    PERFORM pg_advisory_xact_lock(deposit_match_lock_key(p_restaurant_id));
    PERFORM set_config('lock_timeout', '0', true);
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'The deposit match is busy. Try again in one minute';
  END;

  WITH RECURSIVE part AS (
    SELECT l.id, l.item_id, l.bank_transaction_id FROM deposit_match_links l
    WHERE l.restaurant_id = p_restaurant_id AND l.bank_transaction_id = p_transaction_id AND l.state = 'suggested'
    UNION
    SELECT o.id, o.item_id, o.bank_transaction_id FROM part p
    JOIN deposit_match_links o ON o.state = 'suggested' AND (o.item_id = p.item_id OR o.bank_transaction_id = p.bank_transaction_id)
  )
  SELECT array_agg(p.id), min(i.business_date), max(i.business_date) INTO v_links, v_first, v_last
  FROM part p JOIN deposit_match_items i ON i.id = p.item_id;
  IF v_links IS NOT NULL THEN
    UPDATE deposit_match_links SET state = 'confirmed', method = 'manual' WHERE id = ANY (v_links);
    -- The refresh sets the received amount and the fee of these days.
    PERFORM refresh_deposit_matches(p_restaurant_id, v_first, v_last);
  END IF;
  RETURN (SELECT c.status FROM post_card_deposits(p_restaurant_id, ARRAY[p_transaction_id]) c);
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
  v_action  text;
  v_started timestamptz := clock_timestamp();
BEGIN
  -- Only the deposits that changed, and the matched lines that no run read yet.
  SELECT array_agg(x.id ORDER BY x.turn, x.id) INTO v_ids FROM (
    SELECT c.id, row_number() OVER (PARTITION BY c.restaurant_id ORDER BY c.last_attempt_at NULLS FIRST, c.id) AS turn
    FROM (
      SELECT p.bank_transaction_id AS id, p.restaurant_id, p.last_attempt_at
      FROM card_deposit_postings p
      WHERE (p.needs_check OR p.status IN ('error', 'no_account'))
        AND (p.status NOT IN ('error', 'no_account') OR p.last_attempt_at < now() - interval '1 hour')
      UNION ALL
      SELECT DISTINCT l.bank_transaction_id, l.restaurant_id, NULL::timestamptz
      FROM deposit_match_links l
      WHERE l.state = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM card_deposit_postings p WHERE p.bank_transaction_id = l.bank_transaction_id)
    ) c
    JOIN sales_posting_settings s ON s.restaurant_id = c.restaurant_id
    JOIN restaurants r ON r.id = c.restaurant_id
    JOIN bank_transactions bt ON bt.id = c.id
    WHERE NOT EXISTS (SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = c.restaurant_id AND f.is_closed
                        AND bank_txn_entry_day(bt.transaction_date, r.timezone) BETWEEN f.period_start AND f.period_end)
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
      v_action := card_deposit_plan(v_id, 'system')->>'action';
      PERFORM _post_card_deposit(v_id, 'system');
      IF v_action IN ('post', 'reverse') THEN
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
--   person_cleared  a person cleared the category. The job does not post again.
--   closed_month    a post or a correction waits for the month.
--   crosses_start   a part belongs to days before the start date.
--   before_start    all of it belongs to days before the start date.
--   source_off      the register is off, or the day waits for the choice.
--   suggested       more than one match fits. A person must confirm one.
--   check_fee, check_match, no_account, error
CREATE FUNCTION public.get_card_deposits_to_check(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_day date, description text, amount numeric, reason text,
               posted_amount numeric, expected_amount numeric, before_start_amount numeric, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH lines AS MATERIALIZED (
    SELECT bt.id, bt.transaction_date, bt.description, bt.amount, bt.is_categorized OR bt.is_split AS is_set, r.timezone,
           p.status, p.lines, p.fees, k.is_confirmed, card_deposit_plan(bt.id, 'system') AS plan
    FROM sales_posting_settings s
    JOIN restaurants r ON r.id = s.restaurant_id
    JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0 AND bt.transaction_date >= s.start_date - 1
      AND bt.excluded_reason IS NULL
    LEFT JOIN card_deposit_postings p ON p.bank_transaction_id = bt.id
    CROSS JOIN LATERAL (SELECT bool_or(l.state = 'confirmed') AS is_confirmed
                        FROM deposit_match_links l WHERE l.bank_transaction_id = bt.id) k
    WHERE s.restaurant_id = p_restaurant_id
      AND (p.needs_check OR p.status NOT IN ('posted', 'person_chose') OR (p.status IS NULL AND k.is_confirmed IS NOT NULL))
  ), reasons AS (
    SELECT x.*, CASE
        WHEN x.plan->>'status' = 'person_chose' THEN NULL
        WHEN x.plan->>'status' = 'reconciled' AND x.lines IS NOT NULL THEN 'reconciled'
        WHEN x.plan->>'status' = 'person_cleared' THEN CASE WHEN x.is_confirmed THEN 'person_cleared' END
        WHEN x.plan->>'action' IN ('post', 'reverse') THEN
          CASE WHEN card_deposit_is_frozen(x.id) THEN 'closed_month' WHEN x.status = 'error' THEN 'error' END
        WHEN x.status = 'amount_changed' AND NOT x.is_set THEN 'amount_changed'
        WHEN x.lines IS NULL AND x.plan->>'reason' IN ('crosses_start', 'check_fee', 'check_match', 'no_account', 'source_off') THEN x.plan->>'reason'
        WHEN NOT x.is_set AND x.is_confirmed AND x.plan->>'reason' = 'before_start' THEN 'before_start'
        WHEN NOT x.is_set AND NOT x.is_confirmed THEN 'suggested'
      END AS why
    FROM lines x
  )
  SELECT x.id, bank_txn_entry_day(x.transaction_date, x.timezone), x.description, x.amount, x.why,
         -- A person can clear the category before the job reads the row again.
         (SELECT sum(y.credit) FROM jsonb_to_recordset(CASE WHEN x.is_set THEN x.lines END) AS y(kind text, credit numeric) WHERE y.kind = 'card'),
         (SELECT sum(i.expected_amount) FROM deposit_match_items i
          WHERE i.id IN (SELECT l.item_id FROM deposit_match_links l WHERE l.bank_transaction_id = x.id AND (l.state = 'confirmed' OR NOT x.is_confirmed)
                         UNION SELECT k::uuid FROM jsonb_object_keys(COALESCE(x.fees, '{}')) k)),
         (x.plan->>'before_start_amount')::numeric, count(*) OVER ()
  FROM reasons x WHERE x.why IS NOT NULL
  ORDER BY x.transaction_date DESC, x.id
  LIMIT 90;
END $$;

-- ---------------------------------------------------------------------------
-- A change makes the deposit due
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.mark_card_deposit_check()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF TG_TABLE_NAME = 'bank_transactions' THEN
    UPDATE card_deposit_postings SET needs_check = true WHERE bank_transaction_id = NEW.id AND NOT needs_check;
  ELSIF TG_TABLE_NAME = 'deposit_match_items' THEN
    UPDATE card_deposit_postings p SET needs_check = true
    FROM deposit_match_links l
    WHERE l.item_id = NEW.id AND p.bank_transaction_id = l.bank_transaction_id AND NOT p.needs_check;
  ELSE
    UPDATE card_deposit_postings SET needs_check = true
    WHERE bank_transaction_id = COALESCE(NEW.bank_transaction_id, OLD.bank_transaction_id) AND NOT needs_check;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER mark_card_deposit_check AFTER UPDATE ON public.bank_transactions
  FOR EACH ROW WHEN ((OLD.category_id, OLD.is_categorized, OLD.is_split, OLD.is_transfer, OLD.amount, OLD.status, OLD.excluded_reason, OLD.is_reconciled)
    IS DISTINCT FROM (NEW.category_id, NEW.is_categorized, NEW.is_split, NEW.is_transfer, NEW.amount, NEW.status, NEW.excluded_reason, NEW.is_reconciled))
  EXECUTE FUNCTION public.mark_card_deposit_check();
CREATE TRIGGER mark_card_deposit_check AFTER UPDATE ON public.deposit_match_items
  FOR EACH ROW WHEN ((OLD.expected_amount, OLD.received_amount, OLD.fee_amount, OLD.status)
    IS DISTINCT FROM (NEW.expected_amount, NEW.received_amount, NEW.fee_amount, NEW.status))
  EXECUTE FUNCTION public.mark_card_deposit_check();
CREATE TRIGGER mark_card_deposit_check AFTER INSERT OR UPDATE OR DELETE ON public.deposit_match_links
  FOR EACH ROW EXECUTE FUNCTION public.mark_card_deposit_check();

-- Two deposits pay one day, and the month of one of them closes: the other one can
-- take the fee that did not post. The queue only: the close holds the period lock.
CREATE FUNCTION public.mark_deposits_of_closed_month()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  INSERT INTO deposit_match_due (restaurant_id, sale_date)
  SELECT DISTINCT i.restaurant_id, i.business_date
  FROM bank_transactions bt
  JOIN deposit_match_links l ON l.bank_transaction_id = bt.id AND l.state = 'confirmed'
  JOIN deposit_match_items i ON i.id = l.item_id
  WHERE bt.restaurant_id = NEW.restaurant_id AND bt.transaction_date >= NEW.period_start AND bt.transaction_date < NEW.period_end + 2
    AND EXISTS (SELECT 1 FROM deposit_match_links o WHERE o.item_id = l.item_id AND o.id <> l.id AND o.state = 'confirmed');
  RETURN NULL;
END $$;
CREATE TRIGGER mark_deposits_of_closed_month AFTER INSERT OR UPDATE ON public.fiscal_periods
  FOR EACH ROW WHEN (NEW.is_closed) EXECUTE FUNCTION public.mark_deposits_of_closed_month();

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
  UPDATE card_deposit_postings SET released = true, needs_check = true WHERE bank_transaction_id = ANY (v_released) AND NOT released;
  RETURN v_keep;
END $$;

-- True while a deposit rule can still match this bank line. A bank rule and the AI
-- leave it: the sale is already in the books. The line waits when
--   its entry reversed, or a person cleared it. The owner sees it on the list.
--   it has a match with a day from the start date.
--   it fits open sales days. This is the same test as in the refresh.
--   no refresh read it yet, 1 day at most.
CREATE FUNCTION public.bank_line_waits_for_deposit(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER COST 10000 SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (
    SELECT 1 FROM card_deposit_postings p
    WHERE p.bank_transaction_id = p_transaction_id AND p.status IN ('amount_changed', 'person_cleared')
  ) OR EXISTS (
    SELECT 1
    FROM bank_transactions bt
    JOIN sales_posting_settings s ON s.restaurant_id = bt.restaurant_id
    JOIN restaurants rs ON rs.id = bt.restaurant_id
    JOIN deposit_match_rules r ON r.restaurant_id = bt.restaurant_id AND r.connected_bank_id = bt.connected_bank_id AND r.active
      AND (r.descriptor_pattern IS NULL OR bt.description ~* r.descriptor_pattern)
    CROSS JOIN LATERAL (
      -- The sales days whose window has this line.
      SELECT bool_or(i.computed_at > bt.created_at) AS is_read
      FROM deposit_match_items i
      WHERE i.rule_id = r.id AND i.business_date BETWEEN bt.transaction_date::date - 30 AND bt.transaction_date::date
        AND bt.transaction_date >= deposit_match_lag_window_start(i.business_date, r.lag_days_min)
        AND bt.transaction_date < deposit_match_lag_window_end(i.business_date, r.lag_days_max)) d
    WHERE bt.id = p_transaction_id AND bt.amount > 0 AND bt.is_transfer IS NOT TRUE
      AND bank_txn_entry_day(bt.transaction_date, rs.timezone) >= s.start_date
      AND (
        EXISTS (SELECT 1 FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
                WHERE l.bank_transaction_id = bt.id AND i.business_date >= s.start_date)
        OR (bt.created_at > now() - interval '1 day'
            AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.bank_transaction_id = bt.id)
            AND NOT COALESCE(d.is_read,
              -- No sales day is near: a later refresh of any day read the line.
              EXISTS (SELECT 1 FROM deposit_match_items i WHERE i.rule_id = r.id AND i.computed_at > bt.created_at)))
        OR EXISTS (
          -- One open day, or 2 or 3 open days in a row.
          SELECT 1
          FROM deposit_match_items a
          CROSS JOIN generate_series(0, 2) AS n
          CROSS JOIN LATERAL (
            SELECT count(*) AS days, sum(b.expected_amount) AS total FROM deposit_match_items b
            WHERE b.rule_id = r.id AND b.business_date BETWEEN a.business_date AND a.business_date + n AND b.expected_amount > 0
              AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.item_id = b.id AND l.state = 'confirmed')) g
          WHERE a.rule_id = r.id AND a.business_date BETWEEN bt.transaction_date::date - 30 AND bt.transaction_date::date
            AND a.business_date + n >= s.start_date AND g.days = n + 1
            AND bt.transaction_date >= deposit_match_lag_window_start(a.business_date, r.lag_days_min)
            AND bt.transaction_date < deposit_match_lag_window_end(a.business_date + n, r.lag_days_max)
            AND CASE WHEN r.settlement = 'gross'
                  THEN abs(g.total - bt.amount) <= GREATEST(r.amount_tolerance, g.total * r.amount_tolerance_pct)
                  ELSE g.total - bt.amount BETWEEN g.total * r.fee_pct_min / 100.0 AND g.total * r.fee_pct_max / 100.0 END)
      ));
$$;

-- The expected deposits of a rule. A day with more refunds than card sales gives a
-- negative amount, and the processor takes it from the next deposit. So the next day
-- with enough sales takes the refunds, and the refund day has 0. The 7 days before
-- p_start make the result the same for each range.
CREATE FUNCTION public.deposit_match_expected(p_pos_source text, p_restaurant_id uuid, p_start date, p_end date, p_config jsonb)
RETURNS TABLE (business_date date, expected_amount numeric, row_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_day   record;
  v_carry numeric := 0;
  v_held  jsonb := '[]';
BEGIN
  FOR v_day IN
    SELECT d.* FROM deposit_match_dispatch(p_pos_source, p_restaurant_id, p_start - 7, p_end, p_config) d ORDER BY d.business_date
  LOOP
    IF v_day.expected_amount + v_carry < 0 THEN
      v_carry := v_carry + v_day.expected_amount;
      v_held  := v_held || jsonb_build_object('d', v_day.business_date, 'a', v_day.expected_amount, 'n', v_day.row_count);
      CONTINUE;
    END IF;
    RETURN QUERY SELECT x.d, 0::numeric, x.n FROM jsonb_to_recordset(v_held) AS x(d date, n integer) WHERE x.d >= p_start;
    IF v_day.business_date >= p_start THEN
      business_date := v_day.business_date; expected_amount := v_day.expected_amount + v_carry; row_count := v_day.row_count;
      RETURN NEXT;
    END IF;
    v_carry := 0;
    v_held  := '[]';
  END LOOP;
  -- No later day took these refunds yet.
  RETURN QUERY SELECT x.d, x.a, x.n FROM jsonb_to_recordset(v_held) AS x(d date, a numeric, n integer) WHERE x.d >= p_start;
END $$;

DO $$
DECLARE
  f constant regprocedure := 'public.refresh_deposit_matches(uuid, date, date)';
BEGIN
  PERFORM replace_in_function(f, $o$  v_piece           numeric;
$o$, $n$  v_piece           numeric;
  v_keep            uuid[];
  v_held            uuid[];
$n$);
  -- The refresh also runs as a cron job or as the service role. A user still needs
  -- both capabilities.
  PERFORM replace_in_function(f, $o$  IF NOT (
    public.user_has_capability(p_restaurant_id, 'view:banking')$o$, $n$  -- No user: ledger_assert_access permits only the service role and a cron job.
  IF auth.uid() IS NULL THEN
    PERFORM public.ledger_assert_access(p_restaurant_id, 'view:banking');
  ELSIF NOT (
    public.user_has_capability(p_restaurant_id, 'view:banking')$n$);
  -- The same refusal code as in each other function that writes.
  PERFORM replace_in_function(f, $o$      p_restaurant_id;
  END IF;
$o$, $n$      p_restaurant_id USING ERRCODE = '42501';
  END IF;
$n$);
  PERFORM replace_in_function(f, $o$  FOR v_rule IN
    SELECT * FROM public.deposit_match_rules$o$, $n$  PERFORM pg_advisory_xact_lock(public.deposit_match_lock_key(p_restaurant_id));
  PERFORM set_config('deposit_match.failed', '', true);
  -- Lock the bank lines in id order, as each other writer does. Without this, the
  -- links below lock them in the order of the match.
  PERFORM 1 FROM public.bank_transactions bt
  WHERE bt.restaurant_id = p_restaurant_id AND bt.amount > 0
    AND bt.connected_bank_id IN (SELECT r.connected_bank_id FROM public.deposit_match_rules r WHERE r.restaurant_id = p_restaurant_id AND r.active)
    AND bt.transaction_date >= p_start_date - 10 AND bt.transaction_date < p_end_date + 45
  ORDER BY bt.id FOR KEY SHARE;
  -- The lines that the rule sweep skipped, because they wait.
  v_held := ARRAY(
    SELECT bt.id FROM public.bank_transactions bt
    WHERE bt.restaurant_id = p_restaurant_id AND bt.amount > 0 AND bt.is_categorized IS NOT TRUE AND bt.is_split IS NOT TRUE
      AND bt.rules_evaluated_at > '-infinity'
      AND bt.transaction_date >= p_start_date - 10 AND bt.transaction_date < p_end_date + 45
      AND public.bank_line_waits_for_deposit(bt.id));

  FOR v_rule IN
    SELECT * FROM public.deposit_match_rules$n$);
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
  PERFORM replace_in_function(f, $o$FROM public.deposit_match_dispatch($o$, $n$FROM public.deposit_match_expected($n$);
  PERFORM replace_in_function(f, $o$        IF v_received > 0 THEN
          IF v_diff BETWEEN$o$, $n$        IF v_received = 0 AND v_item.expected_amount = 0 THEN
          v_status := 'matched'; v_reason := 'refund_carried'; v_fee := 0;
        ELSIF v_received > 0 THEN
          IF v_diff BETWEEN$n$);
  PERFORM replace_in_function(f, $o$      SET status = 'incomplete', status_reason = 'rule_error', computed_at = now()
      WHERE rule_id = v_rule.id
        AND (id = ANY(v_scope_items)
             OR (v_scope_items IS NULL AND business_date BETWEEN p_start_date AND p_end_date));
    END;
  END LOOP;
$o$, $n$      SET status = 'incomplete', status_reason = 'rule_error', computed_at = now()
      WHERE rule_id = v_rule.id
        AND (id = ANY(v_scope_items)
             OR (v_scope_items IS NULL AND business_date BETWEEN p_start_date AND p_end_date));
      -- The cron job reads this, and keeps the days in its queue.
      PERFORM set_config('deposit_match.failed', 'yes', true);
    END;
  END LOOP;

  -- The wait of these lines ended. The rule sweep must read them again.
  UPDATE public.bank_transactions SET rules_evaluated_at = '-infinity'
  WHERE id IN (
    SELECT bt.id FROM public.bank_transactions bt
    WHERE bt.id = ANY(v_held) AND bt.is_categorized IS NOT TRUE AND NOT public.bank_line_waits_for_deposit(bt.id)
    ORDER BY bt.id FOR NO KEY UPDATE SKIP LOCKED);
$n$);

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
  v_due        date[];
  v_failed     boolean;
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
      SELECT COALESCE(array_agg(DISTINCT sale_date), '{}') INTO v_due FROM gone;
      -- Also the older days that got a bank line after their last refresh.
      v_days := ARRAY(
        SELECT x FROM unnest(v_due) x WHERE x < v_from
        UNION
        SELECT i.business_date
        FROM deposit_match_items i
        JOIN sales_posting_settings s ON s.restaurant_id = i.restaurant_id
        JOIN deposit_match_rules r ON r.id = i.rule_id AND r.active
        JOIN bank_transactions bt ON bt.restaurant_id = i.restaurant_id AND bt.connected_bank_id = r.connected_bank_id
          AND bt.amount > 0 AND bt.created_at > i.computed_at
          AND bt.transaction_date >= deposit_match_lag_window_start(i.business_date, r.lag_days_min)
          AND bt.transaction_date < deposit_match_lag_window_end(i.business_date, r.lag_days_max)
        WHERE i.restaurant_id = v_restaurant AND i.business_date >= s.start_date - 3 AND i.business_date < v_from
          AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.item_id = i.id AND l.state = 'confirmed')
        ORDER BY 1);
      v_failed := false;
      FOREACH v_day IN ARRAY v_days LOOP
        PERFORM refresh_deposit_matches(v_restaurant, v_day, v_day);
        v_failed := v_failed OR current_setting('deposit_match.failed', true) = 'yes';
      END LOOP;
      PERFORM refresh_deposit_matches(v_restaurant, v_from, CURRENT_DATE);
      v_failed := v_failed OR current_setting('deposit_match.failed', true) = 'yes';
      IF v_failed THEN
        -- The refresh catches its own error. Try these days again in the next run.
        INSERT INTO deposit_match_due (restaurant_id, sale_date) SELECT v_restaurant, x FROM unnest(v_due) x;
        RAISE WARNING 'refresh_due_deposit_matches: %: the refresh of a rule failed', v_restaurant;
      END IF;
      -- A sales day can change with the same expected amount, for example when its register goes off.
      UPDATE card_deposit_postings p SET needs_check = true
      FROM deposit_match_items i JOIN deposit_match_links l ON l.item_id = i.id
      WHERE i.restaurant_id = v_restaurant AND i.business_date = ANY (v_due)
        AND p.bank_transaction_id = l.bank_transaction_id AND NOT p.needs_check;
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
             'deposit_match_lock_key', 'card_deposit_is_frozen', 'card_deposit_lines', 'card_deposit_amounts', 'card_deposit_plan', 'mark_card_deposit_check', 'mark_deposits_of_closed_month', 'deposit_match_expected', 'card_deposit_set_by_rule', '_post_card_deposit',
             'confirm_card_deposit_match', 'keep_posted_deposit_links', 'bank_line_waits_for_deposit', 'get_card_deposits_to_check', 'refresh_card_deposit_balances', 'refresh_due_deposit_matches', 'post_card_deposits', 'post_due_card_deposits',
             'get_deposits_categorized_as_sales')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('post_card_deposits', 'confirm_card_deposit_match', 'get_deposits_categorized_as_sales', 'get_card_deposits_to_check') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

SELECT cron.schedule('refresh-deposit-matches', '27 * * * *', 'SELECT public.refresh_due_deposit_matches()');
SELECT cron.schedule('post-card-deposits', '8-59/10 * * * *', 'SELECT public.post_due_card_deposits()');
