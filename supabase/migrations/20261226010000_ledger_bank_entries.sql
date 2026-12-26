-- The shared bank functions. Contract: docs/accounting/CONTRACTS.md, "Shared
-- bank function". Design: docs/accounting/packages/01-ledger.md.
-- Model: specs/tla/ledger-bank-posting/BankPosting.tla.
--
-- Lock order: all bank rows of the transaction in id order, then the period,
-- the reference, the entry row, the account rows (see the kernel). A batch
-- calls ledger_lock_bank_lines for all its rows before its first post.

-- Lock bank lines, and the other side of each transfer, in id order.
CREATE FUNCTION public.ledger_lock_bank_lines(p_transaction_ids uuid[])
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM 1 FROM bank_transactions
  WHERE id IN (
    SELECT unnest(p_transaction_ids)
    UNION
    SELECT pair.id FROM bank_transactions bt
    JOIN bank_transactions pair ON pair.id = bt.transfer_pair_id AND pair.restaurant_id = bt.restaurant_id
    WHERE bt.id = ANY (p_transaction_ids))
  ORDER BY id
  FOR UPDATE;
END $$;

-- The active entries of one bank line. One transfer entry covers two lines.
-- Its reference is the outflow line, or the line that started the transfer. The older model wrote a category change
-- as a 'reclassification' entry with a random reference id.
CREATE FUNCTION public.ledger_bank_line_entries(
  p_restaurant_id uuid, p_transaction_id uuid, p_transfer_pair_id uuid DEFAULT NULL)
