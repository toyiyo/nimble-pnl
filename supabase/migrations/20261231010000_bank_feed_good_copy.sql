-- A cancel by the bank never takes a payment out of the books alone.
-- Design: docs/superpowers/specs/2026-12-30-bank-feed-good-copy-design.md.
-- Model: specs/tla/ledger-bank-feed/LedgerBankFeedCopies.tla.
--
-- Some banks send two copies of one payment, with two Stripe IDs, and cancel one of them.
-- When the canceled copy is in the books, the good copy takes its place: the two rows
-- exchange their Stripe IDs. The row in the books keeps its entry and all its links.
--
-- This migration changes no row. Lock order: the transfer lock, all bank rows in id order
-- (with the possible copies), then the kernel.

CREATE INDEX idx_bank_transactions_restaurant_amount ON public.bank_transactions (restaurant_id, amount);

ALTER TABLE public.bank_feed_changes DROP CONSTRAINT bank_feed_changes_reason_check;
ALTER TABLE public.bank_feed_changes ADD CONSTRAINT bank_feed_changes_reason_check
  CHECK (reason IN ('older_line', 'closed_period', 'reconciled', 'transfer', 'expense_match',
    'payroll', 'loan', 'asset', 'deposit', 'split', 'entry_differs', 'not_posted', 'returned',
    'no_copy', 'other_line', 'copy_choice', 'copy_in_use'));

DROP FUNCTION public.bank_feed_apply_line(uuid, jsonb, text);
DROP FUNCTION public.bank_feed_repair_rows(uuid);
DROP FUNCTION public.bank_feed_blocker(public.bank_transactions, text);
DROP FUNCTION public.accept_bank_feed_change(uuid, text, numeric, text);

-- ---------------------------------------------------------------------------
-- 1. The copies of a line
-- ---------------------------------------------------------------------------

-- The older cleanup wrote "Copy of ...". The app writes "Duplicate". A line that a person
-- excluded for a different reason is not a copy.
CREATE FUNCTION public.bank_feed_is_copy_reason(p_reason text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_reason ~* '^\s*(copy of|duplicate)\M', false);
$$;

-- The first match that uses this line, or NULL.
CREATE FUNCTION public.bank_feed_match(p_line public.bank_transactions)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE
    WHEN (p_line.is_transfer AND NOT p_line.transfer_check_pending)
      OR EXISTS (SELECT 1 FROM ledger_bank_line_entries(p_line.restaurant_id, p_line.id, p_line.transfer_pair_id) e
                 WHERE e.reference_type = 'bank_transfer') THEN 'transfer'
    WHEN EXISTS (SELECT 1 FROM pending_outflows o WHERE o.linked_bank_transaction_id = p_line.id) THEN 'expense_match'
    WHEN EXISTS (SELECT 1 FROM payroll_active_matches m WHERE m.bank_transaction_id = p_line.id) THEN 'payroll'
    WHEN EXISTS (SELECT 1 FROM active_loan_payments m WHERE m.bank_transaction_id = p_line.id)
      OR EXISTS (SELECT 1 FROM active_loan_disbursements m WHERE m.bank_transaction_id = p_line.id) THEN 'loan'
    WHEN EXISTS (SELECT 1 FROM active_asset_purchases m WHERE m.bank_transaction_id = p_line.id) THEN 'asset'
    WHEN EXISTS (SELECT 1 FROM deposit_match_links m WHERE m.bank_transaction_id = p_line.id AND m.state = 'confirmed')
      OR EXISTS (SELECT 1 FROM card_deposit_paid_days m WHERE m.bank_transaction_id = p_line.id)
      OR card_deposit_is_ours(p_line.id) THEN 'deposit' END;
$$;

