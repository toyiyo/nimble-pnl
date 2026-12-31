-- The app records each clear bank transfer. Feature key: auto_bank_transfers.
-- Design: docs/superpowers/specs/2026-12-31-auto-bank-transfers-design.md.
-- Model: specs/tla/ledger-auto-transfers/LedgerAutoTransfers.tla.
--
-- This migration changes no value of an existing row and no release mode. No row in
-- feature_releases means off, and the job then does nothing.
--
-- Lock order: the transfer lock, all bank rows in id order, their
-- proposals, the period, the accounts in id order, then the kernel.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.auto_bank_transfers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id    uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  outflow_id       uuid NOT NULL,
  inflow_id        uuid NOT NULL,
  mode             text NOT NULL CHECK (mode IN ('record', 'on')),
  amount           numeric(15,2) NOT NULL CHECK (amount > 0),
  entry_day        date NOT NULL,
  journal_entry_id uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  -- The start of the run: all rows of one run have the same time.
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- No foreign key to the lines: the evidence for the gate must stay when a person deletes one.
  UNIQUE (outflow_id, inflow_id, mode)
);
COMMENT ON TABLE public.auto_bank_transfers IS
  'One row for each pair that the job recorded. In the mode record, the row shows what the job would do, and no transfer exists.';
CREATE INDEX idx_auto_bank_transfers_restaurant ON public.auto_bank_transfers (restaurant_id, created_at);
CREATE INDEX idx_auto_bank_transfers_created_at ON public.auto_bank_transfers (created_at);
CREATE INDEX idx_auto_bank_transfers_entry ON public.auto_bank_transfers (journal_entry_id);

CREATE TABLE public.auto_bank_transfer_runs (
  restaurant_id uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  last_run_at   timestamptz NOT NULL,
  waiting_since timestamptz
);
COMMENT ON COLUMN public.auto_bank_transfer_runs.waiting_since IS
  'The first run that failed, or that found clear pairs and recorded none of them. NULL when the job makes progress.';

