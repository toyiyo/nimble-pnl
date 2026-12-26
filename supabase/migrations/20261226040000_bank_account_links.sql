-- Link each bank or card account to one ledger account.
-- Design: docs/accounting/packages/04-bank-accounts.md. Contract: docs/accounting/CONTRACTS.md.

-- The role of the old transfer clearing accounts. New restaurants do not get
-- these accounts.
INSERT INTO public.ledger_account_roles (restaurant_id, role, qualifier, account_id)
SELECT restaurant_id, 'transfer_clearing', CASE account_code WHEN '1050' THEN '' ELSE 'equity' END, id
FROM public.chart_of_accounts
WHERE (account_code = '1050' AND account_name = 'Transfer Clearing Account' AND account_type = 'asset')
   OR (account_code = '3010' AND account_name = 'Inter-Account Transfer' AND account_type = 'equity')
ON CONFLICT DO NOTHING;

-- The older PDF import put each upload of a restaurant in one shared row. The
-- result is 0 for a normal row.
CREATE FUNCTION public.bank_row_upload_count(p_connected_bank_id uuid, p_restaurant_id uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT count(DISTINCT t.statement_upload_id)::int
  FROM connected_banks b
  JOIN bank_transactions t ON t.connected_bank_id = b.id AND t.restaurant_id = b.restaurant_id
  WHERE b.id = p_connected_bank_id AND b.restaurant_id = p_restaurant_id
    AND b.stripe_financial_account_id LIKE 'manual\_%';
$$;

-- asset, liability, or NULL when the bank did not give the kind.
CREATE FUNCTION public.bank_ledger_account_type(p_connected_bank_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN x.account_type ILIKE '%credit%' THEN 'liability'
              WHEN lower(x.account_type) IN ('checking', 'savings') THEN 'asset' END
  FROM bank_account_balances x
  WHERE x.connected_bank_id = p_connected_bank_id AND x.account_type IS NOT NULL
  ORDER BY (x.stripe_financial_account_id IS NOT NULL) DESC, x.as_of_date DESC LIMIT 1;
$$;

-- The name of a bank row on a screen: "Test Bank ••0001".
CREATE FUNCTION public.bank_row_label(p_bank public.connected_banks)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT concat_ws(' ••', p_bank.institution_name, NULLIF(p_bank.account_mask, ''));
$$;

-- A bank line and its bank must have the same restaurant. The new key has the
-- name of the old key, so one key links the two tables and the REST embeds stay
-- clear. NOT VALID: production can have old rows that break the rule.
-- count_bank_lines_with_wrong_restaurant() counts them. When the result is 0,
-- run ALTER TABLE ... VALIDATE CONSTRAINT.
ALTER TABLE public.bank_transactions
  DROP CONSTRAINT bank_transactions_connected_bank_id_fkey,
  ADD CONSTRAINT bank_transactions_connected_bank_id_fkey
    FOREIGN KEY (connected_bank_id, restaurant_id)
    REFERENCES public.connected_banks (id, restaurant_id) ON DELETE CASCADE NOT VALID;
CREATE FUNCTION public.count_bank_lines_with_wrong_restaurant()
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT count(*) FROM bank_transactions t
  JOIN connected_banks b ON b.id = t.connected_bank_id
  WHERE b.restaurant_id <> t.restaurant_id;
$$;

-- Clients can update connected_banks directly, so a trigger holds the rules and
-- writes the history.
CREATE FUNCTION public.connected_banks_check_ledger_account()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  -- A reconnect keeps the earlier link. It must not fail: a link that is not
  -- valid goes away, and the user links the row again.
  v_keep boolean := TG_OP = 'UPDATE' AND NEW.ledger_account_id IS NOT DISTINCT FROM OLD.ledger_account_id;
BEGIN
  IF NEW.ledger_account_id IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.ledger_account_id IS NOT DISTINCT FROM OLD.ledger_account_id
         AND (NEW.status = OLD.status OR NEW.status = 'disconnected' OR OLD.status <> 'disconnected')) THEN
    IF TG_OP = 'UPDATE' AND NEW.ledger_account_id IS DISTINCT FROM OLD.ledger_account_id THEN
      PERFORM log_ledger_event(NEW.restaurant_id, 'bank_linked', 'connected_bank', NEW.id,
        jsonb_build_object('ledger_account_id', OLD.ledger_account_id), jsonb_build_object('ledger_account_id', NULL));
    END IF;
    RETURN NEW;
  END IF;

  IF bank_row_upload_count(NEW.id, NEW.restaurant_id) > 1 THEN
    RAISE EXCEPTION 'This row holds more than one statement upload. Move each upload to its bank account first'
      USING ERRCODE = 'LG041';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM chart_of_accounts a
    WHERE a.id = NEW.ledger_account_id AND a.restaurant_id = NEW.restaurant_id AND a.is_active
      -- A chart can have a bank account with a general subtype, or with none.
      AND ((a.account_type = 'asset' AND COALESCE(a.account_subtype::text, 'bank')
              IN ('cash', 'bank', 'other_current_assets', 'other_assets'))
        OR (a.account_type = 'liability' AND COALESCE(a.account_subtype::text, 'credit_card')
              IN ('credit_card', 'other_current_liabilities', 'other_liabilities')))
      -- A bank uses an asset. A card uses a liability.
      AND a.account_type::text = COALESCE(bank_ledger_account_type(NEW.id), a.account_type::text)
      -- An account with a different job, for example the tips or the sales tax.
      AND NOT EXISTS (SELECT 1 FROM ledger_account_roles r
                      WHERE r.account_id = a.id)
  ) THEN
    IF NOT v_keep THEN
      IF EXISTS (SELECT 1 FROM ledger_account_roles r WHERE r.account_id = NEW.ledger_account_id) THEN
        RAISE EXCEPTION 'The books use this account for a different job. Choose a different account' USING ERRCODE = 'LG004';
      END IF;
      RAISE EXCEPTION 'Choose an active account of this restaurant: an asset for a bank, a liability for a card'
        USING ERRCODE = 'LG004';
    END IF;
    NEW.ledger_account_id := NULL;
  END IF;

  -- A disconnected row can share the account: a reconnect with no account mask
  -- adds a second row for the same bank account.
  IF NEW.status <> 'disconnected' AND NEW.ledger_account_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_bank_link:' || NEW.ledger_account_id, 0));
    IF EXISTS (SELECT 1 FROM connected_banks b
               WHERE b.ledger_account_id = NEW.ledger_account_id AND b.id <> NEW.id
                 AND b.status <> 'disconnected') THEN
      IF v_keep THEN
        NEW.ledger_account_id := NULL;
      ELSE
        RAISE EXCEPTION 'A different bank account already uses this ledger account' USING ERRCODE = 'LG004';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.ledger_account_id IS DISTINCT FROM OLD.ledger_account_id THEN
    PERFORM log_ledger_event(NEW.restaurant_id, 'bank_linked', 'connected_bank', NEW.id,
      jsonb_build_object('ledger_account_id', OLD.ledger_account_id),
      jsonb_build_object('ledger_account_id', NEW.ledger_account_id));
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER connected_banks_check_ledger_account
  BEFORE INSERT OR UPDATE OF ledger_account_id, status ON public.connected_banks
  FOR EACH ROW EXECUTE FUNCTION public.connected_banks_check_ledger_account();

