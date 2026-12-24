-- Previewed repairs of existing bank data.
-- Design: docs/accounting/packages/04-bank-accounts.md.
-- WARNING: these functions change posted books. Nobody runs them without the
-- owner. This migration runs none of them.

-- ledger_assert_owner is in 20261226014000_ledger_check_and_repair.sql.
CREATE FUNCTION public.assert_repair_confirmed(p_confirm boolean, p_token text, p_current text)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_confirm IS NOT TRUE THEN
    RAISE EXCEPTION 'Read the preview, then confirm the repair' USING ERRCODE = 'LG043';
  ELSIF p_token IS DISTINCT FROM p_current THEN
    RAISE EXCEPTION 'The books changed after the preview. Read the new preview' USING ERRCODE = 'LG043';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Move the bank line of each entry to the linked account
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.preview_bank_ledger_repair(p_restaurant_id uuid, p_row_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  WITH r AS MATERIALIZED (SELECT * FROM bank_ledger_repair_rows(p_restaurant_id))
  SELECT jsonb_build_object(
    'token', md5(COALESCE((SELECT string_agg(line_id::text || to_account_id, ',' ORDER BY line_id)
                           FROM r WHERE status = 'move'), '')),
    'move_count', (SELECT count(*) FROM r WHERE status = 'move'),
    'closed_month_count', (SELECT count(*) FROM r WHERE status = 'closed_month'),
    'review_count', (SELECT count(*) FROM r WHERE status = 'review'),
    'moves', COALESCE((
      SELECT jsonb_agg(to_jsonb(m) ORDER BY m.bank_name, m.from_name)
      FROM (SELECT b.id AS bank_id, b.institution_name AS bank_name, b.account_mask, f.account_name AS from_name,
                   a.account_name AS to_name, count(*) AS line_count, sum(r.amount) AS amount
            FROM r JOIN connected_banks b ON b.id = r.connected_bank_id
            JOIN chart_of_accounts f ON f.id = r.from_account_id
            JOIN chart_of_accounts a ON a.id = r.to_account_id
            WHERE r.status = 'move'
            GROUP BY b.id, b.institution_name, b.account_mask, f.account_name, a.account_name) m), '[]'),
    'not_moved', COALESCE((
      SELECT jsonb_agg(to_jsonb(n) ORDER BY n.entry_date)
      FROM (SELECT r.journal_entry_id, r.entry_date, r.description, r.amount, r.status
            FROM r WHERE r.status <> 'move'
            ORDER BY r.entry_date, r.journal_entry_id LIMIT p_row_limit) n), '[]'))
  INTO v_result;
  RETURN v_result;
END $$;

-- Moves p_limit entries in one call. While remaining is more than 0, call it
-- again with next_token. A change of the books by a different user stops it.
CREATE FUNCTION public.apply_bank_ledger_repair(
  p_restaurant_id uuid, p_preview_token text, p_confirm boolean DEFAULT false, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids      uuid[];
  v_token    text;
  v_accounts uuid[];
  v_entry    record;
  v_result   jsonb;
  v_moved    integer := 0;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  WITH r AS MATERIALIZED (SELECT * FROM bank_ledger_repair_rows(p_restaurant_id) WHERE status = 'move')
  SELECT (SELECT md5(COALESCE(string_agg(line_id::text || to_account_id, ',' ORDER BY line_id), '')) FROM r),
         ARRAY(SELECT DISTINCT bank_transaction_id FROM r ORDER BY 1 LIMIT greatest(p_limit, 1))
  INTO v_token, v_ids;
  PERFORM assert_repair_confirmed(p_confirm, p_preview_token, v_token);
  PERFORM ledger_lock_bank_lines(v_ids);

  -- This statement starts after the locks, so it reads the current entries.
  FOR v_entry IN
    WITH r AS MATERIALIZED (
      SELECT * FROM bank_ledger_repair_rows(p_restaurant_id)
      WHERE status = 'move' AND bank_transaction_id = ANY (v_ids))
    SELECT je.id, je.entry_date, je.description, je.reference_type, je.reference_id,
           je.reference_key, je.entry_kind,
           jsonb_agg(jsonb_build_object('account_id', COALESCE(r.to_account_id, l.account_id),
             'debit', l.debit_amount, 'credit', l.credit_amount,
             'description', l.description, 'segment_id', l.segment_id)) AS lines,
           array_agg(DISTINCT l.account_id) || array_agg(DISTINCT r.to_account_id)
             FILTER (WHERE r.to_account_id IS NOT NULL) AS accounts
    FROM (SELECT DISTINCT journal_entry_id FROM r) e
    JOIN journal_entries je ON je.id = e.journal_entry_id
    JOIN journal_entry_lines l ON l.journal_entry_id = je.id
    LEFT JOIN r ON r.line_id = l.id
    GROUP BY je.id
    ORDER BY je.id
  LOOP
    v_result := replace_journal_entry(p_restaurant_id, v_entry.entry_date, v_entry.description, v_entry.lines,
      v_entry.reference_type, v_entry.reference_id, v_entry.reference_key, 'system', v_entry.entry_kind,
      'Moved to the ledger account of the bank', true);
    v_moved := v_moved + (v_result->>'action' = 'replaced')::int;
    v_accounts := v_accounts || v_entry.accounts;
  END LOOP;
  PERFORM ledger_refresh_balances(ARRAY(SELECT DISTINCT unnest(v_accounts)));

  RETURN (
    SELECT jsonb_build_object('moved', v_moved, 'remaining', count(DISTINCT journal_entry_id),
      'next_token', md5(COALESCE(string_agg(line_id::text || to_account_id, ',' ORDER BY line_id), '')))
    FROM bank_ledger_repair_rows(p_restaurant_id) WHERE status = 'move');
END $$;

-- ---------------------------------------------------------------------------
-- 2. Change the lines on the transfer clearing accounts into transfers
-- ---------------------------------------------------------------------------

--   pair          two lines are one transfer
--   single        no partner: use a one-sided transfer
--   closed_month  the entry is in a closed month
--   review        only a part of the line is on the account, it has no bank line,
--                 or the line cannot be a transfer
-- The planner expects few rows here. A nested loop then reads each pair of
-- lines: 25 seconds for 20,000 lines, and 0.1 seconds with a hash join.
CREATE INDEX IF NOT EXISTS idx_transaction_reclassifications_entry
  ON public.transaction_reclassifications (reclass_journal_entry_id);
CREATE FUNCTION public.transfer_clearing_repair_rows(p_restaurant_id uuid)
RETURNS TABLE (journal_entry_id uuid, bank_transaction_id uuid, partner_id uuid, bank_name text,
               entry_date date, description text, amount numeric, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET enable_nestloop TO off SET search_path TO 'public', 'pg_temp' AS $$
  WITH accounts AS (
    SELECT account_id FROM ledger_account_roles
    WHERE restaurant_id = p_restaurant_id AND role = 'transfer_clearing'
  ), used AS (
    -- An older category change is a second entry of the same bank line. Add all
    -- active entries of a line, so that a line that left the account is 0.
    SELECT je.id, je.entry_date, je.description, l.credit_amount - l.debit_amount AS net,
           CASE je.reference_type WHEN 'bank_transaction' THEN je.reference_id
             WHEN 'reclassification' THEN (SELECT c.bank_transaction_id FROM transaction_reclassifications c
                                           WHERE c.reclass_journal_entry_id = je.id LIMIT 1) END AS txn_id
    FROM journal_entry_lines l
    JOIN accounts a ON a.account_id = l.account_id
    JOIN journal_entries je ON je.id = l.journal_entry_id
      AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
  ), totals AS (
    SELECT (array_agg(u.id ORDER BY u.entry_date, u.id))[1] AS id, min(u.entry_date) AS entry_date,
           min(u.description) AS description, u.txn_id, sum(u.net) AS net
    FROM used u GROUP BY u.txn_id, CASE WHEN u.txn_id IS NULL THEN u.id END
    HAVING sum(u.net) <> 0
  ), lines AS MATERIALIZED (
    SELECT x.id, x.entry_date, x.description, t.id AS txn_id, bank_row_label(b) AS bank_name,
           COALESCE(b.ledger_account_id, (SELECT c.id FROM chart_of_accounts c
              WHERE c.restaurant_id = p_restaurant_id AND c.account_code = '1000')) AS account_key,
           COALESCE(t.amount, x.net) AS amount,
           CASE WHEN EXISTS (SELECT 1 FROM fiscal_periods f
                             WHERE f.restaurant_id = p_restaurant_id AND f.is_closed
                               AND x.entry_date BETWEEN f.period_start AND f.period_end) THEN 'closed_month'
                -- assert_line_can_transfer has the same rules.
                WHEN t.id IS NULL OR x.net <> t.amount OR t.is_reconciled OR t.excluded_reason IS NOT NULL
                  OR EXISTS (SELECT 1 FROM pending_outflows o WHERE o.linked_bank_transaction_id = t.id
                               AND o.restaurant_id = p_restaurant_id) THEN 'review'
                ELSE 'open' END AS status
    FROM totals x
    LEFT JOIN bank_transactions t ON t.id = x.txn_id AND t.restaurant_id = p_restaurant_id
    LEFT JOIN connected_banks b ON b.id = t.connected_bank_id AND b.restaurant_id = p_restaurant_id
  ), pairs AS (
    SELECT o.id AS o_id, i.id AS i_id, o.txn_id AS o_txn, i.txn_id AS i_txn,
           row_number() OVER (PARTITION BY o.id ORDER BY abs(i.entry_date - o.entry_date), i.id) AS o_rank,
           row_number() OVER (PARTITION BY i.id ORDER BY abs(i.entry_date - o.entry_date), o.id) AS i_rank
    FROM lines o
    JOIN lines i ON i.amount = -o.amount AND i.account_key <> o.account_key AND i.status = 'open'
      AND i.entry_date BETWEEN o.entry_date - 5 AND o.entry_date + 5
    WHERE o.status = 'open' AND o.amount < 0
  )
  SELECT l.id, l.txn_id, p.partner, l.bank_name, l.entry_date, l.description, l.amount,
         CASE WHEN l.status <> 'open' THEN l.status WHEN p.id IS NULL THEN 'single' ELSE 'pair' END
  FROM lines l
  LEFT JOIN (
    SELECT o_id AS id, i_txn AS partner FROM pairs WHERE o_rank = 1 AND i_rank = 1
    UNION ALL
    SELECT i_id, o_txn FROM pairs WHERE o_rank = 1 AND i_rank = 1) p ON p.id = l.id;
$$;

CREATE FUNCTION public.preview_transfer_clearing_repair(p_restaurant_id uuid, p_row_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  WITH r AS MATERIALIZED (SELECT * FROM transfer_clearing_repair_rows(p_restaurant_id))
  SELECT jsonb_build_object(
    'token', md5(COALESCE((SELECT string_agg(journal_entry_id::text || partner_id, ',' ORDER BY journal_entry_id)
                           FROM r WHERE status = 'pair'), '')),
    'pair_count', (SELECT count(*) / 2 FROM r WHERE status = 'pair'),
    'pair_total', (SELECT COALESCE(sum(amount), 0) FROM r WHERE status = 'pair' AND amount > 0),
    'single_count', (SELECT count(*) FROM r WHERE status = 'single'),
    'closed_month_count', (SELECT count(*) FROM r WHERE status = 'closed_month'),
    'review_count', (SELECT count(*) FROM r WHERE status = 'review'),
    'accounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('account_code', a.account_code, 'account_name', a.account_name,
               'is_active', a.is_active, 'balance',
               (SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = a.id))
             ORDER BY a.account_code)
      FROM ledger_account_roles x JOIN chart_of_accounts a ON a.id = x.account_id
      WHERE x.restaurant_id = p_restaurant_id AND x.role = 'transfer_clearing'), '[]'),
    'rows', COALESCE((
      SELECT jsonb_agg(to_jsonb(n) ORDER BY n.entry_date)
      FROM (SELECT * FROM r ORDER BY r.entry_date, r.journal_entry_id LIMIT p_row_limit) n), '[]'))
  INTO v_result;
  RETURN v_result;
