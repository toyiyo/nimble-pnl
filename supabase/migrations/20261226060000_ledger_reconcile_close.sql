-- Package 6: reconcile each bank and card account to the ledger, and close the month.
-- Design: docs/accounting/packages/06-reconcile-close.md
-- Models: specs/tla/ledger-reconcile-close/
--
-- Error codes:
--   LG061 the close checklist is not complete
--   LG062 the bank has no ledger account of its own
--   LG063 the reconciliation is in the wrong state for this step
--   LG064 the difference is not 0.00
--   LG065 months close in order and reopen in the opposite order
--   22023 an argument is not correct

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.bank_reconciliations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id     uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  -- The chain follows the account, because a new connection of the same bank
  -- gets a new connected_banks row.
  account_id        uuid NOT NULL,
  connected_bank_id uuid REFERENCES public.connected_banks(id) ON DELETE SET NULL,
  statement_date    date NOT NULL,
  start_balance     numeric(15,2) NOT NULL DEFAULT 0,
  end_balance       numeric(15,2) NOT NULL,
  interest_amount   numeric(15,2) NOT NULL DEFAULT 0 CHECK (interest_amount >= 0),
  fee_amount        numeric(15,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  ledger_balance    numeric(15,2),
  cleared_total     numeric(15,2),
  uncleared_total   numeric(15,2),
  status            text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'undone')),
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  completed_by      uuid,
  completed_at      timestamptz,
  undone_by         uuid,
  undone_at         timestamptz,
  undo_reason       text,
  FOREIGN KEY (account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id)
);
CREATE UNIQUE INDEX bank_reconciliations_one_in_progress
  ON public.bank_reconciliations (account_id) WHERE status = 'in_progress';
CREATE UNIQUE INDEX bank_reconciliations_one_completed_per_date
  ON public.bank_reconciliations (account_id, statement_date) WHERE status = 'completed';
CREATE INDEX idx_bank_reconciliations_restaurant
  ON public.bank_reconciliations (restaurant_id, statement_date DESC);
CREATE INDEX idx_bank_reconciliations_bank ON public.bank_reconciliations (connected_bank_id);

-- The clear marks and the report. There is no foreign key to the ledger line:
-- the report must stay when a line is deleted.
CREATE TABLE public.bank_reconciliation_lines (
  reconciliation_id     uuid NOT NULL REFERENCES public.bank_reconciliations(id) ON DELETE CASCADE,
  journal_entry_line_id uuid NOT NULL,
  journal_entry_id      uuid NOT NULL,
  -- cleared: an active mark. uncleared: open at the finish. released: cleared, then undone.
  state                 text NOT NULL CHECK (state IN ('cleared', 'uncleared', 'released')),
  entry_date            date NOT NULL,
  description           text,
  reference_type        text,
  source_key            text NOT NULL,
  -- The bank row that this account line stands for. No foreign key: see above.
  bank_transaction_id   uuid,
  amount                numeric(15,2) NOT NULL,
  PRIMARY KEY (reconciliation_id, journal_entry_line_id)
);
CREATE UNIQUE INDEX bank_reconciliation_lines_one_mark
  ON public.bank_reconciliation_lines (journal_entry_line_id) WHERE state = 'cleared';
CREATE INDEX idx_bank_reconciliation_lines_source
  ON public.bank_reconciliation_lines (source_key);
CREATE INDEX idx_bank_reconciliation_lines_bank_row
  ON public.bank_reconciliation_lines (bank_transaction_id) WHERE bank_transaction_id IS NOT NULL;
CREATE INDEX idx_bank_reconciliation_lines_entry
  ON public.bank_reconciliation_lines (journal_entry_id);

ALTER TABLE public.bank_reconciliations      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_reconciliation_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view reconciliations" ON public.bank_reconciliations FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view reconciliation lines" ON public.bank_reconciliation_lines FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bank_reconciliations r
                 WHERE r.id = reconciliation_id AND public.user_has_capability(r.restaurant_id, 'view:transactions')));

-- Only the functions of this file write the state.
REVOKE ALL ON public.bank_reconciliations, public.bank_reconciliation_lines FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.bank_reconciliations, public.bank_reconciliation_lines
  FROM authenticated, service_role;

DROP POLICY "Owners and managers can manage fiscal periods" ON public.fiscal_periods;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.fiscal_periods FROM anon, authenticated, service_role;
DROP POLICY "Owners and managers can manage reconciliation boundaries" ON public.reconciliation_boundaries;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.reconciliation_boundaries FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Triggers
-- ---------------------------------------------------------------------------

-- The reconciled columns of a bank row are a copy of the ledger marks. This
-- function is SECURITY INVOKER: current_user is the client role only when the
-- write does not come from a SECURITY DEFINER function.
CREATE FUNCTION public.guard_bank_reconciled_columns()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND (
       (TG_OP = 'INSERT' AND (NEW.is_reconciled OR NEW.reconciled_at IS NOT NULL OR NEW.reconciled_by IS NOT NULL))
    OR (TG_OP = 'UPDATE' AND (NEW.is_reconciled, NEW.reconciled_at, NEW.reconciled_by)
                 IS DISTINCT FROM (OLD.is_reconciled, OLD.reconciled_at, OLD.reconciled_by))) THEN
    RAISE EXCEPTION 'Use Reconcile to mark a bank line as reconciled' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_bank_reconciled_columns
  BEFORE INSERT OR UPDATE OF is_reconciled, reconciled_at, reconciled_by ON public.bank_transactions
  FOR EACH ROW EXECUTE FUNCTION public.guard_bank_reconciled_columns();

-- A closed month stays closed for each writer, also for one that does not use
-- the kernel. The trigger takes only the shared period lock.
-- When the restaurant row is gone, this is the cascade of its delete.
-- An AFTER trigger runs after the RLS check, so a user of a different
-- restaurant gets the RLS error and cannot learn which months are closed.
CREATE FUNCTION public.guard_closed_month_entry()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND EXISTS (SELECT 1 FROM restaurants WHERE id = OLD.restaurant_id) THEN
    PERFORM ledger_assert_open_date(OLD.restaurant_id, OLD.entry_date);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM ledger_assert_open_date(NEW.restaurant_id, NEW.entry_date);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER guard_closed_month_entry
  AFTER INSERT OR DELETE OR UPDATE OF entry_date, restaurant_id ON public.journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.guard_closed_month_entry();

CREATE FUNCTION public.guard_closed_month_line()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_entry record;
BEGIN
  -- No entry row: the entry trigger already checked the delete of the entry.
  FOR v_entry IN
    SELECT e.restaurant_id, e.entry_date
    FROM journal_entries e JOIN restaurants r ON r.id = e.restaurant_id
    WHERE e.id IN (CASE WHEN TG_OP <> 'INSERT' THEN OLD.journal_entry_id END,
                   CASE WHEN TG_OP <> 'DELETE' THEN NEW.journal_entry_id END)
  LOOP
    PERFORM ledger_assert_open_date(v_entry.restaurant_id, v_entry.entry_date);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER guard_closed_month_line
  AFTER INSERT OR DELETE OR UPDATE OF journal_entry_id, account_id, debit_amount, credit_amount
  ON public.journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION public.guard_closed_month_line();

-- The kernel function with one change: the message names the month to reopen.
CREATE OR REPLACE FUNCTION public.ledger_assert_open_date(p_restaurant_id uuid, p_date date)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_period record;
BEGIN
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'The entry date is missing' USING ERRCODE = 'LG001';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ledger_period:' || p_restaurant_id, 0));
  SELECT period_start, period_end INTO v_period FROM fiscal_periods
  WHERE restaurant_id = p_restaurant_id AND is_closed AND p_date BETWEEN period_start AND period_end
  LIMIT 1;
  IF FOUND THEN
    -- The row from 1900 holds the empty days before the first closed month.
    RAISE EXCEPTION 'The date % is in a closed fiscal period. Reopen % first', p_date,
      to_char(CASE WHEN v_period.period_start = DATE '1900-01-01' THEN v_period.period_end + 1 ELSE p_date END, 'YYYY-MM')
      USING ERRCODE = 'LG002';
  END IF;
END $$;

-- One history row for each reconciled line that changes.
CREATE FUNCTION public.log_reconciled_line_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_old  jsonb := to_jsonb(OLD);
  v_new  jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(NEW) END;
  v_mark record;
