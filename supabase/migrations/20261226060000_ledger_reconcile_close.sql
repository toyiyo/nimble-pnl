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

-- A deleted bank row leaves its account link in the history. The account then
-- still needs a proof.
CREATE FUNCTION public.log_deleted_bank_link()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM restaurants WHERE id = OLD.restaurant_id) THEN
    PERFORM log_ledger_event(OLD.restaurant_id, 'bank_deleted', 'connected_bank', OLD.id,
      jsonb_build_object('ledger_account_id', OLD.ledger_account_id, 'institution_name', OLD.institution_name,
                         'account_mask', OLD.account_mask));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER log_deleted_bank_link
  AFTER DELETE ON public.connected_banks
  FOR EACH ROW WHEN (OLD.ledger_account_id IS NOT NULL)
  EXECUTE FUNCTION public.log_deleted_bank_link();

-- The type of an account decides its place and its sign in each report, so a new
-- type changes the reports of a closed month.
CREATE FUNCTION public.guard_closed_month_account_type()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  -- This row is locked already, and a posting takes the period lock first. A wait
  -- here could deadlock, so the function does not wait.
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('ledger_period:' || OLD.restaurant_id, 0)) THEN
    RAISE EXCEPTION 'A different user changes the periods now. Try again' USING ERRCODE = 'lock_not_available';
  END IF;
  IF EXISTS (
    SELECT 1 FROM fiscal_periods fp
    JOIN journal_entries e ON e.restaurant_id = fp.restaurant_id AND e.entry_date BETWEEN fp.period_start AND fp.period_end
    JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE fp.restaurant_id = OLD.restaurant_id AND fp.is_closed AND l.account_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'This account has lines in a closed month. Its type and its normal balance cannot change'
      USING ERRCODE = 'LG002';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_closed_month_account_type
  BEFORE UPDATE OF account_type, normal_balance ON public.chart_of_accounts
  FOR EACH ROW WHEN ((OLD.account_type, OLD.normal_balance) IS DISTINCT FROM (NEW.account_type, NEW.normal_balance))
  EXECUTE FUNCTION public.guard_closed_month_account_type();

-- The other line of a transfer can come after the reconciliation. The mark then
-- gets its bank row, and that row gets the reconciled flag.
CREATE FUNCTION public.join_transfer_marks()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rows uuid[];
BEGIN
  WITH joined AS (
    UPDATE bank_reconciliation_lines m
    SET bank_transaction_id = x.other_id, source_key = 'bank|' || x.other_id
    FROM journal_entries e
    CROSS JOIN LATERAL (SELECT CASE WHEN e.reference_id = NEW.id THEN NEW.transfer_pair_id ELSE NEW.id END AS other_id) x
    WHERE e.restaurant_id = NEW.restaurant_id AND e.reference_type = 'bank_transfer'
      AND e.reference_id IN (NEW.id, NEW.transfer_pair_id)
      AND m.journal_entry_id = e.id AND m.bank_transaction_id IS NULL
    RETURNING m.bank_transaction_id
  )
  SELECT array_agg(DISTINCT bank_transaction_id) INTO v_rows FROM joined;
  IF v_rows IS NOT NULL THEN
    PERFORM reconciliation_mark_bank_rows(v_rows);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER join_transfer_marks
  AFTER INSERT OR UPDATE OF transfer_pair_id ON public.bank_transactions
  FOR EACH ROW WHEN (NEW.transfer_pair_id IS NOT NULL)
  EXECUTE FUNCTION public.join_transfer_marks();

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
-- category. A transfer entry has one bank row as its reference: the outflow row,
-- or the row that started the transfer. The line with the sign of that row stands
-- for it. The other line stands for the paired row, which can come later. A
-- saved mark is the first source, because an undo deletes the pair link.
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
    SELECT CASE e.reference_type
      WHEN 'bank_transaction' THEN e.reference_id
      WHEN 'bank_transfer' THEN COALESCE(
        (SELECT m.bank_transaction_id
         FROM bank_reconciliation_lines m JOIN bank_reconciliations r ON r.id = m.reconciliation_id
         WHERE m.journal_entry_id = COALESCE(e.reverses_entry_id, e.id) AND r.account_id = a.id
           AND m.bank_transaction_id IS NOT NULL LIMIT 1),
        (SELECT CASE
           WHEN ((l.debit_amount > l.credit_amount) = (t.amount > 0)) <> (e.reverses_entry_id IS NOT NULL) THEN t.id
           ELSE COALESCE(t.transfer_pair_id,
                         (SELECT p.id FROM bank_transactions p WHERE p.transfer_pair_id = t.id LIMIT 1)) END
         FROM bank_transactions t WHERE t.id = e.reference_id))
    END AS id) b
  WHERE a.id = p_account_id AND e.restaurant_id = a.restaurant_id AND e.entry_date <= p_through;