END $$;

CREATE FUNCTION public.apply_transfer_clearing_repair(
  p_restaurant_id uuid, p_preview_token text, p_confirm boolean DEFAULT false, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids   uuid[];
  v_pairs uuid[];
  v_n     integer;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  PERFORM assert_repair_confirmed(p_confirm, p_preview_token,
    preview_transfer_clearing_repair(p_restaurant_id, 0)->>'token');
  PERFORM ledger_lock_transfers(p_restaurant_id);

  SELECT array_agg(x.txn) INTO v_ids
  FROM (SELECT unnest(ARRAY[bank_transaction_id, partner_id]) AS txn
        FROM (SELECT r.bank_transaction_id, r.partner_id FROM transfer_clearing_repair_rows(p_restaurant_id) r
              WHERE r.status = 'pair' AND r.amount < 0
              ORDER BY r.bank_transaction_id LIMIT greatest(p_limit, 1)) y) x;
  PERFORM ledger_lock_bank_lines(v_ids);

  -- This statement starts after the locks, so it reads the current entries.
  SELECT array_agg(ARRAY[r.bank_transaction_id, r.partner_id]) INTO v_pairs
  FROM transfer_clearing_repair_rows(p_restaurant_id) r
  WHERE r.status = 'pair' AND r.amount < 0
    AND r.bank_transaction_id = ANY (v_ids) AND r.partner_id = ANY (v_ids);
  -- One call reverses all lines, so the balances refresh one time.
  PERFORM ledger_reverse_bank_lines(ARRAY(SELECT unnest(v_pairs)), 'The lines are one transfer', 'system');
  FOR v_n IN 1 .. COALESCE(array_length(v_pairs, 1), 0) LOOP
    PERFORM accept_bank_transfer(v_pairs[v_n][1], v_pairs[v_n][2]);
  END LOOP;
  RETURN jsonb_build_object('moved', COALESCE(array_length(v_pairs, 1), 0))
    || (SELECT jsonb_build_object('remaining', x->'pair_count', 'next_token', x->'token')
        FROM preview_transfer_clearing_repair(p_restaurant_id, 0) x);
END $$;

-- Stop the use of the clearing accounts. The history stays. The kernel
-- refuses a new entry on an account that is not active.
CREATE FUNCTION public.stop_transfer_clearing(p_restaurant_id uuid, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_accounts uuid[];
  v_open     integer;
  v_stopped  integer;
  v_rules    integer;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  PERFORM assert_repair_confirmed(p_confirm, '', '');
  SELECT count(*) INTO v_open FROM transfer_clearing_repair_rows(p_restaurant_id) WHERE status <> 'closed_month';
  IF v_open > 0 THEN
    RAISE EXCEPTION '% lines are still on the transfer clearing accounts. Change them to transfers first', v_open
      USING ERRCODE = 'LG042';
  END IF;
  SELECT array_agg(account_id) INTO v_accounts FROM ledger_account_roles
  WHERE restaurant_id = p_restaurant_id AND role = 'transfer_clearing';

  UPDATE categorization_rules r SET is_active = false
  WHERE r.restaurant_id = p_restaurant_id AND r.is_active
    AND (r.category_id = ANY (v_accounts)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(
                   CASE jsonb_typeof(r.split_categories) WHEN 'array' THEN r.split_categories ELSE '[]' END) s
                 WHERE s->>'category_id' = ANY (v_accounts::text[])));
  GET DIAGNOSTICS v_rules = ROW_COUNT;
  UPDATE bank_transactions SET suggested_category_id = NULL
  WHERE restaurant_id = p_restaurant_id AND suggested_category_id = ANY (v_accounts);
  UPDATE chart_of_accounts SET is_active = false WHERE id = ANY (v_accounts) AND is_active;
  GET DIAGNOSTICS v_stopped = ROW_COUNT;
  PERFORM log_ledger_event(p_restaurant_id, 'accounts_stopped', 'chart_of_accounts', NULL, NULL,
    jsonb_build_object('account_ids', v_accounts, 'rules_stopped', v_rules));
  RETURN jsonb_build_object('stopped', v_stopped, 'rules_stopped', v_rules, 'balance',
    (SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = ANY (v_accounts)));
END $$;

-- ---------------------------------------------------------------------------
-- 3. Move the lines of one statement upload to its own bank account
-- ---------------------------------------------------------------------------

-- The uploads that still have lines in the shared row.
CREATE FUNCTION public.get_shared_statement_uploads(p_restaurant_id uuid)
RETURNS TABLE (upload_id uuid, file_name text, bank_name text, line_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:banking');
  RETURN QUERY
  SELECT u.id, u.file_name, u.bank_name, count(*)::int
  FROM connected_banks b
  JOIN bank_transactions t ON t.connected_bank_id = b.id AND t.restaurant_id = p_restaurant_id
  JOIN bank_statement_uploads u ON u.id = t.statement_upload_id
  WHERE b.restaurant_id = p_restaurant_id AND b.stripe_financial_account_id LIKE 'manual\_%'
  GROUP BY u.id
  ORDER BY u.created_at;
END $$;

-- The balance of a row with no bank connection is the sum of its lines. A
-- connected row keeps the balance that the bank reports.
CREATE FUNCTION public.refresh_imported_bank_balance(p_connected_bank_id uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  UPDATE bank_account_balances x
  SET current_balance = (SELECT COALESCE(sum(t.amount), 0) FROM bank_transactions t WHERE t.connected_bank_id = b.id),
      as_of_date = now()
  FROM connected_banks b
  WHERE b.id = p_connected_bank_id AND x.connected_bank_id = b.id
    AND (b.stripe_financial_account_id LIKE 'manual\_%' OR b.stripe_financial_account_id LIKE 'csv\_import\_%');
$$;

-- With no confirm the function returns a preview. Each line that has an entry
-- gets a new entry on the ledger account of its new bank. A line in a closed
-- month stops the move with LG002.
CREATE FUNCTION public.move_statement_upload(p_upload_id uuid, p_bank_id uuid, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_ids        uuid[];
  v_total      numeric;
  v_entry      record;
  v_old_banks  uuid[];
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_statement_uploads WHERE id = p_upload_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Statement upload not found' USING ERRCODE = 'LG042';
  END IF;
  PERFORM ledger_assert_owner(v_restaurant);
  IF NOT EXISTS (SELECT 1 FROM connected_banks WHERE id = p_bank_id AND restaurant_id = v_restaurant
                   AND stripe_financial_account_id NOT LIKE 'manual\_%') THEN
    RAISE EXCEPTION 'Choose a bank account of this restaurant' USING ERRCODE = 'LG004';
  END IF;

  IF p_confirm THEN
    PERFORM ledger_lock_transfers(v_restaurant);
    PERFORM ledger_lock_bank_lines(ARRAY(
      SELECT id FROM bank_transactions WHERE statement_upload_id = p_upload_id AND restaurant_id = v_restaurant));
  END IF;
  SELECT array_agg(id), COALESCE(sum(amount), 0), array_agg(DISTINCT connected_bank_id)
  INTO v_ids, v_total, v_old_banks FROM bank_transactions
  WHERE statement_upload_id = p_upload_id AND restaurant_id = v_restaurant AND connected_bank_id <> p_bank_id;
  IF EXISTS (SELECT 1 FROM bank_transactions WHERE id = ANY (v_ids) AND (is_reconciled
               OR (is_transfer AND (transfer_pair_id IS NOT NULL OR transfer_counter_bank_id IS NOT NULL)))) THEN
    RAISE EXCEPTION 'A line of this upload is reconciled or is a transfer' USING ERRCODE = 'LG042';
  END IF;

  IF p_confirm THEN
    FOR v_entry IN
      SELECT t.id, je.description,
             bank_entry_other_lines(je.id, t.connected_bank_id, t.amount) AS other_lines
      FROM bank_transactions t
      JOIN journal_entries je ON je.restaurant_id = v_restaurant
        AND je.reference_type = 'bank_transaction' AND je.reference_id = t.id
        AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
      WHERE t.id = ANY (v_ids)
      ORDER BY t.id
    LOOP
      IF v_entry.other_lines IS NULL THEN
        RAISE EXCEPTION 'The entry of "%" has no clear bank line. Categorize this line again first', v_entry.description
          USING ERRCODE = 'LG042';
      END IF;
      UPDATE bank_transactions SET connected_bank_id = p_bank_id, updated_at = now() WHERE id = v_entry.id;
      PERFORM post_bank_transaction_entry(v_entry.id, v_entry.other_lines, v_entry.description, 'system', true);
    END LOOP;
    UPDATE bank_transactions SET connected_bank_id = p_bank_id, updated_at = now()
    WHERE id = ANY (v_ids) AND connected_bank_id <> p_bank_id;
    PERFORM ledger_refresh_balances(ARRAY(SELECT id FROM chart_of_accounts WHERE restaurant_id = v_restaurant));
    -- A moved line can be the other side of a transfer that waits.
    PERFORM join_waiting_transfer(t) FROM bank_transactions t
    WHERE t.id = ANY (v_ids) AND NOT t.is_categorized AND NOT t.is_transfer
      AND t.excluded_reason IS NULL AND t.amount <> 0;
    PERFORM refresh_imported_bank_balance(x) FROM unnest(v_old_banks || p_bank_id) x;
    UPDATE bank_statement_uploads SET connected_bank_id = p_bank_id WHERE id = p_upload_id;
    PERFORM log_ledger_event(v_restaurant, 'upload_moved', 'bank_statement_upload', p_upload_id, NULL,
      jsonb_build_object('connected_bank_id', p_bank_id, 'line_count', cardinality(v_ids)));
  END IF;
  RETURN jsonb_build_object('action', CASE WHEN p_confirm THEN 'moved' ELSE 'preview' END,
    'line_count', COALESCE(cardinality(v_ids), 0), 'total', v_total);
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('assert_repair_confirmed', 'transfer_clearing_repair_rows',
                               'refresh_imported_bank_balance')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('preview_bank_ledger_repair', 'apply_bank_ledger_repair',
               'preview_transfer_clearing_repair', 'apply_transfer_clearing_repair',
               'stop_transfer_clearing', 'move_statement_upload', 'get_shared_statement_uploads')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
