-- The ledger check (read only) and the ledger repair (a preview, then a
-- confirm). Both are for owners. Nobody runs the repair without the owner:
-- docs/accounting/LEDGER_RULES.md, rule 10.

CREATE FUNCTION public.ledger_assert_owner(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF auth.uid() IS NOT NULL AND NOT user_has_role(p_restaurant_id, ARRAY['owner']) THEN
    RAISE EXCEPTION 'Unauthorized: only an owner can use the ledger check' USING ERRCODE = '42501';
  END IF;
END $$;

-- One row for each fault. The issue is one of:
--   no_entry               a categorized transaction has no active entry
--   bank_line_gone         the bank transaction of the entry does not exist
--   not_balanced           the debits differ from the credits, or a line is not correct
--   more_than_one_entry    a transaction has more than one active entry
--   entry_without_category a transaction with no category, or an excluded one, has an entry
--   category_differs       an entry of the older writers has a different category
--   automatic_adjustment   the bank sync posted a difference to equity
-- One transfer entry covers two bank lines, so both lines count as posted. A
-- line that is marked as a transfer with no pair is not a fault: package 4
-- decides its entry.
CREATE FUNCTION public.get_ledger_check(p_restaurant_id uuid)
RETURNS TABLE (issue text, bank_transaction_id uuid, journal_entry_id uuid,
               entry_date date, amount numeric, description text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  RETURN QUERY
  WITH line AS MATERIALIZED (
    SELECT bt.id, bank_txn_entry_day(bt.transaction_date, r.timezone) AS day, bt.amount, bt.description,
           bt.category_id, bt.is_split, bt.is_transfer, bt.transfer_pair_id,
           bt.is_categorized AND bt.excluded_reason IS NULL AS wants_entry
    FROM bank_transactions bt JOIN restaurants r ON r.id = bt.restaurant_id
    WHERE bt.restaurant_id = p_restaurant_id
  ), active AS MATERIALIZED (
    SELECT je.id, je.entry_number, je.entry_date, je.description, je.reference_type, je.reference_id, je.total_debit
    FROM journal_entries je
    WHERE je.restaurant_id = p_restaurant_id
      AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
  ), link AS MATERIALIZED (
    SELECT a.id AS entry_id, l.id AS line_id
    FROM active a JOIN line l ON l.id = a.reference_id
    WHERE a.reference_type IN ('bank_transaction', 'bank_transfer')
    UNION
    SELECT a.id, l.id FROM active a JOIN line l ON l.transfer_pair_id = a.reference_id
    WHERE a.reference_type = 'bank_transfer'
    UNION
    SELECT a.id, l.id FROM active a
    JOIN transaction_reclassifications tr ON tr.reclass_journal_entry_id = a.id
    JOIN line l ON l.id = tr.bank_transaction_id
    WHERE a.reference_type = 'reclassification'
  ), entry_sum AS MATERIALIZED (
    -- The same rule as ledger_entry_is_clean, for all entries in one pass.
    SELECT a.id, count(jl.id) >= 2 AND sum(jl.debit_amount) = sum(jl.credit_amount)
           AND bool_and(jl.debit_amount >= 0 AND jl.credit_amount >= 0
                        AND (jl.debit_amount > 0) <> (jl.credit_amount > 0)) AS ok
    FROM active a LEFT JOIN journal_entry_lines jl ON jl.journal_entry_id = a.id
    GROUP BY a.id
  ), per_line AS MATERIALIZED (
    SELECT k.line_id, count(*) AS n, min(k.entry_id::text)::uuid AS first_entry,
           bool_and(COALESCE(s.ok, false)) AS all_ok,
           -- The older writers used numbers such as BANK-, SPLIT- and RECLASS-.
           bool_or(a.entry_number !~ '^(JE|REV)-') AS has_old
    FROM link k JOIN active a ON a.id = k.entry_id JOIN entry_sum s ON s.id = k.entry_id
    GROUP BY k.line_id
  ), wanted AS (
    SELECT l.id AS line_id, l.category_id AS account_id, -l.amount AS net FROM line l
    WHERE l.wants_entry AND NOT l.is_split AND NOT l.is_transfer AND l.category_id IS NOT NULL
    UNION ALL
    SELECT l.id, sp.category_id, -sign(l.amount) * sum(sp.amount) FROM line l
    JOIN bank_transaction_splits sp ON sp.transaction_id = l.id
    WHERE l.wants_entry AND l.is_split AND NOT l.is_transfer
    GROUP BY l.id, l.amount, sp.category_id
  )
  SELECT 'no_entry'::text, l.id, NULL::uuid, l.day, l.amount, l.description
  FROM line l
  WHERE l.wants_entry AND l.amount <> 0 AND NOT (l.is_transfer AND l.transfer_pair_id IS NULL)
    AND NOT EXISTS (SELECT 1 FROM per_line p WHERE p.line_id = l.id)
  UNION ALL
  SELECT 'bank_line_gone', NULL, a.id, a.entry_date, a.total_debit, a.description
  FROM active a
  WHERE a.reference_type IN ('bank_transaction', 'bank_transfer', 'reclassification')
    AND NOT EXISTS (SELECT 1 FROM link k WHERE k.entry_id = a.id)
  UNION ALL
  SELECT 'not_balanced', k.line_id,
         a.id, a.entry_date, a.total_debit, a.description
  FROM active a JOIN entry_sum s ON s.id = a.id
  LEFT JOIN (SELECT entry_id, min(line_id::text)::uuid AS line_id FROM link GROUP BY entry_id) k ON k.entry_id = a.id
  WHERE NOT COALESCE(s.ok, false)
    -- An older zero entry changes no balance.
    AND NOT (a.total_debit = 0 AND NOT EXISTS (
      SELECT 1 FROM journal_entry_lines jl WHERE jl.journal_entry_id = a.id AND jl.debit_amount <> jl.credit_amount))
  UNION ALL
  SELECT 'more_than_one_entry', l.id, p.first_entry, l.day, l.amount, l.description
  FROM per_line p JOIN line l ON l.id = p.line_id WHERE p.n > 1
  UNION ALL
  SELECT 'entry_without_category', l.id, p.first_entry, l.day, l.amount, l.description
  FROM per_line p JOIN line l ON l.id = p.line_id WHERE NOT l.wants_entry
  UNION ALL
  SELECT 'category_differs', l.id, p.first_entry, l.day, l.amount, l.description
  FROM per_line p JOIN line l ON l.id = p.line_id
  WHERE p.n = 1 AND p.all_ok AND p.has_old AND EXISTS (
    SELECT 1 FROM wanted w
    WHERE w.line_id = l.id AND w.net <> COALESCE((
      SELECT sum(jl.debit_amount - jl.credit_amount) FROM journal_entry_lines jl
      WHERE jl.journal_entry_id = p.first_entry AND jl.account_id = w.account_id), 0))
  UNION ALL
  SELECT 'automatic_adjustment', NULL, a.id, a.entry_date, a.total_debit, a.description
  FROM active a WHERE a.reference_type = 'reconciliation_adjustment'
  ORDER BY 1, 4, 2, 3;
END $$;

-- The category side of the entry that a bank line must have. NULL when the
-- data does not say it.
CREATE FUNCTION public.ledger_expected_parts(p_transaction_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE
    WHEN bt.is_transfer THEN NULL
    -- The older categorize set a category on a split and kept the split rows.
    WHEN bt.is_split AND bt.category_id IS NOT NULL THEN NULL
    WHEN bt.is_split THEN (
      SELECT jsonb_agg(jsonb_build_object('category_id', s.category_id, 'amount', s.amount, 'description', s.description,
                                          'segment_id', s.segment_id)
                       ORDER BY s.created_at, s.category_id, s.id)
      FROM bank_transaction_splits s WHERE s.transaction_id = bt.id)
    WHEN bt.category_id IS NOT NULL THEN
      jsonb_build_array(jsonb_build_object('category_id', bt.category_id, 'amount', abs(bt.amount)))
  END
  FROM bank_transactions bt WHERE bt.id = p_transaction_id;
$$;

-- What the repair does with each row. It writes nothing. The action is:
--   post          post the entry that is not there
--   replace       reverse the active entries and post the correct one
--   reverse       reverse the active entries
--   closed_month  the entry is in a closed month: reopen it first
--   needs_person  the data does not say what is correct
CREATE FUNCTION public.ledger_repair_plan(p_restaurant_id uuid, p_rows jsonb)
RETURNS TABLE (bank_transaction_id uuid, journal_entry_id uuid, issues text[], action text,
               entry_date date, lines jsonb, active_entries uuid[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_row   record;
  v_txn   bank_transactions%ROWTYPE;
  v_dates date[];
  v_parts jsonb;
BEGIN
  FOR v_row IN
    SELECT c.bank_transaction_id AS txn_id,
           CASE WHEN c.bank_transaction_id IS NULL THEN c.journal_entry_id END AS entry_id,
           array_agg(DISTINCT c.issue ORDER BY c.issue) AS issues, min(c.entry_date) AS day
    FROM get_ledger_check(p_restaurant_id) c
    WHERE EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_rows) AS x(issue text, bank_transaction_id uuid, journal_entry_id uuid)
      WHERE x.issue = c.issue AND x.bank_transaction_id IS NOT DISTINCT FROM c.bank_transaction_id
        AND (c.bank_transaction_id IS NOT NULL OR x.journal_entry_id = c.journal_entry_id))
    GROUP BY 1, 2
    ORDER BY 1, 2
  LOOP
    bank_transaction_id := v_row.txn_id;
    journal_entry_id    := v_row.entry_id;
    issues              := v_row.issues;
    lines               := NULL;

    IF v_row.txn_id IS NULL THEN
      active_entries := ARRAY[v_row.entry_id];
      action := CASE WHEN 'bank_line_gone' = ANY (v_row.issues) THEN 'reverse' ELSE 'needs_person' END;
    ELSE
      SELECT * INTO v_txn FROM bank_transactions WHERE id = v_row.txn_id;
      active_entries := ARRAY(
        SELECT e.entry_id FROM ledger_bank_line_entries(p_restaurant_id, v_txn.id, v_txn.transfer_pair_id) e
        ORDER BY e.entry_id);
      IF NOT v_txn.is_categorized OR v_txn.excluded_reason IS NOT NULL THEN
        action := 'reverse';
      ELSE
        action := CASE WHEN cardinality(active_entries) = 0 THEN 'post' ELSE 'replace' END;
        -- A reconciled line is settled. A person decides.
        v_parts := CASE WHEN v_txn.is_reconciled THEN NULL ELSE ledger_expected_parts(v_txn.id) END;
        IF v_parts IS NOT NULL THEN
          BEGIN
            lines := ledger_category_lines(p_restaurant_id, v_txn.amount, v_parts, v_txn.id);
            PERFORM ledger_account_for_bank(v_txn.connected_bank_id);
          EXCEPTION WHEN SQLSTATE 'LG001' OR SQLSTATE 'LG004' OR SQLSTATE 'LG007' THEN
            lines := NULL;
          END;
        END IF;
        IF lines IS NULL THEN
          action := 'needs_person';
        END IF;
      END IF;
    END IF;

    entry_date := v_row.day;
    v_dates := ARRAY(SELECT je.entry_date FROM journal_entries je WHERE je.id = ANY (active_entries)) || v_row.day;
    IF action <> 'needs_person' AND EXISTS (
      SELECT 1 FROM fiscal_periods fp JOIN unnest(v_dates) AS d(day) ON d.day BETWEEN fp.period_start AND fp.period_end
      WHERE fp.restaurant_id = p_restaurant_id AND fp.is_closed) THEN
      action := 'closed_month';
    END IF;
    RETURN NEXT;
  END LOOP;
END $$;

-- p_rows: rows of get_ledger_check, [{issue, bank_transaction_id,
-- journal_entry_id}]. A row that the check does not list now is ignored.
-- The default is a preview, and a preview writes nothing. Each preview row has
-- the same preview_token. A confirm needs that token. If the data changed after
-- the preview, the token is different and the function raises LG043.
CREATE FUNCTION public.repair_ledger(
  p_restaurant_id uuid, p_rows jsonb, p_confirm boolean DEFAULT false, p_preview_token text DEFAULT NULL)
RETURNS TABLE (bank_transaction_id uuid, journal_entry_id uuid, issues text[], action text,
               entry_date date, lines jsonb, result text, preview_token text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_confirm boolean := COALESCE(p_confirm, false);
  v_plan    jsonb;
  v_row     record;
  v_entry   uuid;
  v_changed boolean := false;
BEGIN
  PERFORM ledger_assert_owner(p_restaurant_id);
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'p_rows must be the rows of get_ledger_check';
  END IF;
  IF jsonb_array_length(p_rows) > 500 THEN
    RAISE EXCEPTION 'p_rows must contain 500 rows or fewer, got %', jsonb_array_length(p_rows);
  END IF;
  -- Lock all bank lines before the plan reads them.
  IF v_confirm THEN
    PERFORM ledger_lock_bank_lines(ARRAY(
      SELECT bt.id FROM jsonb_to_recordset(p_rows) AS x(bank_transaction_id uuid)
      JOIN bank_transactions bt ON bt.id = x.bank_transaction_id AND bt.restaurant_id = p_restaurant_id));
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.bank_transaction_id, p.journal_entry_id), '[]'::jsonb)
    INTO v_plan FROM ledger_repair_plan(p_restaurant_id, p_rows) p;
  preview_token := md5(p_restaurant_id::text || v_plan::text);
  IF v_confirm AND p_preview_token IS DISTINCT FROM preview_token THEN
    RAISE EXCEPTION 'The data changed after the preview, or there was no preview. Look at the preview again'
      USING ERRCODE = 'LG043';
  END IF;

  FOR v_row IN
    SELECT * FROM jsonb_to_recordset(v_plan) AS x(bank_transaction_id uuid, journal_entry_id uuid, issues text[],
      action text, entry_date date, lines jsonb, active_entries uuid[])
  LOOP
    bank_transaction_id := v_row.bank_transaction_id;
    journal_entry_id    := v_row.journal_entry_id;
    issues              := v_row.issues;
    action              := v_row.action;
    entry_date          := v_row.entry_date;
    lines               := NULLIF(v_row.lines, 'null'::jsonb);
    result              := CASE WHEN v_confirm THEN 'skipped' ELSE 'preview' END;

    IF v_confirm AND action NOT IN ('needs_person', 'closed_month') THEN
      BEGIN
        IF action = 'reverse' THEN
          FOREACH v_entry IN ARRAY v_row.active_entries LOOP
            PERFORM ledger_reverse_bank_entry(v_entry, 'Ledger repair', 'system', true);
          END LOOP;
        ELSE
          PERFORM post_bank_transaction_entry(v_row.bank_transaction_id, lines, NULL, 'system', true);
        END IF;
        PERFORM log_ledger_event(p_restaurant_id, 'repaired',
          CASE WHEN v_row.bank_transaction_id IS NULL THEN 'journal_entry' ELSE 'bank_transaction' END,
          COALESCE(v_row.bank_transaction_id, v_row.journal_entry_id), NULL,
          jsonb_build_object('issues', v_row.issues, 'action', action), 'Ledger repair', 'system');
        result := 'done';
        v_changed := true;
      EXCEPTION WHEN OTHERS THEN
        -- One bad row must not stop the others. The caller sees the reason.
        result := SQLERRM;
      END;
    END IF;
    RETURN NEXT;
  END LOOP;

  IF v_changed THEN
    PERFORM rebuild_account_balances(p_restaurant_id);
  END IF;
END $$;

-- The repair replaces the old backfill.
DROP FUNCTION public.backfill_bank_transaction_journal_entries();

REVOKE ALL ON FUNCTION public.ledger_assert_owner(uuid), public.ledger_expected_parts(uuid),
  public.ledger_repair_plan(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_assert_owner(uuid), public.ledger_expected_parts(uuid),
  public.ledger_repair_plan(uuid, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.get_ledger_check(uuid), public.repair_ledger(uuid, jsonb, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ledger_check(uuid), public.repair_ledger(uuid, jsonb, boolean, text) TO authenticated, service_role;