-- The rows of one bank account: the row and each row with the same link.
CREATE FUNCTION public.bank_rows_of_account(p_connected_bank_id uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT array_agg(o.id) FROM connected_banks b
  JOIN connected_banks o ON o.restaurant_id = b.restaurant_id
    AND (o.id = b.id OR o.ledger_account_id = b.ledger_account_id)
  WHERE b.id = p_connected_bank_id;
$$;

-- The accounts that can hold the bank line of an old entry: account 1000 (the
-- fallback of ledger_account_for_bank), the current link and each earlier link.
CREATE FUNCTION public.bank_prior_ledger_accounts(p_connected_bank_id uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT a.id FROM connected_banks b
  JOIN chart_of_accounts a ON a.restaurant_id = b.restaurant_id AND a.account_code = '1000'
  WHERE b.id = p_connected_bank_id
  UNION
  SELECT ledger_account_id FROM connected_banks
  WHERE id = p_connected_bank_id AND ledger_account_id IS NOT NULL
  UNION
  SELECT (h.old_values->>'ledger_account_id')::uuid FROM ledger_history h
  WHERE h.entity_type = 'connected_bank' AND h.entity_id = p_connected_bank_id
    AND h.old_values->>'ledger_account_id' IS NOT NULL;
$$;

-- The lines of an entry with no bank line, for post_bank_transaction_entry.
-- NULL when the bank line is not clear.
CREATE FUNCTION public.bank_entry_other_lines(p_entry_id uuid, p_connected_bank_id uuid, p_amount numeric)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH bank_line AS (
    SELECT l.id FROM journal_entry_lines l
    WHERE l.journal_entry_id = p_entry_id AND l.debit_amount - l.credit_amount = p_amount
      AND l.account_id IN (SELECT bank_prior_ledger_accounts(p_connected_bank_id)))
  SELECT jsonb_agg(jsonb_build_object('account_id', l.account_id, 'debit', l.debit_amount,
           'credit', l.credit_amount, 'description', l.description, 'segment_id', l.segment_id))
  FROM journal_entry_lines l
  WHERE l.journal_entry_id = p_entry_id AND (SELECT count(*) FROM bank_line) = 1
    AND l.id NOT IN (SELECT id FROM bank_line);
$$;

-- 20261226040100_bank_transfers.sql uses this column. The repair reads it here.
-- WARNING: do not add a foreign key to connected_banks. A second link between
-- the two tables makes each REST embed of connected_banks fail (PGRST201).
ALTER TABLE public.bank_transactions
  ADD COLUMN transfer_counter_bank_id uuid,
  ADD COLUMN transfer_check_pending boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.bank_transactions.transfer_check_pending IS
  'The insert could not look for a waiting transfer. is_transfer is also true, so that no rule takes the line. resolve_pending_transfer_checks() clears both.';
COMMENT ON COLUMN public.bank_transactions.transfer_counter_bank_id IS
  'The other account of a transfer that the user started from one line. The transfer waits for the other line while transfer_pair_id is NULL.';

-- One row for each bank line of an active entry that is not on the linked
-- account. A transfer entry has two bank lines. A bank with no link has no rows.
-- With no statistics the planner can choose a nested loop of 30 seconds, so the
-- function does not permit it.
--   move          the repair can move it
--   closed_month  the entry is in a closed month
--   review        the entry has no clear bank line, does not balance, or uses an
--                 account that is not active. The kernel refuses these.
CREATE FUNCTION public.bank_ledger_repair_rows(p_restaurant_id uuid)
RETURNS TABLE (journal_entry_id uuid, bank_transaction_id uuid, connected_bank_id uuid,
               entry_date date, description text, amount numeric,
               from_account_id uuid, to_account_id uuid, line_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET enable_nestloop TO off SET search_path TO 'public', 'pg_temp' AS $$
  WITH banks AS MATERIALIZED (
    SELECT b.id, b.ledger_account_id, ARRAY(SELECT bank_prior_ledger_accounts(b.id)) AS accounts
    FROM connected_banks b
    WHERE b.restaurant_id = p_restaurant_id AND b.ledger_account_id IS NOT NULL
  ), sides AS (
    SELECT je.id, je.entry_date, je.description, t.id AS txn_id, s.bank_id, s.amount
    FROM journal_entries je
    JOIN bank_transactions t ON t.id = je.reference_id AND t.restaurant_id = p_restaurant_id AND t.amount <> 0
    LEFT JOIN bank_transactions pair ON pair.id = t.transfer_pair_id
    CROSS JOIN LATERAL (
      SELECT t.connected_bank_id, t.amount
      UNION ALL
      SELECT COALESCE(pair.connected_bank_id, t.transfer_counter_bank_id), -t.amount
      WHERE je.reference_type = 'bank_transfer') s(bank_id, amount)
    WHERE je.restaurant_id = p_restaurant_id
      AND je.reference_type IN ('bank_transaction', 'bank_transfer')
      AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
  ), wrong AS (
    -- One join and one group for all entries. A subquery for each entry is slow.
    SELECT s.id, s.entry_date, s.description, s.txn_id, s.bank_id, s.amount, b.ledger_account_id,
           -- The rules of the kernel for an entry.
           count(*) >= 2 AND sum(x.debit_amount) = sum(x.credit_amount)
             AND bool_and(x.debit_amount >= 0 AND x.credit_amount >= 0 AND (x.debit_amount > 0) <> (x.credit_amount > 0))
             AND bool_and(a.is_active OR x.account_id = ANY (b.accounts)) AS can_post,
           array_agg(x.id) FILTER (WHERE x.account_id = ANY (b.accounts)
                                     AND x.debit_amount - x.credit_amount = s.amount) AS bank_lines
    FROM sides s
    JOIN banks b ON b.id = s.bank_id
    LEFT JOIN journal_entry_lines x ON x.journal_entry_id = s.id
    LEFT JOIN chart_of_accounts a ON a.id = x.account_id
    GROUP BY s.id, s.entry_date, s.description, s.txn_id, s.bank_id, s.amount, b.ledger_account_id
    HAVING NOT COALESCE(bool_or(x.account_id = b.ledger_account_id AND x.debit_amount - x.credit_amount = s.amount), false)
  )
  SELECT w.id, w.txn_id, w.bank_id, w.entry_date, w.description, w.amount,
         x.account_id, w.ledger_account_id, x.id,
         CASE WHEN x.id IS NULL OR w.can_post IS NOT TRUE THEN 'review'
              WHEN EXISTS (SELECT 1 FROM fiscal_periods f
                           WHERE f.restaurant_id = p_restaurant_id AND f.is_closed
                             AND w.entry_date BETWEEN f.period_start AND f.period_end) THEN 'closed_month'
              ELSE 'move' END
  FROM wrong w
  LEFT JOIN journal_entry_lines x ON cardinality(w.bank_lines) = 1 AND x.id = w.bank_lines[1];
$$;

-- Link a bank row to an account, or add an account and link it.
-- p_new_account_kind is checking, savings or credit_card.
CREATE FUNCTION public.link_bank_ledger_account(
  p_connected_bank_id uuid, p_account_id uuid DEFAULT NULL,
  p_new_account_kind text DEFAULT NULL, p_new_account_name text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_bank       connected_banks%ROWTYPE;
  v_name       text := btrim(COALESCE(p_new_account_name, ''));
  v_is_card    boolean := p_new_account_kind = 'credit_card';
  v_code       integer;
  v_account    uuid := p_account_id;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM connected_banks WHERE id = p_connected_bank_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Bank account not found' USING ERRCODE = 'LG004';
  END IF;
  PERFORM ledger_assert_access(v_restaurant, 'edit:banking');
  -- The link can join lines to waiting transfers, so this lock comes first.
  PERFORM ledger_lock_transfers(v_restaurant);
  SELECT * INTO v_bank FROM connected_banks WHERE id = p_connected_bank_id FOR UPDATE;

  IF v_account IS NULL THEN
    PERFORM ledger_assert_access(v_restaurant, 'edit:chart_of_accounts');
    IF v_name = '' OR p_new_account_kind IS NULL
       OR p_new_account_kind NOT IN ('checking', 'savings', 'credit_card') THEN
      RAISE EXCEPTION 'Give the new account a name and a type' USING ERRCODE = 'LG004';
    END IF;
    -- A retry finds the account that the first request added.
    SELECT id INTO v_account FROM chart_of_accounts
    WHERE id = v_bank.ledger_account_id AND account_name = v_name;
    IF v_account IS NULL THEN
      -- The first free code. The lock stops two requests from one code.
      PERFORM pg_advisory_xact_lock(hashtextextended('ledger_new_account:' || v_restaurant, 0));
      SELECT n INTO v_code
      FROM generate_series(CASE WHEN v_is_card THEN 2100 ELSE 1060 END,
                           CASE WHEN v_is_card THEN 2499 ELSE 1199 END) n
      WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts a
                        WHERE a.restaurant_id = v_restaurant AND a.account_code = n::text)
      ORDER BY n LIMIT 1;
      INSERT INTO chart_of_accounts (restaurant_id, account_code, account_name, account_type,
                                     account_subtype, normal_balance, description)
      VALUES (v_restaurant, v_code::text, v_name,
              (CASE WHEN v_is_card THEN 'liability' ELSE 'asset' END)::account_type_enum,
              (CASE WHEN v_is_card THEN 'credit_card' ELSE 'bank' END)::account_subtype_enum,
              CASE WHEN v_is_card THEN 'credit' ELSE 'debit' END, 'Linked bank account')
      RETURNING id INTO v_account;
    END IF;
  END IF;

  IF v_bank.ledger_account_id IS NOT DISTINCT FROM v_account THEN
    RETURN jsonb_build_object('action', 'unchanged', 'ledger_account_id', v_account, 'entries_to_move', 0);
  END IF;

  UPDATE connected_banks SET ledger_account_id = v_account WHERE id = v_bank.id;
  RETURN jsonb_build_object('action', 'linked', 'ledger_account_id', v_account, 'entries_to_move',
    (SELECT count(*) FROM bank_ledger_repair_rows(v_restaurant) r
     WHERE r.connected_bank_id = v_bank.id AND r.status = 'move'));
END $$;

-- One row for each bank row, for the link screen.
CREATE FUNCTION public.get_bank_ledger_links(p_restaurant_id uuid)
RETURNS TABLE (connected_bank_id uuid, institution_name text, account_mask text, bank_status text,
               account_kind text, ledger_account_id uuid, account_code text, account_name text,
               account_type text, upload_count integer, shares_account_with text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:banking');
  RETURN QUERY
  SELECT b.id, b.institution_name, COALESCE(b.account_mask, bal.account_mask), b.status::text,
         bal.account_type, a.id, a.account_code, a.account_name, a.account_type::text,
         bank_row_upload_count(b.id, b.restaurant_id),
         -- Two rows for one account can hold the same bank line two times.
         (SELECT string_agg(bank_row_label(o), ', ' ORDER BY o.connected_at)
          FROM connected_banks o
          WHERE o.restaurant_id = b.restaurant_id AND o.ledger_account_id = b.ledger_account_id AND o.id <> b.id)
  FROM connected_banks b
  LEFT JOIN chart_of_accounts a ON a.id = b.ledger_account_id
  LEFT JOIN LATERAL (
    SELECT x.account_mask, x.account_type FROM bank_account_balances x
    WHERE x.connected_bank_id = b.id
    ORDER BY (x.stripe_financial_account_id IS NOT NULL) DESC, x.as_of_date DESC LIMIT 1) bal ON true
  WHERE b.restaurant_id = p_restaurant_id
  ORDER BY (b.status = 'disconnected'), b.institution_name, 3;
END $$;

REVOKE ALL ON FUNCTION public.count_bank_lines_with_wrong_restaurant(),
  public.bank_row_label(public.connected_banks),
  public.bank_ledger_account_type(uuid), public.bank_rows_of_account(uuid), public.bank_row_upload_count(uuid, uuid), public.bank_prior_ledger_accounts(uuid),
  public.bank_entry_other_lines(uuid, uuid, numeric), public.bank_ledger_repair_rows(uuid),
  public.connected_banks_check_ledger_account() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.link_bank_ledger_account(uuid, uuid, text, text),
  public.get_bank_ledger_links(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_bank_ledger_account(uuid, uuid, text, text),
  public.get_bank_ledger_links(uuid) TO authenticated, service_role;
