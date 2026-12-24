-- Transfers between two bank accounts.
-- Design: docs/accounting/packages/04-bank-accounts.md.
-- Model: specs/tla/ledger-bank-transfers/LedgerBankTransfers.tla.
--
-- Lock order: the transfer lock, the bank rows by id, then the kernel locks.
-- mark_as_transfer, post_bank_transaction_entry and
-- reverse_bank_transaction_entries are in the migrations of package 1.

CREATE INDEX idx_bank_transactions_open_transfer
  ON public.bank_transactions (transfer_counter_bank_id, amount)
  WHERE is_transfer AND transfer_pair_id IS NULL AND transfer_counter_bank_id IS NOT NULL;

-- Each function that ends a transfer sets is_transfer = false. The waiting
-- account and the open check must not stay behind.
CREATE FUNCTION public.bank_transactions_clear_transfer_state()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT NEW.is_transfer THEN
    NEW.transfer_counter_bank_id := NULL;
  END IF;
  NEW.transfer_check_pending := false;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_transactions_clear_transfer_state
  BEFORE UPDATE ON public.bank_transactions
  FOR EACH ROW WHEN ((NOT NEW.is_transfer AND (NEW.transfer_counter_bank_id IS NOT NULL OR NEW.transfer_check_pending))
                  OR (NEW.is_categorized AND NEW.transfer_check_pending))
  EXECUTE FUNCTION public.bank_transactions_clear_transfer_state();

-- Clients can update bank_transactions directly. These columns decide the
-- ledger entry, so only the database functions change them. A client can still
-- add an open line (the statement import) and change the notes, the payee, the
-- suggestion and the links to documents.
CREATE FUNCTION public.bank_transactions_guard_client_writes()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Use the banking functions for this change' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_transactions_guard_client_update
  BEFORE UPDATE ON public.bank_transactions
  FOR EACH ROW WHEN (
    (NEW.id, NEW.statement_upload_id, NEW.restaurant_id, NEW.connected_bank_id, NEW.amount, NEW.currency, NEW.transaction_date,
     NEW.category_id, NEW.is_categorized, NEW.is_split, NEW.is_transfer, NEW.excluded_reason,
     NEW.transfer_pair_id, NEW.transfer_counter_bank_id, NEW.transfer_check_pending)
    IS DISTINCT FROM
    (OLD.id, OLD.statement_upload_id, OLD.restaurant_id, OLD.connected_bank_id, OLD.amount, OLD.currency, OLD.transaction_date,
     OLD.category_id, OLD.is_categorized, OLD.is_split, OLD.is_transfer, OLD.excluded_reason,
     OLD.transfer_pair_id, OLD.transfer_counter_bank_id, OLD.transfer_check_pending))
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();
CREATE TRIGGER bank_transactions_guard_client_insert
  BEFORE INSERT ON public.bank_transactions
  FOR EACH ROW WHEN (NEW.category_id IS NOT NULL OR NEW.is_categorized OR NEW.is_split OR NEW.is_transfer
                     OR NEW.excluded_reason IS NOT NULL OR NEW.transfer_pair_id IS NOT NULL
                     OR NEW.transfer_counter_bank_id IS NOT NULL OR NEW.transfer_check_pending)
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();
-- The prefix of this id shows a row that holds more than one account.
CREATE TRIGGER connected_banks_guard_client_update
  BEFORE UPDATE ON public.connected_banks
  FOR EACH ROW WHEN (NEW.stripe_financial_account_id IS DISTINCT FROM OLD.stripe_financial_account_id)
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();
-- No screen writes the split rows. split_bank_transaction does.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.bank_transaction_splits FROM anon, authenticated;

CREATE FUNCTION public.ledger_lock_transfers(p_restaurant_id uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('ledger_transfer:' || p_restaurant_id, 0));
$$;