CREATE TABLE public.bank_automation_settings (
  restaurant_id          uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  record_clear_transfers boolean NOT NULL DEFAULT true,
  updated_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bank_automation_settings IS 'No row means that each setting is on.';

-- last_sync_at is not sufficient: a refresh of the balance also writes it.
-- Only stripe-sync-transactions writes these two columns.
ALTER TABLE public.connected_banks
  ADD COLUMN transactions_synced_at timestamptz,
  ADD COLUMN transactions_stored_at timestamptz;
COMMENT ON COLUMN public.connected_banks.transactions_synced_at IS
  'The app has the transactions of each account of this bank up to this time: the oldest finished refresh of Stripe.';
COMMENT ON COLUMN public.connected_banks.transactions_stored_at IS
  'The start of the last sync that stored each transaction of each account of this bank. A line from before this time has no missing neighbor.';

-- An entry of a transfer names one line only, and an undo clears the pair. This
-- mark stays on both lines, also after an undo by a caller with no user.
ALTER TABLE public.bank_transactions ADD COLUMN transfer_undone boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.bank_transactions.transfer_undone IS
  'A recorded transfer of this line was undone. The job for clear transfers leaves the line to a person.';
CREATE FUNCTION public.bank_transactions_mark_undone_transfer()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  NEW.transfer_undone := true;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_transactions_mark_undone_transfer
  BEFORE UPDATE OF is_transfer ON public.bank_transactions
  FOR EACH ROW WHEN (OLD.is_transfer AND OLD.is_categorized AND NOT NEW.is_transfer)
  EXECUTE FUNCTION public.bank_transactions_mark_undone_transfer();

-- No policy: the app reads and writes through the functions below.
ALTER TABLE public.auto_bank_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auto_bank_transfer_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_automation_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auto_bank_transfers, public.auto_bank_transfer_runs, public.bank_automation_settings
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.auto_bank_transfers, public.auto_bank_transfer_runs, public.bank_automation_settings TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The clear pair
-- ---------------------------------------------------------------------------

-- A transfer word, and no word for a fee, a correction or a payment company. A
-- payout of a payment company also has the word "transfer", but it is a sale.
-- tests/unit/bankTransferText.test.ts reads the two patterns from this file.
CREATE FUNCTION public.bank_text_names_transfer(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'pg_catalog' AS $$
  SELECT COALESCE(
    lower(p_text) ~ '(^|[^a-z])(transfers?|xfer|xfr|trnsfe?r|tfe?r)([^a-z]|$)'
    AND lower(p_text) !~ '(^|[^a-z])(fees?|refund(ed)?|reversal|reversed|return(ed)?|chargeback|stripe|square|paypal|venmo|zelle|cash ?app|toast|clover|shopify|doordash|uber|grubhub|wise|remitly|western union)([^a-z]|$)',
    false);
$$;

-- True when the job can take the line: the bank posted it, and no person, rule
-- or match did something with it.
CREATE FUNCTION public.bank_line_can_auto_transfer(p_line public.bank_transactions)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bank_text_names_transfer(p_line.description)
     AND p_line.status = 'posted' AND COALESCE(p_line.raw_data->>'status', 'posted') = 'posted'
     AND p_line.category_id IS NULL AND NOT p_line.automation_hold AND NOT p_line.transfer_undone
     -- A cancel or a new amount of the bank can wait for a person.
     AND NOT EXISTS (SELECT 1 FROM bank_feed_changes c WHERE c.bank_transaction_id = p_line.id)
     AND NOT EXISTS (SELECT 1 FROM pending_outflows o WHERE o.linked_bank_transaction_id = p_line.id)
     AND NOT EXISTS (SELECT 1 FROM payroll_active_matches m WHERE m.bank_transaction_id = p_line.id)
     AND NOT EXISTS (SELECT 1 FROM active_loan_payments m WHERE m.bank_transaction_id = p_line.id)
     AND NOT EXISTS (SELECT 1 FROM active_loan_disbursements m WHERE m.bank_transaction_id = p_line.id)
     AND NOT EXISTS (SELECT 1 FROM active_asset_purchases m WHERE m.bank_transaction_id = p_line.id)
     AND NOT EXISTS (SELECT 1 FROM deposit_match_links m WHERE m.bank_transaction_id = p_line.id AND m.state = 'confirmed')
     AND NOT EXISTS (SELECT 1 FROM card_deposit_paid_days m WHERE m.bank_transaction_id = p_line.id)
     AND NOT EXISTS (SELECT 1 FROM bank_reconciliation_lines m WHERE m.bank_transaction_id = p_line.id AND m.state = 'cleared')
     -- The outflow of a transfer that was undone before this release has no mark.
     AND NOT EXISTS (
       SELECT 1 FROM journal_entries e
       WHERE e.restaurant_id = p_line.restaurant_id AND e.reference_type = 'bank_transfer' AND e.reference_id = p_line.id)
     AND bank_txn_is_free(p_line)
     -- A transfer that already waits for this line comes first.
     AND find_waiting_transfer(p_line) IS NULL;
$$;

-- True when no other line for this pair can still be on its way:
--   each bank of the pair had a full sync that started after its line came. The
--   end of a sync is no proof, because two syncs of one bank can overlap.
--   each other bank finished a refresh after the two lines came.
-- After 12 hours the pair does not wait more. A file import has no sync.
CREATE FUNCTION public.banks_synced_after(p_out public.bank_transactions, p_in public.bank_transactions)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT greatest(p_out.created_at, p_in.created_at) < now() - interval '12 hours' OR NOT EXISTS (
    SELECT 1 FROM connected_banks b
    WHERE b.restaurant_id = p_out.restaurant_id AND b.status <> 'disconnected'
      AND b.stripe_financial_account_id NOT LIKE 'manual%'
      AND NOT COALESCE(CASE b.id
        WHEN p_out.connected_bank_id THEN b.transactions_stored_at >= p_out.created_at
        WHEN p_in.connected_bank_id THEN b.transactions_stored_at >= p_in.created_at
        ELSE b.transactions_synced_at >= greatest(p_out.created_at, p_in.created_at) END, false));
$$;

-- The one definition of a clear pair. suggest_bank_transfers gives the pairs of
-- open lines, and other_choices counts each other open line within 5 days.
-- p_line_ids limits the result to pairs of these lines. The search for other
-- matches still reads each line.
CREATE FUNCTION public.clear_bank_transfers(p_restaurant_id uuid, p_mode text, p_line_ids uuid[] DEFAULT NULL)
RETURNS TABLE (outflow_id uuid, inflow_id uuid, entry_day date, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH pairs AS MATERIALIZED (
    SELECT s.outflow_id, s.inflow_id, s.outflow_date AS day, s.amount
    FROM suggest_bank_transfers(p_restaurant_id, 1000000) s
    WHERE s.other_choices = 0 AND s.days_apart = 0
      AND bank_text_names_transfer(s.outflow_description) AND bank_text_names_transfer(s.inflow_description)
      AND (p_line_ids IS NULL OR (s.outflow_id = ANY (p_line_ids) AND s.inflow_id = ANY (p_line_ids)))
      -- First, because the pairs of the mode record stay open and each run finds them again.
      AND NOT EXISTS (SELECT 1 FROM auto_bank_transfers a
                      WHERE a.outflow_id = s.outflow_id AND a.inflow_id = s.inflow_id AND a.mode = p_mode)
  )
  SELECT p.outflow_id, p.inflow_id, p.day, p.amount
  FROM pairs p
  JOIN restaurants r ON r.id = p_restaurant_id
  JOIN bank_transactions o ON o.id = p.outflow_id
  JOIN bank_transactions i ON i.id = p.inflow_id
  JOIN connected_banks ob ON ob.id = o.connected_bank_id AND ob.ledger_account_id IS NOT NULL
  JOIN connected_banks ib ON ib.id = i.connected_bank_id AND ib.ledger_account_id IS NOT NULL
  -- The kernel refuses an account that is not active.
  JOIN chart_of_accounts oa ON oa.id = ob.ledger_account_id AND oa.is_active
  JOIN chart_of_accounts ia ON ia.id = ib.ledger_account_id AND ia.is_active
  WHERE NOT EXISTS (SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = p_restaurant_id AND f.is_closed
                      AND p.day BETWEEN f.period_start AND f.period_end)
    AND banks_synced_after(o, i)
    AND bank_line_can_auto_transfer(o) AND bank_line_can_auto_transfer(i)
    AND NOT EXISTS (
      SELECT 1 FROM bank_transactions t JOIN connected_banks tb ON tb.id = t.connected_bank_id
      WHERE t.restaurant_id = p_restaurant_id AND t.id NOT IN (o.id, i.id) AND t.excluded_reason IS NULL
        AND t.amount IN (o.amount, i.amount)
        AND t.transaction_date BETWEEN o.transaction_date - interval '7 days' AND o.transaction_date + interval '7 days'
        AND lower(t.currency) = lower(o.currency)
        AND (
          -- A line that names a transfer can be the true other side, also when it
          -- has a category. A line in a complete pair cannot.
          (t.transfer_pair_id IS NULL AND bank_text_names_transfer(t.description)
            AND abs(bank_txn_entry_day(t.transaction_date, r.timezone) - p.day) <= 5
            AND ((t.amount = i.amount AND tb.ledger_account_id IS DISTINCT FROM ob.ledger_account_id)
              OR (t.amount = o.amount AND tb.ledger_account_id IS DISTINCT FROM ib.ledger_account_id)))
          -- Some banks send two copies of one payment. A second line of the same
          -- account, amount and day can be a copy, also of a recorded transfer.
          OR (bank_txn_entry_day(t.transaction_date, r.timezone) = p.day
            AND ((t.amount = o.amount AND tb.ledger_account_id = ob.ledger_account_id)
              OR (t.amount = i.amount AND tb.ledger_account_id = ib.ledger_account_id)))))
    -- An open expense that fits exactly is also a possible match.
    AND NOT EXISTS (SELECT 1 FROM bank_open_expense_matches(p_restaurant_id) e WHERE e.line_id = o.id AND e.is_exact)
  ORDER BY p.day, p.outflow_id;
$$;

-- ---------------------------------------------------------------------------
-- 3. The job
-- ---------------------------------------------------------------------------

-- 'rule' is the source of a posting that no person accepted. A request with a
-- user cannot use it.
CREATE OR REPLACE FUNCTION public.assert_accept_source(p_source text)
RETURNS void LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_source = 'rule' AND auth.uid() IS NULL THEN
    RETURN;
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('user', 'connector', 'ai') THEN
    RAISE EXCEPTION 'p_source must be user, connector or ai' USING ERRCODE = '22023';
  END IF;
END $$;

-- One posted proposal for a line of a recorded transfer. The list shows it, and
-- both undo functions close it.
CREATE FUNCTION public.add_auto_transfer_proposal(p_line_id uuid, p_other_id uuid)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  UPDATE bank_transaction_proposals
  SET status = CASE status WHEN 'posted' THEN 'undone' ELSE 'superseded' END, decided_at = now()
  WHERE transaction_id = p_line_id AND status IN ('pending', 'posted');
  INSERT INTO bank_transaction_proposals (
    restaurant_id, transaction_id, source, action, candidate_id, candidate_kind, confidence, reason,
    fingerprint, candidate_fingerprint, vendor_key, direction, status, prior, decided_at)
  SELECT t.restaurant_id, t.id, 'transfer', 'transfer', o.id, 'auto_transfer', 'high',
         'The two accounts have the same amount on the same day, and both bank texts name a transfer.',
         bank_txn_fingerprint(t), bank_txn_fingerprint(o), bank_vendor_key(t.merchant_name, t.description),
         CASE WHEN t.amount > 0 THEN 'credit' ELSE 'debit' END, 'posted', bank_txn_state(t), now()
  FROM bank_transactions t JOIN bank_transactions o ON o.id = p_other_id
  WHERE t.id = p_line_id
  RETURNING id;
$$;

-- One bounded run for one restaurant. A second run at the same time records
-- nothing, because the first one has the transfer lock.
CREATE FUNCTION public.record_clear_bank_transfers(p_restaurant_id uuid, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET lock_timeout TO '5s' SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_mode      text;
  v_total     integer := 0;
  v_ids       uuid[];
  v_locked    uuid[];
  v_pair      record;
  v_row       uuid;
  v_proposals uuid[];
  v_result    jsonb;
  v_done      integer := 0;
  v_failed    integer := 0;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'p_limit must be from 1 to 200' USING ERRCODE = '22023';
  END IF;
  -- The job does not wait for a person. The next run tries again.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ledger_transfer:' || p_restaurant_id, 0)) THEN
    RETURN jsonb_build_object('action', 'busy', 'recorded', 0, 'failed', 0, 'waiting', 0);
  END IF;
  -- Read the mode and the setting after the lock. set_auto_transfer_setting
  -- takes the same lock, so no pair follows its commit.
  v_mode := feature_release_mode('auto_bank_transfers', p_restaurant_id);
  IF v_mode = 'off' THEN
    RETURN jsonb_build_object('action', 'off', 'recorded', 0, 'failed', 0, 'waiting', 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM bank_automation_settings
                 WHERE restaurant_id = p_restaurant_id AND NOT record_clear_transfers) THEN
    WITH clear AS MATERIALIZED (
      SELECT c.outflow_id, c.inflow_id, row_number() OVER (ORDER BY c.entry_day, c.outflow_id) AS place
      FROM clear_bank_transfers(p_restaurant_id, v_mode) c)
    SELECT count(*), array_agg(outflow_id) FILTER (WHERE place <= p_limit)
                  || array_agg(inflow_id) FILTER (WHERE place <= p_limit)
      INTO v_total, v_ids FROM clear;
  END IF;

  IF v_total > 0 THEN
    -- Lock the whole batch before the first post. A lock between two posts can
    -- deadlock with the sync. A row that a different writer has waits.
    SELECT COALESCE(array_agg(l.id), '{}') INTO v_locked FROM (
      SELECT id FROM bank_transactions WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE SKIP LOCKED) l;
    IF v_mode = 'on' THEN
      -- The sync changes a proposal before it locks an account. Use the same order.
      PERFORM 1 FROM bank_transaction_proposals
      WHERE transaction_id = ANY (v_locked) AND status IN ('pending', 'posted') ORDER BY id FOR UPDATE;
      -- Each post locks its two accounts. Lock the accounts of the batch in id
      -- order first, or two pairs can deadlock with a different post. The
      -- period lock comes before the accounts, as in the kernel.
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('ledger_period:' || p_restaurant_id, 0));
      PERFORM 1 FROM chart_of_accounts WHERE id IN (
        SELECT b.ledger_account_id FROM bank_transactions t JOIN connected_banks b ON b.id = t.connected_bank_id
        WHERE t.id = ANY (v_locked)) ORDER BY id FOR NO KEY UPDATE;
    END IF;
    FOR v_pair IN
      -- The lines can be different after the locks, so find the pairs again.
      SELECT c.outflow_id, c.inflow_id, c.entry_day, c.amount FROM clear_bank_transfers(p_restaurant_id, v_mode, v_locked) c
    LOOP
      BEGIN
        INSERT INTO auto_bank_transfers (restaurant_id, outflow_id, inflow_id, mode, amount, entry_day)
        VALUES (p_restaurant_id, v_pair.outflow_id, v_pair.inflow_id, v_mode, v_pair.amount, v_pair.entry_day)
        RETURNING id INTO v_row;
        IF v_mode = 'on' THEN
          v_proposals := ARRAY[add_auto_transfer_proposal(v_pair.outflow_id, v_pair.inflow_id),
                               add_auto_transfer_proposal(v_pair.inflow_id, v_pair.outflow_id)];
          v_result := accept_bank_transfer(v_pair.outflow_id, v_pair.inflow_id, 'rule');
          IF v_result->>'action' IS DISTINCT FROM 'posted' THEN
            RAISE EXCEPTION 'The transfer did not post: %', v_result->>'action' USING ERRCODE = 'LG042';
          END IF;
          PERFORM record_proposal_entry(p, (v_result->>'journal_entry_id')::uuid) FROM unnest(v_proposals) p;
          UPDATE auto_bank_transfers SET journal_entry_id = (v_result->>'journal_entry_id')::uuid WHERE id = v_row;
        END IF;
        v_done := v_done + 1;
      EXCEPTION WHEN OTHERS THEN
        -- Only this pair rolls back. The next run tries it again.
        v_failed := v_failed + 1;
        RAISE WARNING 'The transfer of the lines % and % was not recorded: %', v_pair.outflow_id, v_pair.inflow_id, SQLERRM;
      END;
    END LOOP;
  END IF;

  INSERT INTO auto_bank_transfer_runs AS r (restaurant_id, last_run_at, waiting_since)
  VALUES (p_restaurant_id, now(), CASE WHEN v_total > 0 AND v_done = 0 THEN now() END)
  ON CONFLICT (restaurant_id) DO UPDATE
  SET last_run_at = EXCLUDED.last_run_at,
      waiting_since = CASE WHEN EXCLUDED.waiting_since IS NOT NULL THEN COALESCE(r.waiting_since, EXCLUDED.waiting_since) END;
  RETURN jsonb_build_object('action', v_mode, 'recorded', v_done, 'failed', v_failed, 'waiting', v_total - v_done);
END $$;

-- The restaurants that the job reads: in the release, with two linked accounts.
CREATE FUNCTION public.auto_bank_transfer_restaurants()
RETURNS TABLE (restaurant_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT b.restaurant_id FROM connected_banks b
  WHERE b.ledger_account_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM feature_releases f WHERE f.feature_key = 'auto_bank_transfers' AND f.mode <> 'off')
  GROUP BY b.restaurant_id
  HAVING count(DISTINCT b.ledger_account_id) >= 2
     AND feature_release_mode('auto_bank_transfers', b.restaurant_id) <> 'off';
$$;

-- The cron job. It commits after each restaurant, so the locks are short. A
-- procedure that commits cannot have SECURITY DEFINER or SET, so each name has
-- its schema. The oldest run is first, so the time limit stops no restaurant.
CREATE PROCEDURE public.run_auto_bank_transfers()
LANGUAGE plpgsql AS $$
DECLARE
  v_start timestamptz := clock_timestamp();
  v_id    uuid;
BEGIN
  FOR v_id IN
    SELECT s.restaurant_id FROM public.auto_bank_transfer_restaurants() s
    LEFT JOIN public.auto_bank_transfer_runs r ON r.restaurant_id = s.restaurant_id
    ORDER BY r.last_run_at NULLS FIRST, s.restaurant_id
  LOOP
    EXIT WHEN clock_timestamp() - v_start > interval '60 seconds';
    BEGIN
      PERFORM public.record_clear_bank_transfers(v_id);
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE WARNING 'Automatic transfers failed for restaurant %: %', v_id, SQLERRM;
      -- The error deleted the result of the run. Keep the failure for the health check.
      INSERT INTO public.auto_bank_transfer_runs AS r (restaurant_id, last_run_at, waiting_since)
      VALUES (v_id, pg_catalog.now(), pg_catalog.now())
      ON CONFLICT (restaurant_id) DO UPDATE
      SET last_run_at = EXCLUDED.last_run_at, waiting_since = COALESCE(r.waiting_since, EXCLUDED.waiting_since);
    END;
    COMMIT;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. The setting
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_auto_transfer_setting(p_restaurant_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  RETURN jsonb_build_object(
    'is_released', feature_release_mode('auto_bank_transfers', p_restaurant_id) = 'on',
    'is_enabled', COALESCE((SELECT record_clear_transfers FROM bank_automation_settings
                            WHERE restaurant_id = p_restaurant_id), true));
END $$;

-- It waits for a run in progress. After its commit, no run records a pair.
CREATE FUNCTION public.set_auto_transfer_setting(p_restaurant_id uuid, p_enabled boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM assert_rule_editor(p_restaurant_id);
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'p_enabled must be true or false' USING ERRCODE = '22023';
  END IF;
  PERFORM ledger_lock_transfers(p_restaurant_id);
  INSERT INTO bank_automation_settings (restaurant_id, record_clear_transfers, updated_by)
  VALUES (p_restaurant_id, p_enabled, auth.uid())
  ON CONFLICT (restaurant_id) DO UPDATE
  SET record_clear_transfers = EXCLUDED.record_clear_transfers, updated_by = EXCLUDED.updated_by, updated_at = now();
  RETURN get_auto_transfer_setting(p_restaurant_id);
END $$;

-- ---------------------------------------------------------------------------
-- 5. Health and gate
-- ---------------------------------------------------------------------------

-- False when the cron job does not run for 20 minutes, or when the runs of a
-- restaurant fail or record none of its clear pairs for 10 minutes. The first
-- run after a mode change has 20 minutes.
CREATE FUNCTION public.auto_bank_transfers_health(p_now timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH scope AS (
    SELECT s.restaurant_id, r.last_run_at, r.waiting_since,
           (SELECT max(f.updated_at) FROM feature_releases f WHERE f.feature_key = 'auto_bank_transfers'
              AND (f.restaurant_id = s.restaurant_id OR f.restaurant_id IS NULL)) AS released_at
    FROM auto_bank_transfer_restaurants() s
    LEFT JOIN auto_bank_transfer_runs r ON r.restaurant_id = s.restaurant_id)
  SELECT NOT EXISTS (
    SELECT 1 FROM scope
    -- An old failure from before a new release does not count.
    WHERE greatest(waiting_since, released_at) < p_now - interval '10 minutes' AND waiting_since IS NOT NULL
       OR last_run_at < p_now - interval '20 minutes' AND released_at < p_now - interval '20 minutes')
    -- A restaurant that links its second account has no run yet. Thus read the newest run of all.
    AND NOT COALESCE((SELECT bool_and(last_run_at IS NULL) AND max(released_at) < p_now - interval '20 minutes' FROM scope), false);
$$;

-- The counts for a release gate, with the fields of punch_reminders_gate_report.
CREATE FUNCTION public.auto_bank_transfers_gate_report(
  p_window_start timestamptz, p_window_end timestamptz, p_restaurant_id uuid, p_mode text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH params AS (
    -- The output shows whole seconds. Thus the window has whole seconds too.
    SELECT date_trunc('second', p_window_start) AS window_start, date_trunc('second', p_window_end) AS window_end
  ), record AS (
    SELECT a.*, o AS o_line, i AS i_line, o.id IS NULL OR i.id IS NULL AS is_deleted,
           (SELECT count(*) FROM ledger_bank_line_entries(a.restaurant_id, o.id, o.transfer_pair_id)) AS o_entries,
           (SELECT count(*) FROM ledger_bank_line_entries(a.restaurant_id, i.id, i.transfer_pair_id)) AS i_entries,
           o.is_transfer AND i.is_transfer AND o.transfer_pair_id = i.id AND i.transfer_pair_id = o.id AS is_pair
    FROM params w
    JOIN auto_bank_transfers a ON a.created_at >= w.window_start AND a.created_at < w.window_end AND a.mode = p_mode
     AND (p_restaurant_id IS NULL OR a.restaurant_id = p_restaurant_id)
    LEFT JOIN bank_transactions o ON o.id = a.outflow_id
    LEFT JOIN bank_transactions i ON i.id = a.inflow_id
  ), verdict AS (
    SELECT r.*, CASE
      WHEN r.is_deleted THEN 'wrong'  -- Only a person deletes a line.
      WHEN r.o_entries > 1 OR r.i_entries > 1 THEN 'wrong'
      WHEN COALESCE(r.is_pair, false) THEN CASE WHEN r.o_entries = 1 AND r.i_entries = 1 THEN 'correct' ELSE 'wrong' END
      -- A cancel of the bank after the record is not an error of the job.
      WHEN 'void' IN ((r.o_line).status::text, (r.i_line).status::text)
        OR bank_feed_void_reason() IN (COALESCE((r.o_line).excluded_reason, ''), COALESCE((r.i_line).excluded_reason, ''))
        OR EXISTS (SELECT 1 FROM bank_feed_changes c
                   WHERE c.bank_transaction_id IN (r.outflow_id, r.inflow_id) AND c.new_status = 'void') THEN 'not_known'
      WHEN r.mode = 'on' THEN 'wrong'  -- A person undid the transfer.
      -- In the mode record, a person did something else with a line.
      WHEN EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id IN (r.outflow_id, r.inflow_id)
                     AND (t.is_categorized OR t.is_split OR t.excluded_reason IS NOT NULL
                       OR (t.is_transfer AND NOT t.transfer_check_pending))) THEN 'wrong'
      ELSE 'not_known' END AS verdict
    FROM record r)
  SELECT jsonb_build_object(
    'mode', p_mode, 'restaurant_id', p_restaurant_id,
    'window_start', to_char(w.window_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'window_end', to_char(w.window_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'records', (SELECT count(*) FROM verdict),
    'wrong', (SELECT count(*) FROM verdict v WHERE v.verdict = 'wrong'),
    'not_known', (SELECT count(*) FROM verdict v WHERE v.verdict = 'not_known'),
    'no_channel', 0,
    'sent', (SELECT count(*) FROM verdict v WHERE v.journal_entry_id IS NOT NULL),
    'max_rows_in_run', COALESCE((SELECT max(x.n) FROM (
      SELECT count(*) AS n FROM verdict v GROUP BY v.restaurant_id, v.created_at) x), 0))
  FROM params w;
$$;

-- ---------------------------------------------------------------------------
-- 6. Rights and the cron job
-- ---------------------------------------------------------------------------

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
             'bank_transactions_mark_undone_transfer', 'bank_text_names_transfer', 'bank_line_can_auto_transfer', 'banks_synced_after', 'clear_bank_transfers',
             'add_auto_transfer_proposal', 'record_clear_bank_transfers', 'auto_bank_transfer_restaurants',
             'run_auto_bank_transfers', 'auto_bank_transfers_health', 'auto_bank_transfers_gate_report')
  LOOP
    EXECUTE format('REVOKE ALL ON ROUTINE %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO service_role', f);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.get_auto_transfer_setting(uuid), public.set_auto_transfer_setting(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_auto_transfer_setting(uuid), public.set_auto_transfer_setting(uuid, boolean)
  TO authenticated, service_role;

SELECT cron.schedule('auto-bank-transfers', '4-59/5 * * * *', 'CALL public.run_auto_bank_transfers()');
