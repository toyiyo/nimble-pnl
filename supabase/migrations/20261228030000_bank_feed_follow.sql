-- A stored bank line follows its Stripe transaction.
-- Design: docs/superpowers/specs/2026-12-26-bank-feed-follow-design.md.
-- Model: specs/tla/ledger-bank-feed/LedgerBankFeed.tla.
--
-- WARNING: this migration changes no existing row. The sync holds each old
-- difference as 'older_line' until the owner approves the preview.
--
-- Lock order: the transfer lock, all bank rows in id order, then the kernel
-- (period, reference, entry, accounts).

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

-- One row: the time of the release. A line from before it is an older line.
CREATE TABLE public.bank_feed_start (
  only_row   boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  started_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.bank_feed_start DEFAULT VALUES;

-- The newest change of the bank that a person must see first.
CREATE TABLE public.bank_feed_changes (
  bank_transaction_id uuid PRIMARY KEY,
  restaurant_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('older_line', 'closed_period', 'reconciled', 'transfer', 'expense_match',
    'payroll', 'loan', 'asset', 'deposit', 'split', 'entry_differs', 'not_posted', 'returned')),
  detail text,
  stripe_data jsonb NOT NULL,
  new_status public.transaction_status_enum NOT NULL,
  new_amount numeric(15,2) NOT NULL,
  dismissed_at timestamptz,
  dismissed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (bank_transaction_id, restaurant_id)
    REFERENCES public.bank_transactions (id, restaurant_id) ON DELETE CASCADE
);
CREATE INDEX idx_bank_feed_changes_restaurant ON public.bank_feed_changes (restaurant_id, reason);
COMMENT ON TABLE public.bank_feed_changes IS
  'Changes from the bank that wait for a person. The sync adds them, and it deletes them when the line is equal to Stripe.';

-- No policy: the app reads through the functions below.
ALTER TABLE public.bank_feed_start ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_feed_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bank_feed_start, public.bank_feed_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bank_feed_start, public.bank_feed_changes TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The rules
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.bank_feed_void_reason()
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT 'The bank canceled this transaction (Stripe status: void)'::text;
$$;