-- Make two lines one pair. The caller holds the transfer lock and both rows.
CREATE FUNCTION public.join_bank_transfer(p_waiting_id uuid, p_other_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  UPDATE bank_transactions SET transfer_pair_id = p_other_id, updated_at = now() WHERE id = p_waiting_id;
  UPDATE bank_transactions
  SET is_transfer = true, transfer_pair_id = p_waiting_id, is_categorized = true,
      is_split = false, category_id = NULL, updated_at = now()
  WHERE id = p_other_id;
  DELETE FROM bank_transaction_splits WHERE transaction_id = p_other_id;
END $$;

-- The other line of a waiting transfer joins in the transaction of its
-- insert. No rule sees it with no category, so nothing counts it again.
--
-- The trigger never waits and never stops an import. The writer can hold rows
-- of an upsert, and a wait here can deadlock with a user. If a user has the
-- lock, or an error occurs, the line gets is_transfer with no entry, and
-- transfer_check_pending. The rules skip it. A job looks again each 5 minutes.
-- Two imports share the lock, so they do not stop each other.
-- A reconciled line, or a line that pays an expense, is not a transfer.
CREATE FUNCTION public.find_waiting_transfer(p_line public.bank_transactions, p_any_date boolean DEFAULT false)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH here AS MATERIALIZED (
    SELECT bank_rows_of_account(p_line.connected_bank_id) AS banks, r.timezone,
           bank_txn_entry_day(p_line.transaction_date, r.timezone) AS day
    FROM restaurants r WHERE r.id = p_line.restaurant_id)
  SELECT t.id
  FROM bank_transactions t CROSS JOIN here h
  WHERE t.restaurant_id = p_line.restaurant_id AND NOT p_line.is_reconciled
    AND NOT EXISTS (SELECT 1 FROM pending_outflows o WHERE o.linked_bank_transaction_id = p_line.id)
    AND t.is_transfer AND t.transfer_pair_id IS NULL AND t.transfer_counter_bank_id = ANY (h.banks)
    AND t.amount = -p_line.amount AND lower(t.currency) = lower(p_line.currency)
    AND (p_any_date OR h.day BETWEEN bank_txn_entry_day(t.transaction_date, h.timezone) - 5
                                 AND bank_txn_entry_day(t.transaction_date, h.timezone) + 30)
  ORDER BY t.transaction_date, t.id
  LIMIT 1;
$$;

CREATE FUNCTION public.join_waiting_transfer(p_line public.bank_transactions)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_waiting uuid;
BEGIN
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('ledger_transfer:' || p_line.restaurant_id, 0)) THEN
    RAISE EXCEPTION 'The transfer lock is busy' USING ERRCODE = 'lock_not_available';
  END IF;
  v_waiting := find_waiting_transfer(p_line);
  IF v_waiting IS NOT NULL THEN
    PERFORM 1 FROM bank_transactions WHERE id = v_waiting FOR UPDATE NOWAIT;
    -- A different insert can take the transfer before the row lock.
    v_waiting := find_waiting_transfer(p_line);
    PERFORM 1 FROM bank_transactions WHERE id = v_waiting FOR UPDATE NOWAIT;
  END IF;
  IF v_waiting IS NOT NULL THEN
    PERFORM join_bank_transfer(v_waiting, p_line.id);
    PERFORM log_ledger_event(p_line.restaurant_id, 'transfer_joined', 'bank_transaction', v_waiting,
      NULL, jsonb_build_object('other_side_id', p_line.id), NULL, 'system');
  END IF;
EXCEPTION WHEN OTHERS THEN
  BEGIN
    UPDATE bank_transactions SET is_transfer = true, transfer_check_pending = true WHERE id = p_line.id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'The bank line % has no transfer check: %', p_line.id, SQLERRM;
  END;
END $$;

-- Look again at each line that had no check. A line with no waiting transfer
-- returns to the review list, and the rules can use it. A mark that a person
-- set stays.
CREATE FUNCTION public.resolve_pending_transfer_checks(p_limit integer DEFAULT 1000)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_line  bank_transactions%ROWTYPE;
  v_count integer := 0;
