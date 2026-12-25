-- The rule sweep for bank lines, on the shared bank function of package 1.
-- Design: docs/accounting/packages/10-ai.md, "The rule sweep".
--
-- A background call (no user) posts only the rules with auto_apply. A rule that
-- is off gives a proposal. A user who presses "Apply rules" approves each
-- active rule, so that call posts all of them.
-- p_approved_by is that user. NULL is a background run.
CREATE FUNCTION public.run_bank_rules(p_restaurant_id uuid, p_batch_limit integer, p_skip_rebuild boolean, p_approved_by uuid)
RETURNS TABLE (applied_count integer, total_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
DECLARE
  v_changed_at timestamptz;
  v_batch      uuid[];
  v_line       record;
  v_parts      jsonb;
  v_proposal   bank_transaction_proposals%ROWTYPE;
  v_before     uuid[] := '{}';  -- lines that an earlier step takes
  v_applied    integer := 0;
BEGIN
  IF p_batch_limit IS NULL OR p_batch_limit < 1 THEN
    RAISE EXCEPTION 'p_batch_limit must be a positive integer, got %', p_batch_limit;
  END IF;
  PERFORM ledger_assert_cash_account(p_restaurant_id);
  v_changed_at := categorization_rules_watermark(p_restaurant_id, 'bank_transactions');
  IF v_changed_at IS NULL THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  -- One statement locks the whole batch before the first ledger call. A lock
  -- between two postings can deadlock with a close. SKIP LOCKED: a line that a
  -- user changes now waits for the next run. MATERIALIZED keeps the LIMIT.
  WITH batch AS MATERIALIZED (
    SELECT bt.id FROM bank_transactions bt
    WHERE bt.restaurant_id = p_restaurant_id
      AND (bt.is_categorized = false OR bt.category_id IS NULL)
      AND bt.is_split = false AND bt.excluded_reason IS NULL
      AND NOT bt.automation_hold
      -- Before the LIMIT: many waiting card deposits must not fill each batch. The
      -- line gets no stamp, so a later run reads it again (package 2).
      AND NOT bank_line_waits_for_deposit(bt.id)
      AND (bt.rules_evaluated_at < v_changed_at
        -- A background run already read this line and made a proposal of a rule that is off.
        OR (p_approved_by IS NOT NULL AND EXISTS (
          SELECT 1 FROM bank_transaction_proposals p
          WHERE p.transaction_id = bt.id AND p.status = 'pending' AND p.source = 'rule')))
    ORDER BY bt.transaction_date DESC
    LIMIT p_batch_limit
    FOR UPDATE SKIP LOCKED
  ), stamped AS (
    UPDATE bank_transactions u SET rules_evaluated_at = v_changed_at
    FROM batch b WHERE u.id = b.id RETURNING u.id
  )
  SELECT COALESCE(array_agg(id), '{}') INTO v_batch FROM stamped;
  -- The shared lock function of package 1. It also takes the other side of a transfer.
  PERFORM ledger_lock_bank_lines(v_batch);

  IF cardinality(v_batch) > 0 THEN
    SELECT COALESCE(array_agg(x.line_id), '{}') INTO v_before
    FROM (
      SELECT unnest(ARRAY[outflow_id, inflow_id]) AS line_id
      FROM suggest_bank_transfers(p_restaurant_id, 1000) WHERE other_choices = 0 AND NOT bank_line_waits_for_deposit(inflow_id)
      UNION ALL
      SELECT line_id FROM bank_open_expense_matches(p_restaurant_id) WHERE is_exact) x;
  END IF;

  FOR v_line IN
    SELECT bt.id, bt AS txn, m.rule_id, m.rule_name, m.category_id, m.is_split_rule, m.split_categories, cr.auto_apply
    FROM bank_transactions bt
    CROSS JOIN LATERAL find_matching_rules_for_bank_transaction(p_restaurant_id, bank_txn_rule_input(bt)) m
    JOIN categorization_rules cr ON cr.id = m.rule_id
    -- A transfer or a zero line has nothing to categorize.
    WHERE bt.id = ANY (v_batch) AND bt.amount <> 0 AND NOT bt.is_transfer
      -- An exact transfer and an exact open expense come before the rules. A
      -- person accepts them.
      AND NOT bt.id = ANY (v_before)
    ORDER BY bt.transaction_date DESC
  LOOP
    BEGIN
      v_parts := NULL;
      IF v_line.is_split_rule THEN
        v_parts := rule_split_lines(v_line.split_categories, (v_line.txn).amount);
        IF v_parts IS NULL THEN
          RAISE EXCEPTION 'The parts of the rule "%" do not add up to the amount', v_line.rule_name USING ERRCODE = 'LG001';
        END IF;
      END IF;

      -- LG008 also stops this posting. The proposal sends the person to the loan screen.
      IF EXISTS (
        SELECT 1 FROM (SELECT v_line.category_id AS id WHERE NOT v_line.is_split_rule
                       UNION ALL SELECT (part->>'account_id')::uuid FROM jsonb_array_elements(v_parts) part) used
        WHERE ledger_account_is_loan(used.id)) THEN
        PERFORM save_bank_proposals(p_restaurant_id, jsonb_build_array(jsonb_build_object(
          'transaction_id', v_line.id, 'source', 'rule', 'action', 'ask', 'candidate_kind', 'loan', 'rule_id', v_line.rule_id,
          'confidence', 'low', 'fingerprint', bank_txn_fingerprint(v_line.txn),
          'reason', format('The rule "%s" uses a loan account. A loan payment also has interest. Record it on the loan screen.', v_line.rule_name))));
        CONTINUE;
      END IF;

      IF p_approved_by IS NULL AND NOT v_line.auto_apply THEN
        PERFORM save_bank_proposals(p_restaurant_id, jsonb_build_array(jsonb_build_object(
          'transaction_id', v_line.id, 'source', 'rule', 'action', CASE WHEN v_line.is_split_rule THEN 'split' ELSE 'categorize' END,
          'account_id', v_line.category_id, 'split_lines', v_parts, 'rule_id', v_line.rule_id, 'confidence', 'medium',
          'reason', format('The rule "%s" fits this line.', v_line.rule_name), 'fingerprint', bank_txn_fingerprint(v_line.txn))));
        CONTINUE;
      END IF;

      UPDATE bank_transaction_proposals
      SET status = CASE status WHEN 'posted' THEN 'undone' ELSE 'superseded' END, decided_at = now()
      WHERE transaction_id = v_line.id AND status IN ('pending', 'posted');
      INSERT INTO bank_transaction_proposals (
        restaurant_id, transaction_id, source, action, account_id, split_lines, rule_id, confidence, reason,
        fingerprint, vendor_key, direction, status, prior, decided_by, decided_at)
      VALUES (
        p_restaurant_id, v_line.id, 'rule', CASE WHEN v_line.is_split_rule THEN 'split' ELSE 'categorize' END,
        CASE WHEN NOT v_line.is_split_rule THEN v_line.category_id END, v_parts, v_line.rule_id, 'medium',
        format('The rule "%s" fits this line.', v_line.rule_name), bank_txn_fingerprint(v_line.txn),
        bank_vendor_key((v_line.txn).merchant_name, (v_line.txn).description),
        CASE WHEN (v_line.txn).amount > 0 THEN 'credit' ELSE 'debit' END,
        'posted', bank_txn_state(v_line.txn), p_approved_by, now())
      RETURNING * INTO v_proposal;
      PERFORM post_bank_proposal(v_proposal, 'Auto-categorized by rule: ' || v_line.rule_name, true);
      UPDATE bank_transactions SET notes = COALESCE(notes, 'Auto-categorized by rule: ' || v_line.rule_name) WHERE id = v_line.id;
      UPDATE categorization_rules SET apply_count = apply_count + 1, last_applied_at = now() WHERE id = v_line.rule_id;
      v_applied := v_applied + 1;
    EXCEPTION
      WHEN SQLSTATE 'LG008' OR SQLSTATE 'LG042' THEN
        -- LG008: a person must pick this account. LG042: the line is a transfer.
        -- Skip the line. Keep the stamp: the next run gives the same answer
        -- until a rule changes.
        RAISE NOTICE 'The rule % does not post the line %: %', v_line.rule_id, v_line.id, SQLERRM;
      WHEN OTHERS THEN
        RAISE NOTICE 'Error categorizing transaction %: %', v_line.id, SQLERRM;
        -- The cause can go away without a rule change (a month reopens), so the
        -- line stays a candidate.
        UPDATE bank_transactions SET rules_evaluated_at = '-infinity' WHERE id = v_line.id;
    END;
  END LOOP;

  IF v_applied > 0 AND NOT p_skip_rebuild THEN
    PERFORM rebuild_account_balances(p_restaurant_id);
  END IF;
  RETURN QUERY SELECT v_applied, COALESCE(cardinality(v_batch), 0);
END $$;

-- The background run: the cron job and the bank sync.
CREATE OR REPLACE FUNCTION public.apply_rules_to_bank_transactions_internal(
  p_restaurant_id uuid, p_batch_limit integer DEFAULT 100, p_skip_rebuild boolean DEFAULT false)
RETURNS TABLE (applied_count integer, total_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  RETURN QUERY SELECT * FROM run_bank_rules(p_restaurant_id, p_batch_limit, p_skip_rebuild, NULL);
END $$;

-- The button "Apply to existing". The import of a bank file sends p_only_auto,
-- because its user did not ask for the rules.
DROP FUNCTION public.apply_rules_to_bank_transactions(uuid, integer);
CREATE FUNCTION public.apply_rules_to_bank_transactions(
  p_restaurant_id uuid, p_batch_limit integer DEFAULT 100, p_only_auto boolean DEFAULT false)
RETURNS TABLE (applied_count integer, total_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM user_restaurants
    WHERE restaurant_id = p_restaurant_id AND user_id = auth.uid() AND role IN ('owner', 'manager')
  ) THEN
    RAISE EXCEPTION 'Permission denied: user does not have access to apply rules for this restaurant';
  END IF;
  RETURN QUERY SELECT * FROM run_bank_rules(p_restaurant_id, p_batch_limit, false,
    CASE WHEN p_only_auto IS NOT TRUE THEN auth.uid() END);
END $$;

REVOKE ALL ON FUNCTION public.run_bank_rules(uuid, integer, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_bank_rules(uuid, integer, boolean, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.apply_rules_to_bank_transactions(uuid, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_rules_to_bank_transactions(uuid, integer, boolean) TO authenticated, service_role;
