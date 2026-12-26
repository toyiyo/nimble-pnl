-- Ledger kernel: the shared base of the accounting work.
-- Contract: docs/accounting/CONTRACTS.md. Rules: docs/accounting/LEDGER_RULES.md.
-- Model: specs/tla/ledger-kernel/LedgerKernel.tla.
--
-- Error codes that callers can test:
--   LG001 the entry does not balance, or a line is not correct
--   LG002 the date is in a closed period
--   LG004 an account or a segment is not in this restaurant, or is inactive
--   LG005 the source record already has an active entry
--   LG006 the entry cannot be reversed
--   LG007 no account is set for this role
--   42501 the caller has no access

-- ---------------------------------------------------------------------------
-- 1. Columns and tables
-- ---------------------------------------------------------------------------

-- A composite key lets each link prove that the account has the same tenant.
ALTER TABLE public.chart_of_accounts
  ADD CONSTRAINT chart_of_accounts_id_restaurant_uniq UNIQUE (id, restaurant_id);

-- One dimension for a brand, a location or a department.
CREATE TABLE public.ledger_segments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'brand' CHECK (kind IN ('brand', 'location', 'department')),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  sort_order    integer NOT NULL DEFAULT 0,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, kind, name),
  UNIQUE (id, restaurant_id)
);

ALTER TABLE public.journal_entry_lines
  ADD COLUMN segment_id uuid REFERENCES public.ledger_segments(id);
CREATE INDEX idx_journal_entry_lines_segment
  ON public.journal_entry_lines (segment_id) WHERE segment_id IS NOT NULL;
COMMENT ON COLUMN public.journal_entry_lines.segment_id IS
  'Brand, location or department. NULL means Shared.';

ALTER TABLE public.journal_entries
  ADD COLUMN reference_key        text NOT NULL DEFAULT '',
  ADD COLUMN reverses_entry_id    uuid REFERENCES public.journal_entries(id),
  ADD COLUMN reversed_by_entry_id uuid REFERENCES public.journal_entries(id),
  ADD COLUMN entry_source         text NOT NULL DEFAULT 'user'
    CHECK (entry_source IN ('user', 'rule', 'ai', 'system', 'connector', 'import')),
  ADD COLUMN entry_kind           text NOT NULL DEFAULT 'standard'
    CHECK (entry_kind IN ('standard', 'opening', 'adjusting', 'recurring'));

CREATE UNIQUE INDEX journal_entries_one_reversal
  ON public.journal_entries (reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;
CREATE INDEX idx_journal_entries_reversed_by
  ON public.journal_entries (reversed_by_entry_id) WHERE reversed_by_entry_id IS NOT NULL;

-- One ACTIVE entry for each source record. The old constraint permitted one
-- entry in total, so a reversal and a new entry could not both exist.
ALTER TABLE public.journal_entries DROP CONSTRAINT unique_journal_entry_reference;
CREATE UNIQUE INDEX journal_entries_one_active_per_reference
  ON public.journal_entries (
    restaurant_id, reference_type,
    COALESCE(reference_id, '00000000-0000-0000-0000-000000000000'::uuid), reference_key)
  WHERE reversed_by_entry_id IS NULL
    AND reverses_entry_id IS NULL
    AND (reference_id IS NOT NULL OR reference_key <> '');

-- The old backfill names the constraint that this migration deletes. Keep the
-- function correct until the ledger repair replaces it.
DO $$
DECLARE
  v_old text := pg_get_functiondef('public.backfill_bank_transaction_journal_entries()'::regprocedure);
  v_new text := replace(v_old, 'ON CONFLICT ON CONSTRAINT unique_journal_entry_reference DO NOTHING',
                               'ON CONFLICT DO NOTHING');
BEGIN
  IF v_new = v_old THEN
    RAISE EXCEPTION 'backfill_bank_transaction_journal_entries does not have the expected ON CONFLICT clause';
  END IF;
  EXECUTE v_new;
END $$;

-- Each bank or card links to one ledger account. Two rows for one account can
-- share the link. The older PDF import puts many accounts in one shared
-- 'Manual Upload' row, so that row must not get a link.
ALTER TABLE public.connected_banks
  ADD COLUMN ledger_account_id uuid,
  ADD CONSTRAINT connected_banks_ledger_account_fkey
    FOREIGN KEY (ledger_account_id, restaurant_id)
    REFERENCES public.chart_of_accounts (id, restaurant_id);
CREATE INDEX idx_connected_banks_ledger_account ON public.connected_banks (ledger_account_id);

-- Which account has which job. No code reads an account by its account_code.
CREATE TABLE public.ledger_account_roles (
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_]*$'),
  qualifier     text NOT NULL DEFAULT '',
  account_id    uuid NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  PRIMARY KEY (restaurant_id, role, qualifier),
  FOREIGN KEY (account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id)
);
CREATE INDEX idx_ledger_account_roles_account ON public.ledger_account_roles (account_id);