RETURNS TABLE (entry_id uuid, reference_type text, entry_date date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT je.id, je.reference_type, je.entry_date
  FROM journal_entries je
  WHERE je.restaurant_id = p_restaurant_id
    AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
    AND ((je.reference_type = 'bank_transaction' AND je.reference_id = p_transaction_id)
      OR (je.reference_type = 'bank_transfer' AND je.reference_id IN (p_transaction_id, p_transfer_pair_id)))
  UNION ALL
  SELECT je.id, je.reference_type, je.entry_date
  FROM transaction_reclassifications tr
  JOIN journal_entries je ON je.id = tr.reclass_journal_entry_id
  WHERE tr.bank_transaction_id = p_transaction_id
    AND je.restaurant_id = p_restaurant_id
    AND je.reference_type = 'reclassification'
    AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL;
$$;

-- True when the kernel can reverse the entry: it balances, and each line has
-- one positive side.
CREATE FUNCTION public.ledger_entry_is_clean(p_entry_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT count(*) >= 2
     AND sum(debit_amount) = sum(credit_amount)
     AND bool_and(debit_amount >= 0 AND credit_amount >= 0 AND (debit_amount > 0) <> (credit_amount > 0))
  FROM journal_entry_lines WHERE journal_entry_id = p_entry_id;
$$;

-- The exact opposite of an old entry that the kernel cannot reverse. The pair
-- nets to zero for each account and brand. New entries cannot get here, because
-- the database refuses them. This is the only insert outside the kernel.
CREATE FUNCTION public.ledger_reverse_legacy_entry(
  p_entry_id uuid, p_reason text, p_source text DEFAULT 'user', p_skip_rebuild boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant  uuid;
  v_entry       journal_entries%ROWTYPE;
  v_reversal_id uuid := gen_random_uuid();
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM journal_entries WHERE id = p_entry_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Journal entry not found' USING ERRCODE = 'LG006';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ledger_period:' || v_restaurant, 0));
  SELECT * INTO v_entry FROM journal_entries WHERE id = p_entry_id FOR UPDATE;
  IF v_entry.reversed_by_entry_id IS NOT NULL THEN
    RETURN v_entry.reversed_by_entry_id;
  END IF;
  IF v_entry.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'This entry is a reversal. Post a new entry' USING ERRCODE = 'LG006';
  END IF;
  PERFORM ledger_assert_open_date(v_restaurant, v_entry.entry_date);

  INSERT INTO journal_entries (
    id, restaurant_id, entry_number, entry_date, description, reference_type, reference_id,
    reference_key, total_debit, total_credit, entry_source, entry_kind, reverses_entry_id, created_by)
  SELECT v_reversal_id, v_restaurant,
    'REV-' || to_char(v_entry.entry_date, 'YYYYMMDD') || '-' || left(replace(v_reversal_id::text, '-', ''), 12),
    v_entry.entry_date, 'Reversal: ' || v_entry.description,
    v_entry.reference_type, v_entry.reference_id, v_entry.reference_key,
    COALESCE(sum(greatest(credit_amount - debit_amount, 0)), 0),
    COALESCE(sum(greatest(debit_amount - credit_amount, 0)), 0),
    p_source, v_entry.entry_kind, p_entry_id, auth.uid()
  FROM journal_entry_lines WHERE journal_entry_id = p_entry_id;

  INSERT INTO journal_entry_lines
    (journal_entry_id, account_id, debit_amount, credit_amount, description, segment_id)
  SELECT v_reversal_id, account_id,
         greatest(credit_amount - debit_amount, 0), greatest(debit_amount - credit_amount, 0),
         description, segment_id
  FROM journal_entry_lines
  WHERE journal_entry_id = p_entry_id AND debit_amount <> credit_amount;

  UPDATE journal_entries SET reversed_by_entry_id = v_reversal_id WHERE id = p_entry_id;

  PERFORM log_ledger_event(v_restaurant, 'reversed', 'journal_entry', p_entry_id, NULL,
    jsonb_build_object('reversal_id', v_reversal_id, 'entry_date', v_entry.entry_date, 'legacy', true),
    p_reason, p_source);
  IF NOT p_skip_rebuild THEN
    PERFORM ledger_refresh_balances(ARRAY(
      SELECT DISTINCT account_id FROM journal_entry_lines WHERE journal_entry_id = p_entry_id));
  END IF;
  RETURN v_reversal_id;
END $$;

-- Reverse one entry of a bank line. A transfer entry covers two lines, so its
-- reversal frees both. p_free_lines is false inside a delete trigger: that
-- trigger cannot change rows of the same table.
CREATE FUNCTION public.ledger_reverse_bank_entry(
  p_entry_id uuid, p_reason text, p_source text, p_skip_rebuild boolean, p_free_lines boolean DEFAULT true)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_reversal uuid;
  v_type     text;
  v_outflow  uuid;
  v_restaurant uuid;
BEGIN
  SELECT reference_type, reference_id, restaurant_id INTO v_type, v_outflow, v_restaurant
  FROM journal_entries WHERE id = p_entry_id;
  -- The undo of a transfer changes both lines. A person must not change a
  -- reconciled line this way. A bank delete ('system') can.
  IF v_type = 'bank_transfer' AND p_source <> 'system' AND EXISTS (
    SELECT 1 FROM bank_transactions
    WHERE (id = v_outflow OR transfer_pair_id = v_outflow) AND restaurant_id = v_restaurant AND is_reconciled) THEN
    RAISE EXCEPTION 'This transfer has a reconciled transaction. Undo the reconciliation first' USING ERRCODE = 'LG042';
  END IF;
  IF ledger_entry_is_clean(p_entry_id) THEN
    v_reversal := reverse_journal_entry(p_entry_id, p_reason, NULL, p_source, p_skip_rebuild);
  ELSE
    v_reversal := ledger_reverse_legacy_entry(p_entry_id, p_reason, p_source, p_skip_rebuild);
  END IF;
  IF p_free_lines AND v_type = 'bank_transfer' THEN
    UPDATE bank_transactions
    SET is_transfer = false, transfer_pair_id = NULL, is_categorized = false, category_id = NULL,
        rules_evaluated_at = '-infinity', updated_at = now()
    WHERE (id = v_outflow OR transfer_pair_id = v_outflow) AND restaurant_id = v_restaurant;
  END IF;
  RETURN v_reversal;
END $$;

-- The accounts of the active entries of some bank lines.
CREATE FUNCTION public.ledger_bank_line_accounts(p_transaction_ids uuid[])
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(array_agg(DISTINCT jl.account_id), '{}')
  FROM bank_transactions bt
  CROSS JOIN LATERAL ledger_bank_line_entries(bt.restaurant_id, bt.id, bt.transfer_pair_id) e
  JOIN journal_entry_lines jl ON jl.journal_entry_id = e.entry_id
  WHERE bt.id = ANY (p_transaction_ids);
$$;

-- p_lines holds only the lines that are not the bank line. The caller sets
-- is_categorized, category_id and is_split. Returns {action, journal_entry_id,
-- reversal_id}. The action is posted, replaced, unchanged, or none when the
-- bank amount is zero.
CREATE FUNCTION public.post_bank_transaction_entry(
  p_transaction_id uuid, p_lines jsonb, p_description text DEFAULT NULL,
  p_source text DEFAULT 'user', p_skip_rebuild boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_txn        bank_transactions%ROWTYPE;
  v_old        record;
  v_reversal   uuid;
  v_day        date;
  v_result     jsonb;
  v_bank       uuid;
  v_accounts   uuid[];
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);

  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id]);
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id FOR UPDATE;
  IF v_txn.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  IF v_txn.excluded_reason IS NOT NULL THEN
    RAISE EXCEPTION 'This transaction is excluded. It cannot have a ledger entry';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'The lines must be a JSON array' USING ERRCODE = 'LG001';
  END IF;

  SELECT bank_txn_entry_day(v_txn.transaction_date, r.timezone) INTO v_day
  FROM restaurants r WHERE r.id = v_restaurant;
  PERFORM ledger_assert_open_date(v_restaurant, v_day);

  -- A person can change a transfer line. A rule or the AI cannot.
  IF p_source IN ('rule', 'ai') AND EXISTS (
    SELECT 1 FROM ledger_bank_line_entries(v_restaurant, p_transaction_id, v_txn.transfer_pair_id) t
    WHERE t.reference_type = 'bank_transfer') THEN
    RAISE EXCEPTION 'This transaction is part of a transfer. A person must change it' USING ERRCODE = 'LG042';
  END IF;

  v_accounts := ledger_bank_line_accounts(ARRAY[p_transaction_id]);
  -- replace_journal_entry compares and reverses the clean 'bank_transaction'
  -- entry. Reverse all other active entries here.
  FOR v_old IN
    SELECT e.entry_id FROM ledger_bank_line_entries(v_restaurant, p_transaction_id, v_txn.transfer_pair_id) e
    WHERE e.reference_type <> 'bank_transaction' OR v_txn.amount = 0 OR NOT ledger_entry_is_clean(e.entry_id)
    ORDER BY e.entry_id
  LOOP
    v_reversal := ledger_reverse_bank_entry(v_old.entry_id, 'The bank transaction changed', p_source, true);
  END LOOP;

  IF v_txn.amount = 0 THEN
    IF NOT p_skip_rebuild THEN
      PERFORM ledger_refresh_balances(v_accounts);
    END IF;
    RETURN jsonb_build_object('action', 'none', 'journal_entry_id', NULL, 'reversal_id', v_reversal);
  END IF;

  v_bank := ledger_account_for_bank(v_txn.connected_bank_id);
  v_result := replace_journal_entry(
    v_restaurant, v_day,
    COALESCE(NULLIF(btrim(p_description), ''), v_txn.description),
    p_lines || jsonb_build_array(jsonb_build_object(
      'account_id', v_bank,
      'debit',  greatest(v_txn.amount, 0),
      'credit', greatest(-v_txn.amount, 0),
      'description', CASE WHEN v_txn.amount > 0 THEN 'Money in' ELSE 'Money out' END)),
    'bank_transaction', p_transaction_id, '', p_source, 'standard',
    'The bank transaction changed', true);

  IF v_reversal IS NOT NULL THEN
    v_result := v_result || jsonb_build_object(
      'action', 'replaced', 'reversal_id', COALESCE(v_result->>'reversal_id', v_reversal::text));
  END IF;
  -- One refresh for the old and the new accounts, so that the account locks are
  -- in one id order.
  IF NOT p_skip_rebuild AND v_result->>'action' <> 'unchanged' THEN
    PERFORM ledger_refresh_balances(ARRAY(
      SELECT unnest(v_accounts || v_bank)
      UNION SELECT x.account_id FROM jsonb_to_recordset(p_lines) AS x(account_id uuid)));
  END IF;
  RETURN v_result;