BEGIN
  FOR v_line IN
    SELECT * FROM bank_transactions WHERE transfer_check_pending
    ORDER BY id LIMIT p_limit FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE bank_transactions
    SET is_transfer = false, transfer_check_pending = false, rules_evaluated_at = '-infinity'
    WHERE id = v_line.id;
    -- This sets the two marks again when the lock is still busy. The undo of an
    -- exclude does its own check.
    IF v_line.excluded_reason IS NULL AND v_line.amount <> 0 THEN
      PERFORM join_waiting_transfer(v_line);
    END IF;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;
CREATE INDEX idx_bank_transactions_transfer_check_pending
  ON public.bank_transactions (id) WHERE transfer_check_pending;
SELECT cron.schedule('resolve-pending-transfer-checks', '*/5 * * * *', 'SELECT public.resolve_pending_transfer_checks()');

-- A new link can show that a line and a waiting transfer use one account.
CREATE FUNCTION public.connected_banks_join_after_link()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_line bank_transactions%ROWTYPE;
BEGIN
  -- An insert that did not see the link must commit first.
  PERFORM ledger_lock_transfers(NEW.restaurant_id);
  -- The row lock reads the line again, so a line that a rule took is not here.
  FOR v_line IN
    SELECT t.* FROM bank_transactions t
    WHERE t.connected_bank_id = ANY (bank_rows_of_account(NEW.id))
      AND NOT t.is_categorized AND NOT t.is_transfer AND NOT t.is_split AND t.excluded_reason IS NULL AND t.amount <> 0
      AND find_waiting_transfer(t) IS NOT NULL
    ORDER BY t.id FOR UPDATE OF t
  LOOP
    PERFORM join_waiting_transfer(v_line);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER connected_banks_join_after_link
  AFTER UPDATE OF ledger_account_id ON public.connected_banks
  FOR EACH ROW WHEN (NEW.ledger_account_id IS NOT NULL AND NEW.ledger_account_id IS DISTINCT FROM OLD.ledger_account_id)
  EXECUTE FUNCTION public.connected_banks_join_after_link();

CREATE FUNCTION public.bank_transactions_join_transfer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM join_waiting_transfer(NEW);
  RETURN NULL;
END $$;
CREATE TRIGGER bank_transactions_join_transfer
  AFTER INSERT ON public.bank_transactions
  FOR EACH ROW WHEN (NOT NEW.is_transfer AND NOT NEW.is_categorized AND NOT NEW.is_split
                     AND NEW.excluded_reason IS NULL AND NEW.amount <> 0)
  EXECUTE FUNCTION public.bank_transactions_join_transfer();

