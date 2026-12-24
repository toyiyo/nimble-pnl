-- Package 5: manual entries, recurring entries, opening balances, history read.
-- Design: docs/accounting/packages/05-journal-entries.md.
-- Models: specs/tla/ledger-journal-entries/.
--
-- Error codes beside the kernel codes:
--   22023 an argument is not correct
--   PT409 the occurrence changed after the person read it

-- ---------------------------------------------------------------------------
-- 1. Manual entries
-- ---------------------------------------------------------------------------

-- Postgres reads "NaN" as an amount, and NaN equals NaN, so such an entry passes
-- the balance check. No later entry can correct a NaN total.
ALTER TABLE public.journal_entry_lines
  ADD CONSTRAINT journal_entry_lines_amount_is_number
  CHECK (debit_amount <> 'NaN'::numeric AND credit_amount <> 'NaN'::numeric) NOT VALID;

-- The amounts come from a client. The limit keeps each total inside numeric(15,2).
CREATE FUNCTION public.ledger_assert_amounts(p_lines jsonb)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF jsonb_typeof(p_lines) = 'array' AND EXISTS (
    -- NaN is larger than each number, so this check also refuses NaN.
    SELECT 1 FROM jsonb_to_recordset(p_lines) AS x(debit numeric, credit numeric)
    WHERE GREATEST(COALESCE(x.debit, 0), COALESCE(x.credit, 0)) >= 10000000000
  ) THEN
    RAISE EXCEPTION 'An amount is not a number, or it is too large' USING ERRCODE = 'LG001';
  END IF;
END $$;