END $$;

-- Reverse all entries of some bank lines. The refresh runs one time. A caller
-- that posts after the reversal sends p_skip_rebuild = true. Then it refreshes the
-- accounts of ledger_bank_line_accounts and of its new entry one time.
CREATE FUNCTION public.ledger_reverse_bank_lines(
  p_transaction_ids uuid[], p_reason text, p_source text DEFAULT 'user', p_skip_rebuild boolean DEFAULT false)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_old     record;
  v_entries uuid[] := '{}';
BEGIN
  PERFORM ledger_lock_bank_lines(p_transaction_ids);
  FOR v_old IN
    SELECT DISTINCT e.entry_id
    FROM bank_transactions bt
    CROSS JOIN LATERAL ledger_bank_line_entries(bt.restaurant_id, bt.id, bt.transfer_pair_id) e
    WHERE bt.id = ANY (p_transaction_ids)
    ORDER BY e.entry_id
  LOOP
    PERFORM ledger_reverse_bank_entry(v_old.entry_id, p_reason, p_source, true);
    v_entries := v_entries || v_old.entry_id;
  END LOOP;
  IF cardinality(v_entries) > 0 AND NOT p_skip_rebuild THEN
    PERFORM ledger_refresh_balances(ARRAY(
      SELECT DISTINCT account_id FROM journal_entry_lines WHERE journal_entry_id = ANY (v_entries)));
  END IF;
  RETURN cardinality(v_entries);
END $$;

-- Reverse each active entry of a bank line. Returns the number of entries.
-- The reversal uses the date of the original, so a closed month raises LG002.
CREATE FUNCTION public.reverse_bank_transaction_entries(
  p_transaction_id uuid, p_reason text, p_source text DEFAULT 'user')
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id;
  IF v_restaurant IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  RETURN ledger_reverse_bank_lines(ARRAY[p_transaction_id], p_reason, p_source);
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('ledger_lock_bank_lines', 'ledger_bank_line_entries', 'ledger_entry_is_clean',
               'ledger_reverse_legacy_entry', 'ledger_reverse_bank_entry',
               'ledger_reverse_bank_lines', 'ledger_bank_line_accounts',
               'post_bank_transaction_entry', 'reverse_bank_transaction_entries')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