-- A nested loop reads each pair of lines here, so the function does not permit it.
-- Two open lines with opposite amounts in two accounts, five days apart or
-- less. Each line is in one suggestion only: the nearest partner in both
-- directions.
CREATE FUNCTION public.suggest_bank_transfers(p_restaurant_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (outflow_id uuid, outflow_bank text, outflow_date date, outflow_description text,
               inflow_id uuid, inflow_bank text, inflow_date date, inflow_description text,
               amount numeric, days_apart integer, other_choices integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET enable_nestloop TO off SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_timezone text;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  SELECT timezone INTO v_timezone FROM restaurants WHERE id = p_restaurant_id;
  RETURN QUERY
  WITH open_lines AS MATERIALIZED (
    SELECT t.id, t.amount, lower(t.currency) AS currency, t.connected_bank_id, bank_row_label(b) AS bank_name, t.description,
           COALESCE(b.ledger_account_id, b.id) AS account_key,
           bank_txn_entry_day(t.transaction_date, v_timezone) AS entry_day
    FROM bank_transactions t
    JOIN connected_banks b ON b.id = t.connected_bank_id AND b.restaurant_id = p_restaurant_id
    WHERE t.restaurant_id = p_restaurant_id
      AND NOT t.is_categorized AND NOT t.is_split AND NOT t.is_reconciled
      AND t.excluded_reason IS NULL AND t.amount <> 0
  ), pairs AS (
    SELECT o.id AS o_id, o.bank_name AS o_bank, o.entry_day AS o_day, o.description AS o_text,
           i.id AS i_id, i.bank_name AS i_bank, i.entry_day AS i_day, i.description AS i_text,
           i.amount AS amt, abs(i.entry_day - o.entry_day) AS days
    FROM open_lines o
    JOIN open_lines i ON i.amount = -o.amount AND i.currency = o.currency AND i.account_key <> o.account_key
      AND i.entry_day BETWEEN o.entry_day - 5 AND o.entry_day + 5
    WHERE o.amount < 0
  ), ranked AS (
    SELECT p.*,
           row_number() OVER (PARTITION BY p.o_id ORDER BY p.days, p.i_day, p.i_id) AS o_rank,
           row_number() OVER (PARTITION BY p.i_id ORDER BY p.days, p.o_day, p.o_id) AS i_rank,
           (count(*) OVER (PARTITION BY p.o_id) + count(*) OVER (PARTITION BY p.i_id) - 2)::int AS others
    FROM pairs p
  )
  SELECT r.o_id, r.o_bank, r.o_day, r.o_text, r.i_id, r.i_bank, r.i_day, r.i_text, r.amt, r.days, r.others
  FROM ranked r
  WHERE r.o_rank = 1 AND r.i_rank = 1
  ORDER BY r.o_day DESC, r.o_id
  LIMIT p_limit;
END $$;

-- The transfers that wait for the other line. other_side_id is a line that
-- fits and did not join by itself, for example because it came late.
CREATE FUNCTION public.get_open_bank_transfers(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, bank_name text, other_bank_id uuid, other_bank_name text,
               entry_date date, description text, amount numeric, other_side_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT t.id, bank_row_label(b), c.id, bank_row_label(c),
         bank_txn_entry_day(t.transaction_date, r.timezone), t.description, t.amount,
         (SELECT o.id FROM bank_transactions o
          WHERE o.restaurant_id = p_restaurant_id AND o.connected_bank_id = ANY (bank_rows_of_account(t.transfer_counter_bank_id))
            AND o.amount = -t.amount AND lower(o.currency) = lower(t.currency)
            AND NOT (o.is_transfer AND o.is_categorized) AND NOT o.is_reconciled AND o.excluded_reason IS NULL
            AND o.transaction_date >= t.transaction_date - interval '6 days'
          ORDER BY o.is_categorized, o.transaction_date, o.id LIMIT 1)
  FROM bank_transactions t
  JOIN restaurants r ON r.id = t.restaurant_id
  JOIN connected_banks b ON b.id = t.connected_bank_id AND b.restaurant_id = p_restaurant_id
  JOIN connected_banks c ON c.id = t.transfer_counter_bank_id AND c.restaurant_id = p_restaurant_id
  WHERE t.restaurant_id = p_restaurant_id AND t.is_transfer AND t.transfer_pair_id IS NULL
  ORDER BY t.transaction_date, t.id
  LIMIT 200;
END $$;

-- Raise an error when a line cannot be in a transfer.
CREATE FUNCTION public.assert_line_can_transfer(p_line public.bank_transactions)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_line.excluded_reason IS NOT NULL THEN
    RAISE EXCEPTION 'This line is excluded. Undo the exclude first' USING ERRCODE = 'LG042';
  ELSIF p_line.is_reconciled THEN
    RAISE EXCEPTION 'This line is reconciled' USING ERRCODE = 'LG042';
  ELSIF p_line.amount = 0 THEN
    RAISE EXCEPTION 'A line of 0.00 cannot be a transfer' USING ERRCODE = 'LG042';
  ELSIF EXISTS (SELECT 1 FROM pending_outflows WHERE linked_bank_transaction_id = p_line.id
                   AND restaurant_id = p_line.restaurant_id) THEN
    RAISE EXCEPTION 'An expense is matched to this line. Undo the match first' USING ERRCODE = 'LG042';
  END IF;
END $$;

-- A person, the Claude connector, or an AI suggestion that a person accepted.
CREATE FUNCTION public.assert_accept_source(p_source text)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('user', 'connector', 'ai') THEN
    RAISE EXCEPTION 'p_source must be user, connector or ai' USING ERRCODE = '22023';
  END IF;
END $$;

-- A past card payment can have an expense category. Reverse that entry. The
-- caller refreshes the returned accounts one time, after its own post.
CREATE FUNCTION public.clear_bank_line_for_transfer(p_transaction_id uuid, p_source text DEFAULT 'user')
RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_accounts uuid[] := ledger_bank_line_accounts(ARRAY[p_transaction_id]);
BEGIN
  PERFORM ledger_reverse_bank_lines(ARRAY[p_transaction_id], 'The line is a transfer', p_source, true);
  DELETE FROM bank_transaction_splits WHERE transaction_id = p_transaction_id;
  UPDATE bank_transactions
  SET is_transfer = false, is_split = false, is_categorized = false, category_id = NULL, updated_at = now()
  WHERE id = p_transaction_id;
  RETURN v_accounts;
END $$;

-- The one entry of a transfer. It does not refresh the balances.
CREATE FUNCTION public.post_transfer_entry(
  p_restaurant_id uuid, p_day date, p_description text, p_amount numeric,
  p_in_account uuid, p_out_account uuid, p_reference_id uuid, p_source text DEFAULT 'user')
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT post_journal_entry(p_restaurant_id, p_day, p_description, jsonb_build_array(
    jsonb_build_object('account_id', p_in_account, 'debit', p_amount, 'credit', 0, 'description', 'Transfer in'),
    jsonb_build_object('account_id', p_out_account, 'debit', 0, 'credit', p_amount, 'description', 'Transfer out')),
    'bank_transfer', p_reference_id, p_source => p_source, p_skip_rebuild => true);
$$;

-- Post one entry for two lines and pair them. The caller holds the row locks,
-- reverses the earlier entries, and refreshes the balances. The later date is
-- the entry date.
CREATE FUNCTION public.record_transfer_pair(p_out_id uuid, p_in_id uuid, p_source text DEFAULT 'user')
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_entry uuid;
BEGIN
  SELECT post_transfer_entry(o.restaurant_id,
           greatest(bank_txn_entry_day(o.transaction_date, r.timezone), bank_txn_entry_day(i.transaction_date, r.timezone)),
           'Transfer between accounts', i.amount, ledger_account_for_bank(i.connected_bank_id),
           ledger_account_for_bank(o.connected_bank_id), o.id, p_source)
    INTO v_entry
  FROM bank_transactions o
  JOIN bank_transactions i ON i.id = p_in_id
  JOIN restaurants r ON r.id = o.restaurant_id
  WHERE o.id = p_out_id;
  UPDATE bank_transactions
  SET is_transfer = true, is_categorized = true, category_id = NULL, updated_at = now(),
      transfer_pair_id = CASE id WHEN p_out_id THEN p_in_id ELSE p_out_id END
  WHERE id IN (p_out_id, p_in_id);
  RETURN v_entry;
END $$;

-- Post a transfer from one line. The other line joins later and posts nothing.
CREATE FUNCTION public.create_one_sided_transfer(
  p_transaction_id uuid, p_counter_bank_id uuid, p_ignore_other_side boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_timezone   text;
  v_line       bank_transactions%ROWTYPE;
  v_day        date;
  v_own        uuid;
  v_other      uuid;
  v_other_line uuid;
  v_entry      uuid;
  v_accounts   uuid[];
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'LG042';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  PERFORM ledger_lock_transfers(v_restaurant);
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_transaction_id FOR UPDATE;

  IF v_line.is_transfer AND (v_line.transfer_pair_id IS NOT NULL OR v_line.transfer_counter_bank_id IS NOT NULL) THEN
    IF p_counter_bank_id = COALESCE(
         (SELECT connected_bank_id FROM bank_transactions WHERE id = v_line.transfer_pair_id),
         v_line.transfer_counter_bank_id) THEN
      RETURN jsonb_build_object('action', 'unchanged');
    END IF;
    RAISE EXCEPTION 'This line is already a transfer. Undo it first' USING ERRCODE = 'LG005';
  END IF;
  PERFORM assert_line_can_transfer(v_line);
  IF NOT EXISTS (SELECT 1 FROM connected_banks WHERE id = p_counter_bank_id AND restaurant_id = v_restaurant) THEN
    RAISE EXCEPTION 'Choose a bank account of this restaurant' USING ERRCODE = 'LG004';
  END IF;

  v_own := ledger_account_for_bank(v_line.connected_bank_id);
  v_other := ledger_account_for_bank(p_counter_bank_id);
  IF v_own = v_other THEN
    RAISE EXCEPTION 'Both bank accounts use the same ledger account. Link each bank account first' USING ERRCODE = 'LG004';
  END IF;

  SELECT timezone INTO v_timezone FROM restaurants WHERE id = v_restaurant;
  v_day := bank_txn_entry_day(v_line.transaction_date, v_timezone);

  -- The transfer lock stops an insert of the other line until this commit.
  IF NOT p_ignore_other_side THEN
    SELECT t.id INTO v_other_line
    FROM bank_transactions t
    WHERE t.restaurant_id = v_restaurant AND t.connected_bank_id = ANY (bank_rows_of_account(p_counter_bank_id))
      AND t.amount = -v_line.amount AND lower(t.currency) = lower(v_line.currency) AND t.excluded_reason IS NULL
      AND CASE WHEN t.is_transfer AND t.is_categorized
        -- A transfer that waits for this account is the other side at any date.
        THEN t.transfer_pair_id IS NULL
         AND t.transfer_counter_bank_id = ANY (bank_rows_of_account(v_line.connected_bank_id))
        ELSE bank_txn_entry_day(t.transaction_date, v_timezone) BETWEEN v_day - 5 AND v_day + 30 END
    ORDER BY (t.is_transfer AND t.is_categorized) DESC, abs(bank_txn_entry_day(t.transaction_date, v_timezone) - v_day), t.id
    LIMIT 1;
    IF v_other_line IS NOT NULL THEN
      RETURN jsonb_build_object('action', 'other_side_exists', 'other_side_id', v_other_line);
    END IF;
  END IF;

  v_accounts := clear_bank_line_for_transfer(v_line.id);
  v_entry := post_transfer_entry(v_restaurant, v_day, 'Transfer: ' || v_line.description, abs(v_line.amount),
    CASE WHEN v_line.amount > 0 THEN v_own ELSE v_other END,
    CASE WHEN v_line.amount > 0 THEN v_other ELSE v_own END, v_line.id);
  PERFORM ledger_refresh_balances(v_accounts || v_own || v_other);

  UPDATE bank_transactions
  SET is_transfer = true, transfer_counter_bank_id = p_counter_bank_id, transfer_pair_id = NULL,
      is_categorized = true, updated_at = now()
  WHERE id = v_line.id;
  RETURN jsonb_build_object('action', 'posted', 'journal_entry_id', v_entry);
END $$;

-- Accept two lines as one transfer. If one line already waits for the other
-- account, the second line joins and posts nothing.
CREATE FUNCTION public.accept_bank_transfer(p_transaction_id_1 uuid, p_transaction_id_2 uuid, p_source text DEFAULT 'user')
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_a          bank_transactions%ROWTYPE;
  v_b          bank_transactions%ROWTYPE;
  v_swap       bank_transactions%ROWTYPE;
  v_accounts   uuid[];
  v_entry      uuid;
BEGIN
  PERFORM assert_accept_source(p_source);
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id_1;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'LG042';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  PERFORM ledger_lock_transfers(v_restaurant);
  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id_1, p_transaction_id_2]);
  SELECT * INTO v_a FROM bank_transactions WHERE id = p_transaction_id_1;
  SELECT * INTO v_b FROM bank_transactions WHERE id = p_transaction_id_2 AND restaurant_id = v_restaurant;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'LG042';
  END IF;

  IF v_a.is_transfer AND v_a.transfer_pair_id = v_b.id AND v_b.transfer_pair_id = v_a.id THEN
    RETURN jsonb_build_object('action', 'unchanged');
  END IF;
  IF (v_a.is_transfer AND v_a.transfer_pair_id IS NOT NULL)
     OR (v_b.is_transfer AND v_b.transfer_pair_id IS NOT NULL) THEN
    RAISE EXCEPTION 'One line is already in a different transfer. Undo it first' USING ERRCODE = 'LG005';
  END IF;
  IF v_a.amount <> -v_b.amount THEN
    RAISE EXCEPTION 'The two amounts must be opposite' USING ERRCODE = 'LG042';
  END IF;
  IF lower(v_a.currency) <> lower(v_b.currency) THEN
    RAISE EXCEPTION 'The two lines have different currencies' USING ERRCODE = 'LG042';
  END IF;
  PERFORM assert_line_can_transfer(v_a);
  PERFORM assert_line_can_transfer(v_b);
  IF ledger_account_for_bank(v_a.connected_bank_id) = ledger_account_for_bank(v_b.connected_bank_id) THEN
    RAISE EXCEPTION 'Both bank accounts use the same ledger account. Link each bank account first' USING ERRCODE = 'LG004';
  END IF;

  -- Put the line that waits in v_a.
  IF v_b.is_transfer AND v_b.transfer_counter_bank_id = ANY (bank_rows_of_account(v_a.connected_bank_id)) THEN
    v_swap := v_a; v_a := v_b; v_b := v_swap;
  END IF;
  IF v_a.is_transfer AND v_a.transfer_counter_bank_id = ANY (bank_rows_of_account(v_b.connected_bank_id)) AND NOT
     (v_b.is_transfer AND v_b.transfer_counter_bank_id IS NOT NULL) THEN
    PERFORM ledger_refresh_balances(clear_bank_line_for_transfer(v_b.id, p_source));
    PERFORM join_bank_transfer(v_a.id, v_b.id);
    PERFORM log_ledger_event(v_restaurant, 'transfer_joined', 'bank_transaction', v_a.id,
      NULL, jsonb_build_object('other_side_id', v_b.id), NULL, p_source);
    RETURN jsonb_build_object('action', 'joined');
  END IF;

  IF (v_a.is_transfer AND v_a.transfer_counter_bank_id IS NOT NULL)
     OR (v_b.is_transfer AND v_b.transfer_counter_bank_id IS NOT NULL) THEN
    RAISE EXCEPTION 'One line is already a transfer to a different account. Undo it first' USING ERRCODE = 'LG005';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES (v_a.id, v_a.transfer_pair_id), (v_b.id, v_b.transfer_pair_id)) l(id, pair_id)
    CROSS JOIN LATERAL ledger_bank_line_entries(v_restaurant, l.id, l.pair_id) e
    WHERE e.reference_type = 'bank_transfer') THEN
    RAISE EXCEPTION 'One line is already part of a transfer. Undo it first' USING ERRCODE = 'LG042';
  END IF;
  v_accounts := clear_bank_line_for_transfer(v_a.id, p_source) || clear_bank_line_for_transfer(v_b.id, p_source)
    || ledger_account_for_bank(v_a.connected_bank_id) || ledger_account_for_bank(v_b.connected_bank_id);
  v_entry := record_transfer_pair(CASE WHEN v_a.amount < 0 THEN v_a.id ELSE v_b.id END,
                                  CASE WHEN v_a.amount < 0 THEN v_b.id ELSE v_a.id END, p_source);
  PERFORM ledger_refresh_balances(v_accounts);
  RETURN jsonb_build_object('action', 'posted', 'journal_entry_id', v_entry);