BEGIN
  FOR v_mark IN
    SELECT m.*, r.restaurant_id
    FROM bank_reconciliation_lines m
    JOIN bank_reconciliations r ON r.id = m.reconciliation_id AND r.status = 'completed'
    JOIN restaurants rest ON rest.id = r.restaurant_id
    WHERE m.state = 'cleared'
      AND CASE WHEN TG_TABLE_NAME = 'journal_entries' THEN m.journal_entry_id = OLD.id
               ELSE m.journal_entry_line_id = OLD.id END
  LOOP
    PERFORM log_ledger_event(v_mark.restaurant_id, 'reconciled_line_changed', 'bank_reconciliation',
      v_mark.reconciliation_id,
      jsonb_build_object('line_id', v_mark.journal_entry_line_id, 'entry_date', v_mark.entry_date,
                         'description', v_mark.description, 'amount', v_mark.amount),
      jsonb_build_object('table', TG_TABLE_NAME, 'operation', TG_OP, 'before', v_old, 'after', v_new),
      NULL, 'system');
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER log_reconciled_entry_change
  AFTER UPDATE OF reversed_by_entry_id, entry_date ON public.journal_entries
  FOR EACH ROW WHEN ((OLD.reversed_by_entry_id, OLD.entry_date) IS DISTINCT FROM (NEW.reversed_by_entry_id, NEW.entry_date))
  EXECUTE FUNCTION public.log_reconciled_line_change();
CREATE TRIGGER log_reconciled_line_update
  AFTER UPDATE OF account_id, debit_amount, credit_amount, journal_entry_id ON public.journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION public.log_reconciled_line_change();
CREATE TRIGGER log_reconciled_line_delete
  AFTER DELETE ON public.journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION public.log_reconciled_line_change();

-- ---------------------------------------------------------------------------
-- 3. Internal lookups (not open to clients)
-- ---------------------------------------------------------------------------

-- Only a person with the role owner. The service role and a cron job are refused.
CREATE FUNCTION public.ledger_assert_signed_in_owner(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT is_restaurant_owner(p_restaurant_id, auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized: only an owner can do this' USING ERRCODE = '42501';
  END IF;
END $$;

CREATE FUNCTION public.ledger_local_today(p_restaurant_id uuid)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bank_txn_entry_day(now(), (SELECT timezone FROM restaurants WHERE id = p_restaurant_id));
$$;

-- All lines of one account up to a date. The amount is positive when it
-- increases the balance of the account. For a card this is the amount owed.
-- source_key puts an entry, its reversal and its replacement in one group. All
-- entries of one bank row have the same key, also when a transfer becomes a
-- category. A transfer entry has the outflow row as its reference. Its other line
-- stands for the paired row. A reversal deletes that pair link, so a saved mark
-- is the first source for the paired row.
CREATE FUNCTION public.reconciliation_ledger_lines(p_account_id uuid, p_through date)
RETURNS TABLE (line_id uuid, entry_id uuid, entry_date date, description text, reference_type text,
               reference_id uuid, source_key text, amount numeric, reversed_by uuid, reverses uuid,
               bank_transaction_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT l.id, e.id, e.entry_date, e.description, e.reference_type, e.reference_id,
         CASE WHEN b.id IS NOT NULL THEN 'bank|' || b.id
              WHEN e.reference_id IS NOT NULL OR e.reference_key <> ''
              THEN concat_ws('|', e.reference_type, COALESCE(e.reference_id::text, '-'), e.reference_key)
              ELSE 'entry|' || COALESCE(e.reverses_entry_id, e.id) END,
         CASE WHEN a.account_type = 'liability' THEN l.credit_amount - l.debit_amount
              ELSE l.debit_amount - l.credit_amount END,
         e.reversed_by_entry_id, e.reverses_entry_id, b.id
  FROM chart_of_accounts a
  JOIN journal_entry_lines l ON l.account_id = a.id
  JOIN journal_entries e ON e.id = l.journal_entry_id
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN e.reference_type = 'bank_transaction' THEN e.reference_id
      WHEN e.reference_type = 'bank_transfer' THEN
        -- The outflow side is a credit. In a reversal it is a debit.
        CASE WHEN (l.credit_amount > l.debit_amount) <> (e.reverses_entry_id IS NOT NULL) THEN e.reference_id
             ELSE COALESCE(
               (SELECT m.bank_transaction_id FROM bank_reconciliation_lines m
                WHERE m.journal_entry_id = COALESCE(e.reverses_entry_id, e.id)
                  AND m.bank_transaction_id <> e.reference_id LIMIT 1),
               (SELECT p.id FROM bank_transactions p WHERE p.transfer_pair_id = e.reference_id LIMIT 1)) END
    END AS id) b
  WHERE a.id = p_account_id AND e.restaurant_id = a.restaurant_id AND e.entry_date <= p_through;
$$;

-- The ledger account of each bank: the rule of ledger_account_for_bank, with NULL
-- instead of an error.
CREATE FUNCTION public.reconciliation_bank_accounts(p_restaurant_id uuid)
RETURNS TABLE (connected_bank_id uuid, account_id uuid, is_fallback boolean, is_open boolean, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT cb.id, COALESCE(cb.ledger_account_id, coa.id), cb.ledger_account_id IS NULL,
         cb.status <> 'disconnected', cb.created_at
  FROM connected_banks cb
  LEFT JOIN chart_of_accounts coa ON coa.restaurant_id = cb.restaurant_id AND coa.account_code = '1000'
  WHERE cb.restaurant_id = p_restaurant_id;
$$;

-- One row for each bank that a user can reconcile. A disconnected bank is in
-- the list only when no open bank uses its account.
-- problem: not_linked (no account), shared (open banks without a link fall back
-- to one account). Two rows with an explicit link to one account are correct:
-- for example a bank connection and a file import of the same account.
CREATE FUNCTION public.reconciliation_banks(p_restaurant_id uuid)
RETURNS TABLE (connected_bank_id uuid, account_id uuid, is_open boolean, problem text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH banks AS (SELECT * FROM reconciliation_bank_accounts(p_restaurant_id))
  SELECT b.connected_bank_id, b.account_id, true,
         CASE WHEN b.account_id IS NULL THEN 'not_linked'
              WHEN count(*) OVER w > 1 AND bool_or(b.is_fallback) OVER w THEN 'shared' END
  FROM banks b WHERE b.is_open
  WINDOW w AS (PARTITION BY b.account_id)
  UNION ALL
  (SELECT DISTINCT ON (b.account_id) b.connected_bank_id, b.account_id, false, NULL
   FROM banks b
   WHERE NOT b.is_open
     AND EXISTS (SELECT 1 FROM journal_entry_lines l WHERE l.account_id = b.account_id)
     AND NOT EXISTS (SELECT 1 FROM banks o WHERE o.is_open AND o.account_id = b.account_id)
   ORDER BY b.account_id, b.created_at DESC);
$$;

-- Does a statement prove an account at a month end? A bank needs a statement on
-- or after that day. A card often has a statement in the middle of the month, so
-- it needs one in the last 31 days of the period, with the last day included.
CREATE FUNCTION public.reconciliation_covers(p_statement_date date, p_is_card boolean, p_month_end date)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_statement_date >= p_month_end - CASE WHEN p_is_card THEN 30 ELSE 0 END, false);
$$;

-- Reconciled lines that changed after the finish, for each source record.
-- A report proves the books at its statement date. So the comparison uses that
-- date, and the lines that the report knew: cleared before, cleared in it, or
-- saved as open. An effect of 0.00 keeps the proof correct, for example after a
-- new category.
-- p_through NULL: each report at its own date.
-- p_through dates: for each date, the first report on or after it. A card with no
-- such report uses its last one, at the date of that report.
CREATE FUNCTION public.reconciliation_changes(p_restaurant_id uuid, p_through date[] DEFAULT NULL)
RETURNS TABLE (reconciliation_id uuid, account_id uuid, statement_date date, through date, source_key text,
               entry_date date, description text, cleared_amount numeric, current_amount numeric,
               balance_effect numeric, has_new_line boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH recs AS MATERIALIZED (
    SELECT br.id, br.account_id, br.statement_date, a.account_type = 'liability' AS is_card
    FROM bank_reconciliations br JOIN chart_of_accounts a ON a.id = br.account_id
    WHERE br.restaurant_id = p_restaurant_id AND br.status = 'completed'
  ), changed AS MATERIALIZED (
    -- reversal_id is NULL for a direct write: a delete, a new date or amount.
    SELECT r.account_id, r.statement_date, m.source_key, m.entry_date, m.description,
           CASE WHEN l.id IS NOT NULL AND l.account_id = r.account_id AND e.entry_date = m.entry_date
                 AND x.amount = m.amount THEN e.reversed_by_entry_id END AS reversal_id
    FROM recs r
    JOIN bank_reconciliation_lines m ON m.reconciliation_id = r.id AND m.state = 'cleared'
    LEFT JOIN journal_entry_lines l ON l.id = m.journal_entry_line_id
    LEFT JOIN journal_entries e ON e.id = l.journal_entry_id
    LEFT JOIN chart_of_accounts a ON a.id = l.account_id
    CROSS JOIN LATERAL (SELECT CASE WHEN a.account_type = 'liability' THEN l.credit_amount - l.debit_amount
                                    ELSE l.debit_amount - l.credit_amount END AS amount) x
    WHERE l.id IS NULL OR l.account_id <> r.account_id OR e.entry_date <> m.entry_date
       OR x.amount <> m.amount OR e.reversed_by_entry_id IS NOT NULL
  ), targets AS (
    SELECT r.id, r.account_id, r.statement_date, r.statement_date AS through,
           r.statement_date AS as_of
    FROM recs r WHERE p_through IS NULL
    UNION ALL
    SELECT f.id, f.account_id, f.statement_date, t.day, LEAST(t.day, f.statement_date)
    FROM unnest(p_through) t(day)
    CROSS JOIN LATERAL (SELECT DISTINCT ON (r.account_id) r.* FROM recs r
                        WHERE r.statement_date >= t.day OR r.is_card
                        ORDER BY r.account_id, r.statement_date < t.day,
                                 abs(r.statement_date - t.day)) f
  ), groups AS MATERIALIZED (
    SELECT t.id, t.account_id, t.statement_date, t.through, t.as_of, c.source_key,
           min(c.entry_date) AS entry_date, min(c.description) AS description
    FROM targets t
    JOIN changed c ON c.account_id = t.account_id AND c.statement_date <= t.statement_date
    WHERE c.reversal_id IS NULL OR NOT EXISTS (
      -- The report already knew the reversal.
      SELECT 1 FROM bank_reconciliation_lines k JOIN recs kr ON kr.id = k.reconciliation_id
      WHERE k.journal_entry_id = c.reversal_id AND kr.account_id = t.account_id
        AND (kr.id = t.id OR (k.state = 'cleared' AND kr.statement_date <= t.statement_date)))
    GROUP BY t.id, t.account_id, t.statement_date, t.through, t.as_of, c.source_key
  ), ledger AS MATERIALIZED (
    SELECT a.account_id, l.*
    FROM (SELECT g.account_id, max(g.as_of) AS through FROM groups g GROUP BY g.account_id) a
    CROSS JOIN LATERAL reconciliation_ledger_lines(a.account_id, a.through) l
    WHERE l.source_key IN (SELECT g.source_key FROM groups g)
  ), known AS MATERIALIZED (
    SELECT kr.id AS rec_id, kr.account_id, kr.statement_date, k.source_key, k.journal_entry_line_id AS line_id,
           k.entry_date, k.amount, k.state
    FROM recs kr JOIN bank_reconciliation_lines k ON k.reconciliation_id = kr.id
    WHERE k.source_key IN (SELECT g.source_key FROM groups g)
  ), compared AS (
    SELECT g.*, b.amount AS before, n.amount AS now, n.has_new_line
    FROM groups g
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(k.amount), 0) AS amount FROM known k
      WHERE k.account_id = g.account_id AND k.source_key = g.source_key AND k.entry_date <= g.as_of
        AND (k.rec_id = g.id OR (k.state = 'cleared' AND k.statement_date <= g.statement_date))) b
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(l.amount), 0) AS amount,
             COALESCE(bool_or(NOT EXISTS (
               SELECT 1 FROM known k WHERE k.line_id = l.line_id AND (k.state = 'cleared' OR k.rec_id = g.id))), false) AS has_new_line
      FROM ledger l
      WHERE l.account_id = g.account_id AND l.source_key = g.source_key AND l.entry_date <= g.as_of) n
  )
  SELECT c.id, c.account_id, c.statement_date, c.through, c.source_key, c.entry_date, c.description,
         c.before, c.now, c.now - c.before, c.has_new_line
  FROM compared c
  WHERE c.now <> c.before OR c.has_new_line;