-- Run the kernel, then roll back. The kernel is the only code that checks an
-- entry. The function returns when the entry is correct. It raises the kernel
-- error when it is not.
CREATE FUNCTION public.ledger_dry_run_entry(p_restaurant_id uuid, p_entry_date date, p_lines jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_amounts(p_lines);
  PERFORM post_journal_entry(p_restaurant_id, p_entry_date, 'check', p_lines, 'dry_run', p_skip_rebuild => true);
  RAISE EXCEPTION 'dry run' USING ERRCODE = 'LG099';
EXCEPTION WHEN SQLSTATE 'LG099' THEN
  RETURN;
END $$;

-- The lines with the debits and credits exchanged.
CREATE FUNCTION public.ledger_opposite_lines(p_lines jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_agg(l || jsonb_build_object('debit', COALESCE(l->'credit', '0'), 'credit', COALESCE(l->'debit', '0')) ORDER BY n)
  FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(l, n);
$$;

-- True when the lines of an entry equal p_lines, with duplicates, in any order.
CREATE FUNCTION public.ledger_entry_has_lines(p_entry_id uuid, p_lines jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH a AS (
    SELECT account_id, debit_amount AS d, credit_amount AS c, segment_id
    FROM journal_entry_lines WHERE journal_entry_id = p_entry_id
  ), b AS (
    SELECT x.account_id, COALESCE(x.debit, 0) AS d, COALESCE(x.credit, 0) AS c, x.segment_id
    FROM jsonb_to_recordset(p_lines) AS x(account_id uuid, debit numeric, credit numeric, segment_id uuid)
  )
  SELECT NOT EXISTS ((SELECT * FROM a EXCEPT ALL SELECT * FROM b)
                     UNION ALL
                     (SELECT * FROM b EXCEPT ALL SELECT * FROM a));
$$;

-- The page and the connector list one restaurant, newest first.
CREATE INDEX idx_journal_entries_restaurant_newest
  ON public.journal_entries (restaurant_id, entry_date DESC, created_at DESC, id DESC);

-- p_request_id names one draft. A retry with the same id posts nothing.
CREATE FUNCTION public.create_manual_journal_entry(
  p_restaurant_id uuid,
  p_request_id    uuid,
  p_entry_date    date,
  p_memo          text,
  p_lines         jsonb,
  p_auto_reverse  boolean DEFAULT false,
  p_source        text    DEFAULT 'user',
  p_dry_run       boolean DEFAULT false,
  p_entry_kind    text    DEFAULT 'standard')
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_first   journal_entries%ROWTYPE;
  v_second  journal_entries%ROWTYPE;
  v_next    date := (date_trunc('month', p_entry_date) + interval '1 month')::date;
  v_id      uuid;
  v_next_id uuid;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'The request id is missing' USING ERRCODE = '22023';
  END IF;
  IF p_memo IS NULL OR btrim(p_memo) = '' THEN
    RAISE EXCEPTION 'The memo is missing' USING ERRCODE = '22023';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('user', 'connector') THEN
    RAISE EXCEPTION 'The source must be user or connector' USING ERRCODE = '22023';
  END IF;
  -- 'adjusting' marks a year-end entry of the accountant (package 11).
  IF p_entry_kind IS NULL OR p_entry_kind NOT IN ('standard', 'adjusting') THEN
    RAISE EXCEPTION 'The kind must be standard or adjusting' USING ERRCODE = '22023';
  END IF;
  IF p_entry_date > CURRENT_DATE + 366 THEN
    RAISE EXCEPTION 'The date % is more than one year in the future', p_entry_date USING ERRCODE = '22023';
  END IF;

  PERFORM ledger_assert_amounts(p_lines);

  IF p_dry_run THEN
    PERFORM ledger_dry_run_entry(p_restaurant_id, p_entry_date, p_lines);
    IF p_auto_reverse THEN
      PERFORM ledger_assert_open_date(p_restaurant_id, v_next);
    END IF;
    RETURN jsonb_build_object('status', 'checked', 'auto_reversal_date', CASE WHEN p_auto_reverse THEN v_next END);
  END IF;

  -- Lock order: period, then reference. The check reads reversed entries too,
  -- so a late retry does not post again. It runs before the open month check,
  -- so a retry after a close still finds its entry.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ledger_period:' || p_restaurant_id, 0));
  PERFORM ledger_lock_reference(p_restaurant_id, 'manual_entry', p_request_id, '');
  SELECT * INTO v_first FROM journal_entries
  WHERE restaurant_id = p_restaurant_id AND reference_type = 'manual_entry'
    AND reference_id = p_request_id AND reverses_entry_id IS NULL;
  IF FOUND THEN
    SELECT * INTO v_second FROM journal_entries
    WHERE restaurant_id = p_restaurant_id AND reference_type = 'auto_reversal'
      AND reference_id = p_request_id AND reverses_entry_id IS NULL;
    IF v_first.entry_date <> p_entry_date OR v_first.description <> btrim(p_memo)
       OR v_first.entry_kind <> p_entry_kind
       OR (v_second.id IS NOT NULL) <> COALESCE(p_auto_reverse, false)
       OR NOT ledger_entry_has_lines(v_first.id, p_lines) THEN
      RAISE EXCEPTION 'This entry is already posted with different content' USING ERRCODE = 'LG005';
    END IF;
    RETURN jsonb_build_object('status', 'duplicate', 'journal_entry_id', v_first.id,
      'auto_reversal_id', v_second.id, 'auto_reversal_date', v_second.entry_date);
  END IF;

  v_id := post_journal_entry(p_restaurant_id, p_entry_date, btrim(p_memo), p_lines, 'manual_entry',
                             p_request_id, '', p_source, p_entry_kind, true);
  IF p_auto_reverse THEN
    v_next_id := post_journal_entry(p_restaurant_id, v_next, 'Automatic reversal: ' || btrim(p_memo),
                                    ledger_opposite_lines(p_lines), 'auto_reversal', p_request_id, '',
                                    p_source, p_entry_kind, true);
  END IF;
  PERFORM ledger_refresh_balances(ARRAY(
    SELECT DISTINCT account_id FROM journal_entry_lines WHERE journal_entry_id = v_id));
  RETURN jsonb_build_object('status', 'posted', 'journal_entry_id', v_id,
    'auto_reversal_id', v_next_id, 'auto_reversal_date', CASE WHEN p_auto_reverse THEN v_next END);
END $$;

-- The two halves of a self-reversing entry always reverse together. Each
-- reversal uses the date of its own entry. When that month is closed, it uses
-- p_closed_month_date.
CREATE FUNCTION public.reverse_user_journal_entry(
  p_entry_id uuid, p_reason text, p_closed_month_date date DEFAULT NULL, p_source text DEFAULT 'user')
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_entry     journal_entries%ROWTYPE;
  v_half      record;
  v_reversals uuid[] := '{}';
BEGIN
  SELECT * INTO v_entry FROM journal_entries WHERE id = p_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry not found' USING ERRCODE = 'LG006';
  END IF;
  PERFORM ledger_assert_access(v_entry.restaurant_id);
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'The reason is missing' USING ERRCODE = '22023';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('user', 'connector') THEN
    RAISE EXCEPTION 'The source must be user or connector' USING ERRCODE = '22023';
  END IF;
  IF v_entry.reference_type IS NULL OR v_entry.reference_type NOT IN
     ('manual_entry', 'auto_reversal', 'recurring_entry', 'opening_balance') THEN
    RAISE EXCEPTION 'Change this entry on the page that made it' USING ERRCODE = 'LG006';
  END IF;
  IF v_entry.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'This entry is a reversal. Post a new entry' USING ERRCODE = 'LG006';
  END IF;

  PERFORM pg_advisory_xact_lock_shared(hashtextextended('ledger_period:' || v_entry.restaurant_id, 0));
  FOR v_half IN
    SELECT e.id, EXISTS (
        SELECT 1 FROM fiscal_periods f
        WHERE f.restaurant_id = e.restaurant_id AND f.is_closed AND e.entry_date BETWEEN f.period_start AND f.period_end
      ) AS is_closed
    FROM journal_entries e
    WHERE e.restaurant_id = v_entry.restaurant_id AND e.reverses_entry_id IS NULL
      AND (e.id = p_entry_id
           OR (v_entry.reference_type IN ('manual_entry', 'auto_reversal') AND v_entry.reference_id IS NOT NULL
               AND e.reference_id = v_entry.reference_id AND e.reference_type IN ('manual_entry', 'auto_reversal')))
    ORDER BY (e.reference_type = 'manual_entry') DESC
  LOOP
    v_reversals := v_reversals || reverse_journal_entry(
      v_half.id, btrim(p_reason), CASE WHEN v_half.is_closed THEN p_closed_month_date END, p_source, true);
  END LOOP;
  PERFORM ledger_refresh_balances(ARRAY(
    SELECT DISTINCT account_id FROM journal_entry_lines WHERE journal_entry_id = p_entry_id));
  RETURN jsonb_build_object('status', 'reversed', 'reversal_ids', to_jsonb(v_reversals));
END $$;

-- ---------------------------------------------------------------------------
-- 2. Recurring entries and the occurrence service
-- ---------------------------------------------------------------------------

CREATE TABLE public.recurring_journal_entries (
  id            uuid PRIMARY KEY,
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  memo          text NOT NULL CHECK (btrim(memo) <> ''),
  lines         jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  frequency     text NOT NULL CHECK (frequency IN ('monthly', 'quarterly', 'yearly')),
  start_date    date NOT NULL,
  end_date      date CHECK (end_date >= start_date),
  auto_post     boolean NOT NULL DEFAULT false,
  is_active     boolean NOT NULL DEFAULT true,
  next_index    integer NOT NULL DEFAULT 0,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_recurring_journal_entries_restaurant ON public.recurring_journal_entries (restaurant_id);
COMMENT ON COLUMN public.recurring_journal_entries.next_index IS
  'The index of the next occurrence that the job makes. Occurrence 0 is on start_date.';

-- One row for each source and period. Package 8 uses it for depreciation and
-- amortization. The unique key and the row lock give one entry for each period.
CREATE TABLE public.ledger_occurrences (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id    uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  reference_type   text NOT NULL,
  reference_id     uuid NOT NULL,
  reference_key    text NOT NULL,
  entry_date       date NOT NULL,
  description      text NOT NULL,
  lines            jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'blocked', 'posted', 'skipped')),
  reason           text,
  version          integer NOT NULL DEFAULT 1,
  source           text NOT NULL DEFAULT 'system',
  journal_entry_id uuid REFERENCES public.journal_entries(id) DEFERRABLE INITIALLY DEFERRED,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, reference_type, reference_id, reference_key)
);
CREATE INDEX idx_ledger_occurrences_open ON public.ledger_occurrences (restaurant_id, entry_date)
  WHERE status IN ('pending', 'blocked');
CREATE INDEX idx_ledger_occurrences_entry ON public.ledger_occurrences (journal_entry_id)
  WHERE journal_entry_id IS NOT NULL;

ALTER TABLE public.recurring_journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_occurrences        ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view recurring entries" ON public.recurring_journal_entries FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view ledger occurrences" ON public.ledger_occurrences FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
-- No write policy: only SECURITY DEFINER functions write.
REVOKE ALL ON public.recurring_journal_entries, public.ledger_occurrences FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.recurring_journal_entries, public.ledger_occurrences
  FROM authenticated, service_role;

CREATE FUNCTION public.recurring_occurrence_date(p_start date, p_frequency text, p_index integer)
RETURNS date LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  -- The sum starts from the first date each time, so day 31 comes back after February.
  SELECT (p_start + make_interval(months => p_index *
    CASE p_frequency WHEN 'monthly' THEN 1 WHEN 'quarterly' THEN 3 WHEN 'yearly' THEN 12 END))::date;
$$;

-- Try to post one approved occurrence. The caller holds the row lock. A kernel
-- error makes the row 'blocked' and keeps the text for the user.
CREATE FUNCTION public.ledger_post_occurrence_row(p_occurrence_id uuid, p_skip_rebuild boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row    ledger_occurrences%ROWTYPE;
  v_entry  uuid;
  v_reason text;
BEGIN
  SELECT * INTO v_row FROM ledger_occurrences WHERE id = p_occurrence_id;
  BEGIN
    PERFORM ledger_assert_amounts(v_row.lines);
    v_entry := post_journal_entry(v_row.restaurant_id, v_row.entry_date, v_row.description, v_row.lines,
                                  v_row.reference_type, v_row.reference_id, v_row.reference_key,
                                  v_row.source, 'recurring', p_skip_rebuild);
  EXCEPTION
    WHEN SQLSTATE 'LG005' THEN
      SELECT id INTO v_entry FROM journal_entries
      WHERE restaurant_id = v_row.restaurant_id AND reference_type = v_row.reference_type
        AND reference_id = v_row.reference_id AND reference_key = v_row.reference_key
        AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL;
    WHEN SQLSTATE 'LG001' OR SQLSTATE 'LG002' OR SQLSTATE 'LG004' OR SQLSTATE 'LG007' OR SQLSTATE 'LG008' THEN
      v_reason := SQLERRM;
  END;
  UPDATE ledger_occurrences
  SET status = CASE WHEN v_reason IS NULL THEN 'posted' ELSE 'blocked' END,
      reason = v_reason, journal_entry_id = v_entry, updated_at = now()
  WHERE id = p_occurrence_id AND (status, reason) IS DISTINCT FROM ('blocked', v_reason);
  RETURN jsonb_build_object('status', CASE WHEN v_reason IS NULL THEN 'posted' ELSE 'blocked' END,
    'occurrence_id', p_occurrence_id, 'journal_entry_id', v_entry, 'reason', v_reason);
END $$;

-- The service for this package and for package 8. See the package document.
CREATE FUNCTION public.post_ledger_occurrence(
  p_restaurant_id  uuid,
  p_reference_type text,
  p_reference_id   uuid,
  p_reference_key  text,
  p_entry_date     date,
  p_description    text,
  p_lines          jsonb,
  p_auto_post      boolean DEFAULT false,
  p_source         text    DEFAULT 'system',
  p_skip_rebuild   boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row ledger_occurrences%ROWTYPE;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  INSERT INTO ledger_occurrences
    (restaurant_id, reference_type, reference_id, reference_key, entry_date, description, lines, source)
  VALUES (p_restaurant_id, p_reference_type, p_reference_id, p_reference_key, p_entry_date,
          p_description, p_lines, p_source)
  ON CONFLICT DO NOTHING;
  SELECT * INTO v_row FROM ledger_occurrences
  WHERE restaurant_id = p_restaurant_id AND reference_type = p_reference_type
    AND reference_id = p_reference_id AND reference_key = p_reference_key
  FOR UPDATE;

  IF v_row.status IN ('posted', 'skipped') THEN
    RETURN jsonb_build_object('status', v_row.status, 'occurrence_id', v_row.id,
      'journal_entry_id', v_row.journal_entry_id, 'reason', v_row.reason);
  END IF;
  -- New content needs a new approval.
  IF (v_row.entry_date, v_row.description, v_row.lines) IS DISTINCT FROM (p_entry_date, p_description, p_lines) THEN
    UPDATE ledger_occurrences
    SET entry_date = p_entry_date, description = p_description, lines = p_lines, status = 'pending',
        reason = NULL, version = version + 1, updated_at = now()
    WHERE id = v_row.id
    RETURNING * INTO v_row;
  END IF;
  IF p_auto_post THEN
    RETURN ledger_post_occurrence_row(v_row.id, p_skip_rebuild);
  END IF;
  RETURN jsonb_build_object('status', v_row.status, 'occurrence_id', v_row.id,
    'journal_entry_id', NULL, 'reason', v_row.reason);
END $$;

-- Lock an occurrence for a person. A person who read an old version gets PT409.
CREATE FUNCTION public.ledger_lock_occurrence(p_occurrence_id uuid, p_version integer)
RETURNS public.ledger_occurrences LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_row        ledger_occurrences%ROWTYPE;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM ledger_occurrences WHERE id = p_occurrence_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The occurrence does not exist' USING ERRCODE = 'P0002';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  SELECT * INTO v_row FROM ledger_occurrences WHERE id = p_occurrence_id FOR UPDATE;
  IF v_row.status IN ('pending', 'blocked') AND v_row.version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'The entry changed after you opened it. Read it again' USING ERRCODE = 'PT409';
  END IF;
  RETURN v_row;
END $$;

-- p_entry_date moves the entry to a different date, for a closed month.
CREATE FUNCTION public.approve_ledger_occurrence(
  p_occurrence_id uuid, p_version integer, p_entry_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row ledger_occurrences%ROWTYPE := ledger_lock_occurrence(p_occurrence_id, p_version);
BEGIN
  IF v_row.status IN ('posted', 'skipped') THEN
    RETURN jsonb_build_object('status', v_row.status, 'occurrence_id', v_row.id,
      'journal_entry_id', v_row.journal_entry_id, 'reason', v_row.reason);
  END IF;
  IF p_entry_date IS NOT NULL AND p_entry_date <> v_row.entry_date THEN
    UPDATE ledger_occurrences SET entry_date = p_entry_date, version = version + 1 WHERE id = v_row.id;
  END IF;
  PERFORM log_ledger_event(v_row.restaurant_id, 'approved', 'ledger_occurrence', v_row.id,
    jsonb_build_object('entry_date', v_row.entry_date),
    jsonb_build_object('entry_date', COALESCE(p_entry_date, v_row.entry_date), 'description', v_row.description,
                       'lines', v_row.lines));
  RETURN ledger_post_occurrence_row(v_row.id, false);
END $$;

CREATE FUNCTION public.skip_ledger_occurrence(p_occurrence_id uuid, p_version integer, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row ledger_occurrences%ROWTYPE := ledger_lock_occurrence(p_occurrence_id, p_version);
BEGIN
  IF v_row.status IN ('pending', 'blocked') THEN
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'The reason is missing' USING ERRCODE = '22023';
    END IF;
    UPDATE ledger_occurrences SET status = 'skipped', reason = btrim(p_reason), updated_at = now()
    WHERE id = v_row.id RETURNING * INTO v_row;
    PERFORM log_ledger_event(v_row.restaurant_id, 'skipped', 'ledger_occurrence', v_row.id, NULL,
      jsonb_build_object('entry_date', v_row.entry_date, 'description', v_row.description), v_row.reason);
  END IF;
  RETURN jsonb_build_object('status', v_row.status, 'occurrence_id', v_row.id,
    'journal_entry_id', v_row.journal_entry_id, 'reason', v_row.reason);
END $$;

-- Make the due occurrences, then try the blocked ones again. SKIP LOCKED: a row
-- that a user holds waits for the next run. The balance refresh comes last, one
-- batch for each restaurant in id order, so the job cannot deadlock with a poster.
CREATE FUNCTION public.run_recurring_journal_entries(
  p_restaurant_id uuid DEFAULT NULL, p_template_id uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_template record;
  v_blocked  record;
  v_accounts record;
  v_date     date;
  v_index    integer;
  v_made     integer := 0;
BEGIN
  FOR v_template IN
    SELECT t.*, bank_txn_entry_day(now(), r.timezone) AS today
    FROM recurring_journal_entries t JOIN restaurants r ON r.id = t.restaurant_id
    WHERE t.is_active AND (p_restaurant_id IS NULL OR t.restaurant_id = p_restaurant_id)
      AND (p_template_id IS NULL OR t.id = p_template_id)
    ORDER BY t.id FOR UPDATE OF t SKIP LOCKED
  LOOP
    BEGIN
      v_index := v_template.next_index;
      LOOP
        v_date := recurring_occurrence_date(v_template.start_date, v_template.frequency, v_index);
        EXIT WHEN v_date > LEAST(v_template.today, COALESCE(v_template.end_date, v_template.today));
        PERFORM post_ledger_occurrence(v_template.restaurant_id, 'recurring_entry', v_template.id, v_date::text,
          v_date, v_template.memo, v_template.lines, v_template.auto_post, 'system', true);
        v_index := v_index + 1;
      END LOOP;
      IF v_index > v_template.next_index THEN
        v_made := v_made + v_index - v_template.next_index;
        UPDATE recurring_journal_entries SET next_index = v_index WHERE id = v_template.id;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- One bad template does not stop the others. The next run tries it again.
      RAISE WARNING 'recurring entry % failed: % (%)', v_template.id, SQLERRM, SQLSTATE;
    END;
  END LOOP;

  IF p_template_id IS NULL THEN
    FOR v_blocked IN
      SELECT id FROM ledger_occurrences
      WHERE status = 'blocked' AND (p_restaurant_id IS NULL OR restaurant_id = p_restaurant_id)
      ORDER BY id FOR UPDATE SKIP LOCKED
    LOOP
      BEGIN
        PERFORM ledger_post_occurrence_row(v_blocked.id, true);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'occurrence % failed: % (%)', v_blocked.id, SQLERRM, SQLSTATE;
      END;
    END LOOP;
  END IF;

  -- Accounts of the entries of this transaction, and of each entry with a
  -- future date that arrived. current_balance does not count a future entry.
  FOR v_accounts IN
    SELECT e.restaurant_id, array_agg(DISTINCT l.account_id) AS ids
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE (p_restaurant_id IS NULL OR e.restaurant_id = p_restaurant_id)
      AND (e.id IN (SELECT journal_entry_id FROM ledger_occurrences WHERE updated_at = now() AND status = 'posted')
           OR (e.entry_date BETWEEN CURRENT_DATE - 3 AND CURRENT_DATE AND e.created_at < e.entry_date))
    GROUP BY e.restaurant_id ORDER BY e.restaurant_id
  LOOP
    BEGIN
      PERFORM ledger_refresh_balances(v_accounts.ids);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'the balances of restaurant % failed: % (%)', v_accounts.restaurant_id, SQLERRM, SQLSTATE;
    END;
  END LOOP;
  RETURN v_made;
END $$;

-- p_template_id comes from the client, so a retry of a create makes one template.
CREATE FUNCTION public.save_recurring_journal_entry(
  p_restaurant_id uuid,
  p_template_id   uuid,
  p_memo          text,
  p_lines         jsonb,
  p_frequency     text,
  p_start_date    date,
  p_end_date      date    DEFAULT NULL,
  p_auto_post     boolean DEFAULT false,
  p_is_active     boolean DEFAULT true,
  p_expected_updated_at timestamptz DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_old   recurring_journal_entries%ROWTYPE;
  v_new   recurring_journal_entries%ROWTYPE;
  v_today date;
  v_index integer;
  v_row   record;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  -- Automatic posting is the decision of an owner. This also applies to a
  -- change of an automatic template, because the new amount posts with no approval.
  IF p_auto_post AND NOT user_has_role(p_restaurant_id, ARRAY['owner']) THEN
    RAISE EXCEPTION 'Only an owner can use automatic posting' USING ERRCODE = '42501';
  END IF;
  IF p_template_id IS NULL OR p_memo IS NULL OR btrim(p_memo) = '' OR p_start_date IS NULL
     OR p_auto_post IS NULL OR p_is_active IS NULL THEN
    RAISE EXCEPTION 'The memo or the first date is missing' USING ERRCODE = '22023';
  END IF;
  IF p_frequency IS NULL OR p_frequency NOT IN ('monthly', 'quarterly', 'yearly') THEN
    RAISE EXCEPTION 'The frequency must be monthly, quarterly or yearly' USING ERRCODE = '22023';
  END IF;
  IF p_end_date < p_start_date THEN
    RAISE EXCEPTION 'The last date is before the first date' USING ERRCODE = '22023';
  END IF;
  SELECT bank_txn_entry_day(now(), timezone) INTO v_today FROM restaurants WHERE id = p_restaurant_id;
  -- The insert takes the lock of a new id, so two creates with one id run in order.
  INSERT INTO recurring_journal_entries
    (id, restaurant_id, memo, lines, frequency, start_date, end_date, auto_post, is_active, created_by)
  VALUES (p_template_id, p_restaurant_id, btrim(p_memo), p_lines, p_frequency, p_start_date, p_end_date,
          p_auto_post, p_is_active, auth.uid())
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO v_new;

  IF v_new.id IS NULL THEN
    SELECT * INTO v_old FROM recurring_journal_entries WHERE id = p_template_id FOR UPDATE;
    IF v_old.restaurant_id <> p_restaurant_id THEN
      RAISE EXCEPTION 'The template is not in this restaurant' USING ERRCODE = '42501';
    END IF;
    -- An old screen must not start a template that a different person stopped.
    IF v_old.updated_at <> p_expected_updated_at THEN
      RAISE EXCEPTION 'The entry changed after you opened it. Read it again' USING ERRCODE = 'PT409';
    END IF;
    IF (v_old.start_date, v_old.frequency) IS DISTINCT FROM (p_start_date, p_frequency) AND EXISTS (
      SELECT 1 FROM ledger_occurrences
      WHERE restaurant_id = p_restaurant_id AND reference_type = 'recurring_entry' AND reference_id = p_template_id
    ) THEN
      RAISE EXCEPTION 'The first date and the frequency cannot change after the first occurrence. Stop this entry and make a new one'
        USING ERRCODE = '22023';
    END IF;
  END IF;
  IF (v_old.id IS NULL OR v_old.start_date <> p_start_date) AND p_start_date < v_today - interval '1 year' THEN
    RAISE EXCEPTION 'The first date is more than one year in the past' USING ERRCODE = '22023';
  END IF;
  -- A date that no closed month contains: the state of a month is not an error
  -- of the template.
  PERFORM ledger_dry_run_entry(p_restaurant_id, DATE '9999-12-31', p_lines);

  IF v_old.id IS NOT NULL THEN
    v_index := CASE WHEN v_old.start_date = p_start_date AND v_old.frequency = p_frequency THEN v_old.next_index ELSE 0 END;
    -- A template that starts again does not make the occurrences of the pause.
    IF p_is_active AND NOT v_old.is_active THEN
      WHILE recurring_occurrence_date(p_start_date, p_frequency, v_index) < v_today LOOP
        v_index := v_index + 1;
      END LOOP;
    END IF;
    UPDATE recurring_journal_entries
    SET memo = btrim(p_memo), lines = p_lines, frequency = p_frequency, start_date = p_start_date,
        end_date = p_end_date, auto_post = p_auto_post, is_active = p_is_active, next_index = v_index, updated_at = now()
    WHERE id = p_template_id RETURNING * INTO v_new;
  END IF;
  PERFORM log_ledger_event(p_restaurant_id, 'recurring_saved', 'recurring_entry', p_template_id,
    CASE WHEN v_old.id IS NOT NULL THEN to_jsonb(v_old) END, to_jsonb(v_new));

  -- Lock each waiting row before the first posting takes the period lock. A
  -- different order can deadlock with an approval and a close.
  PERFORM 1 FROM ledger_occurrences
  WHERE restaurant_id = p_restaurant_id AND reference_type = 'recurring_entry' AND reference_id = p_template_id
    AND status IN ('pending', 'blocked')
  ORDER BY id FOR UPDATE;

  -- A blocked occurrence has an approval, and the job tries it again. A person
  -- who stops the template or the automatic posting takes that approval back.
  IF (v_old.is_active AND NOT p_is_active) OR (v_old.auto_post AND NOT p_auto_post) THEN
    UPDATE ledger_occurrences SET status = 'pending', reason = NULL, version = version + 1, updated_at = now()
    WHERE restaurant_id = p_restaurant_id AND reference_type = 'recurring_entry' AND reference_id = p_template_id
      AND status = 'blocked';
  END IF;

  -- The waiting occurrences take the new content.
  FOR v_row IN
    SELECT reference_key, entry_date FROM ledger_occurrences
    WHERE restaurant_id = p_restaurant_id AND reference_type = 'recurring_entry' AND reference_id = p_template_id
      AND status IN ('pending', 'blocked')
    ORDER BY id
  LOOP
    PERFORM post_ledger_occurrence(p_restaurant_id, 'recurring_entry', p_template_id, v_row.reference_key,
      v_row.entry_date, v_new.memo, v_new.lines, v_new.auto_post AND v_new.is_active, 'system', true);
  END LOOP;
  PERFORM run_recurring_journal_entries(p_restaurant_id, p_template_id);
  RETURN p_template_id;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Opening balances
-- ---------------------------------------------------------------------------

-- The entries on or before the opening date. The opening balances already
-- contain them. A reversed pair that is all before the date nets to zero, so
-- it does not count.
CREATE FUNCTION public.get_opening_balance_overlap(p_restaurant_id uuid, p_opening_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN (
    WITH hit AS (
      SELECT e.id, e.entry_date FROM journal_entries e
      LEFT JOIN journal_entries o ON o.id = COALESCE(e.reversed_by_entry_id, e.reverses_entry_id)
      WHERE e.restaurant_id = p_restaurant_id AND e.entry_date <= p_opening_date
        AND e.reference_type IS DISTINCT FROM 'opening_balance'
        AND e.reference_type IS DISTINCT FROM 'reconciliation_adjustment'
        AND (o.id IS NULL OR o.entry_date > p_opening_date)
    ), acc AS (
      SELECT c.id, c.account_code, c.account_name, sum(l.debit_amount) AS debit, sum(l.credit_amount) AS credit
      FROM hit JOIN journal_entry_lines l ON l.journal_entry_id = hit.id
      JOIN chart_of_accounts c ON c.id = l.account_id
      GROUP BY c.id
    )
    SELECT jsonb_build_object(
      'entry_count', (SELECT count(*) FROM hit),
      -- It changes when an entry is added, replaced or reversed. NULL: no entry.
      'fingerprint', (SELECT md5(string_agg(id::text, ',' ORDER BY id)) FROM hit),
      'first_date', (SELECT min(entry_date) FROM hit),
      'last_date', (SELECT max(entry_date) FROM hit),
      'accounts', COALESCE((SELECT jsonb_agg(jsonb_build_object('account_id', id, 'account_code', account_code,
        'account_name', account_name, 'debit', debit, 'credit', credit) ORDER BY account_code) FROM acc), '[]')));
END $$;

-- The balances are the balances at the end of p_opening_date. The function
-- posts nothing when the overlap is not the overlap that the caller saw.
-- p_overlap_seen is the fingerprint of get_opening_balance_overlap.
CREATE FUNCTION public.post_opening_balances(
  p_restaurant_id uuid, p_opening_date date, p_lines jsonb,
  p_overlap_seen text DEFAULT NULL, p_source text DEFAULT 'user')
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_overlap  jsonb;
  v_result   jsonb;
  v_old      record;
  v_boundary reconciliation_boundaries%ROWTYPE;
  v_reason   text := 'The opening trial balance replaces the old opening balance';
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_source IS NULL OR p_source NOT IN ('user', 'import') THEN
    RAISE EXCEPTION 'The source must be user or import' USING ERRCODE = '22023';
  END IF;
  -- The exclusive lock comes first. It waits for each open posting transaction,
  -- so the overlap contains each entry that commits before this one.
  PERFORM ledger_lock_periods(p_restaurant_id);
  PERFORM ledger_dry_run_entry(p_restaurant_id, p_opening_date, p_lines);

  v_overlap := get_opening_balance_overlap(p_restaurant_id, p_opening_date);
  IF v_overlap->>'fingerprint' IS DISTINCT FROM p_overlap_seen THEN
    RETURN jsonb_build_object('status', 'overlap', 'journal_entry_id', NULL, 'overlap', v_overlap);
  END IF;

  v_result := replace_journal_entry(p_restaurant_id, p_opening_date, 'Opening balances', p_lines,
    'opening_balance', NULL, 'opening', p_source, 'opening', v_reason, true);

  -- The old single number and the entries that corrected it. In a closed month
  -- the reversal uses the opening date, so the closed month does not change.
  FOR v_old IN
    SELECT id, EXISTS (
        SELECT 1 FROM fiscal_periods f
        WHERE f.restaurant_id = p_restaurant_id AND f.is_closed AND entry_date BETWEEN f.period_start AND f.period_end
      ) AS is_closed
    FROM journal_entries
    WHERE restaurant_id = p_restaurant_id AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL
      AND ((reference_type = 'opening_balance' AND reference_key <> 'opening') OR reference_type = 'reconciliation_adjustment')
    ORDER BY id
  LOOP
    PERFORM reverse_journal_entry(
      v_old.id, v_reason, CASE WHEN v_old.is_closed THEN p_opening_date END, p_source, true);
  END LOOP;
  PERFORM ledger_refresh_balances(ARRAY(
    SELECT DISTINCT l.account_id FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.reference_type IN ('opening_balance', 'reconciliation_adjustment')));
  DELETE FROM reconciliation_boundaries WHERE restaurant_id = p_restaurant_id RETURNING * INTO v_boundary;
  IF v_boundary.id IS NOT NULL THEN
    PERFORM log_ledger_event(p_restaurant_id, 'boundary_deleted', 'reconciliation_boundary', v_boundary.id,
      to_jsonb(v_boundary), NULL, v_reason, p_source);
  END IF;
  RETURN jsonb_build_object('status', v_result->>'action', 'journal_entry_id', v_result->'journal_entry_id',
                            'overlap', v_overlap);
END $$;

-- ---------------------------------------------------------------------------
-- 4. History read
-- ---------------------------------------------------------------------------

-- Newest first. The next page starts at p_before_id.
CREATE FUNCTION public.get_ledger_history(
  p_restaurant_id uuid, p_entity_id uuid DEFAULT NULL, p_before_id bigint DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS TABLE (id bigint, created_at timestamptz, event_type text, entity_type text, entity_id uuid,
               entry_number text, actor_name text, source text, reason text, old_values jsonb, new_values jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT h.id, h.created_at, h.event_type, h.entity_type, h.entity_id, e.entry_number,
         COALESCE(NULLIF(btrim(p.full_name), ''), p.email), h.source, h.reason, h.old_values, h.new_values
  FROM ledger_history h
  LEFT JOIN journal_entries e ON h.entity_type = 'journal_entry' AND e.id = h.entity_id
  LEFT JOIN profiles p ON p.user_id = h.actor_id
  WHERE h.restaurant_id = p_restaurant_id
    AND (p_entity_id IS NULL OR h.entity_id = p_entity_id)
    AND (p_before_id IS NULL OR h.id < p_before_id)
  ORDER BY h.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
END $$;

-- ---------------------------------------------------------------------------
-- 5. Rights and the cron job
-- ---------------------------------------------------------------------------

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('ledger_assert_amounts', 'ledger_dry_run_entry', 'ledger_opposite_lines', 'ledger_entry_has_lines',
               'recurring_occurrence_date', 'ledger_post_occurrence_row', 'post_ledger_occurrence',
               'ledger_lock_occurrence', 'run_recurring_journal_entries',
               'create_manual_journal_entry', 'reverse_user_journal_entry', 'save_recurring_journal_entry',
               'approve_ledger_occurrence', 'skip_ledger_occurrence', 'post_opening_balances',
               'get_opening_balance_overlap', 'get_ledger_history')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('create_manual_journal_entry', 'reverse_user_journal_entry', 'save_recurring_journal_entry',
                     'approve_ledger_occurrence', 'skip_ledger_occurrence', 'post_opening_balances',
                     'get_opening_balance_overlap', 'get_ledger_history') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

-- Each hour, because the local day of a restaurant can start at any hour.
SELECT cron.schedule('recurring-journal-entries', '37 * * * *', $$SELECT public.run_recurring_journal_entries();$$);