END $$;

-- End a transfer. Each line returns to the review list.
CREATE FUNCTION public.undo_bank_transfer(
  p_transaction_id uuid, p_reason text, p_reversal_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_line       bank_transactions%ROWTYPE;
  v_entry      record;
  v_reversed   boolean := false;
  v_accounts   uuid[];
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'LG042';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  PERFORM ledger_lock_transfers(v_restaurant);
  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id]);
  SELECT * INTO v_line FROM bank_transactions WHERE id = p_transaction_id;
  IF NOT v_line.is_transfer THEN
    RETURN jsonb_build_object('action', 'unchanged');
  END IF;
  IF EXISTS (SELECT 1 FROM bank_transactions
             WHERE id IN (v_line.id, v_line.transfer_pair_id) AND restaurant_id = v_restaurant AND is_reconciled) THEN
    RAISE EXCEPTION 'A line of this transfer is reconciled' USING ERRCODE = 'LG042';
  END IF;

  v_accounts := ledger_bank_line_accounts(ARRAY[v_line.id]);
  FOR v_entry IN
    SELECT e.entry_id FROM ledger_bank_line_entries(v_restaurant, v_line.id, v_line.transfer_pair_id) e
    WHERE e.reference_type = 'bank_transfer'
  LOOP
    PERFORM reverse_journal_entry(v_entry.entry_id, COALESCE(NULLIF(btrim(p_reason), ''), 'Undo of a transfer'), p_reversal_date, 'user', true);
    v_reversed := true;
  END LOOP;
  PERFORM ledger_refresh_balances(v_accounts);
  IF NOT v_reversed THEN
    -- An older action set only the flag. Keep the category and its entry.
    UPDATE bank_transactions
    SET is_transfer = false, transfer_pair_id = NULL, transfer_counter_bank_id = NULL, updated_at = now()
    WHERE id = v_line.id;
    RETURN jsonb_build_object('action', 'undone');
  END IF;
  UPDATE bank_transactions
  SET is_transfer = false, transfer_pair_id = NULL, transfer_counter_bank_id = NULL,
      is_categorized = false, category_id = NULL, updated_at = now()
  WHERE id IN (v_line.id, v_line.transfer_pair_id) AND restaurant_id = v_restaurant;
  RETURN jsonb_build_object('action', 'undone');
END $$;

REVOKE ALL ON FUNCTION public.ledger_lock_transfers(uuid), public.join_bank_transfer(uuid, uuid),
  public.clear_bank_line_for_transfer(uuid, text), public.assert_accept_source(text),
  public.record_transfer_pair(uuid, uuid, text), public.join_waiting_transfer(public.bank_transactions),
  public.assert_line_can_transfer(public.bank_transactions), public.bank_transactions_join_transfer(),
  public.bank_transactions_clear_transfer_state(), public.bank_transactions_guard_client_writes(),
  public.find_waiting_transfer(public.bank_transactions, boolean), public.resolve_pending_transfer_checks(integer),
  public.connected_banks_join_after_link(),
  public.post_transfer_entry(uuid, date, text, numeric, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('suggest_bank_transfers', 'get_open_bank_transfers', 'create_one_sided_transfer',
                               'accept_bank_transfer', 'undo_bank_transfer')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;

-- accept_bank_transfer checks the currency and the matched expenses, and it
-- takes the transfer lock. Clients use only that function.
REVOKE ALL ON FUNCTION public.mark_as_transfer(uuid, uuid) FROM PUBLIC, anon, authenticated;