CREATE TABLE public.ledger_history (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  event_type    text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     uuid,
  old_values    jsonb,
  new_values    jsonb,
  reason        text,
  source        text NOT NULL DEFAULT 'user',
  actor_id      uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ledger_history_restaurant ON public.ledger_history (restaurant_id, id DESC);
CREATE INDEX idx_ledger_history_entity ON public.ledger_history (entity_type, entity_id);

ALTER TABLE public.ledger_segments      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_account_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_history       ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Members view ledger segments" ON public.ledger_segments FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions')
      OR public.user_has_capability(restaurant_id, 'view:financial_statements'));
CREATE POLICY "Editors manage ledger segments" ON public.ledger_segments FOR ALL TO authenticated
  USING (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'))
  WITH CHECK (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'));
CREATE POLICY "Members view ledger account roles" ON public.ledger_account_roles FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:chart_of_accounts'));
CREATE POLICY "Editors manage ledger account roles" ON public.ledger_account_roles FOR ALL TO authenticated
  USING (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'))
  WITH CHECK (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'));
-- No write policy: only SECURITY DEFINER functions add history rows.
CREATE POLICY "Members view ledger history" ON public.ledger_history FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));

REVOKE ALL ON public.ledger_segments, public.ledger_account_roles, public.ledger_history FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.ledger_history FROM authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Guards and lookups
-- ---------------------------------------------------------------------------

-- Pass: a user with the capability, the service role, or a cron job (no JWT
-- and no client database role). Refuse all other callers.
CREATE FUNCTION public.ledger_assert_access(p_restaurant_id uuid, p_capability text DEFAULT 'edit:transactions')
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF NOT public.user_has_capability(p_restaurant_id, p_capability) THEN
      RAISE EXCEPTION 'Unauthorized: you cannot change the books of this restaurant'
        USING ERRCODE = '42501';
    END IF;
  ELSIF COALESCE(auth.role(), 'none') NOT IN ('service_role', 'none')
     OR COALESCE(current_setting('role', true), 'none') IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Unauthorized: sign in first' USING ERRCODE = '42501';
  END IF;
END $$;

-- The shared lock makes a close wait for each open posting transaction.
-- The SELECT below runs after the lock, with a new snapshot.
CREATE FUNCTION public.ledger_assert_open_date(p_restaurant_id uuid, p_date date)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'The entry date is missing' USING ERRCODE = 'LG001';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ledger_period:' || p_restaurant_id, 0));
  IF EXISTS (
    SELECT 1 FROM fiscal_periods
    WHERE restaurant_id = p_restaurant_id AND is_closed
      AND p_date BETWEEN period_start AND period_end
  ) THEN
    RAISE EXCEPTION 'The date % is in a closed fiscal period', p_date USING ERRCODE = 'LG002';
  END IF;
END $$;

-- A close or a reopen takes this lock first, before it reads the ledger.
CREATE FUNCTION public.ledger_lock_periods(p_restaurant_id uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('ledger_period:' || p_restaurant_id, 0));
$$;

CREATE FUNCTION public.ledger_lock_reference(
  p_restaurant_id uuid, p_reference_type text, p_reference_id uuid, p_reference_key text)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(
    concat_ws('|', 'ledger_ref', p_restaurant_id, p_reference_type,
              COALESCE(p_reference_id::text, '-'), p_reference_key), 0));
$$;

CREATE FUNCTION public.log_ledger_event(
  p_restaurant_id uuid, p_event_type text, p_entity_type text, p_entity_id uuid,
  p_old_values jsonb DEFAULT NULL, p_new_values jsonb DEFAULT NULL,
  p_reason text DEFAULT NULL, p_source text DEFAULT 'user')
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  INSERT INTO ledger_history
    (restaurant_id, event_type, entity_type, entity_id, old_values, new_values, reason, source, actor_id)
  VALUES (p_restaurant_id, p_event_type, p_entity_type, p_entity_id,
          p_old_values, p_new_values, p_reason, p_source, auth.uid());
$$;

-- The ledger account of a bank or a card. Account 1000 is the fallback until
-- the owner links the bank.
CREATE FUNCTION public.ledger_account_for_bank(p_connected_bank_id uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_account uuid;
BEGIN
  SELECT COALESCE(cb.ledger_account_id, coa.id) INTO v_account
  FROM connected_banks cb
  LEFT JOIN chart_of_accounts coa
    ON coa.restaurant_id = cb.restaurant_id AND coa.account_code = '1000'
  WHERE cb.id = p_connected_bank_id;
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'Cash account (1000) not found' USING ERRCODE = 'LG007';
  END IF;
  RETURN v_account;
END $$;

CREATE FUNCTION public.get_ledger_account(
  p_restaurant_id uuid, p_role text, p_qualifier text DEFAULT '', p_required boolean DEFAULT true)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_account uuid;
BEGIN
  -- The exact qualifier wins. The empty qualifier is the default.
  SELECT account_id INTO v_account
  FROM ledger_account_roles
  WHERE restaurant_id = p_restaurant_id AND role = p_role
    AND qualifier IN (COALESCE(p_qualifier, ''), '')
  ORDER BY (qualifier = COALESCE(p_qualifier, '')) DESC
  LIMIT 1;
  IF v_account IS NULL AND p_required THEN
    RAISE EXCEPTION 'No ledger account is set for %', concat_ws(' / ', p_role, NULLIF(p_qualifier, ''))
      USING ERRCODE = 'LG007';
  END IF;
  RETURN v_account;
END $$;

-- The active entry of a source record, or NULL. The predicates have the same text
-- as the index journal_entries_one_active_per_reference, so the lookup uses it.
CREATE FUNCTION public.ledger_active_entry(
  p_restaurant_id uuid, p_reference_type text, p_reference_id uuid, p_reference_key text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT id FROM journal_entries
  WHERE restaurant_id = p_restaurant_id AND reference_type = p_reference_type
    AND COALESCE(reference_id, '00000000-0000-0000-0000-000000000000'::uuid)
      = COALESCE(p_reference_id, '00000000-0000-0000-0000-000000000000'::uuid)
    AND reference_key = p_reference_key
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL
    AND (reference_id IS NOT NULL OR reference_key <> '');
$$;

-- Refresh chart_of_accounts.current_balance for some accounts. The row locks
-- come first and in id order, so two posters cannot deadlock here.
CREATE FUNCTION public.ledger_refresh_balances(p_account_ids uuid[])
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM 1 FROM chart_of_accounts WHERE id = ANY (p_account_ids) ORDER BY id FOR NO KEY UPDATE;
  UPDATE chart_of_accounts SET current_balance = compute_account_balance(id)
  WHERE id = ANY (p_account_ids);
END $$;

-- ---------------------------------------------------------------------------
-- 3. The posting functions
-- ---------------------------------------------------------------------------

-- p_lines: [{"account_id": uuid, "debit": n, "credit": n,
--            "description": text, "segment_id": uuid}]
CREATE FUNCTION public.post_journal_entry(
  p_restaurant_id  uuid,
  p_entry_date     date,
  p_description    text,
  p_lines          jsonb,
  p_reference_type text,
  p_reference_id   uuid    DEFAULT NULL,
  p_reference_key  text    DEFAULT '',
  p_source         text    DEFAULT 'user',
  p_entry_kind     text    DEFAULT 'standard',
  p_skip_rebuild   boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_entry_id uuid := gen_random_uuid();
  v_key      text := COALESCE(p_reference_key, '');
  v_count    integer;
  v_bad      integer;
  v_debit    numeric;
  v_credit   numeric;
  v_accounts uuid[];
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  PERFORM ledger_assert_open_date(p_restaurant_id, p_entry_date);

  IF p_reference_type IS NULL OR btrim(p_reference_type) = '' THEN
    RAISE EXCEPTION 'The reference type is missing' USING ERRCODE = 'LG001';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'The lines must be a JSON array' USING ERRCODE = 'LG001';
  END IF;

  -- Each line has exactly one positive side, in whole cents. NaN is larger than
  -- each number and equal to itself, so it needs its own test.
  SELECT count(*),
         count(*) FILTER (WHERE x.account_id IS NULL
           OR x.debit IN ('NaN', 'Infinity') OR x.credit IN ('NaN', 'Infinity')
           OR COALESCE(x.debit, 0) < 0 OR COALESCE(x.credit, 0) < 0
           OR (COALESCE(x.debit, 0) > 0) = (COALESCE(x.credit, 0) > 0)
           OR COALESCE(x.debit, 0)  <> round(COALESCE(x.debit, 0), 2)
           OR COALESCE(x.credit, 0) <> round(COALESCE(x.credit, 0), 2)),
         COALESCE(sum(x.debit), 0), COALESCE(sum(x.credit), 0),
         array_agg(DISTINCT x.account_id)
    INTO v_count, v_bad, v_debit, v_credit, v_accounts
  FROM jsonb_to_recordset(p_lines) AS x(account_id uuid, debit numeric, credit numeric);

  IF v_count < 2 OR v_bad > 0 THEN
    RAISE EXCEPTION 'An entry needs two or more lines, and each line needs one positive amount in whole cents'
      USING ERRCODE = 'LG001';
  END IF;
  IF v_debit <> v_credit THEN
    RAISE EXCEPTION 'The entry does not balance: debits %, credits %', v_debit, v_credit
      USING ERRCODE = 'LG001';
  END IF;

  IF (SELECT count(*) FROM chart_of_accounts
      WHERE id = ANY (v_accounts) AND restaurant_id = p_restaurant_id AND is_active)
     <> cardinality(v_accounts) THEN
    RAISE EXCEPTION 'Category not found or inactive' USING ERRCODE = 'LG004';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_lines) AS x(segment_id uuid)
    WHERE x.segment_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM ledger_segments s WHERE s.id = x.segment_id AND s.restaurant_id = p_restaurant_id)
  ) THEN
    RAISE EXCEPTION 'The brand is not in this restaurant' USING ERRCODE = 'LG004';
  END IF;

  IF p_reference_id IS NOT NULL OR v_key <> '' THEN
    PERFORM ledger_lock_reference(p_restaurant_id, p_reference_type, p_reference_id, v_key);
    IF ledger_active_entry(p_restaurant_id, p_reference_type, p_reference_id, v_key) IS NOT NULL THEN
      RAISE EXCEPTION 'This % already has an active entry', p_reference_type USING ERRCODE = 'LG005';
    END IF;
  END IF;

  INSERT INTO journal_entries (
    id, restaurant_id, entry_number, entry_date, description, reference_type, reference_id,
    reference_key, total_debit, total_credit, entry_source, entry_kind, created_by)
  VALUES (
    v_entry_id, p_restaurant_id,
    'JE-' || to_char(p_entry_date, 'YYYYMMDD') || '-' || left(replace(v_entry_id::text, '-', ''), 12),
    p_entry_date, COALESCE(NULLIF(btrim(p_description), ''), p_reference_type),
    p_reference_type, p_reference_id, v_key, v_debit, v_credit, p_source, p_entry_kind, auth.uid());

  INSERT INTO journal_entry_lines
    (journal_entry_id, account_id, debit_amount, credit_amount, description, segment_id)
  SELECT v_entry_id, x.account_id, COALESCE(x.debit, 0), COALESCE(x.credit, 0), x.description, x.segment_id
  FROM jsonb_to_recordset(p_lines)
    AS x(account_id uuid, debit numeric, credit numeric, description text, segment_id uuid);

  PERFORM log_ledger_event(p_restaurant_id, 'posted', 'journal_entry', v_entry_id, NULL,
    jsonb_build_object('entry_date', p_entry_date, 'description', p_description, 'lines', p_lines),
    NULL, p_source);

  IF NOT p_skip_rebuild THEN
    PERFORM ledger_refresh_balances(v_accounts);
  END IF;
  RETURN v_entry_id;
END $$;

-- The reversal copies each line with the sides exchanged. The default date is
-- the date of the original entry, so both stay in the same month.
CREATE FUNCTION public.reverse_journal_entry(
  p_entry_id      uuid,
  p_reason        text,
  p_reversal_date date    DEFAULT NULL,
  p_source        text    DEFAULT 'user',
  p_skip_rebuild  boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant  uuid;
  v_entry       journal_entries%ROWTYPE;
  v_reversal_id uuid := gen_random_uuid();
  v_date        date;
  v_debit       numeric;
  v_credit      numeric;
  v_accounts    uuid[];
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM journal_entries WHERE id = p_entry_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Journal entry not found' USING ERRCODE = 'LG006';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);

  -- Lock order for all posting functions: period, reference, entry row,
  -- account rows. A different order can deadlock with a close.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ledger_period:' || v_restaurant, 0));
  SELECT * INTO v_entry FROM journal_entries WHERE id = p_entry_id FOR UPDATE;
  IF v_entry.reversed_by_entry_id IS NOT NULL THEN
    RETURN v_entry.reversed_by_entry_id;
  END IF;
  IF v_entry.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'This entry is a reversal. Post a new entry' USING ERRCODE = 'LG006';
  END IF;

  v_date := COALESCE(p_reversal_date, v_entry.entry_date);
  PERFORM ledger_assert_open_date(v_restaurant, v_date);

  SELECT COALESCE(sum(debit_amount), 0), COALESCE(sum(credit_amount), 0),
         COALESCE(array_agg(DISTINCT account_id), '{}')
    INTO v_debit, v_credit, v_accounts
  FROM journal_entry_lines WHERE journal_entry_id = p_entry_id;
  IF v_debit <> v_credit THEN
    RAISE EXCEPTION 'The original entry does not balance: debits %, credits %. Use the ledger repair', v_debit, v_credit
      USING ERRCODE = 'LG001';
  END IF;

  INSERT INTO journal_entries (
    id, restaurant_id, entry_number, entry_date, description, reference_type, reference_id,
    reference_key, total_debit, total_credit, entry_source, entry_kind, reverses_entry_id, created_by)
  VALUES (
    v_reversal_id, v_restaurant,
    'REV-' || to_char(v_date, 'YYYYMMDD') || '-' || left(replace(v_reversal_id::text, '-', ''), 12),
    v_date, 'Reversal: ' || v_entry.description,
    v_entry.reference_type, v_entry.reference_id, v_entry.reference_key,
    v_credit, v_debit, p_source, v_entry.entry_kind, p_entry_id, auth.uid());

  INSERT INTO journal_entry_lines
    (journal_entry_id, account_id, debit_amount, credit_amount, description, segment_id)
  SELECT v_reversal_id, account_id, credit_amount, debit_amount, description, segment_id
  FROM journal_entry_lines WHERE journal_entry_id = p_entry_id;

  -- The link is the only field that changes on a posted entry.
  UPDATE journal_entries SET reversed_by_entry_id = v_reversal_id WHERE id = p_entry_id;

  PERFORM log_ledger_event(v_restaurant, 'reversed', 'journal_entry', p_entry_id, NULL,
    jsonb_build_object('reversal_id', v_reversal_id, 'entry_date', v_date), p_reason, p_source);

  IF NOT p_skip_rebuild THEN
    PERFORM ledger_refresh_balances(v_accounts);
  END IF;
  RETURN v_reversal_id;
END $$;

-- Make the active entry of a source record equal to p_lines.
-- Returns {"action": "posted" | "replaced" | "unchanged",
--          "journal_entry_id": uuid, "reversal_id": uuid}
CREATE FUNCTION public.replace_journal_entry(
  p_restaurant_id  uuid,
  p_entry_date     date,
  p_description    text,
  p_lines          jsonb,
  p_reference_type text,
  p_reference_id   uuid    DEFAULT NULL,
  p_reference_key  text    DEFAULT '',
  p_source         text    DEFAULT 'user',
  p_entry_kind     text    DEFAULT 'standard',
  p_reason         text    DEFAULT 'The source record changed',
  p_skip_rebuild   boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_key      text := COALESCE(p_reference_key, '');
  v_old      journal_entries%ROWTYPE;
  v_reversal uuid;
  v_new      uuid;
BEGIN
  IF p_reference_id IS NULL AND v_key = '' THEN
    RAISE EXCEPTION 'replace_journal_entry needs a reference id or a reference key' USING ERRCODE = 'LG001';
  END IF;
  PERFORM ledger_assert_access(p_restaurant_id);
  PERFORM ledger_assert_open_date(p_restaurant_id, p_entry_date);
  PERFORM ledger_lock_reference(p_restaurant_id, p_reference_type, p_reference_id, v_key);

  SELECT * INTO v_old FROM journal_entries
  WHERE id = ledger_active_entry(p_restaurant_id, p_reference_type, p_reference_id, v_key);

  IF v_old.id IS NOT NULL THEN
    IF v_old.entry_date = p_entry_date AND v_old.entry_kind = p_entry_kind AND NOT EXISTS (
      -- EXCEPT ALL in both directions compares the two lists with duplicates.
      (SELECT account_id, debit_amount, credit_amount, segment_id
         FROM journal_entry_lines WHERE journal_entry_id = v_old.id
       EXCEPT ALL
       SELECT x.account_id, COALESCE(x.debit, 0), COALESCE(x.credit, 0), x.segment_id
         FROM jsonb_to_recordset(p_lines) AS x(account_id uuid, debit numeric, credit numeric, segment_id uuid))
      UNION ALL
      (SELECT x.account_id, COALESCE(x.debit, 0), COALESCE(x.credit, 0), x.segment_id
         FROM jsonb_to_recordset(p_lines) AS x(account_id uuid, debit numeric, credit numeric, segment_id uuid)
       EXCEPT ALL
       SELECT account_id, debit_amount, credit_amount, segment_id
         FROM journal_entry_lines WHERE journal_entry_id = v_old.id)
    ) THEN
      RETURN jsonb_build_object('action', 'unchanged', 'journal_entry_id', v_old.id, 'reversal_id', NULL);
    END IF;
    v_reversal := reverse_journal_entry(v_old.id, p_reason, NULL, p_source, true);
  END IF;

  v_new := post_journal_entry(p_restaurant_id, p_entry_date, p_description, p_lines, p_reference_type,
                              p_reference_id, v_key, p_source, p_entry_kind, true);

  -- One refresh for both entries locks all the accounts in one sorted order.
  -- One refresh for each entry can deadlock with a second category change.
  IF NOT p_skip_rebuild THEN
    PERFORM ledger_refresh_balances(ARRAY(
      SELECT DISTINCT account_id FROM journal_entry_lines WHERE journal_entry_id IN (v_old.id, v_new)));
  END IF;
  RETURN jsonb_build_object(
    'action', CASE WHEN v_reversal IS NULL THEN 'posted' ELSE 'replaced' END,
    'journal_entry_id', v_new, 'reversal_id', v_reversal);
END $$;

-- Only SECURITY DEFINER wrappers and the service role call the kernel. A
-- wrapper decides the reference type and the account rules of its feature.
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('ledger_assert_access', 'ledger_assert_open_date', 'ledger_lock_periods',
               'ledger_lock_reference', 'log_ledger_event', 'ledger_account_for_bank', 'get_ledger_account',
               'ledger_active_entry', 'ledger_refresh_balances', 'post_journal_entry', 'reverse_journal_entry', 'replace_journal_entry')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
