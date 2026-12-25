-- Review tools for bank lines: undo of an exclude, possible duplicates, and
-- the match of an open expense.
-- Design: docs/accounting/packages/04-bank-accounts.md.
-- Model: specs/tla/ledger-bank-transfers/LedgerExpenseMatch.tla.

-- ---------------------------------------------------------------------------
-- 1. Undo of an exclude
-- ---------------------------------------------------------------------------

-- The exclude keeps the category and the split on the row and reverses the
-- entry. The action of the undo is one of:
--   restored      the lines of that entry are posted again, with the current link
--   joined        a transfer waits for the line, so the undo posts nothing
--   needs_review  the line returns with no category, and a person decides
CREATE FUNCTION public.undo_exclude_bank_transaction(p_transaction_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_line       bank_transactions%ROWTYPE;
  v_entry      journal_entries%ROWTYPE;
  v_lines      jsonb;
  v_old_lines  jsonb;
  v_posted     jsonb;
  v_waiting    uuid;
  v_action     text := 'restored';
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'LG042';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  PERFORM ledger_lock_transfers(v_restaurant);
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_transaction_id;
  -- The transfer that fits, or else one that is far from the date of the line.
  v_waiting := COALESCE(find_waiting_transfer(v_line), find_waiting_transfer(v_line, true));
  PERFORM ledger_lock_bank_lines(array_remove(ARRAY[p_transaction_id, v_waiting], NULL));
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_transaction_id;
  IF v_line.excluded_reason IS NULL THEN
    RETURN jsonb_build_object('action', 'unchanged');
  END IF;

  UPDATE bank_transactions SET excluded_reason = NULL, updated_at = now() WHERE id = v_line.id;

  -- The transfer lock stops each new transfer and each join. A category can
  -- still end the transfer, so read again after the row locks.
  IF v_waiting IS NOT NULL AND v_waiting = find_waiting_transfer(v_line) THEN
    PERFORM join_bank_transfer(v_waiting, v_line.id);
    v_action := 'joined';
  ELSIF find_waiting_transfer(v_line, true) IS NOT NULL THEN
    -- A line far from the date of the transfer, or a transfer that is not
    -- locked. A person decides.
    v_action := 'needs_review';
  ELSIF v_line.is_categorized AND v_line.amount <> 0 THEN
    IF v_line.category_id IS NOT NULL THEN
      v_lines := jsonb_build_array(jsonb_build_object('account_id', v_line.category_id,
        'debit', greatest(-v_line.amount, 0), 'credit', greatest(v_line.amount, 0)));
    END IF;

    SELECT je.* INTO v_entry
    FROM ledger_history h
    JOIN journal_entries je ON je.id = h.entity_id
    WHERE h.restaurant_id = v_restaurant AND h.event_type = 'reversed' AND h.entity_type = 'journal_entry'
      AND je.reference_type = 'bank_transaction' AND je.reference_id = v_line.id
    ORDER BY h.id DESC LIMIT 1;

    IF v_entry.id IS NOT NULL THEN
      v_old_lines := bank_entry_other_lines(v_entry.id, v_line.connected_bank_id, v_line.amount);
      -- An older category change can leave a different category in the entry.
      IF v_line.category_id IS NULL OR v_old_lines @> jsonb_build_array(jsonb_build_object('account_id', v_line.category_id)) THEN
        v_lines := COALESCE(v_old_lines, v_lines);
      END IF;
    END IF;
    IF v_lines IS NULL THEN
      v_action := 'needs_review';
    ELSE
      BEGIN
        v_posted := post_bank_transaction_entry(v_line.id, v_lines, v_entry.description);
      EXCEPTION WHEN SQLSTATE 'LG001' OR SQLSTATE 'LG004' OR SQLSTATE 'LG007' THEN
        -- For example, the category is off now.
        v_action := 'needs_review';
      END;
    END IF;
  END IF;

  IF v_action = 'needs_review' THEN
    DELETE FROM bank_transaction_splits WHERE transaction_id = v_line.id;
    UPDATE bank_transactions
    SET is_categorized = false, category_id = NULL, is_split = false, updated_at = now()
    WHERE id = v_line.id;
  END IF;

  PERFORM log_ledger_event(v_restaurant, 'exclude_undone', 'bank_transaction', v_line.id,
    jsonb_build_object('excluded_reason', v_line.excluded_reason), jsonb_build_object('action', v_action));
  RETURN jsonb_build_object('action', v_action, 'journal_entry_id', v_posted->'journal_entry_id');
END $$;

-- ---------------------------------------------------------------------------
-- 2. Possible duplicates
-- ---------------------------------------------------------------------------

ALTER TABLE public.bank_transactions ADD COLUMN duplicate_dismissed_at timestamptz;
COMMENT ON COLUMN public.bank_transactions.duplicate_dismissed_at IS
  'The user said that this line is not a duplicate. A new line with the same data shows the group again.';

-- Lines with the same account, amount and local date. A group shows when one
-- of its lines is not dismissed.
CREATE FUNCTION public.get_possible_duplicate_bank_lines(p_restaurant_id uuid, p_limit integer DEFAULT 200)
RETURNS TABLE (group_key text, bank_transaction_id uuid, bank_name text, entry_date date,
               amount numeric, description text, is_categorized boolean, source text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH candidates AS (
    SELECT t.id, bank_row_label(b) AS bank_name, t.amount, lower(t.currency) AS currency, t.description, t.is_categorized, t.source, t.duplicate_dismissed_at,
           bank_txn_entry_day(t.transaction_date, r.timezone) AS entry_day,
           COALESCE(b.ledger_account_id, b.id) AS account_key
    FROM bank_transactions t
    JOIN restaurants r ON r.id = t.restaurant_id
    JOIN connected_banks b ON b.id = t.connected_bank_id AND b.restaurant_id = p_restaurant_id
    WHERE t.restaurant_id = p_restaurant_id AND t.excluded_reason IS NULL AND t.amount <> 0
  ), grouped AS (
    SELECT c.*, count(*) OVER w AS lines, count(c.duplicate_dismissed_at) OVER w AS dismissed
    FROM candidates c
    WINDOW w AS (PARTITION BY c.account_key, c.amount, c.currency, c.entry_day)
  )
  SELECT md5(concat_ws('|', g.account_key, g.amount, g.currency, g.entry_day)), g.id, g.bank_name, g.entry_day,
         g.amount, g.description, g.is_categorized, g.source
  FROM grouped g
  WHERE g.lines > 1 AND g.dismissed < g.lines
  ORDER BY g.entry_day DESC, 1, g.id
  LIMIT p_limit;
END $$;

CREATE FUNCTION public.dismiss_duplicate_bank_lines(p_transaction_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_count      integer;
BEGIN
  FOR v_restaurant IN SELECT DISTINCT restaurant_id FROM bank_transactions WHERE id = ANY (p_transaction_ids) LOOP
    PERFORM ledger_assert_access(v_restaurant);
  END LOOP;
  UPDATE bank_transactions SET duplicate_dismissed_at = now()
  WHERE id = ANY (p_transaction_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN jsonb_build_object('dismissed', v_count);
END $$;

-- ---------------------------------------------------------------------------
-- 3. Match an open expense to a bank line
-- ---------------------------------------------------------------------------

-- One transaction does the full match. Lock order: the expense, then the bank
-- line. This is the order of auto_link_pending_outflows_internal. When the two
-- amounts differ, the function changes nothing until the caller confirms.
CREATE FUNCTION public.confirm_pending_outflow_match(p_pending_outflow_id uuid, p_bank_transaction_id uuid,
  p_confirm_amount boolean DEFAULT false, p_source text DEFAULT 'user')
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_expense    pending_outflows%ROWTYPE;
  v_line       bank_transactions%ROWTYPE;
  v_notes      text;
  v_category   uuid;
  v_has_entry  boolean;
BEGIN
  PERFORM assert_accept_source(p_source);
  SELECT restaurant_id INTO v_restaurant FROM pending_outflows WHERE id = p_pending_outflow_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Expense not found' USING ERRCODE = 'LG042';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  PERFORM ledger_assert_access(v_restaurant, 'edit:pending_outflows');
  SELECT * INTO v_expense FROM pending_outflows WHERE id = p_pending_outflow_id FOR UPDATE;
  SELECT * INTO v_line FROM bank_transactions
  WHERE id = p_bank_transaction_id AND restaurant_id = v_restaurant FOR UPDATE;
  IF v_line.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'LG042';
  END IF;

  IF v_expense.status = 'cleared' AND v_expense.linked_bank_transaction_id = v_line.id THEN
    RETURN jsonb_build_object('action', 'unchanged', 'categorized', v_line.is_categorized);
  END IF;
  IF v_expense.status NOT IN ('pending', 'stale_30', 'stale_60', 'stale_90')
     OR v_expense.linked_bank_transaction_id IS NOT NULL THEN
    RAISE EXCEPTION 'This expense is already matched or voided. Refresh the list and try again.' USING ERRCODE = 'LG042';
  END IF;
  IF EXISTS (SELECT 1 FROM pending_outflows WHERE linked_bank_transaction_id = v_line.id AND restaurant_id = v_restaurant) THEN
    RAISE EXCEPTION 'A different expense is already matched to this transaction' USING ERRCODE = 'LG042';
  END IF;
  IF v_line.is_transfer OR v_line.is_split OR v_line.excluded_reason IS NOT NULL OR v_line.amount >= 0 THEN
    RAISE EXCEPTION 'This transaction is a transfer, a split, a deposit, or excluded and cannot be matched here.'
      USING ERRCODE = 'LG042';
  END IF;

  IF v_expense.amount <> -v_line.amount AND p_confirm_amount IS NOT TRUE THEN
    RETURN jsonb_build_object('action', 'amount_differs',
      'expense_amount', v_expense.amount, 'bank_amount', -v_line.amount);
  END IF;

  -- A retry of an older match can hold the notes already.
  v_notes := CASE
    WHEN v_line.notes IS NOT NULL AND v_expense.notes IS NOT NULL AND strpos(v_line.notes, v_expense.notes) > 0
      THEN v_line.notes
    ELSE NULLIF(concat_ws(E'\n\n', v_line.notes, v_expense.notes), '') END;

  -- An old write path can leave a category with no entry. Post the entry then.
  v_has_entry := EXISTS (SELECT 1 FROM ledger_bank_line_entries(v_restaurant, v_line.id));
  v_category := COALESCE(v_expense.category_id, v_line.category_id);
  IF v_category IS DISTINCT FROM v_line.category_id THEN
    -- This is the core of categorize_bank_transaction, which has no source.
    IF v_line.is_reconciled AND NOT (v_line.is_categorized AND v_line.category_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Cannot categorize a reconciled transaction' USING ERRCODE = 'LG042';
    END IF;
    PERFORM ledger_set_bank_category(v_line.id, v_category, v_notes, p_source, false);
  ELSIF v_category IS NOT NULL AND NOT v_has_entry THEN
    PERFORM post_bank_transaction_entry(v_line.id, ledger_category_lines(v_restaurant, v_line.amount,
      jsonb_build_array(jsonb_build_object('category_id', v_category, 'amount', -v_line.amount)), v_line.id), p_source => p_source);
    UPDATE bank_transactions SET is_categorized = true WHERE id = v_line.id AND NOT is_categorized;
  END IF;

  UPDATE bank_transactions
  SET notes = v_notes, matched_at = now(), matched_by = auth.uid(),
      expense_invoice_upload_id = COALESCE(
        (SELECT id FROM expense_invoice_uploads
         WHERE pending_outflow_id = v_expense.id AND restaurant_id = v_restaurant
         ORDER BY created_at LIMIT 1), expense_invoice_upload_id),
      updated_at = now()
  WHERE id = v_line.id;
  UPDATE pending_outflows
  SET status = 'cleared', linked_bank_transaction_id = v_line.id, cleared_at = now(),
      category_id = v_category, updated_at = now()
  WHERE id = v_expense.id;
  RETURN jsonb_build_object('action', 'matched', 'categorized', v_category IS NOT NULL);
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('undo_exclude_bank_transaction', 'get_possible_duplicate_bank_lines',
                               'dismiss_duplicate_bank_lines', 'confirm_pending_outflow_match')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
