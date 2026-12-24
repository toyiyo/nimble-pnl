-- Previewed repairs of existing bank data.
-- Design: docs/accounting/packages/04-bank-accounts.md.
-- WARNING: these functions change posted books. Nobody runs them without the
-- owner. This migration runs none of them.

CREATE FUNCTION public.ledger_assert_owner(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF auth.uid() IS NOT NULL AND NOT user_has_role(p_restaurant_id, ARRAY['owner']) THEN
    RAISE EXCEPTION 'Only the owner can run a repair' USING ERRCODE = '42501';
  END IF;
END $$;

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

CREATE FUNCTION public.preview_bank_ledger_repair(p_restaurant_id uuid, p_row_limit integer DEFAULT 200)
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
      FROM (SELECT b.institution_name AS bank_name, b.account_mask, f.account_name AS from_name,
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

-- Moves p_limit entries in one call. Call it again with a new preview while
-- remaining is more than 0.
CREATE FUNCTION public.apply_bank_ledger_repair(
  p_restaurant_id uuid, p_preview_token text, p_confirm boolean DEFAULT false, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids      uuid[];
  v_accounts uuid[];
  v_entry    record;
  v_result   jsonb;
  v_moved    integer := 0;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  PERFORM assert_repair_confirmed(p_confirm, p_preview_token,
    preview_bank_ledger_repair(p_restaurant_id, 0)->>'token');

  SELECT array_agg(x.bank_transaction_id) INTO v_ids
  FROM (SELECT DISTINCT bank_transaction_id FROM bank_ledger_repair_rows(p_restaurant_id)
        WHERE status = 'move' ORDER BY 1 LIMIT greatest(p_limit, 1)) x;
  PERFORM ledger_lock_bank_lines(v_ids);

  -- This statement starts after the locks, so it reads the current entries.
  FOR v_entry IN
    SELECT je.id, je.entry_date, je.description, je.reference_type, je.reference_id,
           je.reference_key, je.entry_kind,
           jsonb_agg(jsonb_build_object('account_id', COALESCE(r.to_account_id, l.account_id),
             'debit', l.debit_amount, 'credit', l.credit_amount,
             'description', l.description, 'segment_id', l.segment_id)) AS lines,
           array_agg(DISTINCT l.account_id) || array_agg(DISTINCT r.to_account_id)
             FILTER (WHERE r.to_account_id IS NOT NULL) AS accounts
    FROM (SELECT DISTINCT journal_entry_id FROM bank_ledger_repair_rows(p_restaurant_id)
          WHERE status = 'move' AND bank_transaction_id = ANY (v_ids)) e
    JOIN journal_entries je ON je.id = e.journal_entry_id
    JOIN journal_entry_lines l ON l.journal_entry_id = je.id
    LEFT JOIN bank_ledger_repair_rows(p_restaurant_id) r ON r.line_id = l.id AND r.status = 'move'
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

  RETURN jsonb_build_object('moved', v_moved, 'remaining',
    (SELECT count(DISTINCT journal_entry_id) FROM bank_ledger_repair_rows(p_restaurant_id) WHERE status = 'move'));
END $$;

-- ---------------------------------------------------------------------------
-- 2. Change the lines on the transfer clearing accounts into transfers
-- ---------------------------------------------------------------------------

--   pair          two lines are one transfer
--   single        no partner: use a one-sided transfer
--   closed_month  the entry is in a closed month
--   review        only a part of the entry is on the account, or it has no bank line
CREATE FUNCTION public.transfer_clearing_repair_rows(p_restaurant_id uuid)
RETURNS TABLE (journal_entry_id uuid, bank_transaction_id uuid, partner_id uuid, bank_name text,
               entry_date date, description text, amount numeric, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH accounts AS (
    SELECT account_id FROM ledger_account_roles
    WHERE restaurant_id = p_restaurant_id AND role = 'transfer_clearing'
  ), lines AS MATERIALIZED (
    SELECT je.id, je.entry_date, je.description, t.id AS txn_id, b.institution_name,
           COALESCE(b.ledger_account_id, b.id) AS account_key,
           COALESCE(t.amount, sum(l.credit_amount - l.debit_amount)) AS amount,
           CASE WHEN EXISTS (SELECT 1 FROM fiscal_periods f
                             WHERE f.restaurant_id = p_restaurant_id AND f.is_closed
                               AND je.entry_date BETWEEN f.period_start AND f.period_end) THEN 'closed_month'
                WHEN t.id IS NULL OR sum(l.credit_amount - l.debit_amount) <> t.amount THEN 'review'
                ELSE 'open' END AS status
    FROM journal_entry_lines l
    JOIN accounts a ON a.account_id = l.account_id
    JOIN journal_entries je ON je.id = l.journal_entry_id
      AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
    LEFT JOIN bank_transactions t ON je.reference_type = 'bank_transaction' AND t.id = je.reference_id
    LEFT JOIN connected_banks b ON b.id = t.connected_bank_id
    GROUP BY je.id, t.id, b.id
  ), pairs AS (
    SELECT o.id AS o_id, i.id AS i_id, o.txn_id AS o_txn, i.txn_id AS i_txn,
           row_number() OVER (PARTITION BY o.id ORDER BY abs(i.entry_date - o.entry_date), i.id) AS o_rank,
           row_number() OVER (PARTITION BY i.id ORDER BY abs(i.entry_date - o.entry_date), o.id) AS i_rank
    FROM lines o
    JOIN lines i ON i.amount = -o.amount AND i.account_key <> o.account_key AND i.status = 'open'
      AND i.entry_date BETWEEN o.entry_date - 5 AND o.entry_date + 5
    WHERE o.status = 'open' AND o.amount < 0
  )
  SELECT l.id, l.txn_id, CASE WHEN p.o_id = l.id THEN p.i_txn ELSE p.o_txn END, l.institution_name,
         l.entry_date, l.description, l.amount,
         CASE WHEN l.status <> 'open' THEN l.status WHEN p.o_id IS NULL THEN 'single' ELSE 'pair' END
  FROM lines l
  LEFT JOIN pairs p ON l.id IN (p.o_id, p.i_id) AND p.o_rank = 1 AND p.i_rank = 1;
$$;

CREATE FUNCTION public.preview_transfer_clearing_repair(p_restaurant_id uuid, p_row_limit integer DEFAULT 200)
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
  p_restaurant_id uuid, p_preview_token text, p_confirm boolean DEFAULT false, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids   uuid[];
  v_pair  record;
  v_moved integer := 0;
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

  FOR v_pair IN
    SELECT r.bank_transaction_id, r.partner_id FROM transfer_clearing_repair_rows(p_restaurant_id) r
    WHERE r.status = 'pair' AND r.amount < 0
      AND r.bank_transaction_id = ANY (v_ids) AND r.partner_id = ANY (v_ids)
  LOOP
    PERFORM accept_bank_transfer(v_pair.bank_transaction_id, v_pair.partner_id);
    v_moved := v_moved + 1;
  END LOOP;
  RETURN jsonb_build_object('moved', v_moved, 'remaining',
    (SELECT count(*) / 2 FROM transfer_clearing_repair_rows(p_restaurant_id) WHERE status = 'pair'));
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

-- With no confirm the function returns a preview. The entries do not change:
-- link the bank account, then use the repair in part 1.
CREATE FUNCTION public.move_statement_upload(p_upload_id uuid, p_bank_id uuid, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_ids        uuid[];
  v_total      numeric;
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
    PERFORM 1 FROM bank_transactions WHERE statement_upload_id = p_upload_id AND restaurant_id = v_restaurant
    ORDER BY id FOR UPDATE;
  END IF;
  SELECT array_agg(id), COALESCE(sum(amount), 0) INTO v_ids, v_total FROM bank_transactions
  WHERE statement_upload_id = p_upload_id AND restaurant_id = v_restaurant AND connected_bank_id <> p_bank_id;
  IF EXISTS (SELECT 1 FROM bank_transactions WHERE id = ANY (v_ids) AND (is_reconciled
               OR (is_transfer AND (transfer_pair_id IS NOT NULL OR transfer_counter_bank_id IS NOT NULL)))) THEN
    RAISE EXCEPTION 'A line of this upload is reconciled or is a transfer' USING ERRCODE = 'LG042';
  END IF;

  IF p_confirm THEN
    UPDATE bank_transactions SET connected_bank_id = p_bank_id, updated_at = now() WHERE id = ANY (v_ids);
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
             AND p.proname IN ('ledger_assert_owner', 'assert_repair_confirmed', 'transfer_clearing_repair_rows')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('preview_bank_ledger_repair', 'apply_bank_ledger_repair',
               'preview_transfer_clearing_repair', 'apply_transfer_clearing_repair',
               'stop_transfer_clearing', 'move_statement_upload')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