$$;

-- The ledger account of each bank. NULL when the bank has no link, or when the
-- link has the wrong type: a card needs a liability, and a bank needs an asset.
CREATE FUNCTION public.reconciliation_bank_accounts(p_restaurant_id uuid)
RETURNS TABLE (connected_bank_id uuid, account_id uuid, is_card boolean, is_open boolean, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT cb.id, CASE WHEN COALESCE(k.kind, a.account_type::text) = a.account_type::text THEN a.id END,
         COALESCE(k.kind, a.account_type::text, 'asset') = 'liability',
         cb.status <> 'disconnected', cb.created_at
  FROM connected_banks cb
  LEFT JOIN chart_of_accounts a ON a.id = cb.ledger_account_id
  CROSS JOIN LATERAL (SELECT bank_ledger_account_type(cb.id) AS kind) k
  WHERE cb.restaurant_id = p_restaurant_id;
$$;

-- One row for each account that a user can reconcile, and one for each open bank
-- with no correct link (problem = not_linked). A disconnected bank is in the
-- list only when no open bank uses its account. An account with no bank row is
-- in the list when it has a report, or when a bank had a link to it. So the
-- delete of a bank row does not delete the need for a proof.
CREATE FUNCTION public.reconciliation_banks(p_restaurant_id uuid)
RETURNS TABLE (connected_bank_id uuid, account_id uuid, is_card boolean, is_open boolean, problem text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH banks AS MATERIALIZED (SELECT * FROM reconciliation_bank_accounts(p_restaurant_id)),
  closed AS (
    SELECT DISTINCT ON (b.account_id) b.* FROM banks b
    WHERE NOT b.is_open AND NOT EXISTS (SELECT 1 FROM banks o WHERE o.is_open AND o.account_id = b.account_id)
    ORDER BY b.account_id, b.created_at DESC
  )
  SELECT b.connected_bank_id, b.account_id, b.is_card, true, CASE WHEN b.account_id IS NULL THEN 'not_linked' END
  FROM banks b WHERE b.is_open
  UNION ALL
  SELECT b.connected_bank_id, b.account_id, b.is_card, false, NULL FROM closed b
  WHERE EXISTS (SELECT 1 FROM journal_entry_lines l WHERE l.account_id = b.account_id)
  UNION ALL
  SELECT NULL, a.id, a.account_type = 'liability', false, NULL
  FROM chart_of_accounts a
  WHERE a.restaurant_id = p_restaurant_id
    AND a.id IN (
      SELECT r.account_id FROM bank_reconciliations r WHERE r.restaurant_id = p_restaurant_id AND r.status = 'completed'
      UNION
      SELECT x.id::uuid FROM ledger_history h
      CROSS JOIN LATERAL (VALUES (h.old_values ->> 'ledger_account_id'), (h.new_values ->> 'ledger_account_id')) x(id)
      WHERE h.restaurant_id = p_restaurant_id AND h.entity_type = 'connected_bank' AND x.id IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM banks b WHERE b.account_id = a.id);
$$;

-- Does a statement prove an account at a month end? yes, reason or no.
-- A bank needs a statement on or after that day. A card often has a statement in
-- the middle of the month, so a date in the month is sufficient. The last day of
-- the earlier month needs a written reason, and never proves a month of 31 days:
-- the limit is 31 days with the last day included.
CREATE FUNCTION public.reconciliation_covers(p_statement_date date, p_is_card boolean, p_month_end date)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE
    WHEN p_statement_date >= p_month_end THEN 'yes'
    WHEN p_is_card AND p_statement_date >= date_trunc('month', p_month_end)::date THEN 'yes'
    WHEN p_is_card AND p_statement_date = date_trunc('month', p_month_end)::date - 1
      AND p_statement_date >= p_month_end - 30 THEN 'reason'
    ELSE 'no' END;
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

-- The lines with no clear mark, for each account with a report and each month end.
-- new: on or before the proof date, and no report holds the line. Somebody added
--   it after the finish, so the old proof is not valid. This blocks a close.
-- open: a report lists it as open, or it comes after a card statement. This is a
--   warning.
-- A group with a sum of 0.00 has no effect, for example a new category. A group
-- that has the total of the report again is also correct.
CREATE FUNCTION public.reconciliation_open_lines(p_restaurant_id uuid, p_month_ends date[])
RETURNS TABLE (month_end date, account_id uuid, reconciliation_id uuid, statement_date date, line_id uuid,
               source_key text, entry_date date, description text, amount numeric, is_new boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH recs AS MATERIALIZED (
    SELECT br.id, br.account_id, br.statement_date, a.account_type = 'liability' AS is_card
    FROM bank_reconciliations br JOIN chart_of_accounts a ON a.id = br.account_id
    WHERE br.restaurant_id = p_restaurant_id AND br.status = 'completed'
  ), rows AS MATERIALIZED (
    SELECT m.journal_entry_line_id AS line_id, bool_or(m.state = 'cleared') AS is_cleared
    FROM recs JOIN bank_reconciliation_lines m ON m.reconciliation_id = recs.id
    GROUP BY m.journal_entry_line_id
  ), ledger AS MATERIALIZED (
    -- One read of the ledger for each account.
    SELECT x.account_id, l.*
    FROM (SELECT DISTINCT recs.account_id FROM recs) x
    CROSS JOIN LATERAL reconciliation_ledger_lines(x.account_id, (SELECT max(e) FROM unnest(p_month_ends) e)) l
  ), unmarked AS MATERIALIZED (
    SELECT l.*, rows.line_id IS NULL AS not_held
    FROM ledger l LEFT JOIN rows ON rows.line_id = l.line_id
    WHERE rows.is_cleared IS NOT TRUE
  ), targets AS (
    SELECT e.day, f.* FROM unnest(p_month_ends) e(day)
    CROSS JOIN LATERAL (SELECT DISTINCT ON (r.account_id) r.* FROM recs r
                        WHERE r.statement_date >= e.day OR r.is_card
                        ORDER BY r.account_id, r.statement_date < e.day, abs(r.statement_date - e.day)) f
  ), found AS (
    SELECT t.day, t.account_id, t.id AS rec_id, t.statement_date, u.line_id, u.entry_id, u.reversed_by, u.reverses,
           u.source_key, u.entry_date, u.description, u.amount,
           u.not_held AND u.entry_date <= t.statement_date AS is_new
    FROM targets t JOIN unmarked u ON u.account_id = t.account_id AND u.entry_date <= t.day
  ), grouped AS (
    SELECT f.*, sum(f.amount) OVER w AS group_total, array_agg(f.entry_id) OVER w AS group_entries
    FROM found f WINDOW w AS (PARTITION BY f.day, f.account_id, f.source_key, f.is_new)
  ), new_groups AS MATERIALIZED (
    SELECT DISTINCT g.day, g.account_id, g.rec_id, g.statement_date, g.source_key, LEAST(g.day, g.statement_date) AS as_of
    FROM grouped g WHERE g.is_new AND g.group_total <> 0
  ), books AS (
    SELECT n.day, n.account_id, n.source_key, sum(l.amount) AS total
    FROM new_groups n JOIN ledger l ON l.account_id = n.account_id AND l.source_key = n.source_key AND l.entry_date <= n.as_of
    GROUP BY 1, 2, 3
  ), held AS (
    SELECT n.day, n.account_id, n.source_key, sum(m.amount) AS total
    FROM new_groups n
    JOIN recs k ON k.account_id = n.account_id AND k.statement_date <= n.statement_date
    JOIN bank_reconciliation_lines m ON m.reconciliation_id = k.id AND m.source_key = n.source_key AND m.entry_date <= n.as_of
     AND (k.id = n.rec_id OR m.state = 'cleared')
    GROUP BY 1, 2, 3
  ), settled AS (
    SELECT b.day, b.account_id, b.source_key FROM books b JOIN held h USING (day, account_id, source_key) WHERE b.total = h.total
  )
  SELECT g.day, g.account_id, g.rec_id, g.statement_date, g.line_id, g.source_key, g.entry_date, g.description,
         g.amount, g.is_new
  FROM grouped g
  WHERE g.group_total <> 0
    AND NOT (g.is_new AND EXISTS (SELECT 1 FROM settled z WHERE z.day = g.day AND z.account_id = g.account_id
                                  AND z.source_key = g.source_key))
    -- The two lines of a reversed pair do not count.
    AND NOT COALESCE(g.reversed_by = ANY (g.group_entries) OR g.reverses = ANY (g.group_entries), false);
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
  SELECT DISTINCT ON (COALESCE(b.account_id, b.connected_bank_id))
         b.connected_bank_id, b.account_id, COALESCE(cb.institution_name, a.account_name), cb.account_mask, a.account_name,
         b.is_card, b.problem, last.statement_date, last.end_balance, open.id
  FROM reconciliation_banks(p_restaurant_id) b
  LEFT JOIN connected_banks cb ON cb.id = b.connected_bank_id
  LEFT JOIN chart_of_accounts a ON a.id = b.account_id
  LEFT JOIN LATERAL (SELECT r.statement_date, r.end_balance FROM bank_reconciliations r
                     WHERE r.account_id = b.account_id AND r.status = 'completed'
                     ORDER BY r.statement_date DESC LIMIT 1) last ON true
  LEFT JOIN bank_reconciliations open ON open.account_id = b.account_id AND open.status = 'in_progress'
  ORDER BY COALESCE(b.account_id, b.connected_bank_id), cb.created_at;
END $$;

CREATE FUNCTION public.get_reconciliation_changes(p_restaurant_id uuid)
RETURNS TABLE (reconciliation_id uuid, account_id uuid, statement_date date, entry_date date,
               description text, cleared_amount numeric, current_amount numeric, balance_effect numeric,
               problem text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  -- The report dates, plus the month ends that the reports cover: the close uses
  -- those.
  v_report_days date[] := ARRAY(SELECT DISTINCT r.statement_date FROM bank_reconciliations r
                                WHERE r.restaurant_id = p_restaurant_id AND r.status = 'completed');
  v_month_ends  date[];
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  SELECT ARRAY(SELECT (g + interval '1 month - 1 day')::date
               FROM generate_series(date_trunc('month', d.first_day), d.last_day, interval '1 month') g) INTO v_month_ends
  FROM (SELECT min(m.entry_date) AS first_day, max(r.statement_date) AS last_day
        FROM bank_reconciliations r JOIN bank_reconciliation_lines m ON m.reconciliation_id = r.id
        WHERE r.restaurant_id = p_restaurant_id AND r.status = 'completed') d;
  RETURN QUERY
  WITH changed AS (
    -- Each record one time, at the first date where it breaks the balance.
    SELECT DISTINCT ON (c.account_id, c.source_key) c.*
    FROM (SELECT * FROM reconciliation_changes(p_restaurant_id)
          UNION ALL SELECT * FROM reconciliation_changes(p_restaurant_id, v_month_ends)) c
    ORDER BY c.account_id, c.source_key, (c.balance_effect <> 0) DESC, c.through, c.statement_date
  ), added AS (
    SELECT DISTINCT ON (o.line_id) o.* FROM reconciliation_open_lines(p_restaurant_id, v_report_days || v_month_ends) o
    WHERE o.is_new AND NOT EXISTS (SELECT 1 FROM changed c WHERE c.account_id = o.account_id AND c.source_key = o.source_key)
    ORDER BY o.line_id, o.month_end
  )
  SELECT c.reconciliation_id, c.account_id, c.statement_date, c.entry_date, c.description,
         c.cleared_amount, c.current_amount, c.balance_effect, 'changed_line' FROM changed c
  UNION ALL
  SELECT o.reconciliation_id, o.account_id, o.statement_date, o.entry_date, o.description,
         0::numeric, o.amount, o.amount, 'new_line' FROM added o
  ORDER BY 3, 4, 5;
END $$;

-- Start, or change the statement details of the reconciliation in progress.
-- p_account_id is for an account with no bank row. Then p_connected_bank_id is NULL.
CREATE FUNCTION public.start_bank_reconciliation(
  p_connected_bank_id uuid, p_statement_date date, p_end_balance numeric,
  p_interest numeric DEFAULT 0, p_fee numeric DEFAULT 0, p_account_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_account    uuid;
  v_problem    text;
  v_id         uuid;
  v_last       date;
  v_last_end   numeric;
BEGIN
  IF p_connected_bank_id IS NOT NULL THEN
    SELECT restaurant_id INTO v_restaurant FROM connected_banks WHERE id = p_connected_bank_id;
  ELSE
    SELECT restaurant_id INTO v_restaurant FROM chart_of_accounts WHERE id = p_account_id;
  END IF;
  PERFORM ledger_assert_access(v_restaurant);

  IF p_statement_date IS NULL OR p_statement_date > ledger_local_today(v_restaurant) THEN
    RAISE EXCEPTION 'The statement date must be today or earlier' USING ERRCODE = '22023';
  END IF;
  IF p_end_balance IS NULL OR p_interest IS NULL OR p_fee IS NULL OR p_interest < 0 OR p_fee < 0
     OR p_end_balance <> round(p_end_balance, 2) OR p_interest <> round(p_interest, 2) OR p_fee <> round(p_fee, 2) THEN
    RAISE EXCEPTION 'Enter each amount in whole cents. The interest and the fee cannot be negative' USING ERRCODE = '22023';
  END IF;

  SELECT b.account_id, b.problem INTO v_account, v_problem
  FROM reconciliation_banks(v_restaurant) b
  WHERE b.connected_bank_id = p_connected_bank_id
     OR (p_connected_bank_id IS NULL AND b.connected_bank_id IS NULL AND b.account_id = p_account_id);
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
      AND reconciliation_covers(v_rec.statement_date, v_card, fp.period_end) <> 'no'
      AND reconciliation_covers(v_previous, v_card, fp.period_end) = 'no'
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
-- p_lines: {account_id: {new, new_total, open, open_total}} on p_end.
-- The caller computes both one time for all months.
CREATE FUNCTION public.ledger_close_check_reconciliations(
  p_restaurant_id uuid, p_start date, p_end date, p_broken uuid[], p_lines jsonb)
RETURNS TABLE (check_key text, status text, count integer, detail text, can_waive boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_total      integer;
  v_open       integer;
  v_names      text;
  v_can_waive  boolean;
  v_late       text;
  v_late_count integer;
BEGIN
  -- An open bank needs a proof when it has activity up to the end of the month.
  -- An account with no open bank needs one when an entry of the month stands, or
  -- when it has a balance at the end of the month.
  WITH banks AS (
    SELECT DISTINCT ON (COALESCE(b.account_id, b.connected_bank_id)) b.*,
           COALESCE(cb.institution_name || COALESCE(' ' || cb.account_mask, ''), a.account_name) AS name,
           (SELECT max(x.statement_date) FROM bank_reconciliations x
            WHERE x.account_id = b.account_id AND x.status = 'completed') AS last_date
    FROM reconciliation_banks(p_restaurant_id) b
    LEFT JOIN connected_banks cb ON cb.id = b.connected_bank_id
    LEFT JOIN chart_of_accounts a ON a.id = b.account_id
    ORDER BY COALESCE(b.account_id, b.connected_bank_id), cb.created_at
  ), needed AS (
    SELECT b.*, reconciliation_covers(b.last_date, b.is_card, p_end) AS covers,
           COALESCE(b.account_id = ANY (p_broken), false) AS broken,
           p_lines -> b.account_id::text AS lines
    FROM banks b
    WHERE CASE WHEN b.is_open THEN
            EXISTS (SELECT 1 FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
                    WHERE l.account_id = b.account_id AND e.entry_date <= p_end)
          ELSE
            EXISTS (SELECT 1 FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
                    WHERE l.account_id = b.account_id AND e.entry_date BETWEEN p_start AND p_end
                      AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL)
            OR (SELECT sum(l.debit_amount - l.credit_amount) FROM journal_entry_lines l
                JOIN journal_entries e ON e.id = l.journal_entry_id
                WHERE l.account_id = b.account_id AND e.entry_date <= p_end) <> 0
          END
       OR EXISTS (SELECT 1 FROM bank_transactions bt JOIN restaurants rest ON rest.id = bt.restaurant_id
                  WHERE bt.connected_bank_id = b.connected_bank_id
                    AND bank_txn_entry_day(bt.transaction_date, rest.timezone) <= p_end
                    AND (b.is_open OR bank_txn_entry_day(bt.transaction_date, rest.timezone) >= p_start))
  ), judged AS (
    SELECT n.*, COALESCE((n.lines ->> 'new')::int, 0) AS new_count, COALESCE((n.lines ->> 'open')::int, 0) AS open_count,
           n.problem IS NOT NULL OR n.covers = 'no' AS no_proof
    FROM needed n
  ), told AS (
    SELECT j.*, j.no_proof OR j.broken OR j.new_count > 0 AS is_blocked, j.covers = 'reason' AS needs_reason,
           j.name || CASE
             WHEN j.problem IS NOT NULL THEN ' (no ledger account)'
             WHEN j.no_proof THEN ''
             WHEN j.broken THEN ' (a reconciled line changed)'
             WHEN j.new_count > 0 THEN format(' (%s new %s after the reconciliation, total %s)', j.new_count,
               CASE WHEN j.new_count = 1 THEN 'line' ELSE 'lines' END, j.lines ->> 'new_total')
             ELSE format(' (the last statement is from %s: write a reason to use it)', j.last_date) END AS open_text,
           format('%s: %s %s, total %s', j.name, j.open_count,
                  CASE WHEN j.open_count = 1 THEN 'line' ELSE 'lines' END, j.lines ->> 'open_total') AS late_text
    FROM judged j
  )
  SELECT count(*), count(*) FILTER (WHERE t.is_blocked OR t.needs_reason),
         string_agg(t.open_text, ', ' ORDER BY t.name) FILTER (WHERE t.is_blocked OR t.needs_reason),
         COALESCE(bool_and(t.needs_reason AND NOT t.is_blocked) FILTER (WHERE t.is_blocked OR t.needs_reason), false),
         COALESCE(sum(t.open_count) FILTER (WHERE t.covers <> 'no'), 0),
         string_agg(t.late_text, '; ' ORDER BY t.name) FILTER (WHERE t.open_count > 0 AND t.covers <> 'no')
    INTO v_total, v_open, v_names, v_can_waive, v_late_count, v_late
  FROM told t;
  RETURN QUERY SELECT 'reconciliations',
    CASE WHEN v_total = 0 THEN 'not_applicable' WHEN v_open = 0 THEN 'ok' ELSE 'open' END,
    -- With the status ok, the count is a warning and not a block.
    CASE WHEN v_open = 0 THEN v_late_count ELSE v_open END,
    CASE WHEN v_total = 0 THEN 'No bank or card has activity.'
         WHEN v_open = 0 THEN 'Each account agrees with its statement.'
         ELSE 'Not proved through ' || p_end || ': ' || v_names || '.' END
      || COALESCE(' Not on a statement yet: ' || v_late || '.', ''),
    v_can_waive;
END $$;

-- The bank lines with a reconciled mark that no completed report proves. The old
-- screen wrote these marks. The new functions do not make them.
CREATE FUNCTION public.old_reconciled_marks(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_date date, description text, amount numeric, is_categorized boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bt.id, bank_txn_entry_day(bt.transaction_date, r.timezone), bt.description, bt.amount, bt.is_categorized
  FROM bank_transactions bt JOIN restaurants r ON r.id = bt.restaurant_id
  WHERE bt.restaurant_id = p_restaurant_id AND bt.is_reconciled
    AND NOT EXISTS (
      SELECT 1 FROM bank_reconciliation_lines m
      JOIN bank_reconciliations b ON b.id = m.reconciliation_id AND b.status = 'completed'
      WHERE m.bank_transaction_id = bt.id AND m.state = 'cleared' HAVING sum(m.amount) <> 0);
$$;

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
    CASE WHEN v_open = 0 THEN 'Each bank line has a category.' ELSE v_open || ' bank lines have no category.' END
      -- Such a line refuses each change, and no report can be undone.
      || CASE WHEN v_open > 0 AND EXISTS (
           SELECT 1 FROM old_reconciled_marks(p_restaurant_id) o
           WHERE NOT o.is_categorized AND o.entry_date BETWEEN p_start AND p_end)
         THEN ' Some lines have an old reconciled mark with no report. An owner can clear these marks with clear_old_reconciled_marks.'
         ELSE '' END;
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

-- The six items of each month, in order. The owner cannot waive the trial balance
-- or the proof of an account. One case of a card needs only a reason.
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
  ), lines AS MATERIALIZED (
    SELECT x.month_end, jsonb_object_agg(x.account_id, jsonb_build_object(
             'new', x.new_count, 'new_total', x.new_total, 'open', x.open_count, 'open_total', x.open_total)) AS by_account
    FROM (SELECT o.month_end, o.account_id,
                 count(*) FILTER (WHERE o.is_new) AS new_count, sum(o.amount) FILTER (WHERE o.is_new) AS new_total,
                 count(*) FILTER (WHERE NOT o.is_new) AS open_count, sum(o.amount) FILTER (WHERE NOT o.is_new) AS open_total
          FROM reconciliation_open_lines(p_restaurant_id, ARRAY(SELECT e FROM months)) o
          GROUP BY o.month_end, o.account_id) x
    GROUP BY x.month_end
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
  SELECT m.s, x.n, x.check_key, x.status, x.count, x.detail, x.can_waive
  FROM m CROSS JOIN LATERAL (
    SELECT 1 AS n, c.* FROM ledger_close_check_reconciliations(
      p_restaurant_id, m.s, m.e, m.ids, COALESCE((SELECT by_account FROM lines WHERE lines.month_end = m.e), '{}')) c
    UNION ALL SELECT 2, c.*, true FROM ledger_close_check_uncategorized(p_restaurant_id, m.s, m.e) c
    UNION ALL
    SELECT 3, 'clearing_accounts',
           CASE WHEN c.total = 0 THEN 'not_applicable' WHEN c.open_count = 0 THEN 'ok' ELSE 'open' END, c.open_count,
           CASE WHEN c.total = 0 THEN 'No clearing account is set.'
                WHEN c.open_count = 0 THEN 'Each clearing account has a balance of 0.00.'
                ELSE 'Explain the balance on ' || m.e || ': ' || c.names || '.' END, true
    FROM explained c WHERE c.s = m.s
    UNION ALL SELECT 4, c.*, true FROM ledger_close_check_payroll(p_restaurant_id, m.s, m.e) c
    UNION ALL SELECT 5, c.*, true FROM ledger_close_check_depreciation(p_restaurant_id, m.s, m.e) c
    UNION ALL
    SELECT 6, 'trial_balance', CASE WHEN t.difference = 0 THEN 'ok' ELSE 'open' END,
           CASE WHEN t.difference = 0 THEN 0 ELSE 1 END,
           CASE WHEN t.difference = 0 THEN 'Debits equal credits.'
                ELSE 'Debits and credits differ by ' || t.difference || '.' END, false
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

-- p_reasons: {"uncategorized": {"reason": "why the owner continues", "count": 2}, ...}
-- count is the number of open items that the owner saw, for all months together.
-- A different present number refuses the reason.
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
  v_changed text;
  v_gap     record;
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
                     AND (NOT c.can_waive OR COALESCE(btrim(p_reasons -> c.check_key ->> 'reason'), '') = '')),
         string_agg(DISTINCT format('%s was %s and is %s.', c.check_key,
                                    COALESCE(p_reasons -> c.check_key ->> 'count', 'not known'), c.open_count), ' ')
           FILTER (WHERE c.status NOT IN ('ok', 'not_applicable')
                     AND p_reasons -> c.check_key ->> 'count' IS DISTINCT FROM c.open_count::text)
    INTO v_checks, v_blocked, v_changed
  FROM (SELECT x.*, sum(x.count) FILTER (WHERE x.status = 'open') OVER (PARTITION BY x.check_key) AS open_count
        FROM ledger_close_checks(p_restaurant_id, v_months) x) c;
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'The checklist is not complete. %', v_blocked USING ERRCODE = 'LG061';
  ELSIF v_changed IS NOT NULL THEN
    RAISE EXCEPTION 'The checklist changed after you read it. %', v_changed USING ERRCODE = 'LG061';
  END IF;

  FOREACH v_month IN ARRAY v_months LOOP
    PERFORM ledger_split_closed_periods(p_restaurant_id, v_month, (v_month + interval '1 month - 1 day')::date);
    INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at, closed_by)
    VALUES (p_restaurant_id, v_month, (v_month + interval '1 month - 1 day')::date, true, now(), auth.uid())
    ON CONFLICT (restaurant_id, period_start, period_end)
    DO UPDATE SET is_closed = true, closed_at = now(), closed_by = auth.uid(), updated_at = now();

    SELECT jsonb_agg(c), COALESCE(jsonb_object_agg(c ->> 'check_key', p_reasons -> (c ->> 'check_key'))
                                  FILTER (WHERE c ->> 'status' = 'open'), '{}')
      INTO v_items, v_reasons
    FROM jsonb_array_elements(v_checks) c WHERE (c ->> 'period_start')::date = v_month;
    PERFORM log_ledger_event(p_restaurant_id, 'closed', 'fiscal_period', NULL, NULL,
      jsonb_build_object('period_start', v_month, 'period_end', (v_month + interval '1 month - 1 day')::date,
                         'is_closed', true, 'checklist', v_items, 'reasons', v_reasons),
      (SELECT string_agg(key || ': ' || (value ->> 'reason'), '; ' ORDER BY key) FROM jsonb_each(v_reasons)));
  END LOOP;

  -- The days before the month with no activity. An entry there would change the
  -- balance sheet of the closed month. A reopen can split the row.
  FOR v_gap IN
    SELECT g.s, g.e
    FROM (SELECT COALESCE(max(period_end) OVER (ORDER BY period_start, period_end
                            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) + 1, DATE '1900-01-01') AS s,
                 period_start - 1 AS e
          FROM fiscal_periods
          WHERE restaurant_id = p_restaurant_id AND is_closed AND period_start <= v_start) g
    WHERE g.s <= g.e
  LOOP
    INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at, closed_by)
    VALUES (p_restaurant_id, v_gap.s, v_gap.e, true, now(), auth.uid())
    ON CONFLICT (restaurant_id, period_start, period_end)
    DO UPDATE SET is_closed = true, closed_at = now(), closed_by = auth.uid(), updated_at = now();
    -- One history row for each empty month. The time before the first month has one.
    PERFORM log_ledger_event(p_restaurant_id, 'closed', 'fiscal_period', NULL, NULL,
      jsonb_build_object('period_start', x.s, 'period_end', x.e, 'is_closed', true), 'No activity')
    FROM (
      SELECT v_gap.s AS s, v_gap.e AS e WHERE v_gap.s = DATE '1900-01-01'
      UNION ALL
      SELECT GREATEST(g::date, v_gap.s), LEAST((g + interval '1 month - 1 day')::date, v_gap.e)
      FROM generate_series(date_trunc('month', v_gap.s), v_gap.e, interval '1 month') g
      WHERE v_gap.s <> DATE '1900-01-01') x;
  END LOOP;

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

-- The report for the owner. Each row has the token of this preview.
CREATE FUNCTION public.get_old_reconciled_marks(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_date date, description text, amount numeric, is_categorized boolean,
               preview_token text, total_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_signed_in_owner(p_restaurant_id);
  RETURN QUERY
  WITH o AS MATERIALIZED (SELECT * FROM old_reconciled_marks(p_restaurant_id))
  SELECT o.*, (SELECT md5(string_agg(x.bank_transaction_id::text, ',' ORDER BY x.bank_transaction_id)) FROM o x),
         -- The API can cut a long list. The user must see how many flags change.
         (SELECT count(*)::integer FROM o x)
  FROM o ORDER BY o.entry_date, o.bank_transaction_id;
END $$;

-- Clear the marks of the preview. This posts nothing. The rule of the repairs of
-- package 4 applies: a confirm, and the token of the current preview.
CREATE FUNCTION public.clear_old_reconciled_marks(p_restaurant_id uuid, p_preview_token text, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_ids   uuid[];
  v_count integer;
BEGIN
  PERFORM ledger_assert_signed_in_owner(p_restaurant_id);
  PERFORM ledger_lock_bank_lines(ARRAY(SELECT bank_transaction_id FROM old_reconciled_marks(p_restaurant_id)));
  -- This read comes after the locks. A finish can prove a line before them.
  v_ids := ARRAY(SELECT bank_transaction_id FROM old_reconciled_marks(p_restaurant_id) ORDER BY 1);
  PERFORM assert_repair_confirmed(p_confirm, p_preview_token,
    md5(array_to_string(v_ids, ',')));
  UPDATE bank_transactions SET is_reconciled = false, reconciled_at = NULL, reconciled_by = NULL, updated_at = now()
  WHERE id = ANY (v_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM log_ledger_event(p_restaurant_id, 'old_reconciled_marks_cleared', 'restaurant', p_restaurant_id,
    jsonb_build_object('bank_transaction_ids', to_jsonb(v_ids)), jsonb_build_object('cleared', v_count));
  RETURN jsonb_build_object('cleared', v_count);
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
             'close_fiscal_month', 'reopen_fiscal_month', 'get_old_reconciled_marks',
             'clear_old_reconciled_marks') AS is_client
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
      'get_reconciliation_accounts', 'get_reconciliation_changes', 'start_bank_reconciliation',
      'set_reconciliation_lines_cleared', 'get_bank_reconciliation', 'cancel_bank_reconciliation',
      'finish_bank_reconciliation', 'undo_bank_reconciliation', 'get_close_checklist', 'get_close_months',
      'close_fiscal_month', 'reopen_fiscal_month', 'get_old_reconciled_marks', 'clear_old_reconciled_marks',
      'old_reconciled_marks', 'reconciliation_open_lines', 'log_deleted_bank_link',
      'guard_closed_month_account_type', 'join_transfer_marks',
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
