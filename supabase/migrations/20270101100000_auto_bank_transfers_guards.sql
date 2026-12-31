-- Four changes to the job for clear bank transfers (feature key auto_bank_transfers).
-- This migration changes no row and no release mode.
--   1. The search of the job is fast when many lines have one amount.
--   2. A pair does not wait for a file account.
--   3. A client cannot write the two sync times of a bank.
--   4. A client cannot write the text or the two marks of a bank line that the job reads.

-- ---------------------------------------------------------------------------
-- 1. The search
-- ---------------------------------------------------------------------------

-- The pairs of suggest_bank_transfers with other_choices = 0 and days_apart = 0.
-- That function joins each outflow with each equal inflow, which is slow for many
-- equal lines. This one counts the possible matches of each line first, and it
-- joins only lines with one match. A test compares the two results. The caller
-- checks the access.
CREATE FUNCTION public.single_bank_transfer_pairs(p_restaurant_id uuid)
RETURNS TABLE (outflow_id uuid, inflow_id uuid, entry_day date, amount numeric, outflow_description text, inflow_description text)
LANGUAGE sql STABLE SECURITY DEFINER SET enable_nestloop TO off SET search_path TO 'public', 'pg_temp' AS $$
  WITH open_lines AS (
    SELECT t.id, t.amount, lower(t.currency) AS currency, t.description,
           COALESCE(b.ledger_account_id, b.id) AS account_key,
           bank_txn_entry_day(t.transaction_date, r.timezone) AS entry_day
    FROM bank_transactions t
    JOIN connected_banks b ON b.id = t.connected_bank_id AND b.restaurant_id = p_restaurant_id
    JOIN restaurants r ON r.id = p_restaurant_id
    WHERE t.restaurant_id = p_restaurant_id
      AND NOT t.is_categorized AND NOT t.is_split AND NOT t.is_reconciled
      AND t.excluded_reason IS NULL AND t.amount <> 0
  ), numbered AS (
    SELECT l.*, l.entry_day - '2000-01-01'::date AS day_number FROM open_lines l
  ), counted AS (
    -- The opposite lines of all accounts, minus those of the same account.
    SELECT n.*,
           CASE WHEN n.amount < 0
             THEN count(*) FILTER (WHERE n.amount > 0) OVER near - count(*) FILTER (WHERE n.amount > 0) OVER near_same_account
             ELSE count(*) FILTER (WHERE n.amount < 0) OVER near - count(*) FILTER (WHERE n.amount < 0) OVER near_same_account
           END AS matches
    FROM numbered n
    WINDOW near AS (PARTITION BY n.currency, abs(n.amount) ORDER BY n.day_number RANGE BETWEEN 5 PRECEDING AND 5 FOLLOWING),
           near_same_account AS (PARTITION BY n.currency, abs(n.amount), n.account_key ORDER BY n.day_number RANGE BETWEEN 5 PRECEDING AND 5 FOLLOWING)
  ), single AS MATERIALIZED (
    SELECT * FROM counted WHERE matches = 1
  )
  SELECT o.id, i.id, o.entry_day, i.amount, o.description, i.description
  FROM single o
  JOIN single i ON i.amount = -o.amount AND i.currency = o.currency AND i.entry_day = o.entry_day AND i.account_key <> o.account_key
  WHERE o.amount < 0;
$$;
REVOKE ALL ON FUNCTION public.single_bank_transfer_pairs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.single_bank_transfer_pairs(uuid) TO service_role;

-- The change from 20261231020000: the pairs come from single_bank_transfer_pairs.
CREATE OR REPLACE FUNCTION public.clear_bank_transfers(p_restaurant_id uuid, p_mode text, p_line_ids uuid[] DEFAULT NULL)
RETURNS TABLE (outflow_id uuid, inflow_id uuid, entry_day date, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH pairs AS MATERIALIZED (
    SELECT s.outflow_id, s.inflow_id, s.entry_day AS day, s.amount
    FROM single_bank_transfer_pairs(p_restaurant_id) s
    WHERE bank_text_names_transfer(s.outflow_description) AND bank_text_names_transfer(s.inflow_description)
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
-- 2. The file accounts
-- ---------------------------------------------------------------------------

-- The change from 20261231020000: the app gives a file account an id that starts
-- with csv_import. Before, only manual did not wait.
CREATE OR REPLACE FUNCTION public.banks_synced_after(p_out public.bank_transactions, p_in public.bank_transactions)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT greatest(p_out.created_at, p_in.created_at) < now() - interval '12 hours' OR NOT EXISTS (
    SELECT 1 FROM connected_banks b
    WHERE b.restaurant_id = p_out.restaurant_id AND b.status <> 'disconnected'
      AND b.stripe_financial_account_id !~ '^(manual|csv_import)'
      AND NOT COALESCE(CASE b.id
        WHEN p_out.connected_bank_id THEN b.transactions_stored_at >= p_out.created_at
        WHEN p_in.connected_bank_id THEN b.transactions_stored_at >= p_in.created_at
        ELSE b.transactions_synced_at >= greatest(p_out.created_at, p_in.created_at) END, false));
$$;

-- ---------------------------------------------------------------------------
-- 3. The sync times
-- ---------------------------------------------------------------------------

DROP TRIGGER connected_banks_guard_client_update ON public.connected_banks;
CREATE TRIGGER connected_banks_guard_client_update
  BEFORE UPDATE ON public.connected_banks
  FOR EACH ROW WHEN (
    (NEW.stripe_financial_account_id, NEW.transactions_synced_at, NEW.transactions_stored_at)
    IS DISTINCT FROM
    (OLD.stripe_financial_account_id, OLD.transactions_synced_at, OLD.transactions_stored_at))
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();
CREATE TRIGGER connected_banks_guard_client_insert
  BEFORE INSERT ON public.connected_banks
  FOR EACH ROW WHEN (NEW.transactions_synced_at IS NOT NULL OR NEW.transactions_stored_at IS NOT NULL)
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();

-- ---------------------------------------------------------------------------
-- 4. The text and the marks of a line
-- ---------------------------------------------------------------------------

-- These triggers add to the guards from 20261226040100 and 20261228030000.
CREATE TRIGGER bank_transactions_guard_client_automation
  BEFORE UPDATE ON public.bank_transactions
  FOR EACH ROW WHEN (
    (NEW.description, NEW.automation_hold, NEW.transfer_undone)
    IS DISTINCT FROM (OLD.description, OLD.automation_hold, OLD.transfer_undone))
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();
CREATE TRIGGER bank_transactions_guard_client_automation_insert
  BEFORE INSERT ON public.bank_transactions
  FOR EACH ROW WHEN (NEW.automation_hold OR NEW.transfer_undone)
  EXECUTE FUNCTION public.bank_transactions_guard_client_writes();