$$;

-- The totals of a reconciliation in progress, always from the ledger.
CREATE FUNCTION public.reconciliation_totals(p_reconciliation_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH r AS (
    SELECT br.*, a.account_type = 'liability' AS is_card,
           COALESCE((SELECT p.end_balance FROM bank_reconciliations p
                     WHERE p.account_id = br.account_id AND p.status = 'completed'
                     ORDER BY p.statement_date DESC LIMIT 1), 0) AS last_balance
    FROM bank_reconciliations br JOIN chart_of_accounts a ON a.id = br.account_id
    WHERE br.id = p_reconciliation_id
  ), t AS (
    SELECT COALESCE(sum(l.amount), 0) AS ledger,
           COALESCE(sum(l.amount) FILTER (WHERE m.reconciliation_id = p_reconciliation_id), 0) AS cleared,
           COALESCE(sum(l.amount) FILTER (WHERE m.reconciliation_id IS NULL), 0) AS uncleared,
           COALESCE(sum(l.amount) FILTER (WHERE m.reconciliation_id <> p_reconciliation_id), 0) AS earlier
    FROM r CROSS JOIN LATERAL reconciliation_ledger_lines(r.account_id, r.statement_date) l
    LEFT JOIN bank_reconciliation_lines m ON m.journal_entry_line_id = l.line_id AND m.state = 'cleared'
  )
  SELECT jsonb_build_object(
    'start_balance', r.last_balance, 'end_balance', r.end_balance,
    'ledger_balance', t.ledger, 'cleared_total', t.cleared, 'uncleared_total', t.uncleared,
    -- Not zero: an earlier reconciled line changed.
    'start_change', t.earlier - r.last_balance,
    'difference', r.end_balance - (t.ledger - t.uncleared)
                  - r.interest_amount - CASE WHEN r.is_card THEN r.fee_amount ELSE -r.fee_amount END)
  FROM r CROSS JOIN t;
$$;

-- Lock the bank rows behind the marks, before the period lock (CONTRACTS.md,
-- lock order), then return them.
CREATE FUNCTION public.reconciliation_lock_bank_rows(p_reconciliation_id uuid)
RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT COALESCE(array_agg(x.id), '{}') INTO v_ids FROM (
    SELECT bt.id FROM bank_transactions bt
    WHERE bt.id IN (SELECT m.bank_transaction_id FROM bank_reconciliation_lines m
                    WHERE m.reconciliation_id = p_reconciliation_id AND m.state = 'cleared')
    ORDER BY bt.id FOR UPDATE) x;
  RETURN v_ids;
END $$;

-- A bank row is reconciled when the active marks of its entries have an amount.
-- A reversed pair has marks with a sum of 0.00, and proves nothing.
CREATE FUNCTION public.reconciliation_mark_bank_rows(p_bank_rows uuid[])
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH proved AS MATERIALIZED (
    SELECT m.bank_transaction_id AS id
    FROM bank_reconciliation_lines m
    JOIN bank_reconciliations r ON r.id = m.reconciliation_id AND r.status = 'completed'
    WHERE m.state = 'cleared' AND m.bank_transaction_id = ANY (p_bank_rows)
    GROUP BY m.bank_transaction_id HAVING sum(m.amount) <> 0
  ), state AS MATERIALIZED (
    SELECT x.id, proved.id IS NOT NULL AS proved FROM unnest(p_bank_rows) x(id) LEFT JOIN proved ON proved.id = x.id
  )
  UPDATE bank_transactions bt
  SET is_reconciled = p.proved, reconciled_at = CASE WHEN p.proved THEN now() END,
      reconciled_by = CASE WHEN p.proved THEN auth.uid() END
  FROM state p
  WHERE bt.id = p.id AND bt.is_reconciled <> p.proved;
$$;

-- ---------------------------------------------------------------------------
-- 4. Reconcile (open to clients)
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_reconciliation_accounts(p_restaurant_id uuid)
RETURNS TABLE (connected_bank_id uuid, account_id uuid, institution_name text, account_mask text,
               account_name text, is_card boolean, problem text, last_statement_date date,
               last_end_balance numeric, in_progress_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  -- One row for each account. A bank with a problem keeps its own row.
  SELECT DISTINCT ON (CASE WHEN b.problem IS NULL THEN b.account_id ELSE b.connected_bank_id END)
         b.connected_bank_id, b.account_id, cb.institution_name, cb.account_mask, a.account_name,
         COALESCE(a.account_type = 'liability', false), b.problem, last.statement_date, last.end_balance,
         open.id
  FROM reconciliation_banks(p_restaurant_id) b
  JOIN connected_banks cb ON cb.id = b.connected_bank_id
  LEFT JOIN chart_of_accounts a ON a.id = b.account_id
  LEFT JOIN LATERAL (SELECT r.statement_date, r.end_balance FROM bank_reconciliations r
                     WHERE r.account_id = b.account_id AND r.status = 'completed'
                     ORDER BY r.statement_date DESC LIMIT 1) last ON true
  LEFT JOIN bank_reconciliations open ON open.account_id = b.account_id AND open.status = 'in_progress'
  ORDER BY CASE WHEN b.problem IS NULL THEN b.account_id ELSE b.connected_bank_id END, cb.created_at;
END $$;

CREATE FUNCTION public.get_reconciliation_changes(p_restaurant_id uuid)
RETURNS TABLE (reconciliation_id uuid, account_id uuid, statement_date date, entry_date date,
               description text, cleared_amount numeric, current_amount numeric, balance_effect numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  -- The report dates, plus the month ends that the reports cover: the close uses
  -- those. Show each record one time, at the first date where it breaks the balance.
  RETURN QUERY
  SELECT f.reconciliation_id, f.account_id, f.statement_date, f.entry_date, f.description,
         f.cleared_amount, f.current_amount, f.balance_effect
  FROM (
    SELECT DISTINCT ON (c.account_id, c.source_key) c.*
    FROM (
      SELECT * FROM reconciliation_changes(p_restaurant_id)
      UNION ALL
      SELECT * FROM reconciliation_changes(p_restaurant_id, ARRAY(
        SELECT (g + interval '1 month - 1 day')::date
        FROM (SELECT min(m.entry_date) AS first_day, max(r.statement_date) AS last_day
              FROM bank_reconciliations r JOIN bank_reconciliation_lines m ON m.reconciliation_id = r.id
              WHERE r.restaurant_id = p_restaurant_id AND r.status = 'completed') d
        CROSS JOIN LATERAL generate_series(date_trunc('month', d.first_day), d.last_day, interval '1 month') g))
    ) c
    ORDER BY c.account_id, c.source_key, (c.balance_effect <> 0) DESC, c.through, c.statement_date
  ) f
  ORDER BY f.statement_date, f.entry_date, f.description;
END $$;

-- Start, or change the statement details of the reconciliation in progress.
CREATE FUNCTION public.start_bank_reconciliation(
  p_connected_bank_id uuid, p_statement_date date, p_end_balance numeric,
  p_interest numeric DEFAULT 0, p_fee numeric DEFAULT 0)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_account    uuid;
  v_problem    text;
  v_id         uuid;
  v_last       date;
  v_last_end   numeric;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM connected_banks WHERE id = p_connected_bank_id;
  PERFORM ledger_assert_access(v_restaurant);

  IF p_statement_date IS NULL OR p_statement_date > ledger_local_today(v_restaurant) THEN
    RAISE EXCEPTION 'The statement date must be today or earlier' USING ERRCODE = '22023';
  END IF;
  IF p_end_balance IS NULL OR p_interest IS NULL OR p_fee IS NULL OR p_interest < 0 OR p_fee < 0
     OR p_end_balance <> round(p_end_balance, 2) OR p_interest <> round(p_interest, 2) OR p_fee <> round(p_fee, 2) THEN
    RAISE EXCEPTION 'Enter each amount in whole cents. The interest and the fee cannot be negative' USING ERRCODE = '22023';
  END IF;

  SELECT b.account_id, b.problem INTO v_account, v_problem
  FROM reconciliation_banks(v_restaurant) b WHERE b.connected_bank_id = p_connected_bank_id;
  IF v_account IS NULL OR v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'Link this bank to its own ledger account first' USING ERRCODE = 'LG062';
  END IF;

  -- One start at a time for the account. A lock on the account row could
  -- deadlock with a finish that posts a fee.
  PERFORM pg_advisory_xact_lock(hashtextextended('ledger_reconcile:' || v_account, 0));
  SELECT id INTO v_id FROM bank_reconciliations
  WHERE account_id = v_account AND status = 'in_progress' FOR UPDATE;
  SELECT statement_date, end_balance INTO v_last, v_last_end FROM bank_reconciliations
  WHERE account_id = v_account AND status = 'completed' ORDER BY statement_date DESC LIMIT 1;
  IF p_statement_date <= v_last THEN
    RAISE EXCEPTION 'This account is reconciled through %. Enter a later statement date', v_last USING ERRCODE = 'LG063';
  END IF;

  IF v_id IS NOT NULL THEN
    UPDATE bank_reconciliations
    SET connected_bank_id = p_connected_bank_id, statement_date = p_statement_date, end_balance = p_end_balance,
        interest_amount = p_interest, fee_amount = p_fee, start_balance = COALESCE(v_last_end, 0)
    WHERE id = v_id;
    DELETE FROM bank_reconciliation_lines WHERE reconciliation_id = v_id AND entry_date > p_statement_date;
    RETURN v_id;
  END IF;

  INSERT INTO bank_reconciliations (restaurant_id, account_id, connected_bank_id, statement_date, start_balance,
                                    end_balance, interest_amount, fee_amount, created_by)
  VALUES (v_restaurant, v_account, p_connected_bank_id, p_statement_date, COALESCE(v_last_end, 0),
          p_end_balance, p_interest, p_fee, auth.uid())
  RETURNING id INTO v_id;

  -- A reversed pair, or a reversal and its equal replacement, never shows on a
  -- statement. Such lines start as cleared, with a zero effect.
  INSERT INTO bank_reconciliation_lines (reconciliation_id, journal_entry_line_id, journal_entry_id, state,
                                         entry_date, description, reference_type, source_key, amount, bank_transaction_id)
  SELECT v_id, o.line_id, o.entry_id, 'cleared', o.entry_date, o.description, o.reference_type, o.source_key, o.amount, o.bank_transaction_id
  FROM (
    SELECT l.*, sum(l.amount) OVER w AS group_total, count(*) OVER w AS group_count,
           array_agg(l.entry_id) OVER w AS group_entries
    FROM reconciliation_ledger_lines(v_account, p_statement_date) l
    WHERE NOT EXISTS (SELECT 1 FROM bank_reconciliation_lines m
                      WHERE m.journal_entry_line_id = l.line_id AND m.state = 'cleared')
    WINDOW w AS (PARTITION BY l.source_key)
  ) o
  WHERE (o.group_total = 0 AND o.group_count > 1)
     OR o.reversed_by = ANY (o.group_entries) OR o.reverses = ANY (o.group_entries);
  RETURN v_id;
END $$;

CREATE FUNCTION public.set_reconciliation_lines_cleared(p_reconciliation_id uuid, p_line_ids uuid[], p_cleared boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rec bank_reconciliations%ROWTYPE;
  v_ids uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(p_line_ids) x);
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

CREATE FUNCTION public.get_bank_reconciliation(p_reconciliation_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rec    bank_reconciliations%ROWTYPE;
  v_totals jsonb;
  v_lines  jsonb;
BEGIN
  SELECT * INTO v_rec FROM bank_reconciliations WHERE id = p_reconciliation_id;
  PERFORM ledger_assert_access(v_rec.restaurant_id, 'view:transactions');
  IF v_rec.id IS NULL THEN
    RAISE EXCEPTION 'Reconciliation not found' USING ERRCODE = 'LG063';
  END IF;

  IF v_rec.status = 'in_progress' THEN
    v_totals := reconciliation_totals(p_reconciliation_id);
    SELECT jsonb_agg(jsonb_build_object('line_id', l.line_id, 'entry_id', l.entry_id, 'entry_date', l.entry_date,
             'description', l.description, 'reference_type', l.reference_type, 'amount', l.amount,
             'state', COALESCE(m.state, 'uncleared')) ORDER BY l.entry_date, l.description, l.line_id)
      INTO v_lines
    FROM reconciliation_ledger_lines(v_rec.account_id, v_rec.statement_date) l
    LEFT JOIN bank_reconciliation_lines m ON m.journal_entry_line_id = l.line_id AND m.state = 'cleared'
    WHERE m.reconciliation_id IS NULL OR m.reconciliation_id = p_reconciliation_id;
  ELSE
    -- The saved report.
    v_totals := jsonb_build_object('start_balance', v_rec.start_balance, 'end_balance', v_rec.end_balance,
      'ledger_balance', v_rec.ledger_balance, 'cleared_total', v_rec.cleared_total,
      'uncleared_total', v_rec.uncleared_total, 'start_change', 0, 'difference', 0);
    SELECT jsonb_agg(jsonb_build_object('line_id', m.journal_entry_line_id, 'entry_id', m.journal_entry_id,
             'entry_date', m.entry_date, 'description', m.description, 'reference_type', m.reference_type,
             'amount', m.amount, 'state', m.state) ORDER BY m.entry_date, m.description, m.journal_entry_line_id)
      INTO v_lines
    FROM bank_reconciliation_lines m WHERE m.reconciliation_id = p_reconciliation_id;
  END IF;

  RETURN v_totals || jsonb_build_object(
    'id', v_rec.id, 'status', v_rec.status, 'account_id', v_rec.account_id,
    'connected_bank_id', v_rec.connected_bank_id, 'statement_date', v_rec.statement_date,
    'interest_amount', v_rec.interest_amount, 'fee_amount', v_rec.fee_amount,
    'account_name', (SELECT account_name FROM chart_of_accounts WHERE id = v_rec.account_id),
    'is_card', (SELECT account_type = 'liability' FROM chart_of_accounts WHERE id = v_rec.account_id),
    'completed_at', v_rec.completed_at,
    'completed_by_name', (SELECT COALESCE(NULLIF(btrim(full_name), ''), email) FROM profiles WHERE user_id = v_rec.completed_by),
    'undone_at', v_rec.undone_at, 'undo_reason', v_rec.undo_reason,
    'adjustment_count', (SELECT count(*) FROM jsonb_array_elements(COALESCE(v_lines, '[]')) x
                         WHERE x ->> 'reference_type' = 'reconciliation_adjustment'),
    'lines', COALESCE(v_lines, '[]'));
END $$;

CREATE FUNCTION public.cancel_bank_reconciliation(p_reconciliation_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access((SELECT restaurant_id FROM bank_reconciliations WHERE id = p_reconciliation_id));
  DELETE FROM bank_reconciliations WHERE id = p_reconciliation_id AND status = 'in_progress';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This reconciliation is not in progress' USING ERRCODE = 'LG063';
  END IF;
END $$;

-- Lock order: reconciliation row, bank rows, period, then the kernel locks.
CREATE FUNCTION public.finish_bank_reconciliation(p_reconciliation_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rec       bank_reconciliations%ROWTYPE;
  v_card      boolean;
  v_totals    jsonb;
  v_bank_rows uuid[];
  v_item      record;
BEGIN
  PERFORM ledger_assert_access((SELECT restaurant_id FROM bank_reconciliations WHERE id = p_reconciliation_id));
  SELECT * INTO v_rec FROM bank_reconciliations WHERE id = p_reconciliation_id FOR UPDATE;
  IF v_rec.status <> 'in_progress' THEN
    RAISE EXCEPTION 'This reconciliation is not in progress' USING ERRCODE = 'LG063';
  END IF;
  v_bank_rows := reconciliation_lock_bank_rows(p_reconciliation_id);
  -- After this lock no posting transaction is open. The totals cannot change.
  PERFORM ledger_lock_periods(v_rec.restaurant_id);

  IF NOT EXISTS (SELECT 1 FROM reconciliation_banks(v_rec.restaurant_id) b
                 WHERE b.account_id = v_rec.account_id AND b.problem IS NULL) THEN
    RAISE EXCEPTION 'The bank uses a different ledger account now. Cancel and start again' USING ERRCODE = 'LG063';
  END IF;
  v_totals := reconciliation_totals(p_reconciliation_id);
  IF (v_totals ->> 'difference')::numeric <> 0 THEN
    RAISE EXCEPTION 'The difference is %. It must be 0.00', v_totals ->> 'difference' USING ERRCODE = 'LG064';
  END IF;

  -- Interest increases a bank balance. Interest and fees on a card are costs.
  SELECT account_type = 'liability' INTO v_card FROM chart_of_accounts WHERE id = v_rec.account_id;
  FOR v_item IN
    SELECT x.key, x.amount, x.label, x.is_income,
           get_ledger_account(v_rec.restaurant_id, x.role, x.qualifier) AS other_account
    FROM (VALUES
      ('interest', v_rec.interest_amount, 'Bank interest', NOT v_card,
        CASE WHEN v_card THEN 'bank_fees' ELSE 'bank_interest_income' END, CASE WHEN v_card THEN 'interest' ELSE '' END),
      ('fee', v_rec.fee_amount, 'Bank fee', false, 'bank_fees', '')) AS x(key, amount, label, is_income, role, qualifier)
    WHERE x.amount > 0
  LOOP
    PERFORM post_journal_entry(
      v_rec.restaurant_id, v_rec.statement_date, v_item.label,
      jsonb_build_array(
        jsonb_build_object('account_id', CASE WHEN v_item.is_income THEN v_rec.account_id ELSE v_item.other_account END,
                           'debit', v_item.amount, 'credit', 0),
        jsonb_build_object('account_id', CASE WHEN v_item.is_income THEN v_item.other_account ELSE v_rec.account_id END,
                           'debit', 0, 'credit', v_item.amount)),
      'reconciliation', p_reconciliation_id, v_item.key);
  END LOOP;

  -- Save the report: the marks with the current values, the posted interest
  -- and fee, and each line that stays open.
  DELETE FROM bank_reconciliation_lines WHERE reconciliation_id = p_reconciliation_id
    AND NOT EXISTS (SELECT 1 FROM reconciliation_ledger_lines(v_rec.account_id, v_rec.statement_date) l
                    WHERE l.line_id = journal_entry_line_id);
  INSERT INTO bank_reconciliation_lines (reconciliation_id, journal_entry_line_id, journal_entry_id, state,
                                         entry_date, description, reference_type, source_key, amount, bank_transaction_id)
  SELECT p_reconciliation_id, l.line_id, l.entry_id,
         CASE WHEN m.journal_entry_line_id IS NOT NULL
                OR (l.reference_type = 'reconciliation' AND l.reference_id = p_reconciliation_id)
              THEN 'cleared' ELSE 'uncleared' END,
         l.entry_date, l.description, l.reference_type, l.source_key, l.amount, l.bank_transaction_id
  FROM reconciliation_ledger_lines(v_rec.account_id, v_rec.statement_date) l
  LEFT JOIN bank_reconciliation_lines m ON m.journal_entry_line_id = l.line_id AND m.state = 'cleared'
  WHERE m.reconciliation_id IS NULL OR m.reconciliation_id = p_reconciliation_id
  ON CONFLICT (reconciliation_id, journal_entry_line_id) DO UPDATE
    SET entry_date = EXCLUDED.entry_date, description = EXCLUDED.description, amount = EXCLUDED.amount,
        reference_type = EXCLUDED.reference_type, source_key = EXCLUDED.source_key,
        bank_transaction_id = EXCLUDED.bank_transaction_id;

  UPDATE bank_reconciliations r
  SET status = 'completed', completed_by = auth.uid(), completed_at = now(),
      start_balance = (v_totals ->> 'start_balance')::numeric,
      cleared_total = s.cleared, uncleared_total = s.uncleared, ledger_balance = r.end_balance + s.uncleared
  FROM (SELECT COALESCE(sum(amount) FILTER (WHERE state = 'cleared'), 0) AS cleared,
               COALESCE(sum(amount) FILTER (WHERE state = 'uncleared'), 0) AS uncleared
        FROM bank_reconciliation_lines WHERE reconciliation_id = p_reconciliation_id) s
  WHERE r.id = p_reconciliation_id;

  PERFORM reconciliation_mark_bank_rows(v_bank_rows);
  PERFORM log_ledger_event(v_rec.restaurant_id, 'reconciliation_completed', 'bank_reconciliation', p_reconciliation_id,
    NULL, v_totals || jsonb_build_object('statement_date', v_rec.statement_date, 'account_id', v_rec.account_id,
      'interest_amount', v_rec.interest_amount, 'fee_amount', v_rec.fee_amount));
  RETURN jsonb_build_object('id', p_reconciliation_id, 'status', 'completed');
END $$;

CREATE FUNCTION public.undo_bank_reconciliation(p_reconciliation_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rec       bank_reconciliations%ROWTYPE;
  v_previous  date;
  v_card      boolean;
  v_bank_rows uuid[];
BEGIN
  PERFORM ledger_assert_signed_in_owner((SELECT restaurant_id FROM bank_reconciliations WHERE id = p_reconciliation_id));
  IF COALESCE(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'Write the reason' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_rec FROM bank_reconciliations WHERE id = p_reconciliation_id FOR UPDATE;
  v_bank_rows := reconciliation_lock_bank_rows(p_reconciliation_id);
  PERFORM ledger_lock_periods(v_rec.restaurant_id);

  IF v_rec.status <> 'completed' THEN
    RAISE EXCEPTION 'This reconciliation is not completed' USING ERRCODE = 'LG063';
  END IF;
  IF EXISTS (SELECT 1 FROM bank_reconciliations WHERE account_id = v_rec.account_id
             AND status = 'completed' AND statement_date > v_rec.statement_date) THEN
    RAISE EXCEPTION 'Undo the later reconciliation of this account first' USING ERRCODE = 'LG063';
  END IF;
  SELECT account_type = 'liability' INTO v_card FROM chart_of_accounts WHERE id = v_rec.account_id;
  SELECT max(statement_date) INTO v_previous FROM bank_reconciliations
  WHERE account_id = v_rec.account_id AND status = 'completed' AND statement_date < v_rec.statement_date;
  -- A closed month depends on this proof when the previous one does not cover it.
  IF EXISTS (
    SELECT 1 FROM fiscal_periods fp
    WHERE fp.restaurant_id = v_rec.restaurant_id AND fp.is_closed
      AND reconciliation_covers(v_rec.statement_date, v_card, fp.period_end)
      AND NOT reconciliation_covers(v_previous, v_card, fp.period_end)
      AND EXISTS (SELECT 1 FROM reconciliation_ledger_lines(v_rec.account_id, fp.period_end))
  ) THEN
    RAISE EXCEPTION 'A closed month depends on this reconciliation. Reopen the month first' USING ERRCODE = 'LG002';
  END IF;

  -- Release the marks first, so the reversals below are not a change of a
  -- reconciled line.
  UPDATE bank_reconciliation_lines SET state = 'released'
  WHERE reconciliation_id = p_reconciliation_id AND state = 'cleared';
  UPDATE bank_reconciliations
  SET status = 'undone', undone_by = auth.uid(), undone_at = now(), undo_reason = btrim(p_reason)
  WHERE id = p_reconciliation_id;
  PERFORM reverse_journal_entry(e.id, 'Reconciliation undone: ' || btrim(p_reason))
  FROM journal_entries e
  WHERE e.restaurant_id = v_rec.restaurant_id AND e.reference_type = 'reconciliation'
    AND e.reference_id = p_reconciliation_id AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL;
  PERFORM reconciliation_mark_bank_rows(v_bank_rows);
  PERFORM log_ledger_event(v_rec.restaurant_id, 'reconciliation_undone', 'bank_reconciliation', p_reconciliation_id,
    jsonb_build_object('statement_date', v_rec.statement_date, 'end_balance', v_rec.end_balance,
                       'account_id', v_rec.account_id), NULL, btrim(p_reason));
  RETURN jsonb_build_object('id', p_reconciliation_id, 'status', 'undone');
END $$;

-- ---------------------------------------------------------------------------
-- 5. The close checklist. Each check returns one row. The caller checks the
--    access and holds the period lock. p_start and p_end are one whole month.
-- ---------------------------------------------------------------------------

-- p_broken: the accounts with a changed line that breaks the balance on p_end.
-- The caller computes them one time for all months.
CREATE FUNCTION public.ledger_close_check_reconciliations(p_restaurant_id uuid, p_start date, p_end date, p_broken uuid[])
RETURNS TABLE (check_key text, status text, count integer, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_total integer;
  v_open  integer;
  v_names text;
  v_late  text;
  v_late_count integer;
BEGIN
  -- An open bank needs a proof when it has activity up to the end of the
  -- month. A disconnected bank needs one only with activity in the month.
  WITH banks AS (
    SELECT COALESCE(b.account_id, b.connected_bank_id) AS item, min(cb.institution_name || COALESCE(' ' || cb.account_mask, '')) AS name,
           min(b.account_id::text)::uuid AS account_id,
           bool_or(b.problem IS NOT NULL) AS has_problem, COALESCE(bool_or(a.account_type = 'liability'), false) AS is_card, max(r.last_date) AS last_date,
           COALESCE(bool_or(b.account_id = ANY (p_broken)), false) AS broken
    FROM reconciliation_banks(p_restaurant_id) b
    JOIN connected_banks cb ON cb.id = b.connected_bank_id
    LEFT JOIN chart_of_accounts a ON a.id = b.account_id
    LEFT JOIN LATERAL (SELECT max(x.statement_date) AS last_date FROM bank_reconciliations x
                       WHERE x.account_id = b.account_id AND x.status = 'completed') r ON true
    WHERE EXISTS (SELECT 1 FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
                  WHERE l.account_id = b.account_id AND e.entry_date <= p_end AND (b.is_open OR e.entry_date >= p_start))
       OR EXISTS (SELECT 1 FROM bank_transactions bt JOIN restaurants rest ON rest.id = bt.restaurant_id
                  WHERE bt.connected_bank_id = b.connected_bank_id
                    AND bank_txn_entry_day(bt.transaction_date, rest.timezone) <= p_end
                    AND (b.is_open OR bank_txn_entry_day(bt.transaction_date, rest.timezone) >= p_start))
    GROUP BY 1
  ), judged AS (
    SELECT name || CASE WHEN NOT has_problem AND broken AND reconciliation_covers(last_date, is_card, p_end) THEN ' (a reconciled line changed)' ELSE '' END AS name,
           has_problem OR broken OR NOT reconciliation_covers(last_date, is_card, p_end) AS is_open,
           late.n AS late_count, late.total AS late_total
    FROM banks
    -- The card lines after the last statement. A reversed pair does not count.
    LEFT JOIN LATERAL (
      WITH l AS (
        SELECT x.* FROM reconciliation_ledger_lines(banks.account_id, p_end) x
        -- In this place the condition stops the read for a bank account.
        WHERE banks.is_card AND banks.last_date < p_end
          AND x.entry_date > banks.last_date AND NOT EXISTS (
          SELECT 1 FROM bank_reconciliation_lines m WHERE m.journal_entry_line_id = x.line_id AND m.state = 'cleared'))
      SELECT count(*)::int AS n, sum(l.amount) AS total FROM l
      WHERE NOT EXISTS (SELECT 1 FROM l o WHERE o.entry_id IN (l.reversed_by, l.reverses))
    ) late ON true
  )
  SELECT count(*), count(*) FILTER (WHERE is_open), string_agg(name, ', ' ORDER BY name) FILTER (WHERE is_open),
         COALESCE(sum(late_count), 0), string_agg(name || ': ' || late_count || CASE WHEN late_count = 1 THEN ' line' ELSE ' lines' END
           || ', total ' || late_total, '; ' ORDER BY name) FILTER (WHERE late_count > 0)
    INTO v_total, v_open, v_names, v_late_count, v_late FROM judged;
  RETURN QUERY SELECT 'reconciliations',
    CASE WHEN v_total = 0 THEN 'not_applicable' WHEN v_open = 0 THEN 'ok' ELSE 'open' END,
    -- With the status ok, the count is a warning and not a block.
    CASE WHEN v_open = 0 THEN v_late_count ELSE v_open END,
    CASE WHEN v_total = 0 THEN 'No bank or card has activity.'
         WHEN v_open = 0 THEN 'Each account agrees with its statement.'
           || COALESCE(' Not reconciled yet after the card statement: ' || v_late || '.', '')
         ELSE 'Not proved through ' || p_end || ': ' || v_names || '.' END;
END $$;

-- The local day of each bank line without a category, from p_start to p_end.
CREATE FUNCTION public.ledger_uncategorized_days(p_restaurant_id uuid, p_start date, p_end date)
RETURNS SETOF date LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT x.day
  FROM bank_transactions bt JOIN restaurants r ON r.id = bt.restaurant_id
  CROSS JOIN LATERAL (SELECT bank_txn_entry_day(bt.transaction_date, r.timezone) AS day) x
  WHERE bt.restaurant_id = p_restaurant_id AND NOT bt.is_categorized AND NOT bt.is_transfer
    AND bt.excluded_reason IS NULL AND bt.status <> 'void'
    -- The wide range uses the index. The local day is exact.
    AND bt.transaction_date >= p_start - 2 AND bt.transaction_date < p_end + 3
    AND x.day BETWEEN p_start AND p_end;
$$;

CREATE FUNCTION public.ledger_close_check_uncategorized(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (check_key text, status text, count integer, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_open integer;
BEGIN
  SELECT count(*) INTO v_open FROM ledger_uncategorized_days(p_restaurant_id, p_start, p_end);
  RETURN QUERY SELECT 'uncategorized', CASE WHEN v_open = 0 THEN 'ok' ELSE 'open' END, v_open,
    CASE WHEN v_open = 0 THEN 'Each bank line has a category.' ELSE v_open || ' bank lines have no category.' END;
END $$;

-- Package 7 replaces this body.
CREATE FUNCTION public.ledger_close_check_payroll(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (check_key text, status text, count integer, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  RETURN QUERY SELECT 'payroll', 'not_applicable', 0, 'This restaurant has no payroll import.';
END $$;

-- Package 8 replaces this body.
CREATE FUNCTION public.ledger_close_check_depreciation(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (check_key text, status text, count integer, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_total integer;
  v_open  integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE a.status = 'active' AND NOT EXISTS (
           SELECT 1 FROM asset_depreciation_schedule s WHERE s.asset_id = a.id AND s.period_end_date >= p_end))
    INTO v_total, v_open
  FROM assets a WHERE a.restaurant_id = p_restaurant_id AND a.purchase_date <= p_end;
  RETURN QUERY SELECT 'depreciation',
    CASE WHEN v_total = 0 THEN 'not_applicable' WHEN v_open = 0 THEN 'ok' ELSE 'open' END, v_open,
    CASE WHEN v_total = 0 THEN 'This restaurant has no assets.'
         WHEN v_open = 0 THEN 'Depreciation is posted.' ELSE v_open || ' assets have no depreciation for the month.' END;
END $$;

-- The six items of each month, in order. The owner cannot waive the proof of an
-- account or the trial balance.
CREATE FUNCTION public.ledger_close_checks(p_restaurant_id uuid, p_months date[])
RETURNS TABLE (period_start date, item_order integer, check_key text, status text, count integer, detail text, can_waive boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH months AS (
    SELECT x AS s, (x + interval '1 month - 1 day')::date AS e FROM unnest(p_months) x
  ), broken AS MATERIALIZED (
    SELECT c.through, array_agg(DISTINCT c.account_id) AS ids
    FROM reconciliation_changes(p_restaurant_id, ARRAY(SELECT e FROM months)) c
    WHERE c.balance_effect <> 0 GROUP BY c.through
  ), m AS (
    SELECT months.s, months.e, COALESCE(broken.ids, '{}') AS ids
    FROM months LEFT JOIN broken ON broken.through = months.e
  ), monthly AS MATERIALIZED (
    -- One read of the ledger for all months.
    SELECT l.account_id, date_trunc('month', e.entry_date)::date AS month, sum(l.debit_amount - l.credit_amount) AS net
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date <= (SELECT max(months.e) FROM months)
    GROUP BY 1, 2
  ), trial AS (
    SELECT months.s, COALESCE(sum(monthly.net), 0) AS difference
    FROM months LEFT JOIN monthly ON monthly.month <= months.s GROUP BY months.s
  ), clearing AS (
    SELECT DISTINCT a.id, a.account_name, a.account_type = 'liability' AS is_liability
    FROM ledger_account_roles ar JOIN chart_of_accounts a ON a.id = ar.account_id
    WHERE ar.restaurant_id = p_restaurant_id
      AND ar.role IN ('transfer_clearing', 'card_receivable', 'cash_receivable', 'delivery_receivable', 'net_pay_payable')
  ), explained AS (
    SELECT x.s, count(x.id)::int AS total, count(*) FILTER (WHERE x.balance <> 0)::int AS open_count,
           string_agg(x.account_name || ' ' || x.balance, ', ' ORDER BY x.account_name) FILTER (WHERE x.balance <> 0) AS names
    FROM (SELECT months.s, c.id, c.account_name,
                 COALESCE(sum(monthly.net), 0) * CASE WHEN c.is_liability THEN -1 ELSE 1 END AS balance
          FROM months LEFT JOIN clearing c ON true
          LEFT JOIN monthly ON monthly.account_id = c.id AND monthly.month <= months.s
          GROUP BY months.s, c.id, c.account_name, c.is_liability) x
    GROUP BY x.s
  )
  SELECT m.s, x.n, x.check_key, x.status, x.count, x.detail, x.check_key NOT IN ('reconciliations', 'trial_balance')
  FROM m CROSS JOIN LATERAL (
    SELECT 1 AS n, c.* FROM ledger_close_check_reconciliations(p_restaurant_id, m.s, m.e, m.ids) c
    UNION ALL SELECT 2, c.* FROM ledger_close_check_uncategorized(p_restaurant_id, m.s, m.e) c
    UNION ALL
    SELECT 3, 'clearing_accounts',
           CASE WHEN c.total = 0 THEN 'not_applicable' WHEN c.open_count = 0 THEN 'ok' ELSE 'open' END, c.open_count,
           CASE WHEN c.total = 0 THEN 'No clearing account is set.'
                WHEN c.open_count = 0 THEN 'Each clearing account has a balance of 0.00.'
                ELSE 'Explain the balance on ' || m.e || ': ' || c.names || '.' END
    FROM explained c WHERE c.s = m.s
    UNION ALL SELECT 4, c.* FROM ledger_close_check_payroll(p_restaurant_id, m.s, m.e) c
    UNION ALL SELECT 5, c.* FROM ledger_close_check_depreciation(p_restaurant_id, m.s, m.e) c
    UNION ALL
    SELECT 6, 'trial_balance', CASE WHEN t.difference = 0 THEN 'ok' ELSE 'open' END,
           CASE WHEN t.difference = 0 THEN 0 ELSE 1 END,
           CASE WHEN t.difference = 0 THEN 'Debits equal credits.'
                ELSE 'Debits and credits differ by ' || t.difference || '.' END
    FROM trial t WHERE t.s = m.s) x
  ORDER BY m.s, x.n;
$$;

-- The months before p_month that are not closed and have an entry or a bank
-- line without a category.
CREATE FUNCTION public.ledger_open_months_before(p_restaurant_id uuid, p_month date)
RETURNS date[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(array_agg(DISTINCT date_trunc('month', d.day)::date ORDER BY date_trunc('month', d.day)::date), '{}')
  FROM (
    SELECT entry_date AS day FROM journal_entries
    WHERE restaurant_id = p_restaurant_id AND entry_date < p_month GROUP BY entry_date
    UNION
    SELECT * FROM ledger_uncategorized_days(p_restaurant_id, DATE '1900-01-01', p_month - 1)
  ) d
  WHERE d.day < p_month AND NOT EXISTS (
    SELECT 1 FROM fiscal_periods fp WHERE fp.restaurant_id = p_restaurant_id AND fp.is_closed
      AND d.day BETWEEN fp.period_start AND fp.period_end);
$$;

-- Make p_start to p_end free of closed rows. The days outside stay closed.
CREATE FUNCTION public.ledger_split_closed_periods(p_restaurant_id uuid, p_start date, p_end date)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH old AS (
    DELETE FROM fiscal_periods
    WHERE restaurant_id = p_restaurant_id AND is_closed AND period_start <= p_end AND period_end >= p_start
    RETURNING *
  )
  INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at, closed_by)
  SELECT DISTINCT ON (x.s, x.e) p_restaurant_id, x.s, x.e, true, old.closed_at, old.closed_by
  FROM old CROSS JOIN LATERAL (VALUES
    (old.period_start, LEAST(old.period_end, p_start - 1)),
    (GREATEST(old.period_start, p_end + 1), old.period_end)) AS x(s, e)
  WHERE x.s <= x.e
  ORDER BY x.s, x.e, old.closed_at DESC NULLS LAST
  ON CONFLICT (restaurant_id, period_start, period_end)
  DO UPDATE SET is_closed = true, closed_at = EXCLUDED.closed_at, closed_by = EXCLUDED.closed_by, updated_at = now();
$$;

-- ---------------------------------------------------------------------------
-- 6. Close and reopen (open to clients; the owner check is in the function)
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_close_checklist(p_restaurant_id uuid, p_month date, p_include_earlier boolean DEFAULT false)
RETURNS TABLE (period_start date, check_key text, status text, count integer, detail text, can_waive boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_month date := date_trunc('month', p_month)::date;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT c.period_start, c.check_key, c.status, c.count, c.detail, c.can_waive
  FROM ledger_close_checks(p_restaurant_id,
    CASE WHEN p_include_earlier THEN ledger_open_months_before(p_restaurant_id, v_month) ELSE '{}' END || v_month) c
  ORDER BY c.period_start, c.item_order;
END $$;

-- The months that a user can close or reopen, the latest first.
CREATE FUNCTION public.get_close_months(p_restaurant_id uuid)
RETURNS TABLE (period_start date, is_closed boolean, closed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_this_month date := date_trunc('month', ledger_local_today(p_restaurant_id))::date;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT m.s, c.all_closed, CASE WHEN c.all_closed THEN c.closed_at END
  FROM (SELECT g::date AS s, (g + interval '1 month - 1 day')::date AS e
        FROM generate_series(
          GREATEST(date_trunc('month', COALESCE(
                     (SELECT min(entry_date) FROM journal_entries WHERE restaurant_id = p_restaurant_id),
                     v_this_month - 1)), v_this_month - interval '60 months'),
          v_this_month - interval '1 month', interval '1 month') g) m
  CROSS JOIN LATERAL (
    SELECT bool_and(fp.id IS NOT NULL) AS all_closed, max(fp.closed_at) AS closed_at
    FROM generate_series(m.s, m.e, interval '1 day') d
    LEFT JOIN fiscal_periods fp ON fp.restaurant_id = p_restaurant_id AND fp.is_closed
      AND d::date BETWEEN fp.period_start AND fp.period_end) c
  ORDER BY m.s DESC;
END $$;

-- p_reasons: {"uncategorized": "why the owner continues", ...}
CREATE FUNCTION public.close_fiscal_month(
  p_restaurant_id uuid, p_month date, p_reasons jsonb DEFAULT '{}', p_include_earlier boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_start   date := date_trunc('month', p_month)::date;
  v_end     date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_months  date[];
  v_month   date;
  v_checks  jsonb;
  v_items   jsonb;
  v_reasons jsonb;
  v_blocked text;
BEGIN
  PERFORM ledger_assert_signed_in_owner(p_restaurant_id);
  IF v_start IS NULL OR v_end >= ledger_local_today(p_restaurant_id) THEN
    RAISE EXCEPTION 'You can close a month only after its last day' USING ERRCODE = '22023';
  END IF;
  IF p_reasons IS NOT NULL AND jsonb_typeof(p_reasons) <> 'object' THEN
    RAISE EXCEPTION 'The reasons must be a JSON object' USING ERRCODE = '22023';
  END IF;

  -- No posting transaction is open after this lock. Each read below comes
  -- after it, so the checklist cannot be old at the commit.
  PERFORM ledger_lock_periods(p_restaurant_id);
  IF NOT EXISTS (
    SELECT 1 FROM generate_series(v_start, v_end, interval '1 day') d
    WHERE NOT EXISTS (SELECT 1 FROM fiscal_periods fp WHERE fp.restaurant_id = p_restaurant_id AND fp.is_closed
                      AND d::date BETWEEN fp.period_start AND fp.period_end)
  ) THEN
    RETURN jsonb_build_object('action', 'unchanged', 'months', '[]'::jsonb);
  END IF;

  v_months := ledger_open_months_before(p_restaurant_id, v_start);
  IF cardinality(v_months) > 0 AND NOT COALESCE(p_include_earlier, false) THEN
    RAISE EXCEPTION 'Close these months first: %',
      (SELECT string_agg(to_char(m, 'YYYY-MM'), ', ' ORDER BY m) FROM unnest(v_months) m) USING ERRCODE = 'LG065';
  END IF;
  v_months := v_months || v_start;

  SELECT jsonb_agg(to_jsonb(c) ORDER BY c.period_start, c.item_order),
         string_agg(to_char(c.period_start, 'YYYY-MM') || ' ' || c.check_key || ': ' || c.detail, ' ' ORDER BY c.period_start, c.item_order)
           FILTER (WHERE c.status NOT IN ('ok', 'not_applicable')
                     AND (NOT c.can_waive OR COALESCE(btrim(p_reasons ->> c.check_key), '') = ''))
    INTO v_checks, v_blocked
  FROM ledger_close_checks(p_restaurant_id, v_months) c;
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'The checklist is not complete. %', v_blocked USING ERRCODE = 'LG061';
  END IF;

  FOREACH v_month IN ARRAY v_months LOOP
    PERFORM ledger_split_closed_periods(p_restaurant_id, v_month, (v_month + interval '1 month - 1 day')::date);
    INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at, closed_by)
    VALUES (p_restaurant_id, v_month, (v_month + interval '1 month - 1 day')::date, true, now(), auth.uid())
    ON CONFLICT (restaurant_id, period_start, period_end)
    DO UPDATE SET is_closed = true, closed_at = now(), closed_by = auth.uid(), updated_at = now();

    SELECT jsonb_agg(c), COALESCE(jsonb_object_agg(c ->> 'check_key', p_reasons ->> (c ->> 'check_key'))
                                  FILTER (WHERE c ->> 'status' = 'open'), '{}')
      INTO v_items, v_reasons
    FROM jsonb_array_elements(v_checks) c WHERE (c ->> 'period_start')::date = v_month;
    PERFORM log_ledger_event(p_restaurant_id, 'closed', 'fiscal_period', NULL, NULL,
      jsonb_build_object('period_start', v_month, 'period_end', (v_month + interval '1 month - 1 day')::date,
                         'is_closed', true, 'checklist', v_items, 'reasons', v_reasons),
      (SELECT string_agg(key || ': ' || value, '; ' ORDER BY key) FROM jsonb_each_text(v_reasons)));
  END LOOP;

  -- The days before the month with no activity. An entry there would change the
  -- balance sheet of the closed month. A reopen can split the row.
  INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at, closed_by)
  SELECT p_restaurant_id, g.s, g.e, true, now(), auth.uid()
  FROM (SELECT COALESCE(max(period_end) OVER (ORDER BY period_start, period_end
                          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) + 1, DATE '1900-01-01') AS s,
               period_start - 1 AS e
        FROM fiscal_periods
        WHERE restaurant_id = p_restaurant_id AND is_closed AND period_start <= v_start) g
  WHERE g.s <= g.e
  ON CONFLICT (restaurant_id, period_start, period_end)
  DO UPDATE SET is_closed = true, closed_at = now(), closed_by = auth.uid(), updated_at = now();

  RETURN jsonb_build_object('action', 'closed', 'months', to_jsonb(v_months));
END $$;

CREATE FUNCTION public.reopen_fiscal_month(p_restaurant_id uuid, p_month date, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_start date := date_trunc('month', p_month)::date;
  v_end   date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_old   jsonb;
  v_later text;
BEGIN
  PERFORM ledger_assert_signed_in_owner(p_restaurant_id);
  IF v_start IS NULL OR COALESCE(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'Write the reason' USING ERRCODE = '22023';
  END IF;
  PERFORM ledger_lock_periods(p_restaurant_id);

  SELECT jsonb_agg(jsonb_build_object('period_start', period_start, 'period_end', period_end,
                                      'closed_at', closed_at, 'closed_by', closed_by) ORDER BY period_start)
    INTO v_old FROM fiscal_periods
  WHERE restaurant_id = p_restaurant_id AND is_closed AND period_start <= v_end AND period_end >= v_start;
  IF v_old IS NULL THEN
    RETURN jsonb_build_object('action', 'unchanged');
  END IF;
  SELECT string_agg(DISTINCT to_char(g, 'YYYY-MM'), ', ' ORDER BY to_char(g, 'YYYY-MM')) INTO v_later
  FROM fiscal_periods fp
  CROSS JOIN LATERAL generate_series(date_trunc('month', GREATEST(fp.period_start, v_end + 1)), fp.period_end, interval '1 month') g
  WHERE fp.restaurant_id = p_restaurant_id AND fp.is_closed AND fp.period_end > v_end;
  IF v_later IS NOT NULL THEN
    RAISE EXCEPTION 'Reopen these months first: %', v_later USING ERRCODE = 'LG065';
  END IF;

  PERFORM ledger_split_closed_periods(p_restaurant_id, v_start, v_end);
  INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed)
  VALUES (p_restaurant_id, v_start, v_end, false)
  ON CONFLICT (restaurant_id, period_start, period_end)
  DO UPDATE SET is_closed = false, closed_at = NULL, closed_by = NULL, updated_at = now();
  -- The first closed month is open again, so the empty days before it open too.
  DELETE FROM fiscal_periods fp
  WHERE fp.restaurant_id = p_restaurant_id AND fp.is_closed AND fp.period_start = DATE '1900-01-01'
    AND fp.period_end = v_start - 1;
  PERFORM log_ledger_event(p_restaurant_id, 'reopened', 'fiscal_period', NULL, jsonb_build_object('rows', v_old),
    jsonb_build_object('period_start', v_start, 'period_end', v_end, 'is_closed', false), btrim(p_reason));
  RETURN jsonb_build_object('action', 'reopened');
END $$;

-- ---------------------------------------------------------------------------
-- 7. Grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS fn,
           p.proname IN ('get_reconciliation_accounts', 'get_reconciliation_changes', 'start_bank_reconciliation',
             'set_reconciliation_lines_cleared', 'get_bank_reconciliation', 'cancel_bank_reconciliation',
             'finish_bank_reconciliation', 'undo_bank_reconciliation', 'get_close_checklist', 'get_close_months',
             'close_fiscal_month', 'reopen_fiscal_month') AS is_client
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
      'get_reconciliation_accounts', 'get_reconciliation_changes', 'start_bank_reconciliation',
      'set_reconciliation_lines_cleared', 'get_bank_reconciliation', 'cancel_bank_reconciliation',
      'finish_bank_reconciliation', 'undo_bank_reconciliation', 'get_close_checklist', 'get_close_months',
      'close_fiscal_month', 'reopen_fiscal_month',
      'ledger_assert_signed_in_owner', 'ledger_local_today', 'reconciliation_ledger_lines',
      'reconciliation_bank_accounts', 'ledger_uncategorized_days', 'reconciliation_banks',
      'reconciliation_changes', 'reconciliation_covers', 'reconciliation_totals', 'reconciliation_lock_bank_rows',
      'reconciliation_mark_bank_rows',
      'ledger_close_check_reconciliations', 'ledger_close_check_uncategorized',
      'ledger_close_check_payroll', 'ledger_close_check_depreciation',
      'ledger_close_checks', 'ledger_open_months_before', 'ledger_split_closed_periods',
      'guard_bank_reconciled_columns', 'guard_closed_month_entry', 'guard_closed_month_line',
      'log_reconciled_line_change')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.fn);
    IF f.is_client THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.fn);
    END IF;
  END LOOP;
END $$;