-- The newest Stripe values of a row. An older difference can still wait in bank_feed_changes.
CREATE FUNCTION public.bank_feed_newest(p_line public.bank_transactions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(
    (SELECT c.stripe_data FROM bank_feed_changes c
     WHERE c.bank_transaction_id = p_line.id AND c.stripe_data->>'id' = p_line.stripe_transaction_id),
    CASE WHEN p_line.raw_data->>'id' = p_line.stripe_transaction_id THEN p_line.raw_data END);
$$;

-- The other lines of the restaurant that the bank gives the same amount and currency. An amount
-- that waits in bank_feed_changes counts as the amount of its line. Thus a repair cannot change
-- the result of a line that comes later.
CREATE FUNCTION public.bank_feed_same_amount(p_line public.bank_transactions)
RETURNS TABLE (id uuid, connected_bank_id uuid, day date, description text, excluded_reason text, is_void boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT o.id, o.connected_bank_id, bank_txn_entry_day(o.transaction_date, r.timezone), o.description, o.excluded_reason,
         COALESCE(bank_feed_newest(o)->>'status', o.status::text) = 'void'
  FROM bank_transactions o
  JOIN restaurants r ON r.id = o.restaurant_id
  LEFT JOIN bank_feed_changes c ON c.bank_transaction_id = o.id AND c.stripe_data->>'id' = o.stripe_transaction_id
    AND c.new_status <> 'void' AND c.dismissed_at IS NULL
  WHERE o.id IN (SELECT t.id FROM bank_transactions t WHERE t.restaurant_id = p_line.restaurant_id AND t.amount = p_line.amount
                 UNION SELECT h.bank_transaction_id FROM bank_feed_changes h
                 WHERE h.restaurant_id = p_line.restaurant_id AND h.new_amount = p_line.amount)
    AND COALESCE(c.new_amount, o.amount) = p_line.amount AND o.id <> p_line.id AND lower(o.currency) = lower(p_line.currency);
$$;

-- The excluded lines that can be the good copy of a canceled line.
--   usable   its bank values are complete, and it has no entry, match or mark
--   unclear  a person must decide, because one of these is true:
--            - a different line in the books, of any bank account, also fits this copy
--            - the two lines have different Stripe accounts
--            - the copy is pending and the line is not
CREATE FUNCTION public.bank_feed_copies(p_line public.bank_transactions)
RETURNS TABLE (copy_id uuid, entry_date date, description text, usable boolean, unclear boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH same AS MATERIALIZED (SELECT * FROM bank_feed_same_amount(p_line))
  SELECT t.id, s.day, t.description,
    COALESCE(n.stripe->>'status' IN ('pending', 'posted') AND (n.stripe->>'amount')::numeric / 100 = p_line.amount, false)
      AND NOT t.is_reconciled AND t.status <> 'reconciled' AND NOT t.is_transfer AND bank_feed_match(t) IS NULL
      AND NOT EXISTS (SELECT 1 FROM ledger_bank_line_entries(t.restaurant_id, t.id, t.transfer_pair_id)),
    n.stripe->>'account' IS DISTINCT FROM p_line.raw_data->>'account'
      OR (n.stripe->>'status' = 'pending' AND p_line.status <> 'pending')
      OR EXISTS (SELECT 1 FROM same o WHERE o.excluded_reason IS NULL AND abs(o.day - s.day) <= 7)
  FROM same s
  JOIN bank_transactions t ON t.id = s.id
  JOIN restaurants r ON r.id = p_line.restaurant_id
  CROSS JOIN LATERAL (SELECT bank_feed_newest(t) AS stripe) n
  WHERE s.connected_bank_id = p_line.connected_bank_id AND NOT s.is_void AND bank_feed_is_copy_reason(s.excluded_reason)
    AND abs(s.day - bank_txn_entry_day(p_line.transaction_date, r.timezone)) <= 7;
$$;

-- Lock some lines, and the possible copies of the canceled ones, in one id order.
CREATE FUNCTION public.bank_feed_lock(p_ids uuid[], p_canceled_ids uuid[])
RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_all uuid[] := p_ids || ARRAY(
    SELECT c.copy_id FROM bank_transactions t CROSS JOIN LATERAL bank_feed_copies(t) c
    WHERE t.id = ANY (p_canceled_ids) AND t.excluded_reason IS NULL);
BEGIN
  PERFORM ledger_lock_bank_lines(v_all);
  RETURN v_all;
END $$;

-- The good copy takes the place of the canceled line. Only the Stripe columns change, so
-- the entry, the balances, the split, the brand and each match stay the same. The excluded
-- row keeps its reason: when the bank posts it again, it is still a copy.
-- The caller holds the lock of both rows. NOWAIT stops a deadlock when a copy came late.
CREATE FUNCTION public.bank_feed_swap(p_line_id uuid, p_copy_id uuid, p_stripe jsonb, p_source text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_line bank_transactions%ROWTYPE;
  v_copy bank_transactions%ROWTYPE;
  v_good jsonb;
BEGIN
  PERFORM 1 FROM bank_transactions WHERE id = p_copy_id FOR UPDATE NOWAIT;
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_line_id;
  SELECT * INTO v_copy FROM bank_transactions WHERE id = p_copy_id;
  IF v_line.excluded_reason IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM bank_feed_copies(v_line) c WHERE c.copy_id = p_copy_id AND c.usable) THEN
    RAISE EXCEPTION 'This copy is not available now. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  v_good := bank_feed_newest(v_copy);

  -- The Stripe ID is unique, so one row needs a different ID for a moment.
  UPDATE bank_transactions SET stripe_transaction_id = 'swap_' || id WHERE id = p_copy_id;
  UPDATE bank_transactions
  SET stripe_transaction_id = v_copy.stripe_transaction_id, raw_data = v_good, updated_at = now(),
      status = CASE WHEN v_line.status = 'reconciled' THEN v_line.status ELSE (v_good->>'status')::transaction_status_enum END,
      posted_date = COALESCE(to_timestamp((v_good->'status_transitions'->>'posted_at')::bigint), v_copy.posted_date)
  WHERE id = p_line_id;
  UPDATE bank_transactions
  SET stripe_transaction_id = v_line.stripe_transaction_id, raw_data = p_stripe, status = 'void', amount = v_line.amount, updated_at = now(),
      posted_date = COALESCE(to_timestamp((p_stripe->'status_transitions'->>'posted_at')::bigint), v_line.posted_date)
  WHERE id = p_copy_id;

  PERFORM log_ledger_event(v_line.restaurant_id, 'bank_feed_swapped', 'bank_transaction', p_line_id,
    jsonb_build_object('stripe_transaction_id', v_line.stripe_transaction_id, 'status', v_line.status),
    jsonb_build_object('stripe_transaction_id', v_copy.stripe_transaction_id, 'status', v_good->>'status', 'copy_id', p_copy_id),
    NULL, p_source);
  DELETE FROM bank_feed_changes WHERE bank_transaction_id IN (p_line_id, p_copy_id);
END $$;

-- ---------------------------------------------------------------------------
-- 2. The rules
-- ---------------------------------------------------------------------------

-- The first reason why a person must act, or no row. can_accept is true when "Accept" itself
-- is the act. The reason 'copy_ready' has the one good copy in copy_id: the sync and the
-- repair use it, and the list offers it.
CREATE FUNCTION public.bank_feed_blocker(p_line public.bank_transactions, p_step text)
RETURNS TABLE (reason text, detail text, can_accept boolean, copy_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_day     date;
  v_mark    text;
  v_match   text;
  v_other   text;
  v_copies  record;
  v_entries uuid[];
  v_types   text[];
  v_lines   jsonb;
BEGIN
  -- A good copy comes first: a swap changes no entry, so nothing else can stop it.
  IF p_step = 'void' THEN
    SELECT count(*) AS total, count(*) FILTER (WHERE c.usable) AS usable, bool_or(c.unclear) AS unclear, min(c.copy_id::text)::uuid AS id
      INTO v_copies FROM bank_feed_copies(p_line) c;
    IF v_copies.total > 0 THEN
      RETURN QUERY SELECT CASE WHEN v_copies.usable = 0 THEN 'copy_in_use'
                               WHEN v_copies.total = 1 AND NOT v_copies.unclear THEN 'copy_ready' ELSE 'copy_choice' END,
        NULL::text, false, CASE WHEN v_copies.total = 1 AND v_copies.usable = 1 AND NOT v_copies.unclear THEN v_copies.id END;
      RETURN;
    END IF;
  END IF;
  SELECT bank_txn_entry_day(p_line.transaction_date, r.timezone) INTO v_day
  FROM restaurants r WHERE r.id = p_line.restaurant_id;
  -- An excluded line has no entry. Its return posts one only when it has a category.
  IF (p_step <> 'returned' OR p_line.is_categorized OR p_line.is_split) AND EXISTS (
    SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = p_line.restaurant_id AND f.is_closed
      AND v_day BETWEEN f.period_start AND f.period_end) THEN
    RETURN QUERY SELECT 'closed_period', to_char(v_day, 'YYYY-MM'), false, NULL::uuid;
    RETURN;
  END IF;
  IF p_step = 'returned' THEN
    RETURN QUERY SELECT 'returned', NULL::text, true, NULL::uuid;
    RETURN;
  END IF;

  SELECT min(r.status) INTO v_mark
  FROM bank_reconciliation_lines m JOIN bank_reconciliations r ON r.id = m.reconciliation_id
  WHERE m.bank_transaction_id = p_line.id AND m.state = 'cleared' AND r.status IN ('completed', 'in_progress');
  IF v_mark IS NOT NULL OR p_line.is_reconciled THEN
    RETURN QUERY SELECT 'reconciled', COALESCE(v_mark, 'old_mark'), false, NULL::uuid;
    RETURN;
  END IF;

  SELECT COALESCE(array_agg(e.entry_id), '{}'), COALESCE(array_agg(e.reference_type), '{}') INTO v_entries, v_types
  FROM ledger_bank_line_entries(p_line.restaurant_id, p_line.id, p_line.transfer_pair_id) e;

  v_match := bank_feed_match(p_line);
  IF v_match IS NOT NULL THEN
    RETURN QUERY SELECT v_match, NULL::text, false, NULL::uuid;
  ELSIF p_line.is_split THEN
    RETURN QUERY SELECT 'split', NULL::text, true, NULL::uuid;
  ELSIF p_step = 'void' THEN
    -- The payment can be real, also when the line has no category yet. A person decides.
    -- A posted line with the same amount can be this payment with a new Stripe ID.
    SELECT to_char(o.day, 'FMMon FMDD, YYYY') || ' ' || o.description INTO v_other
    FROM bank_feed_same_amount(p_line) o
    WHERE o.connected_bank_id = p_line.connected_bank_id AND o.excluded_reason IS NULL AND NOT o.is_void
      AND abs(o.day - v_day) <= 7
    ORDER BY abs(o.day - v_day), o.id LIMIT 1;
    RETURN QUERY SELECT CASE WHEN v_other IS NULL THEN 'no_copy' ELSE 'other_line' END, v_other, true, NULL::uuid;
  ELSE
    -- A line in the books has one entry with two lines: the bank line, and the category of this line.
    IF cardinality(v_entries) > 0 OR (p_line.category_id IS NOT NULL AND p_line.amount <> 0) THEN
      IF cardinality(v_entries) = 1 AND ledger_entry_is_clean(v_entries[1]) THEN
        v_lines := bank_entry_other_lines(v_entries[1], p_line.connected_bank_id, p_line.amount);
      END IF;
      IF NOT p_line.is_categorized OR v_types <> ARRAY['bank_transaction'] OR v_lines IS NULL
         OR jsonb_array_length(v_lines) <> 1 OR v_lines->0->>'account_id' IS DISTINCT FROM p_line.category_id::text THEN
        RETURN QUERY SELECT 'entry_differs', NULL::text, false, NULL::uuid;
        RETURN;
      END IF;
    END IF;
    -- No screen can clear an old status with no mark, so "Accept" is the act. This test is
    -- the last one: "Accept" must not hide a different reason.
    IF p_line.status = 'reconciled' THEN
      RETURN QUERY SELECT 'reconciled', 'old_status', true, NULL::uuid;
    END IF;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. One line
-- ---------------------------------------------------------------------------

-- The caller checks the access, locks the line and its possible copies, and refreshes the
-- balances. p_mode is sync, repair or accept. p_copy_id is the copy that a person selected. Returns one of:
--   unchanged, stale, updated (facts), reposted (new amount), excluded, review,
--   swapped (the good copy has the place in the books),
--   held (an old difference that waits for the owner),
--   returned (only for accept: the caller puts the line back)
CREATE FUNCTION public.bank_feed_apply_line(p_line_id uuid, p_stripe jsonb, p_mode text, p_copy_id uuid DEFAULT NULL)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_line     bank_transactions%ROWTYPE;
  v_new      bank_transactions%ROWTYPE;
  v_change   bank_feed_changes%ROWTYPE;
  v_status   transaction_status_enum;
  v_amount   numeric(15,2);
  v_step     text;
  v_block    record;
  v_event    timestamptz;
  v_day      date;
  v_entry    journal_entries%ROWTYPE;
  v_proposal uuid;   -- the automatic posting that made the entry
  v_lines    jsonb;
  v_posted   jsonb;
  v_source   text := CASE p_mode WHEN 'accept' THEN 'user' ELSE 'system' END;
  v_start    timestamptz := (SELECT started_at FROM bank_feed_start);
  v_code     text;
  v_message  text;
BEGIN
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_line_id;
  SELECT * INTO v_change FROM bank_feed_changes WHERE bank_transaction_id = p_line_id;
  IF v_line.id IS NULL THEN
    RETURN 'unchanged';
  END IF;
  IF p_stripe->>'status' IS NULL OR p_stripe->>'status' NOT IN ('pending', 'posted', 'void') OR p_stripe->>'amount' IS NULL THEN
    RAISE EXCEPTION 'The Stripe transaction has no correct status or amount' USING ERRCODE = '22023';
  END IF;
  v_status := (p_stripe->>'status')::transaction_status_enum;
  v_amount := (p_stripe->>'amount')::numeric / 100;

  -- A slow run can bring an old copy after a new one.
  IF (v_status = 'pending' AND (v_line.status IN ('posted', 'void') OR v_line.raw_data->>'status' IN ('posted', 'void')
                                OR v_change.new_status IN ('posted', 'void')))
     OR (v_line.raw_data->>'id' = p_stripe->>'id' AND (p_stripe->>'updated')::bigint < (v_line.raw_data->>'updated')::bigint)
     OR (v_change.stripe_data->>'id' = p_stripe->>'id' AND (p_stripe->>'updated')::bigint < (v_change.stripe_data->>'updated')::bigint) THEN
    RETURN 'stale';
  END IF;

  -- An equal copy with a newer version changes no value, but keep the version.
  -- Without it, a slow run can bring a copy from between the two.
  IF bank_feed_facts(v_line.raw_data) = bank_feed_facts(p_stripe)
     AND (p_stripe->>'updated')::bigint > COALESCE((v_line.raw_data->>'updated')::bigint, 0) THEN
    UPDATE bank_transactions SET raw_data = p_stripe WHERE id = p_line_id;
  END IF;
  IF bank_feed_facts(v_change.stripe_data) = bank_feed_facts(p_stripe)
     AND (p_stripe->>'updated')::bigint > COALESCE((v_change.stripe_data->>'updated')::bigint, 0) THEN
    UPDATE bank_feed_changes SET stripe_data = p_stripe WHERE bank_transaction_id = p_line_id;
  END IF;

  v_step := bank_feed_step(v_line, v_status, v_amount);

  -- An old difference waits for the owner. A null time also waits. A reason
  -- that is not 'older_line' shows that the owner approved this change before.
  IF p_mode = 'sync' AND v_step <> 'none' THEN
    v_event := to_timestamp((p_stripe->'status_transitions'
      ->>CASE WHEN v_status = 'void' THEN 'void_at' ELSE 'posted_at' END)::bigint);
    IF v_change.reason = 'older_line'
       OR ((v_line.created_at < v_start OR v_line.raw_data IS NULL)
           AND (v_event IS NULL OR v_event < v_start)
           AND (v_change.bank_transaction_id IS NULL
                OR (v_change.new_status, v_change.new_amount) IS DISTINCT FROM (v_status, v_amount))) THEN
      PERFORM bank_feed_hold(v_line, p_stripe, v_status, v_amount, 'older_line', NULL);
      RETURN 'held';
    END IF;
  END IF;

  IF p_mode = 'sync' AND v_change.dismissed_at IS NOT NULL
     AND (v_change.new_status, v_change.new_amount) IS NOT DISTINCT FROM (v_status, v_amount)
     AND v_step IN ('void', 'amount', 'returned') THEN
    -- The person keeps the line. A new text or date is not a new choice, but keep the newest copy.
    UPDATE bank_feed_changes SET stripe_data = p_stripe
    WHERE bank_transaction_id = p_line_id AND stripe_data IS DISTINCT FROM p_stripe;
    RETURN 'unchanged';
  END IF;

  IF v_step IN ('void', 'amount') THEN
    SELECT * INTO v_block FROM bank_feed_blocker(v_line, v_step);
    IF v_step = 'void' AND (p_copy_id IS NOT NULL OR (p_mode <> 'accept' AND v_block.reason = 'copy_ready')) THEN
      PERFORM bank_feed_swap(p_line_id, COALESCE(p_copy_id, v_block.copy_id), p_stripe, v_source);
      RETURN 'swapped';
    END IF;
    IF v_block.reason IS NOT NULL AND NOT (p_mode = 'accept' AND v_block.can_accept) THEN
      IF p_mode = 'accept' THEN
        RAISE EXCEPTION 'This change needs a different step first. Refresh the list' USING ERRCODE = 'LG042', DETAIL = v_block.reason;
      END IF;
      PERFORM bank_feed_hold(v_line, p_stripe, v_status, v_amount, v_block.reason, v_block.detail);
      RETURN 'review';
    END IF;
  END IF;

  -- The values of the line after the change. A status of 'reconciled' is ours.
  v_new := v_line;
  v_new.status := CASE WHEN v_line.status = 'reconciled' THEN v_line.status ELSE v_status END;
  v_new.posted_date := COALESCE(to_timestamp((p_stripe->'status_transitions'->>'posted_at')::bigint), v_line.posted_date);
  v_new.amount := CASE WHEN v_status = 'void' THEN v_line.amount ELSE v_amount END;
  v_new.raw_data := p_stripe;

  IF v_step NOT IN ('void', 'amount') THEN
    IF bank_feed_facts(v_line.raw_data) = bank_feed_facts(p_stripe) AND v_step = 'none' THEN
      DELETE FROM bank_feed_changes WHERE bank_transaction_id = p_line_id;
      RETURN 'unchanged';
    END IF;
    -- 'returned' stays true until a person accepts, so do not write the same facts again.
    IF bank_feed_facts(v_line.raw_data) IS DISTINCT FROM bank_feed_facts(p_stripe)
       OR (v_new.status, v_new.amount) IS DISTINCT FROM (v_line.status, v_line.amount) THEN
      UPDATE bank_transactions
      SET status = v_new.status, posted_date = v_new.posted_date, amount = v_new.amount, raw_data = v_new.raw_data, updated_at = now()
      WHERE id = p_line_id;
    END IF;
    IF v_step = 'returned' THEN
      IF p_mode = 'accept' THEN
        RETURN 'returned';
      END IF;
      PERFORM bank_feed_hold(v_line, p_stripe, v_status, v_amount, 'returned', NULL);
      RETURN 'review';
    END IF;
    DELETE FROM bank_feed_changes WHERE bank_transaction_id = p_line_id;
    RETURN 'updated';
  END IF;

  BEGIN
    SELECT bank_txn_entry_day(v_line.transaction_date, r.timezone) INTO v_day FROM restaurants r WHERE r.id = v_line.restaurant_id;
    -- This also keeps a month close out until the commit, for a line with no entry.
    PERFORM ledger_assert_open_date(v_line.restaurant_id, v_day);

    -- Nobody can accept a suggestion for the old values, also when this line is the other side
    -- of a transfer. The next run of the suggestions makes a new one.
    UPDATE bank_transaction_proposals SET status = 'superseded', decided_at = now()
    WHERE restaurant_id = v_line.restaurant_id AND status = 'pending'
      AND (transaction_id = p_line_id OR (action = 'transfer' AND candidate_id = p_line_id));

    IF v_step = 'void' THEN
      PERFORM ledger_reverse_bank_lines(ARRAY[p_line_id], bank_feed_void_reason(), v_source, true);
      -- A cancel by the bank is not a correction of the suggestion by a person.
      UPDATE bank_transaction_proposals SET status = 'superseded', decided_at = now()
      WHERE transaction_id = p_line_id AND status = 'posted';
      UPDATE bank_transactions
      SET status = v_new.status, posted_date = v_new.posted_date, raw_data = v_new.raw_data,
          excluded_reason = bank_feed_void_reason(), updated_at = now()
      WHERE id = p_line_id;
    ELSE
      IF v_line.is_split THEN
        -- The shares do not fit the new amount, so a person gives them again.
        PERFORM ledger_reverse_bank_lines(ARRAY[p_line_id], 'The bank changed the amount', v_source, true);
        DELETE FROM bank_transaction_splits WHERE transaction_id = p_line_id;
        v_new.is_split := false;
        v_new.is_categorized := false;
        v_new.category_id := NULL;
      ELSIF v_line.is_categorized AND v_line.category_id IS NOT NULL AND v_amount <> 0 THEN
        -- Read the old entry with the OLD amount. It gives the brand and the text.
        SELECT je.* INTO v_entry
        FROM ledger_bank_line_entries(v_line.restaurant_id, p_line_id) e JOIN journal_entries je ON je.id = e.entry_id;
        IF v_entry.id IS NULL THEN
          v_lines := ledger_category_lines(v_line.restaurant_id, v_amount, jsonb_build_array(
            jsonb_build_object('category_id', v_line.category_id, 'amount', abs(v_amount))), p_line_id);
        ELSE
          v_lines := jsonb_build_array((bank_entry_other_lines(v_entry.id, v_line.connected_bank_id, v_line.amount)->0)
            || jsonb_build_object('debit', greatest(-v_amount, 0), 'credit', greatest(v_amount, 0)));
          SELECT p.id INTO v_proposal FROM bank_transaction_proposals p
          WHERE p.transaction_id = p_line_id AND p.status = 'posted' AND proposal_posting_is_active(p, v_line);
        END IF;
      ELSIF v_line.is_categorized AND v_line.category_id IS NOT NULL THEN
        PERFORM ledger_reverse_bank_lines(ARRAY[p_line_id], 'The bank changed the amount', v_source, true);
      END IF;

      -- A transfer can wait for this amount. The job of the transfers joins them.
      IF NOT v_new.is_categorized AND NOT v_new.is_transfer AND v_amount <> 0 AND find_waiting_transfer(v_new) IS NOT NULL THEN
        v_new.is_transfer := true;
        v_new.transfer_check_pending := true;
      END IF;
      UPDATE bank_transactions
      SET status = v_new.status, posted_date = v_new.posted_date, raw_data = v_new.raw_data, amount = v_new.amount,
          is_split = v_new.is_split, is_categorized = v_new.is_categorized, category_id = v_new.category_id,
          is_transfer = v_new.is_transfer, transfer_check_pending = v_new.transfer_check_pending, updated_at = now()
      WHERE id = p_line_id;
      IF v_lines IS NOT NULL THEN
        v_posted := post_bank_transaction_entry(p_line_id, v_lines, v_entry.description, v_source, true);
        -- The undo of an automatic posting compares this entry.
        UPDATE bank_transaction_proposals SET journal_entry_id = (v_posted->>'journal_entry_id')::uuid
        WHERE id = v_proposal;
      END IF;
    END IF;

    PERFORM log_ledger_event(v_line.restaurant_id, 'bank_feed_changed', 'bank_transaction', p_line_id,
      jsonb_build_object('status', v_line.status, 'amount', v_line.amount),
      jsonb_build_object('status', v_status, 'amount', v_new.amount, 'step', v_step), NULL, v_source);
    DELETE FROM bank_feed_changes WHERE bank_transaction_id = p_line_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_code = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    -- A deadlock, a lock error or a timeout goes to the caller. The next run tries again.
    IF p_mode = 'accept' OR v_code NOT LIKE 'LG%' THEN
      RAISE;
    END IF;
    PERFORM bank_feed_hold(v_line, p_stripe, v_status, v_amount,
      CASE v_code WHEN 'LG002' THEN 'closed_period' ELSE 'not_posted' END,
      CASE v_code WHEN 'LG002' THEN to_char(v_day, 'YYYY-MM') ELSE v_message END);
    RETURN 'review';
  END;
  RETURN CASE v_step WHEN 'void' THEN 'excluded' ELSE 'reposted' END;
END $$;

-- ---------------------------------------------------------------------------
-- 4. The sync
-- ---------------------------------------------------------------------------

-- One batch of Stripe transactions of one bank. A second call with the same
-- data writes nothing. "remaining" holds the IDs that must go again.
CREATE OR REPLACE FUNCTION public.apply_bank_feed_updates(p_restaurant_id uuid, p_connected_bank_id uuid, p_transactions jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_stop     timestamptz;
  v_ids      uuid[];
  v_id       uuid;
  v_item     record;
  v_result   text;
  v_counts   jsonb := '{"unchanged":0,"stale":0,"updated":0,"reposted":0,"excluded":0,"swapped":0,"review":0,"held":0}';
  v_start    timestamptz := clock_timestamp();
  v_left     jsonb := '[]';
  v_changed  uuid[] := '{}';
  v_accounts uuid[];
BEGIN
  IF jsonb_typeof(p_transactions) IS DISTINCT FROM 'array' OR jsonb_array_length(p_transactions) > 200 THEN
    RAISE EXCEPTION 'Send an array of 200 transactions or fewer' USING ERRCODE = '22023';
  END IF;
  v_ids := ARRAY(
    SELECT t.id FROM bank_transactions t
    WHERE t.stripe_transaction_id IN (SELECT x->>'id' FROM jsonb_array_elements(p_transactions) x)
      AND t.restaurant_id = p_restaurant_id AND t.connected_bank_id = p_connected_bank_id);
  v_ids := bank_feed_lock(v_ids, ARRAY(SELECT id FROM bank_transactions WHERE id = ANY (v_ids)
    AND stripe_transaction_id IN (SELECT x->>'id' FROM jsonb_array_elements(p_transactions) x WHERE x->>'status' = 'void')));
  v_accounts := ledger_bank_line_accounts(v_ids);

  -- After a long wait for the locks, the batch still gets one second.
  v_stop := greatest(v_start + interval '5 seconds', clock_timestamp() + interval '1 second');
  -- The cancel of a line in the books goes last, so that it finds the newest values of its copies.
  FOR v_item IN
    SELECT n.txn FROM (
      SELECT DISTINCT ON (x.txn->>'id') x.txn FROM jsonb_array_elements(p_transactions) AS x(txn)
      ORDER BY x.txn->>'id', (x.txn->>'updated')::bigint DESC NULLS LAST) n
    JOIN bank_transactions t ON t.stripe_transaction_id = n.txn->>'id' AND t.restaurant_id = p_restaurant_id AND t.connected_bank_id = p_connected_bank_id
    ORDER BY n.txn->>'status' = 'void' AND t.excluded_reason IS NULL, t.id
  LOOP
    -- A swap moves a Stripe ID to a different row, so find the row now.
    SELECT t.id INTO v_id FROM bank_transactions t
    WHERE t.stripe_transaction_id = v_item.txn->>'id' AND t.restaurant_id = p_restaurant_id AND t.connected_bank_id = p_connected_bank_id;
    CONTINUE WHEN v_id IS NULL;
    -- A swap by a different transaction can move the ID to a row with no lock. Send it again.
    IF clock_timestamp() > v_stop OR v_id <> ALL (v_ids) THEN
      v_left := v_left || to_jsonb(v_item.txn->>'id');
      CONTINUE;
    END IF;
    v_result := bank_feed_apply_line(v_id, v_item.txn, 'sync');
    v_counts := jsonb_set(v_counts, ARRAY[v_result], to_jsonb((v_counts->>v_result)::int + 1));
    IF v_result = 'reposted' THEN
      v_changed := v_changed || v_id;
    END IF;
  END LOOP;
  IF cardinality(v_changed) > 0 THEN
    PERFORM ledger_refresh_balances(ARRAY(SELECT DISTINCT unnest(v_accounts || ledger_bank_line_accounts(v_changed))));
  END IF;
  RETURN v_counts || jsonb_build_object('remaining', v_left);
END $$;

-- ---------------------------------------------------------------------------
-- 5. The review list
-- ---------------------------------------------------------------------------

-- The reason is the reason of now. NULL means that the change is ready. "copies" holds the
-- good copies that the person can select. After a re-key, the change of the previous Stripe
-- ID is not a change of this line. It stays out until the sync brings the values of the new ID.
CREATE OR REPLACE FUNCTION public.get_bank_feed_changes(p_restaurant_id uuid, p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  WITH open AS MATERIALIZED (
    -- A person can finish a change by hand, for example with an exclude.
    SELECT c.bank_transaction_id, t.transaction_date, bank_feed_step(t, c.new_status, c.new_amount) AS step
    FROM bank_feed_changes c JOIN bank_transactions t ON t.id = c.bank_transaction_id
    WHERE c.restaurant_id = p_restaurant_id AND c.reason <> 'older_line' AND c.dismissed_at IS NULL
      AND c.stripe_data->>'id' = t.stripe_transaction_id
      AND bank_feed_step(t, c.new_status, c.new_amount) IN ('void', 'amount', 'returned')
  ), picked AS MATERIALIZED (
    SELECT * FROM open ORDER BY transaction_date DESC, bank_transaction_id LIMIT least(greatest(p_limit, 1), 500)
  ), page AS (
    SELECT t.id AS bank_transaction_id, bank_txn_entry_day(t.transaction_date, r.timezone) AS entry_date, t.description,
           bank_row_label(b) AS bank_name, t.amount, c.new_amount, c.new_status, o.step,
           COALESCE(x.reason, CASE WHEN c.reason = 'not_posted' THEN 'not_posted' END) AS reason,
           COALESCE(x.detail, CASE WHEN x.reason IS NULL AND c.reason = 'not_posted' THEN c.detail END) AS detail,
           COALESCE(x.can_accept, true) AS can_accept, bank_feed_split_key(t.id) AS split_key,
           CASE WHEN x.reason IN ('copy_ready', 'copy_choice') THEN
             (SELECT jsonb_agg(jsonb_build_object('id', y.copy_id, 'entry_date', y.entry_date, 'description', y.description) ORDER BY y.entry_date, y.copy_id)
              FROM bank_feed_copies(t) y WHERE y.usable) ELSE '[]' END AS copies
    FROM picked o
    JOIN bank_feed_changes c ON c.bank_transaction_id = o.bank_transaction_id
    JOIN bank_transactions t ON t.id = o.bank_transaction_id
    JOIN restaurants r ON r.id = t.restaurant_id
    JOIN connected_banks b ON b.id = t.connected_bank_id
    LEFT JOIN LATERAL bank_feed_blocker(t, o.step) x ON true)
  SELECT jsonb_build_object('total', (SELECT count(*) FROM open),
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.entry_date DESC, p.bank_transaction_id) FROM page p), '[]'))
  INTO v_result;
  RETURN v_result;
END $$;

-- Apply one change now. Returns {action}: swapped, reposted, excluded, updated,
-- unchanged, or the action of undo_exclude_bank_transaction. p_split_key is the
-- split that the person saw, and agreed to end. p_copy_id is the good copy that the
-- person selected. While a copy exists, the line cannot leave the books here.
CREATE FUNCTION public.accept_bank_feed_change(p_bank_transaction_id uuid, p_new_status text, p_new_amount numeric,
  p_split_key text DEFAULT NULL, p_copy_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid := bank_feed_assert_review(p_bank_transaction_id, p_new_status, p_new_amount);
  v_line       bank_transactions%ROWTYPE;
  v_stripe     jsonb;
  v_locked     uuid[];
  v_accounts   uuid[];
  v_action     text;
BEGIN
  -- The undo of an exclude takes this lock before the bank rows.
  PERFORM ledger_lock_transfers(v_restaurant);
  -- This locks each possible copy. A different ID is not a copy of this line, so it gets no lock.
  v_locked := bank_feed_lock(ARRAY[p_bank_transaction_id],
    CASE WHEN p_new_status = 'void' THEN ARRAY[p_bank_transaction_id] ELSE '{}' END);
  IF p_copy_id <> ALL (v_locked) THEN
    RAISE EXCEPTION 'This copy is not available now. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  -- A sync can change the row before the lock.
  PERFORM bank_feed_assert_review(p_bank_transaction_id, p_new_status, p_new_amount);
  SELECT stripe_data INTO v_stripe FROM bank_feed_changes
  WHERE bank_transaction_id = p_bank_transaction_id AND dismissed_at IS NULL;
  IF v_stripe IS NULL THEN
    RAISE EXCEPTION 'A user keeps this transaction as it is. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_bank_transaction_id;
  -- A new amount has no copy. A swap changes no split, so it needs no yes for the split.
  IF p_copy_id IS NOT NULL AND bank_feed_step(v_line, p_new_status::transaction_status_enum, p_new_amount) <> 'void' THEN
    RAISE EXCEPTION 'This copy is not available now. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  IF v_line.is_split AND p_copy_id IS NULL AND p_split_key IS DISTINCT FROM bank_feed_split_key(p_bank_transaction_id)
     AND bank_feed_step(v_line, p_new_status::transaction_status_enum, p_new_amount) IN ('void', 'amount') THEN
    RAISE EXCEPTION 'The split of this transaction is new. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  v_accounts := ledger_bank_line_accounts(ARRAY[p_bank_transaction_id]);
  v_action := bank_feed_apply_line(p_bank_transaction_id, v_stripe, 'accept', p_copy_id);
  IF v_action = 'returned' THEN
    -- The facts are on the line now.
    v_action := undo_exclude_bank_transaction(p_bank_transaction_id)->>'action';
  ELSIF v_action IN ('reposted', 'excluded') THEN
    PERFORM ledger_refresh_balances(ARRAY(
      SELECT DISTINCT unnest(v_accounts || ledger_bank_line_accounts(ARRAY[p_bank_transaction_id]))));
  END IF;
  DELETE FROM bank_feed_changes WHERE bank_transaction_id = p_bank_transaction_id;
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_bank_transaction_id;
  RETURN jsonb_build_object('action', v_action, 'needs_category',
    v_line.excluded_reason IS NULL AND NOT v_line.is_categorized AND NOT v_line.is_transfer);
END $$;

-- ---------------------------------------------------------------------------
-- 6. The repair of older lines
-- ---------------------------------------------------------------------------

--   result: swap, amount, facts, or review with a reason. Only a person takes a line out.
--   copy_date, copy_description: the good copy of a swap
--   row_key: all that the owner approves for this line
CREATE FUNCTION public.bank_feed_repair_rows(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_date date, description text, bank_name text, amount numeric,
               new_amount numeric, old_status text, new_status text, result text, reason text,
               copy_date date, copy_description text, row_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT v.*, concat_ws('|', v.id, v.amount, v.new_amount, v.old_status, v.new_status, v.result,
    -- A swap can put a good line near a different canceled line. For the owner, that line stays the same.
    replace(v.reason, 'other_line', 'no_copy'), x.copy_id)
  FROM bank_feed_changes c
  JOIN bank_transactions t ON t.id = c.bank_transaction_id
  JOIN restaurants r ON r.id = t.restaurant_id
  JOIN connected_banks b ON b.id = t.connected_bank_id
  CROSS JOIN LATERAL (SELECT bank_feed_step(t, c.new_status, c.new_amount) AS step) s
  LEFT JOIN LATERAL bank_feed_blocker(t, s.step) x ON s.step IN ('void', 'amount', 'returned')
  LEFT JOIN bank_transactions g ON g.id = x.copy_id
  CROSS JOIN LATERAL (
    SELECT t.id, bank_txn_entry_day(t.transaction_date, r.timezone), t.description, bank_row_label(b), t.amount,
           CASE WHEN c.new_status = 'void' THEN t.amount ELSE c.new_amount END AS new_amount, t.status::text AS old_status,
           c.new_status::text AS new_status, CASE WHEN x.reason = 'copy_ready' THEN 'swap' WHEN x.reason IS NOT NULL THEN 'review' ELSE s.step END AS result,
           CASE WHEN x.reason <> 'copy_ready' THEN x.reason END AS reason,
           bank_txn_entry_day(g.transaction_date, r.timezone), g.description) v
  WHERE c.restaurant_id = p_restaurant_id AND c.reason = 'older_line' AND s.step <> 'none'
    AND c.stripe_data->>'id' = t.stripe_transaction_id;
$$;

-- The token changes with each line, value, copy or reason of the preview.
CREATE OR REPLACE FUNCTION public.preview_bank_feed_repair(p_restaurant_id uuid, p_row_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  WITH r AS MATERIALIZED (SELECT * FROM bank_feed_repair_rows(p_restaurant_id))
  SELECT jsonb_build_object(
    'token', md5(COALESCE((SELECT string_agg(row_key, ',' ORDER BY bank_transaction_id) FROM r), '')),
    'total', (SELECT count(*) FROM r),
    'swap_count', (SELECT count(*) FROM r WHERE result = 'swap'),
    'amount_count', (SELECT count(*) FROM r WHERE result = 'amount'),
    'status_count', (SELECT count(*) FROM r WHERE result = 'facts'),
    'review_count', (SELECT count(*) FROM r WHERE result = 'review'),
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(n) - 'row_key' ORDER BY n.entry_date DESC, n.bank_transaction_id)
      FROM (SELECT * FROM r ORDER BY r.entry_date DESC, r.bank_transaction_id LIMIT p_row_limit) n), '[]'))
  INTO v_result;
  RETURN v_result;
END $$;

-- One part. While remaining is more than 0, call it again with next_token.
-- A blocked line moves to the review list, and it counts as moved.
-- next_token holds only the lines of the approved preview. When a sync adds a
-- line during the repair, the next part fails. The owner then reads a new preview.
CREATE OR REPLACE FUNCTION public.apply_bank_feed_repair(p_restaurant_id uuid, p_preview_token text,
  p_confirm boolean DEFAULT false, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids      uuid[];
  v_all      uuid[];   -- the lines of the preview, in id order
  v_keys     text[];
  v_done     uuid[];   -- the lines of this part, and the held changes that a swap completed
  v_id       uuid;
  v_stripe   jsonb;
  v_result   text;
  v_review   integer := 0;
  v_moved    integer;
  v_changed  uuid[] := '{}';
  v_accounts uuid[];
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  PERFORM assert_repair_confirmed(p_confirm, NULL, NULL);
  -- The first lines of the preview. The blockers are not necessary here.
  v_ids := ARRAY(SELECT c.bank_transaction_id FROM bank_feed_changes c JOIN bank_transactions t ON t.id = c.bank_transaction_id
                 WHERE c.restaurant_id = p_restaurant_id AND c.reason = 'older_line'
                   AND bank_feed_step(t, c.new_status, c.new_amount) <> 'none'
                   AND c.stripe_data->>'id' = t.stripe_transaction_id
                 ORDER BY 1 LIMIT least(greatest(p_limit, 1), 200));
  PERFORM bank_feed_lock(v_ids, ARRAY(SELECT bank_transaction_id FROM bank_feed_changes WHERE bank_transaction_id = ANY (v_ids) AND new_status = 'void'));
  -- The check comes after the locks, so these lines are the lines of the preview.
  SELECT COALESCE(array_agg(r.bank_transaction_id ORDER BY r.bank_transaction_id), '{}'),
         COALESCE(array_agg(r.row_key ORDER BY r.bank_transaction_id), '{}') INTO v_all, v_keys
  FROM bank_feed_repair_rows(p_restaurant_id) r;
  PERFORM assert_repair_confirmed(true, p_preview_token, md5(array_to_string(v_keys, ',')));
  v_accounts := ledger_bank_line_accounts(v_ids);
  FOREACH v_id IN ARRAY v_ids LOOP
    SELECT stripe_data INTO v_stripe FROM bank_feed_changes WHERE bank_transaction_id = v_id AND reason = 'older_line';
    CONTINUE WHEN NOT FOUND;  -- the swap of an earlier line completed it
    v_result := bank_feed_apply_line(v_id, v_stripe, 'repair');
    IF v_result = 'review' THEN
      v_review := v_review + 1;
    ELSIF v_result = 'stale' THEN
      -- The line has a newer copy. The next sync finds each difference again.
      DELETE FROM bank_feed_changes WHERE bank_transaction_id = v_id;
    ELSIF v_result = 'reposted' THEN
      v_changed := v_changed || v_id;
    END IF;
  END LOOP;
  IF cardinality(v_changed) > 0 THEN
    PERFORM ledger_refresh_balances(ARRAY(SELECT DISTINCT unnest(v_accounts || ledger_bank_line_accounts(v_changed))));
  END IF;
  -- A swap also completes the held change of the good copy, and that line can be in a later part.
  v_done := v_ids || ARRAY(SELECT k.id FROM unnest(v_all) k(id) WHERE k.id <> ALL (v_ids)
    AND NOT EXISTS (SELECT 1 FROM bank_feed_changes c WHERE c.bank_transaction_id = k.id AND c.reason = 'older_line'));
  v_moved := cardinality(v_done);
  RETURN jsonb_build_object('moved', v_moved, 'applied', v_moved - v_review, 'sent_to_review', v_review)
    || (SELECT jsonb_build_object('remaining', count(*), 'next_token', md5(COALESCE(string_agg(k.row_key, ',' ORDER BY k.id), '')))
        FROM unnest(v_all, v_keys) k(id, row_key) WHERE k.id <> ALL (v_done));
END $$;

-- ---------------------------------------------------------------------------
-- 7. Rights
-- ---------------------------------------------------------------------------

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('bank_feed_is_copy_reason', 'bank_feed_match', 'bank_feed_newest', 'bank_feed_same_amount', 'bank_feed_copies', 'bank_feed_lock',
               'bank_feed_swap', 'bank_feed_blocker', 'bank_feed_apply_line', 'bank_feed_repair_rows')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.accept_bank_feed_change(uuid, text, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_bank_feed_change(uuid, text, numeric, text, uuid) TO authenticated, service_role;
