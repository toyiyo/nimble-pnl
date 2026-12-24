-- Card deposits: a deposit clears the card money to collect, and the card fee
-- goes to the fee account. It reuses the links of refresh_deposit_matches.
-- post_bank_transaction_entry comes from package 1 (docs/accounting/CONTRACTS.md).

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
  SELECT bt.restaurant_id, bt.amount, bt.is_split, s.start_date,
         bank_txn_entry_day(bt.transaction_date, r.timezone) AS entry_day
    INTO v_txn
  FROM bank_transactions bt
  JOIN restaurants r ON r.id = bt.restaurant_id
  LEFT JOIN sales_posting_settings s ON s.restaurant_id = bt.restaurant_id
  WHERE bt.id = p_transaction_id;
  IF v_txn.start_date IS NULL OR v_txn.entry_day < v_txn.start_date THEN
    RETURN jsonb_build_object('status', 'before_start');
  END IF;
  IF v_txn.is_split THEN
    RETURN jsonb_build_object('status', 'split');
  END IF;

  SELECT sum(l.allocated_amount), min(i.business_date) INTO v_linked, v_first
  FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = p_transaction_id AND l.state = 'confirmed';
  IF v_txn.amount <= 0 OR v_linked IS DISTINCT FROM v_txn.amount THEN
    RETURN jsonb_build_object('status', 'no_match');
  END IF;
  IF v_first < v_txn.start_date THEN
    RETURN jsonb_build_object('status', 'before_start');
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

CREATE FUNCTION public._post_card_deposit(p_transaction_id uuid, p_source text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_built      jsonb;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id FOR UPDATE;
  v_built := card_deposit_lines(p_transaction_id);
  IF v_built->>'status' <> 'ready' THEN
    RETURN v_built->>'status';
  END IF;
  PERFORM post_bank_transaction_entry(p_transaction_id, v_built->'lines', NULL, p_source, false);
  UPDATE bank_transactions
  SET category_id = (v_built->'lines'->0->>'account_id')::uuid, is_categorized = true, updated_at = now()
  WHERE id = p_transaction_id
    AND (category_id IS DISTINCT FROM (v_built->'lines'->0->>'account_id')::uuid OR is_categorized IS NOT TRUE);
  INSERT INTO card_deposit_postings (bank_transaction_id, restaurant_id, lines)
  VALUES (p_transaction_id, v_restaurant, v_built->'lines')
  ON CONFLICT (bank_transaction_id) DO UPDATE SET lines = EXCLUDED.lines, posted_at = now();
  RETURN 'posted';
END $$;

-- The user action. Statuses: posted, no_match, before_start, split, no_account,
-- closed_month, not_found.
CREATE FUNCTION public.post_card_deposits(p_restaurant_id uuid, p_transaction_ids uuid[])
RETURNS TABLE (bank_transaction_id uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF cardinality(p_transaction_ids) > 100 THEN
    RAISE EXCEPTION 'Choose a maximum of 100 deposits';
  END IF;
  FOR v_id IN SELECT DISTINCT x FROM unnest(p_transaction_ids) x ORDER BY x LOOP
    bank_transaction_id := v_id;
    IF NOT EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.id = v_id AND bt.restaurant_id = p_restaurant_id) THEN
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
END $$;

-- The cron job. It posts a matched deposit that has no category, and it
-- corrects a deposit of this package when the match changed. It never changes
-- the category that a person chose.
CREATE FUNCTION public.post_due_card_deposits(p_limit integer DEFAULT 100)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id      uuid;
  v_count   integer := 0;
  v_started timestamptz := clock_timestamp();
BEGIN
  FOR v_id IN
    SELECT c.id FROM (
      SELECT bt.id, p.lines, card_deposit_lines(bt.id) AS built
      FROM sales_posting_settings s
      JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0
        AND bt.transaction_date >= s.start_date - 1
      LEFT JOIN card_deposit_postings p ON p.bank_transaction_id = bt.id
      WHERE bt.is_transfer IS NOT TRUE AND bt.excluded_reason IS NULL AND bt.status <> 'void'
        AND (bt.is_categorized IS NOT TRUE OR bt.category_id = (p.lines->0->>'account_id')::uuid)
        -- Read a posted deposit again only after a change of its match. The hour
        -- covers a match transaction that started before the post.
        AND EXISTS (SELECT 1 FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
                    WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed'
                      AND GREATEST(l.updated_at, i.updated_at) > COALESCE(p.posted_at - interval '1 hour', '-infinity'))
    ) c
    WHERE c.built->>'status' = 'ready' AND c.lines IS DISTINCT FROM c.built->'lines'
    ORDER BY c.id LIMIT p_limit
  LOOP
    EXIT WHEN clock_timestamp() - v_started > interval '15 seconds';
    BEGIN
      IF _post_card_deposit(v_id, 'system') = 'posted' THEN
        v_count := v_count + 1;
      END IF;
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE WARNING 'post_due_card_deposits: %: %', v_id, SQLERRM;
    END;
  END LOOP;
  RETURN v_count;
END $$;

-- Deposits after the start date that a person or a rule put in a sales account.
CREATE FUNCTION public.get_deposits_categorized_as_sales(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_day date, description text, amount numeric,
               account_id uuid, account_name text, match_status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT bt.id, x.day, bt.description, c.amount, a.id, a.account_name, card_deposit_lines(bt.id)->>'status'
  FROM sales_posting_settings s
  JOIN restaurants r ON r.id = s.restaurant_id
  JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0
    AND bt.transaction_date >= s.start_date - 1
  CROSS JOIN LATERAL (SELECT bank_txn_entry_day(bt.transaction_date, r.timezone) AS day) x
  CROSS JOIN LATERAL (
    SELECT bt.category_id AS category_id, bt.amount AS amount WHERE bt.is_split IS NOT TRUE
    UNION ALL
    SELECT sp.category_id, sp.amount FROM bank_transaction_splits sp WHERE bt.is_split AND sp.transaction_id = bt.id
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
  LIMIT 500;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
             'card_deposit_lines', '_post_card_deposit', 'post_card_deposits', 'post_due_card_deposits',
             'get_deposits_categorized_as_sales')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('post_card_deposits', 'get_deposits_categorized_as_sales') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

SELECT cron.schedule('post-card-deposits', '8-59/10 * * * *', 'SELECT public.post_due_card_deposits()');