-- The fields that count as a change. A new "updated" alone is not a change, but the line keeps it.
-- bankTransactionRekey.ts compares the same fields.
CREATE FUNCTION public.bank_feed_facts(p_stripe jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_build_array(p_stripe->>'id', p_stripe->>'status', p_stripe->>'amount',
    p_stripe->'status_transitions'->>'posted_at', p_stripe->'status_transitions'->>'void_at',
    p_stripe->>'description', p_stripe->>'transacted_at');
$$;

-- What the change does to a line:
--   void      the line must leave the books
--   amount    a line in the books gets a new amount
--   returned  the bank canceled the line, then posted it
--   facts     only the status, or the amount of an excluded line
--   none      the line is equal
CREATE FUNCTION public.bank_feed_step(p_line public.bank_transactions, p_status public.transaction_status_enum, p_amount numeric)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE
    WHEN p_status = 'void' AND p_line.excluded_reason IS NULL THEN 'void'
    WHEN p_status <> 'void' AND p_line.excluded_reason = bank_feed_void_reason() THEN 'returned'
    WHEN p_status <> 'void' AND p_line.excluded_reason IS NULL AND p_line.amount <> p_amount THEN 'amount'
    WHEN p_line.status NOT IN (p_status, 'reconciled') OR (p_status <> 'void' AND p_line.amount <> p_amount) THEN 'facts'
    ELSE 'none' END;
$$;

-- The first reason why a person must act, or no row. can_accept is true when
-- "Accept" itself is the act.
CREATE FUNCTION public.bank_feed_blocker(p_line public.bank_transactions, p_step text)
RETURNS TABLE (reason text, detail text, can_accept boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_day     date;
  v_mark    text;
  v_entries uuid[];
  v_types   text[];
  v_lines   jsonb;
BEGIN
  SELECT bank_txn_entry_day(p_line.transaction_date, r.timezone) INTO v_day
  FROM restaurants r WHERE r.id = p_line.restaurant_id;
  -- An excluded line has no entry. Its return posts one only when it has a category.
  IF (p_step <> 'returned' OR p_line.is_categorized OR p_line.is_split) AND EXISTS (
    SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = p_line.restaurant_id AND f.is_closed
      AND v_day BETWEEN f.period_start AND f.period_end) THEN
    RETURN QUERY SELECT 'closed_period', to_char(v_day, 'YYYY-MM'), false;
    RETURN;
  END IF;
  IF p_step = 'returned' THEN
    RETURN QUERY SELECT 'returned', NULL::text, true;
    RETURN;
  END IF;

  SELECT min(r.status) INTO v_mark
  FROM bank_reconciliation_lines m JOIN bank_reconciliations r ON r.id = m.reconciliation_id
  WHERE m.bank_transaction_id = p_line.id AND m.state = 'cleared' AND r.status IN ('completed', 'in_progress');
  IF v_mark IS NOT NULL OR p_line.is_reconciled THEN
    RETURN QUERY SELECT 'reconciled', COALESCE(v_mark, 'old_mark'), false;
    RETURN;
  END IF;

  SELECT COALESCE(array_agg(e.entry_id), '{}'), COALESCE(array_agg(e.reference_type), '{}') INTO v_entries, v_types
  FROM ledger_bank_line_entries(p_line.restaurant_id, p_line.id, p_line.transfer_pair_id) e;

  IF (p_line.is_transfer AND NOT p_line.transfer_check_pending) OR 'bank_transfer' = ANY (v_types) THEN
    RETURN QUERY SELECT 'transfer', NULL::text, false;
  ELSIF EXISTS (SELECT 1 FROM pending_outflows o WHERE o.linked_bank_transaction_id = p_line.id) THEN
    RETURN QUERY SELECT 'expense_match', NULL::text, false;
  ELSIF EXISTS (SELECT 1 FROM payroll_active_matches m WHERE m.bank_transaction_id = p_line.id) THEN
    RETURN QUERY SELECT 'payroll', NULL::text, false;
  ELSIF EXISTS (SELECT 1 FROM active_loan_payments m WHERE m.bank_transaction_id = p_line.id)
     OR EXISTS (SELECT 1 FROM active_loan_disbursements m WHERE m.bank_transaction_id = p_line.id) THEN
    RETURN QUERY SELECT 'loan', NULL::text, false;
  ELSIF EXISTS (SELECT 1 FROM active_asset_purchases m WHERE m.bank_transaction_id = p_line.id) THEN
    RETURN QUERY SELECT 'asset', NULL::text, false;
  ELSIF EXISTS (SELECT 1 FROM deposit_match_links m WHERE m.bank_transaction_id = p_line.id AND m.state = 'confirmed')
     OR EXISTS (SELECT 1 FROM card_deposit_paid_days m WHERE m.bank_transaction_id = p_line.id)
     OR card_deposit_is_ours(p_line.id) THEN
    RETURN QUERY SELECT 'deposit', NULL::text, false;
  ELSIF p_line.is_split THEN
    RETURN QUERY SELECT 'split', NULL::text, true;
  ELSE
    -- A line in the books has one entry with two lines: the bank line, and the category of this line.
    IF cardinality(v_entries) > 0 OR (p_line.category_id IS NOT NULL AND p_line.amount <> 0) THEN
      IF cardinality(v_entries) = 1 AND ledger_entry_is_clean(v_entries[1]) THEN
        v_lines := bank_entry_other_lines(v_entries[1], p_line.connected_bank_id, p_line.amount);
      END IF;
      IF NOT p_line.is_categorized OR v_types <> ARRAY['bank_transaction'] OR v_lines IS NULL
         OR jsonb_array_length(v_lines) <> 1 OR v_lines->0->>'account_id' IS DISTINCT FROM p_line.category_id::text THEN
        -- A reversal does not need the category, so a void can go on.
        RETURN QUERY SELECT 'entry_differs', NULL::text, p_step = 'void';
        RETURN;
      END IF;
    END IF;
    -- No screen can clear an old status with no mark, so "Accept" is the act. This test is
    -- the last one: "Accept" must not hide a different reason.
    IF p_line.status = 'reconciled' THEN
      RETURN QUERY SELECT 'reconciled', 'old_status', true;
    END IF;
  END IF;
END $$;

-- Add or change a review row. The same data writes nothing.
CREATE FUNCTION public.bank_feed_hold(p_line public.bank_transactions, p_stripe jsonb,
  p_status public.transaction_status_enum, p_amount numeric, p_reason text, p_detail text)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  INSERT INTO bank_feed_changes AS c
    (bank_transaction_id, restaurant_id, reason, detail, stripe_data, new_status, new_amount)
  VALUES (p_line.id, p_line.restaurant_id, p_reason, p_detail, p_stripe, p_status, p_amount)
  ON CONFLICT (bank_transaction_id) DO UPDATE
  SET reason = EXCLUDED.reason, detail = EXCLUDED.detail, stripe_data = EXCLUDED.stripe_data,
      new_status = EXCLUDED.new_status, new_amount = EXCLUDED.new_amount,
      dismissed_at = NULL, dismissed_by = NULL, updated_at = now()
  WHERE (c.reason, c.detail, c.new_status, c.new_amount, bank_feed_facts(c.stripe_data))
    IS DISTINCT FROM (EXCLUDED.reason, EXCLUDED.detail, EXCLUDED.new_status, EXCLUDED.new_amount, bank_feed_facts(EXCLUDED.stripe_data));
$$;

-- ---------------------------------------------------------------------------
-- 3. One line
-- ---------------------------------------------------------------------------

-- The caller checks the access, locks the line, and refreshes the balances.
-- p_mode is sync, repair or accept. Returns one of:
--   unchanged, stale, updated (facts), reposted (new amount), excluded, review,
--   held (an old difference that waits for the owner),
--   returned (only for accept: the caller puts the line back)
CREATE FUNCTION public.bank_feed_apply_line(p_line_id uuid, p_stripe jsonb, p_mode text)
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
-- data writes nothing. "remaining" holds the IDs that the time limit left.
CREATE FUNCTION public.apply_bank_feed_updates(p_restaurant_id uuid, p_connected_bank_id uuid, p_transactions jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_stop     timestamptz;
  v_ids      uuid[];
  v_item     record;
  v_result   text;
  v_counts   jsonb := '{"unchanged":0,"stale":0,"updated":0,"reposted":0,"excluded":0,"review":0,"held":0}';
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
  PERFORM ledger_lock_bank_lines(v_ids);
  v_accounts := ledger_bank_line_accounts(v_ids);

  -- After a long wait for the locks, the batch still gets one second.
  v_stop := greatest(v_start + interval '5 seconds', clock_timestamp() + interval '1 second');
  FOR v_item IN
    SELECT DISTINCT ON (t.id) t.id, x.txn
    FROM jsonb_array_elements(p_transactions) AS x(txn)
    JOIN bank_transactions t ON t.stripe_transaction_id = x.txn->>'id'
    WHERE t.id = ANY (v_ids)
    ORDER BY t.id, (x.txn->>'updated')::bigint DESC NULLS LAST
  LOOP
    IF clock_timestamp() > v_stop THEN
      v_left := v_left || to_jsonb(v_item.txn->>'id');
      CONTINUE;
    END IF;
    v_result := bank_feed_apply_line(v_item.id, v_item.txn, 'sync');
    v_counts := jsonb_set(v_counts, ARRAY[v_result], to_jsonb((v_counts->>v_result)::int + 1));
    IF v_result IN ('reposted', 'excluded') THEN
      v_changed := v_changed || v_item.id;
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

-- The version of a split. Each new split makes new rows. NULL when the line has no split.
CREATE FUNCTION public.bank_feed_split_key(p_bank_transaction_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT md5(COALESCE((SELECT string_agg(to_jsonb(s)::text, ',' ORDER BY s.id)
                       FROM bank_transaction_splits s WHERE s.transaction_id = t.id), ''))
  FROM bank_transactions t WHERE t.id = p_bank_transaction_id AND t.is_split;
$$;

-- The reason is the reason of now. NULL means that the change is ready.
-- After a re-key, the change of the previous Stripe ID is not a change of this
-- line. It stays out until the sync brings the values of the new ID.
CREATE FUNCTION public.get_bank_feed_changes(p_restaurant_id uuid, p_limit integer DEFAULT 100)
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
           COALESCE(x.can_accept, true) AS can_accept, bank_feed_split_key(t.id) AS split_key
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

-- The checks of the two actions below. The caller sends the change that the person
-- saw, because a sync can put a newer change in the same row. Returns the restaurant.
CREATE FUNCTION public.bank_feed_assert_review(p_bank_transaction_id uuid, p_new_status text, p_new_amount numeric)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_stripe_id  text;
  v_change     bank_feed_changes%ROWTYPE;
BEGIN
  SELECT restaurant_id, stripe_transaction_id INTO v_restaurant, v_stripe_id FROM bank_transactions WHERE id = p_bank_transaction_id;
  PERFORM ledger_assert_access(v_restaurant);
  SELECT * INTO v_change FROM bank_feed_changes WHERE bank_transaction_id = p_bank_transaction_id;
  IF v_change.reason IS NULL THEN
    RAISE EXCEPTION 'This change is not in the list now. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  IF v_change.reason = 'older_line' THEN
    RAISE EXCEPTION 'The owner must approve the changes of older transactions together' USING ERRCODE = 'LG042';
  END IF;
  IF (v_change.new_status::text, v_change.new_amount, v_change.stripe_data->>'id')
     IS DISTINCT FROM (p_new_status, p_new_amount, v_stripe_id) THEN
    RAISE EXCEPTION 'The bank changed this transaction again. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  RETURN v_restaurant;
END $$;

-- Apply one change now. Returns {action}: reposted, excluded, updated,
-- unchanged, or the action of undo_exclude_bank_transaction. p_split_key is the
-- split that the person saw, and agreed to end.
CREATE FUNCTION public.accept_bank_feed_change(p_bank_transaction_id uuid, p_new_status text, p_new_amount numeric,
  p_split_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid := bank_feed_assert_review(p_bank_transaction_id, p_new_status, p_new_amount);
  v_line       bank_transactions%ROWTYPE;
  v_stripe     jsonb;
  v_accounts   uuid[];
  v_action     text;
BEGIN
  -- The undo of an exclude takes this lock before the bank rows.
  PERFORM ledger_lock_transfers(v_restaurant);
  PERFORM ledger_lock_bank_lines(ARRAY[p_bank_transaction_id]);
  -- A sync can change the row before the lock.
  PERFORM bank_feed_assert_review(p_bank_transaction_id, p_new_status, p_new_amount);
  SELECT stripe_data INTO v_stripe FROM bank_feed_changes
  WHERE bank_transaction_id = p_bank_transaction_id AND dismissed_at IS NULL;
  IF v_stripe IS NULL THEN
    RAISE EXCEPTION 'A user keeps this transaction as it is. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_bank_transaction_id;
  IF v_line.is_split AND p_split_key IS DISTINCT FROM bank_feed_split_key(p_bank_transaction_id)
     AND bank_feed_step(v_line, p_new_status::transaction_status_enum, p_new_amount) IN ('void', 'amount') THEN
    RAISE EXCEPTION 'The split of this transaction is new. Refresh the list' USING ERRCODE = 'LG042';
  END IF;
  v_accounts := ledger_bank_line_accounts(ARRAY[p_bank_transaction_id]);
  v_action := bank_feed_apply_line(p_bank_transaction_id, v_stripe, 'accept');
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

-- Keep the line as it is. The row returns only for a different status or amount.
CREATE FUNCTION public.dismiss_bank_feed_change(p_bank_transaction_id uuid, p_new_status text, p_new_amount numeric,
  p_undo boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid := bank_feed_assert_review(p_bank_transaction_id, p_new_status, p_new_amount);
BEGIN
  PERFORM ledger_lock_bank_lines(ARRAY[p_bank_transaction_id]);
  -- A sync can change the row before the lock.
  PERFORM bank_feed_assert_review(p_bank_transaction_id, p_new_status, p_new_amount);
  -- A late undo must not end the choice that a different person made after it.
  IF p_undo AND EXISTS (SELECT 1 FROM bank_feed_changes WHERE bank_transaction_id = p_bank_transaction_id
      AND dismissed_at IS NOT NULL AND dismissed_by IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'A different user keeps this transaction as it is' USING ERRCODE = 'LG042';
  END IF;
  UPDATE bank_feed_changes
  SET dismissed_at = CASE WHEN NOT p_undo THEN now() END, dismissed_by = CASE WHEN NOT p_undo THEN auth.uid() END, updated_at = now()
  WHERE bank_transaction_id = p_bank_transaction_id AND (dismissed_at IS NULL) <> p_undo;
  IF FOUND THEN
    PERFORM log_ledger_event(v_restaurant, CASE WHEN p_undo THEN 'bank_feed_dismiss_undone' ELSE 'bank_feed_dismissed' END,
      'bank_transaction', p_bank_transaction_id);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. The repair of older lines
-- ---------------------------------------------------------------------------

--   result: amount, void, facts (the books stay the same), or review with a reason
--   row_key: all that the owner approves for this line
CREATE FUNCTION public.bank_feed_repair_rows(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_date date, description text, bank_name text, amount numeric,
               new_amount numeric, old_status text, new_status text, result text, reason text, row_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT v.*, concat_ws('|', v.id, v.amount, v.new_amount, v.old_status, v.new_status, v.result, v.reason)
  FROM bank_feed_changes c
  JOIN bank_transactions t ON t.id = c.bank_transaction_id
  JOIN restaurants r ON r.id = t.restaurant_id
  JOIN connected_banks b ON b.id = t.connected_bank_id
  CROSS JOIN LATERAL (SELECT bank_feed_step(t, c.new_status, c.new_amount) AS step) s
  LEFT JOIN LATERAL bank_feed_blocker(t, s.step) x ON s.step IN ('void', 'amount', 'returned')
  CROSS JOIN LATERAL (
    SELECT t.id, bank_txn_entry_day(t.transaction_date, r.timezone), t.description, bank_row_label(b), t.amount,
           CASE WHEN c.new_status = 'void' THEN t.amount ELSE c.new_amount END AS new_amount, t.status::text AS old_status,
           c.new_status::text AS new_status, CASE WHEN x.reason IS NOT NULL THEN 'review' ELSE s.step END AS result, x.reason) v
  WHERE c.restaurant_id = p_restaurant_id AND c.reason = 'older_line' AND s.step <> 'none'
    AND c.stripe_data->>'id' = t.stripe_transaction_id;
$$;

-- The token changes with each line, value or reason of the preview.
CREATE FUNCTION public.preview_bank_feed_repair(p_restaurant_id uuid, p_row_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  WITH r AS MATERIALIZED (SELECT * FROM bank_feed_repair_rows(p_restaurant_id))
  SELECT jsonb_build_object(
    'token', md5(COALESCE((SELECT string_agg(row_key, ',' ORDER BY bank_transaction_id) FROM r), '')),
    'total', (SELECT count(*) FROM r),
    'amount_count', (SELECT count(*) FROM r WHERE result = 'amount'),
    'void_count', (SELECT count(*) FROM r WHERE result = 'void'),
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
CREATE FUNCTION public.apply_bank_feed_repair(p_restaurant_id uuid, p_preview_token text,
  p_confirm boolean DEFAULT false, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids      uuid[];
  v_all      uuid[];   -- the lines of the preview, in id order
  v_keys     text[];
  v_item     record;
  v_result   text;
  v_review   integer := 0;
  v_moved    integer := 0;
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
  PERFORM ledger_lock_bank_lines(v_ids);
  -- The check comes after the locks, so these lines are the lines of the preview.
  SELECT COALESCE(array_agg(r.bank_transaction_id ORDER BY r.bank_transaction_id), '{}'),
         COALESCE(array_agg(r.row_key ORDER BY r.bank_transaction_id), '{}') INTO v_all, v_keys
  FROM bank_feed_repair_rows(p_restaurant_id) r;
  PERFORM assert_repair_confirmed(true, p_preview_token, md5(array_to_string(v_keys, ',')));
  v_accounts := ledger_bank_line_accounts(v_ids);
  FOR v_item IN
    SELECT c.bank_transaction_id AS id, c.stripe_data FROM bank_feed_changes c
    WHERE c.bank_transaction_id = ANY (v_ids) AND c.reason = 'older_line' ORDER BY 1
  LOOP
    v_result := bank_feed_apply_line(v_item.id, v_item.stripe_data, 'repair');
    v_moved := v_moved + 1;
    IF v_result = 'review' THEN
      v_review := v_review + 1;
    ELSIF v_result = 'stale' THEN
      -- The line has a newer copy. The next sync finds each difference again.
      DELETE FROM bank_feed_changes WHERE bank_transaction_id = v_item.id;
    ELSIF v_result IN ('reposted', 'excluded') THEN
      v_changed := v_changed || v_item.id;
    END IF;
  END LOOP;
  IF cardinality(v_changed) > 0 THEN
    PERFORM ledger_refresh_balances(ARRAY(SELECT DISTINCT unnest(v_accounts || ledger_bank_line_accounts(v_changed))));
  END IF;
  RETURN jsonb_build_object('moved', v_moved, 'applied', v_moved - v_review, 'sent_to_review', v_review)
    || (SELECT jsonb_build_object('remaining', count(*), 'next_token', md5(COALESCE(string_agg(k.row_key, ',' ORDER BY k.id), '')))
        FROM unnest(v_all, v_keys) k(id, row_key) WHERE k.id <> ALL (v_ids));
END $$;

-- ---------------------------------------------------------------------------
-- 7. Report: old lines that are still pending
-- ---------------------------------------------------------------------------

-- Read only. NULL gives all restaurants, for the service role only.
-- held_count: lines with a row in bank_feed_changes for their Stripe ID that are older
-- lines, or that the bank posted or canceled. A dismissed row counts too. They are not in line_count.
CREATE FUNCTION public.get_old_pending_bank_lines(p_restaurant_id uuid DEFAULT NULL, p_days integer DEFAULT 14)
RETURNS TABLE (restaurant_id uuid, restaurant_name text, connected_bank_id uuid, bank_name text,
               line_count integer, held_count integer, total_amount numeric, oldest_date date, newest_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_restaurant_id IS NOT NULL THEN
    PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  ELSIF auth.uid() IS NOT NULL OR COALESCE(auth.role(), 'none') NOT IN ('service_role', 'none')
     OR COALESCE(current_setting('role', true), 'none') IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Unauthorized: choose a restaurant' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id, r.name, b.id, bank_row_label(b),
         (count(*) FILTER (WHERE h.held IS NULL))::int, count(h.held)::int,
         COALESCE(sum(t.amount) FILTER (WHERE h.held IS NULL), 0),
         min(bank_txn_entry_day(t.transaction_date, r.timezone)), max(bank_txn_entry_day(t.transaction_date, r.timezone))
  FROM bank_transactions t
  JOIN restaurants r ON r.id = t.restaurant_id
  JOIN connected_banks b ON b.id = t.connected_bank_id
  LEFT JOIN LATERAL (SELECT c.bank_transaction_id AS held FROM bank_feed_changes c
                     WHERE c.bank_transaction_id = t.id AND c.stripe_data->>'id' = t.stripe_transaction_id
                       AND (c.reason = 'older_line' OR c.new_status <> 'pending')) h ON true
  WHERE t.status = 'pending' AND t.excluded_reason IS NULL
    AND t.transaction_date < now() - make_interval(days => greatest(p_days, 0))
    AND (p_restaurant_id IS NULL OR t.restaurant_id = p_restaurant_id)
  GROUP BY r.id, b.id
  ORDER BY r.name, r.id, bank_row_label(b), b.id;
END $$;

-- ---------------------------------------------------------------------------
-- 8. Changes to code that exists
-- ---------------------------------------------------------------------------

-- A canceled transaction cannot return to the books. An old line can keep the
-- status 'reconciled' after the cancel, so this also reads raw_data. An imported line
-- can have a column with the name status, so only a Stripe line counts.
CREATE FUNCTION public.bank_transactions_keep_void_out()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  RAISE EXCEPTION 'The bank canceled this transaction. It cannot return to your books' USING ERRCODE = 'LG042';
END $$;
CREATE TRIGGER bank_transactions_keep_void_out
  BEFORE UPDATE OF excluded_reason ON public.bank_transactions
  FOR EACH ROW WHEN (OLD.excluded_reason IS NOT NULL AND NEW.excluded_reason IS NULL
    AND (NEW.status = 'void' OR (starts_with(NEW.stripe_transaction_id, 'fctxn_') AND NEW.raw_data->>'status' = 'void')))
  EXECUTE FUNCTION public.bank_transactions_keep_void_out();

-- The sync trusts the last five columns, so a client cannot change them.
DROP TRIGGER bank_transactions_guard_client_update ON public.bank_transactions;
CREATE TRIGGER bank_transactions_guard_client_update
  BEFORE UPDATE ON public.bank_transactions
  FOR EACH ROW WHEN (
    (NEW.id, NEW.statement_upload_id, NEW.restaurant_id, NEW.connected_bank_id, NEW.amount, NEW.currency, NEW.transaction_date,
     NEW.category_id, NEW.is_categorized, NEW.is_split, NEW.is_transfer, NEW.excluded_reason,
     NEW.transfer_pair_id, NEW.transfer_counter_bank_id, NEW.transfer_check_pending,
     NEW.status, NEW.posted_date, NEW.stripe_transaction_id, NEW.raw_data, NEW.created_at)
    IS DISTINCT FROM
    (OLD.id, OLD.statement_upload_id, OLD.restaurant_id, OLD.connected_bank_id, OLD.amount, OLD.currency, OLD.transaction_date,
     OLD.category_id, OLD.is_categorized, OLD.is_split, OLD.is_transfer, OLD.excluded_reason,
     OLD.transfer_pair_id, OLD.transfer_counter_bank_id, OLD.transfer_check_pending,
     OLD.status, OLD.posted_date, OLD.stripe_transaction_id, OLD.raw_data, OLD.created_at))
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();
-- A client adds only lines of a statement, never a line with a Stripe ID.
CREATE TRIGGER bank_transactions_guard_client_stripe_id
  BEFORE INSERT ON public.bank_transactions
  FOR EACH ROW WHEN (NEW.stripe_transaction_id LIKE 'fctxn\_%')
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();

-- The change from 20261226060000: this locks the bank rows, and it refuses a line
-- that a different transaction reversed during the wait. Without this, a sync
-- can reverse the entry of a line while a person clears the line.
CREATE OR REPLACE FUNCTION public.set_reconciliation_lines_cleared(p_reconciliation_id uuid, p_line_ids uuid[], p_cleared boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rec bank_reconciliations%ROWTYPE;
  v_ids uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(p_line_ids) x);
  v_bank_rows uuid[];  -- the source lines of the entries. The lock also takes the other side of a transfer.
  v_active    uuid[];  -- entries that are not reversed before the lock
BEGIN
  PERFORM ledger_assert_access((SELECT restaurant_id FROM bank_reconciliations WHERE id = p_reconciliation_id));
  SELECT * INTO v_rec FROM bank_reconciliations WHERE id = p_reconciliation_id FOR UPDATE;
  IF v_rec.status <> 'in_progress' THEN
    RAISE EXCEPTION 'This reconciliation is not in progress' USING ERRCODE = 'LG063';
  END IF;

  IF NOT p_cleared THEN
    DELETE FROM bank_reconciliation_lines
    WHERE reconciliation_id = p_reconciliation_id AND journal_entry_line_id = ANY (v_ids);
    RETURN reconciliation_totals(p_reconciliation_id);
  END IF;

  SELECT array_agg(e.reference_id) FILTER (WHERE e.reference_type IN ('bank_transaction', 'bank_transfer')),
         array_agg(e.id) FILTER (WHERE e.reversed_by_entry_id IS NULL)
    INTO v_bank_rows, v_active
  FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE l.id = ANY (v_ids) AND e.restaurant_id = v_rec.restaurant_id;
  PERFORM ledger_lock_bank_lines(COALESCE(v_bank_rows, '{}'));
  IF EXISTS (SELECT 1 FROM journal_entries WHERE id = ANY (v_active) AND reversed_by_entry_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A line changed. Load the list again' USING ERRCODE = 'LG063';
  END IF;

  INSERT INTO bank_reconciliation_lines (reconciliation_id, journal_entry_line_id, journal_entry_id, state,
                                         entry_date, description, reference_type, source_key, amount, bank_transaction_id)
  SELECT p_reconciliation_id, l.line_id, l.entry_id, 'cleared', l.entry_date, l.description,
         l.reference_type, l.source_key, l.amount, l.bank_transaction_id
  FROM reconciliation_ledger_lines(v_rec.account_id, v_rec.statement_date) l
  WHERE l.line_id = ANY (v_ids)
    AND NOT EXISTS (SELECT 1 FROM bank_reconciliation_lines m
                    WHERE m.journal_entry_line_id = l.line_id AND m.state = 'cleared')
  ON CONFLICT DO NOTHING;
  IF (SELECT count(*) FROM bank_reconciliation_lines
      WHERE reconciliation_id = p_reconciliation_id AND journal_entry_line_id = ANY (v_ids)) <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'A line is not open for this account and statement date. Load the list again' USING ERRCODE = 'LG063';
  END IF;
  RETURN reconciliation_totals(p_reconciliation_id);
END $$;

-- ---------------------------------------------------------------------------
-- 9. Rights
-- ---------------------------------------------------------------------------

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('bank_feed_void_reason', 'bank_feed_facts', 'bank_feed_step', 'bank_feed_blocker', 'bank_feed_hold',
               'bank_feed_apply_line', 'bank_feed_assert_review', 'bank_feed_split_key', 'bank_feed_repair_rows', 'bank_transactions_keep_void_out',
               'apply_bank_feed_updates')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.apply_bank_feed_updates(uuid, uuid, jsonb) TO service_role;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('get_bank_feed_changes', 'accept_bank_feed_change', 'dismiss_bank_feed_change',
               'preview_bank_feed_repair', 'apply_bank_feed_repair', 'get_old_pending_bank_lines')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
