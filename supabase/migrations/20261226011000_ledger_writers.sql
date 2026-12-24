-- Move each writer of the ledger to the kernel. Design:
-- docs/accounting/packages/01-ledger.md. Model: specs/tla/ledger-bank-posting.
--
-- Each function: check the access, lock ALL its bank lines, post, then change
-- the bank line. A category change reverses the old entry and posts a new one.

-- ---------------------------------------------------------------------------
-- 1. Shared parts
-- ---------------------------------------------------------------------------

-- The ledger lines of the category side. p_parts: [{category_id, amount,
-- description, segment_id}], with positive amounts in whole cents. Categorize,
-- split, the rule sweep, the connector and the repair all use this function.
-- A segment_id in a part is an explicit brand. If there is none, resolve_segment
-- decides. VOLATILE: resolve_segment must read after the lock of the bank line.
CREATE FUNCTION public.ledger_category_lines(
  p_restaurant_id uuid, p_amount numeric, p_parts jsonb,
  p_transaction_id uuid DEFAULT NULL, p_rule_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_lines jsonb;
  v_total numeric;
  v_known integer;
BEGIN
  SELECT count(c.id), COALESCE(sum(x.amount), 0),
         COALESCE(jsonb_agg(jsonb_build_object(
           'account_id', x.category_id,
           'debit',  CASE WHEN p_amount < 0 THEN x.amount ELSE 0 END,
           'credit', CASE WHEN p_amount < 0 THEN 0 ELSE x.amount END,
           'description', COALESCE(NULLIF(x.description, ''), c.account_name),
           'segment_id', COALESCE(x.segment_id,
             resolve_segment(p_restaurant_id, x.category_id, p_transaction_id, p_rule_id))) ORDER BY x.ord), '[]'::jsonb)
    INTO v_known, v_total, v_lines
  FROM ROWS FROM (jsonb_to_recordset(p_parts) AS (category_id uuid, amount numeric, description text, segment_id uuid))
       WITH ORDINALITY AS x(category_id, amount, description, segment_id, ord)
  LEFT JOIN chart_of_accounts c
    ON c.id = x.category_id AND c.restaurant_id = p_restaurant_id AND c.is_active;

  IF v_known <> jsonb_array_length(p_parts) OR v_known = 0 THEN
    RAISE EXCEPTION 'Category not found or inactive' USING ERRCODE = 'LG004';
  END IF;
  IF v_total <> abs(p_amount) THEN
    RAISE EXCEPTION 'Split amounts (%) do not match transaction amount (%)', v_total, abs(p_amount)
      USING ERRCODE = 'LG001';
  END IF;
  RETURN v_lines;
END $$;

-- A caller can send split parts with no segment_id, for example the split
-- dialog. Then each part keeps the brand of its old split row: the row with the
-- same category and amount, or the only brand of that category.
CREATE FUNCTION public.ledger_keep_split_brands(p_transaction_id uuid, p_parts jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH part AS (
    SELECT e, ord, (e->>'category_id')::uuid AS category_id, (e->>'amount')::numeric AS amount,
           row_number() OVER (PARTITION BY e->>'category_id', (e->>'amount')::numeric ORDER BY ord) AS rn
    FROM jsonb_array_elements(p_parts) WITH ORDINALITY AS t(e, ord)
  ), old AS (
    SELECT s.category_id, s.amount, s.segment_id,
           row_number() OVER (PARTITION BY s.category_id, s.amount ORDER BY s.created_at, s.id) AS rn
    FROM bank_transaction_splits s WHERE s.transaction_id = p_transaction_id
  )
  SELECT jsonb_agg(CASE WHEN p.e ? 'segment_id' THEN p.e ELSE p.e || jsonb_build_object('segment_id',
           CASE WHEN o.rn IS NOT NULL THEN o.segment_id
                ELSE (SELECT min(x.segment_id::text) FROM old x WHERE x.category_id = p.category_id
                      HAVING count(DISTINCT x.segment_id) = 1 AND count(x.segment_id) = count(*))::uuid END) END
         ORDER BY p.ord)
  FROM part p
  LEFT JOIN old o ON o.category_id = p.category_id AND o.amount = p.amount AND o.rn = p.rn;
$$;

-- Give a bank line one category. The caller checks the access and locks the
-- line. Returns {journal_entry_id, is_reclassification}.
CREATE FUNCTION public.ledger_set_bank_category(
  p_transaction_id uuid, p_category_id uuid, p_description text, p_source text, p_skip_rebuild boolean,
  p_rule_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn    bank_transactions%ROWTYPE;
  v_result jsonb;
  v_change boolean;
BEGIN
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id FOR UPDATE;
  v_change := v_txn.is_categorized AND v_txn.category_id IS NOT NULL AND v_txn.category_id <> p_category_id;

  v_result := post_bank_transaction_entry(
    p_transaction_id,
    ledger_category_lines(v_txn.restaurant_id, v_txn.amount, jsonb_build_array(
      jsonb_build_object('category_id', p_category_id, 'amount', abs(v_txn.amount))), p_transaction_id, p_rule_id),
    p_description, p_source, p_skip_rebuild);

  IF v_txn.is_split THEN
    DELETE FROM bank_transaction_splits WHERE transaction_id = p_transaction_id;
  END IF;
  UPDATE bank_transactions
  SET category_id = p_category_id, is_categorized = true, is_split = false,
      is_transfer = false, transfer_pair_id = NULL, updated_at = now()
  WHERE id = p_transaction_id;

  IF v_change AND v_result->>'journal_entry_id' IS NOT NULL THEN
    INSERT INTO transaction_reclassifications (
      restaurant_id, bank_transaction_id, original_category_id, new_category_id,
      original_journal_entry_id, reclass_journal_entry_id, reason, created_by)
    SELECT v_txn.restaurant_id, p_transaction_id, v_txn.category_id, p_category_id,
           (SELECT reverses_entry_id FROM journal_entries WHERE id = (v_result->>'reversal_id')::uuid),
           (v_result->>'journal_entry_id')::uuid, p_description, auth.uid();
  END IF;
  RETURN jsonb_build_object('journal_entry_id', v_result->'journal_entry_id', 'is_reclassification', v_change);
END $$;

-- Split a bank line. The parts must add up to the amount to the cent.
CREATE FUNCTION public.ledger_set_bank_split(
  p_transaction_id uuid, p_parts jsonb, p_source text, p_skip_rebuild boolean, p_rule_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn    bank_transactions%ROWTYPE;
  v_result jsonb;
BEGIN
  IF p_parts IS NULL OR jsonb_typeof(p_parts) <> 'array' THEN
    RAISE EXCEPTION 'The splits must be a JSON array' USING ERRCODE = 'LG001';
  END IF;
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id FOR UPDATE;

  p_parts := ledger_keep_split_brands(p_transaction_id, p_parts);
  v_result := post_bank_transaction_entry(
    p_transaction_id,
    ledger_category_lines(v_txn.restaurant_id, v_txn.amount, COALESCE(p_parts, '[]'), p_transaction_id, p_rule_id),
    'Split transaction: ' || v_txn.description, p_source, p_skip_rebuild);

  DELETE FROM bank_transaction_splits WHERE transaction_id = p_transaction_id;
  INSERT INTO bank_transaction_splits (transaction_id, category_id, amount, description, segment_id)
  SELECT p_transaction_id, x.category_id, x.amount, x.description, x.segment_id
  FROM jsonb_to_recordset(p_parts) AS x(category_id uuid, amount numeric, description text, segment_id uuid);
  UPDATE bank_transactions
  SET is_split = true, is_categorized = true, category_id = NULL,
      is_transfer = false, transfer_pair_id = NULL, updated_at = now()
  WHERE id = p_transaction_id;
  RETURN (v_result->>'journal_entry_id')::uuid;
END $$;

-- The amounts of a split rule. The parts of a percentage rule add up to the
-- bank amount: the last cents go to the largest part. The rule dialog accepts
-- a total of 99.99% to 100.01%.
CREATE FUNCTION public.ledger_rule_parts(p_amount numeric, p_rule jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_total   numeric := abs(p_amount);
  v_percent boolean;
  v_parts   jsonb;
BEGIN
  SELECT bool_and(e->>'percentage' IS NOT NULL) AND abs(sum((e->>'percentage')::numeric) - 100) <= 0.01
    INTO v_percent FROM jsonb_array_elements(p_rule) e;

  WITH part AS (
    SELECT ord, e, (e->>'percentage')::numeric AS pct,
           CASE WHEN e->>'percentage' IS NOT NULL
                THEN round(v_total * (e->>'percentage')::numeric / 100, 2) ELSE (e->>'amount')::numeric END AS near,
           CASE WHEN e->>'percentage' IS NOT NULL
                THEN trunc(v_total * (e->>'percentage')::numeric / 100, 2) ELSE (e->>'amount')::numeric END AS low
    FROM jsonb_array_elements(p_rule) WITH ORDINALITY AS t(e, ord)
  ), ranked AS (
    SELECT *, row_number() OVER (ORDER BY pct DESC, ord) AS rk,
           sum(near) OVER () AS near_sum, sum(low) OVER () AS low_sum,
           max(near) OVER () AS near_max
    FROM part
  ), final AS (
    -- Round to the nearest cent. When the parts round up by more than the
    -- largest part, round down instead, so that no part is negative.
    SELECT ord, e, CASE
      WHEN NOT COALESCE(v_percent, false) THEN near
      WHEN near_max + v_total - near_sum >= 0 THEN near + CASE WHEN rk = 1 THEN v_total - near_sum ELSE 0 END
      ELSE low + CASE WHEN rk = 1 THEN v_total - low_sum ELSE 0 END
    END AS amount
    FROM ranked
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'category_id', e->>'category_id', 'amount', amount,
           'description', COALESCE(e->>'description', '')) ORDER BY ord), '[]'::jsonb)
    INTO v_parts
  FROM final WHERE amount <> 0;
  RETURN v_parts;
END $$;

-- True when an older writer set a category and posted no entry.
CREATE FUNCTION public.ledger_bank_entry_missing(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (
    SELECT 1 FROM bank_transactions bt
    WHERE bt.id = p_transaction_id AND bt.amount <> 0 AND bt.excluded_reason IS NULL
      AND NOT EXISTS (SELECT 1 FROM ledger_bank_line_entries(bt.restaurant_id, bt.id, bt.transfer_pair_id)));
$$;

-- An entry needs a bank account: account 1000, or a link on the bank.
CREATE FUNCTION public.ledger_assert_cash_account(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE restaurant_id = p_restaurant_id AND account_code = '1000')
     AND NOT EXISTS (SELECT 1 FROM connected_banks WHERE restaurant_id = p_restaurant_id AND ledger_account_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Cash account (1000) not found for restaurant %', p_restaurant_id USING ERRCODE = 'LG007';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Categorize and split
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.categorize_bank_transaction(
  p_transaction_id uuid, p_category_id uuid, p_description text DEFAULT NULL,
  p_normalized_payee text DEFAULT NULL, p_supplier_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_transaction bank_transactions%ROWTYPE;
  v_result      jsonb;
BEGIN
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  PERFORM ledger_assert_access(v_transaction.restaurant_id);
  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id]);
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;

  -- A supplier of a different restaurant is ignored, for each write below.
  IF p_supplier_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM suppliers WHERE id = p_supplier_id AND restaurant_id = v_transaction.restaurant_id
  ) THEN
    p_supplier_id := NULL;
  END IF;

  -- The same category: save the payee, the supplier and the note only. If the
  -- entry is not there, the code below posts it. Keep a
  -- note when p_description is NULL: Transactions.tsx sends NULL.
  IF v_transaction.is_categorized AND v_transaction.category_id = p_category_id
     AND NOT ledger_bank_entry_missing(p_transaction_id) THEN
    UPDATE bank_transactions
    SET normalized_payee = COALESCE(p_normalized_payee, normalized_payee),
        supplier_id      = COALESCE(p_supplier_id, supplier_id),
        notes            = COALESCE(p_description, notes),
        updated_at       = now()
    WHERE id = p_transaction_id;
    RETURN jsonb_build_object('success', true, 'journal_entry_id', NULL,
      'is_reclassification', false, 'transaction_id', p_transaction_id);
  END IF;

  IF v_transaction.is_reconciled AND NOT (v_transaction.is_categorized AND v_transaction.category_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot categorize a reconciled transaction. Use reclassification instead by updating the category of an already categorized transaction.';
  END IF;

  BEGIN
    v_result := ledger_set_bank_category(p_transaction_id, p_category_id, p_description, 'user', false);
  EXCEPTION WHEN SQLSTATE 'LG002' THEN
    RAISE EXCEPTION 'Cannot categorize transaction in closed fiscal period. %', SQLERRM USING ERRCODE = 'LG002';
  END;

  UPDATE bank_transactions
  SET notes            = p_description,
      normalized_payee = COALESCE(p_normalized_payee, normalized_payee),
      supplier_id      = COALESCE(p_supplier_id, supplier_id)
  WHERE id = p_transaction_id;

  RETURN jsonb_build_object('success', true, 'transaction_id', p_transaction_id) || v_result;
END $$;

-- The Transactions page and the "uncategorized" job call this one. It keeps the
-- notes, and it does not change a split or a transfer.
CREATE OR REPLACE FUNCTION public.categorize_bank_transaction(
  p_transaction_id uuid, p_category_id uuid, p_restaurant_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_transaction bank_transactions%ROWTYPE;
  v_result      jsonb := jsonb_build_object('journal_entry_id', NULL, 'is_reclassification', false);
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  SELECT * INTO v_transaction FROM bank_transactions
  WHERE id = p_transaction_id AND restaurant_id = p_restaurant_id;
  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id]);
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.is_split OR v_transaction.is_transfer THEN
    RAISE EXCEPTION 'This transaction is a split or a transfer. Change it on the Banking page';
  END IF;
  IF v_transaction.is_reconciled AND NOT v_transaction.is_categorized THEN
    RAISE EXCEPTION 'Cannot categorize a reconciled transaction';
  END IF;

  IF NOT v_transaction.is_categorized OR v_transaction.category_id IS DISTINCT FROM p_category_id
     OR ledger_bank_entry_missing(p_transaction_id) THEN
    BEGIN
      v_result := ledger_set_bank_category(p_transaction_id, p_category_id, NULL, 'user', false);
    EXCEPTION WHEN SQLSTATE 'LG002' THEN
      RAISE EXCEPTION 'Cannot categorize transaction in closed fiscal period. %', SQLERRM USING ERRCODE = 'LG002';
    END;
  END IF;
  RETURN jsonb_build_object('success', true, 'transaction_id', p_transaction_id,
    'amount', v_transaction.amount) || v_result;
END $$;

CREATE OR REPLACE FUNCTION public.split_bank_transaction(p_transaction_id uuid, p_splits jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_transaction bank_transactions%ROWTYPE;
  v_entry       uuid;
BEGIN
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  PERFORM ledger_assert_access(v_transaction.restaurant_id);
  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id]);
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  IF v_transaction.is_reconciled THEN
    RAISE EXCEPTION 'Cannot split a reconciled transaction';
  END IF;

  BEGIN
    v_entry := ledger_set_bank_split(p_transaction_id, p_splits, 'user', false);
  EXCEPTION WHEN SQLSTATE 'LG002' THEN
    RAISE EXCEPTION 'Cannot split transaction in closed fiscal period. %', SQLERRM USING ERRCODE = 'LG002';
  END;
  RETURN jsonb_build_object('success', true, 'journal_entry_id', v_entry,
    'transaction_id', p_transaction_id, 'split_count', jsonb_array_length(p_splits));
END $$;

CREATE OR REPLACE FUNCTION public.categorize_bank_transaction_split(
  p_transaction_id uuid, p_splits jsonb, p_restaurant_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF NOT EXISTS (SELECT 1 FROM bank_transactions WHERE id = p_transaction_id AND restaurant_id = p_restaurant_id) THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  v_result := split_bank_transaction(p_transaction_id, p_splits);
  RETURN (v_result - 'split_count') || jsonb_build_object('splits', v_result->'split_count');
END $$;

-- The Banking page and the connector both call this function. p_source is new,
-- so the old signature goes away.
DROP FUNCTION public.bulk_categorize_bank_transactions(uuid[], uuid, uuid, boolean);
CREATE FUNCTION public.bulk_categorize_bank_transactions(
  p_transaction_ids uuid[], p_category_id uuid, p_restaurant_id uuid,
  p_skip_rebuild boolean DEFAULT false, p_source text DEFAULT 'user')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp' SET statement_timeout TO '120s' AS $$
DECLARE
  v_transaction  record;
  v_result       jsonb;
  v_ids          uuid[];
  v_categorized  integer := 0;
  v_reclassified integer := 0;
  v_unchanged    integer := 0;
  v_skipped      jsonb := '[]'::jsonb;
BEGIN
  -- Two messages, because the page and the tests tell them apart.
  IF NOT EXISTS (
    SELECT 1 FROM user_restaurants WHERE restaurant_id = p_restaurant_id AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Unauthorized: user does not have access to this restaurant' USING ERRCODE = '42501';
  END IF;
  IF NOT public.user_has_capability(p_restaurant_id, 'edit:transactions') THEN
    RAISE EXCEPTION 'Access denied: you cannot edit transactions for this restaurant' USING ERRCODE = '42501';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('user', 'ai', 'connector') THEN
    RAISE EXCEPTION 'p_source must be user, ai or connector';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM chart_of_accounts
    WHERE id = p_category_id AND restaurant_id = p_restaurant_id AND is_active
  ) THEN
    RAISE EXCEPTION 'Category not found or inactive' USING ERRCODE = 'LG004';
  END IF;
  PERFORM ledger_assert_cash_account(p_restaurant_id);
  IF p_transaction_ids IS NULL OR cardinality(p_transaction_ids) = 0 THEN
    RAISE EXCEPTION 'p_transaction_ids must not be empty';
  END IF;
  IF cardinality(p_transaction_ids) > 500 THEN
    RAISE EXCEPTION 'p_transaction_ids must contain 500 ids or fewer, got %', cardinality(p_transaction_ids);
  END IF;

  SELECT COALESCE(array_agg(id ORDER BY id), '{}') INTO v_ids FROM bank_transactions
  WHERE id = ANY (p_transaction_ids) AND restaurant_id = p_restaurant_id;
  PERFORM ledger_lock_bank_lines(v_ids);

  -- Name the columns: raw_data holds the full bank message.
  FOR v_transaction IN
    SELECT id, category_id, is_categorized, is_reconciled, is_transfer, excluded_reason, is_split,
           ledger_bank_entry_missing(id) AS entry_missing
    FROM bank_transactions WHERE id = ANY (v_ids) ORDER BY id
  LOOP
    BEGIN
      IF v_transaction.is_transfer OR v_transaction.excluded_reason IS NOT NULL THEN
        v_skipped := v_skipped || jsonb_build_object('id', v_transaction.id, 'reason', 'excluded');
        CONTINUE;
      END IF;
      IF v_transaction.is_split THEN
        v_skipped := v_skipped || jsonb_build_object('id', v_transaction.id, 'reason', 'split');
        CONTINUE;
      END IF;
      -- The same category with no active entry: post the missing entry.
      IF v_transaction.is_categorized AND v_transaction.category_id = p_category_id
         AND NOT v_transaction.entry_missing THEN
        v_unchanged := v_unchanged + 1;
        CONTINUE;
      END IF;
      IF v_transaction.is_reconciled AND NOT (v_transaction.is_categorized AND v_transaction.category_id IS NOT NULL) THEN
        v_skipped := v_skipped || jsonb_build_object('id', v_transaction.id, 'reason', 'reconciled');
        CONTINUE;
      END IF;

      v_result := ledger_set_bank_category(v_transaction.id, p_category_id, NULL, p_source, true);
      -- Only the bulk call deletes the AI suggestion.
      UPDATE bank_transactions SET suggested_category_id = NULL WHERE id = v_transaction.id;
      IF (v_result->>'is_reclassification')::boolean THEN
        v_reclassified := v_reclassified + 1;
      ELSE
        v_categorized := v_categorized + 1;
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'LG002' THEN
        v_skipped := v_skipped || jsonb_build_object('id', v_transaction.id, 'reason', 'closed_period');
      WHEN OTHERS THEN
        -- One bad line must not stop the batch.
        v_skipped := v_skipped || jsonb_build_object('id', v_transaction.id, 'reason', SQLERRM);
    END;
  END LOOP;

  SELECT v_skipped || COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'reason', 'not_found')), '[]'::jsonb)
    INTO v_skipped
  FROM (SELECT DISTINCT unnest(p_transaction_ids) AS id) m WHERE m.id <> ALL (v_ids);

  IF v_categorized + v_reclassified > 0 AND NOT p_skip_rebuild THEN
    PERFORM rebuild_account_balances(p_restaurant_id);
  END IF;
  RETURN jsonb_build_object('success', true, 'categorized_count', v_categorized,
    'reclassified_count', v_reclassified, 'unchanged_count', v_unchanged, 'skipped', v_skipped);
END $$;

-- ---------------------------------------------------------------------------
-- 3. Transfer
-- ---------------------------------------------------------------------------

-- One entry covers both lines. Its reference is the outflow line. The later date
-- is the entry date. A category or a split of a line is reversed first.
CREATE OR REPLACE FUNCTION public.mark_as_transfer(p_transaction_id_1 uuid, p_transaction_id_2 uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_out      bank_transactions%ROWTYPE;
  v_in       bank_transactions%ROWTYPE;
  v_timezone text;
  v_result   jsonb;
  v_accounts uuid[];
BEGIN
  SELECT * INTO v_out FROM bank_transactions WHERE id = p_transaction_id_1;
  SELECT * INTO v_in  FROM bank_transactions WHERE id = p_transaction_id_2;
  IF v_out.id IS NULL OR v_in.id IS NULL THEN
    RAISE EXCEPTION 'One or both transactions not found';
  END IF;
  PERFORM ledger_assert_access(v_out.restaurant_id);
  PERFORM ledger_assert_access(v_in.restaurant_id);
  IF v_out.restaurant_id <> v_in.restaurant_id THEN
    RAISE EXCEPTION 'Transactions must belong to the same restaurant';
  END IF;
  IF p_transaction_id_1 = p_transaction_id_2 THEN
    RAISE EXCEPTION 'Choose two different transactions';
  END IF;

  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id_1, p_transaction_id_2]);
  SELECT * INTO v_out FROM bank_transactions WHERE id IN (p_transaction_id_1, p_transaction_id_2) AND amount < 0;
  SELECT * INTO v_in  FROM bank_transactions WHERE id IN (p_transaction_id_1, p_transaction_id_2) AND amount > 0;
  IF v_out.id IS NULL OR v_in.id IS NULL OR v_out.amount + v_in.amount <> 0 THEN
    RAISE EXCEPTION 'Transfer amounts must match';
  END IF;
  IF v_out.excluded_reason IS NOT NULL OR v_in.excluded_reason IS NOT NULL THEN
    RAISE EXCEPTION 'An excluded transaction cannot be a transfer' USING ERRCODE = 'LG042';
  END IF;
  IF v_out.is_reconciled OR v_in.is_reconciled THEN
    RAISE EXCEPTION 'A reconciled transaction cannot become a transfer' USING ERRCODE = 'LG042';
  END IF;
  IF EXISTS (
    SELECT 1 FROM bank_transactions bt
    CROSS JOIN LATERAL ledger_bank_line_entries(bt.restaurant_id, bt.id, bt.transfer_pair_id) e
    WHERE bt.id IN (v_out.id, v_in.id) AND e.reference_type = 'bank_transfer') THEN
    RAISE EXCEPTION 'One of the transactions is already part of a transfer' USING ERRCODE = 'LG042';
  END IF;
  IF ledger_account_for_bank(v_out.connected_bank_id) = ledger_account_for_bank(v_in.connected_bank_id) THEN
    RAISE EXCEPTION 'Both transactions use the same ledger account. Link each bank to its own account first'
      USING ERRCODE = 'LG042';
  END IF;

  BEGIN
    v_accounts := ledger_bank_line_accounts(ARRAY[v_out.id, v_in.id])
      || ledger_account_for_bank(v_out.connected_bank_id) || ledger_account_for_bank(v_in.connected_bank_id);
    PERFORM ledger_reverse_bank_lines(ARRAY[v_out.id, v_in.id], 'The transaction is a transfer', 'user', true);
    SELECT timezone INTO v_timezone FROM restaurants WHERE id = v_out.restaurant_id;
    v_result := replace_journal_entry(
      v_out.restaurant_id,
      greatest(bank_txn_entry_day(v_out.transaction_date, v_timezone), bank_txn_entry_day(v_in.transaction_date, v_timezone)),
      'Transfer between accounts',
      jsonb_build_array(
        jsonb_build_object('account_id', ledger_account_for_bank(v_in.connected_bank_id), 'debit', v_in.amount, 'credit', 0, 'description', 'Transfer in'),
        jsonb_build_object('account_id', ledger_account_for_bank(v_out.connected_bank_id), 'debit', 0, 'credit', v_in.amount, 'description', 'Transfer out')),
      'bank_transfer', v_out.id, p_skip_rebuild => true);
    PERFORM ledger_refresh_balances(v_accounts);
  EXCEPTION WHEN SQLSTATE 'LG002' THEN
    RAISE EXCEPTION 'Cannot record a transfer in closed fiscal period. %', SQLERRM USING ERRCODE = 'LG002';
  END;

  DELETE FROM bank_transaction_splits WHERE transaction_id IN (v_out.id, v_in.id);
  UPDATE bank_transactions
  SET is_transfer = true, is_categorized = true, is_split = false, category_id = NULL,
      transfer_pair_id = CASE WHEN id = v_out.id THEN v_in.id ELSE v_out.id END, updated_at = now()
  WHERE id IN (v_out.id, v_in.id);

  RETURN jsonb_build_object('success', true, 'journal_entry_id', v_result->'journal_entry_id',
    'transaction_ids', jsonb_build_array(p_transaction_id_1, p_transaction_id_2));
END $$;

-- ---------------------------------------------------------------------------
-- 4. Undo, exclude and delete
-- ---------------------------------------------------------------------------

-- Put a bank line back in For Review: undo a category, a split or a transfer.
CREATE FUNCTION public.uncategorize_bank_transaction(p_transaction_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_transaction bank_transactions%ROWTYPE;
BEGIN
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  PERFORM ledger_assert_access(v_transaction.restaurant_id);
  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id]);
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.excluded_reason IS NOT NULL THEN
    RAISE EXCEPTION 'This transaction is excluded. Include it first' USING ERRCODE = 'LG042';
  END IF;
  IF v_transaction.is_reconciled THEN
    RAISE EXCEPTION 'Cannot undo the category of a reconciled transaction';
  END IF;
  BEGIN
    PERFORM ledger_reverse_bank_lines(ARRAY[p_transaction_id], 'The category was undone');
  EXCEPTION WHEN SQLSTATE 'LG002' THEN
    RAISE EXCEPTION 'Cannot undo a category in closed fiscal period. %', SQLERRM USING ERRCODE = 'LG002';
  END;
  DELETE FROM bank_transaction_splits WHERE transaction_id = p_transaction_id;
  -- rules_evaluated_at: let the rule sweep see the line again.
  UPDATE bank_transactions
  SET is_categorized = false, category_id = NULL, is_split = false, is_transfer = false,
      transfer_pair_id = NULL, rules_evaluated_at = '-infinity', updated_at = now()
  WHERE id = p_transaction_id;
  RETURN jsonb_build_object('success', true, 'transaction_id', p_transaction_id);
END $$;

-- An exclude reverses the entries. The line keeps its category and its split
-- rows, so that an undo can post the same entry again.
CREATE OR REPLACE FUNCTION public.exclude_bank_transaction(p_transaction_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_transaction bank_transactions%ROWTYPE;
  v_reason      text := NULLIF(btrim(p_reason), '');
BEGIN
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  PERFORM ledger_assert_access(v_transaction.restaurant_id);
  -- excluded_reason marks the line as excluded, so it cannot be empty.
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Give a reason to exclude a transaction';
  END IF;
  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id]);
  SELECT * INTO v_transaction FROM bank_transactions WHERE id = p_transaction_id;
  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  IF v_transaction.is_reconciled THEN
    RAISE EXCEPTION 'Cannot exclude a reconciled transaction';
  END IF;
  IF EXISTS (
    SELECT 1 FROM ledger_bank_line_entries(v_transaction.restaurant_id, p_transaction_id, v_transaction.transfer_pair_id) e
    WHERE e.reference_type = 'bank_transfer') THEN
    RAISE EXCEPTION 'This transaction is part of a transfer. Undo the transfer first' USING ERRCODE = 'LG042';
  END IF;
  IF EXISTS (SELECT 1 FROM pending_outflows WHERE linked_bank_transaction_id = p_transaction_id) THEN
    RAISE EXCEPTION 'An expense is matched to this transaction. Undo the match first' USING ERRCODE = 'LG042';
  END IF;
  BEGIN
    PERFORM ledger_reverse_bank_lines(ARRAY[p_transaction_id], 'The transaction was excluded: ' || v_reason);
  EXCEPTION WHEN SQLSTATE 'LG002' THEN
    RAISE EXCEPTION 'Cannot exclude a transaction in closed fiscal period. %', SQLERRM USING ERRCODE = 'LG002';
  END;
  UPDATE bank_transactions SET excluded_reason = v_reason, updated_at = now() WHERE id = p_transaction_id;
  RETURN jsonb_build_object('success', true, 'transaction_id', p_transaction_id, 'excluded_reason', v_reason);
END $$;

-- The trigger covers each delete path: the RPCs, a client delete, a job, and
-- the cascade from connected_banks. BEFORE, because the cascades delete
-- transaction_reclassifications first. It cannot change the other side of a
-- transfer: that row can be part of the same DELETE. The AFTER trigger does it.
CREATE FUNCTION public.ledger_bank_line_before_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_entry uuid;
BEGIN
  -- A restaurant delete removes the ledger too.
  IF EXISTS (SELECT 1 FROM restaurants WHERE id = OLD.restaurant_id) THEN
    FOR v_entry IN
      SELECT entry_id FROM ledger_bank_line_entries(OLD.restaurant_id, OLD.id, OLD.transfer_pair_id) ORDER BY entry_id
    LOOP
      PERFORM ledger_reverse_bank_entry(v_entry, 'The bank transaction was deleted', 'system', false, false);
    END LOOP;
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER ledger_bank_line_before_delete BEFORE DELETE ON public.bank_transactions
  FOR EACH ROW EXECUTE FUNCTION public.ledger_bank_line_before_delete();

CREATE FUNCTION public.ledger_bank_line_after_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  UPDATE bank_transactions
  SET is_transfer = false, transfer_pair_id = NULL, is_categorized = false, category_id = NULL,
      rules_evaluated_at = '-infinity', updated_at = now()
  WHERE id = OLD.transfer_pair_id AND restaurant_id = OLD.restaurant_id AND is_transfer AND (transfer_pair_id IS NULL OR transfer_pair_id = OLD.id);
  RETURN NULL;
END $$;
CREATE TRIGGER ledger_bank_line_after_delete AFTER DELETE ON public.bank_transactions
  FOR EACH ROW WHEN (OLD.transfer_pair_id IS NOT NULL)
  EXECUTE FUNCTION public.ledger_bank_line_after_delete();

-- The old foreign key refused the delete of one side of a transfer.
ALTER TABLE public.bank_transactions DROP CONSTRAINT bank_transactions_transfer_pair_id_fkey;
ALTER TABLE public.bank_transactions ADD CONSTRAINT bank_transactions_transfer_pair_id_fkey
  FOREIGN KEY (transfer_pair_id) REFERENCES public.bank_transactions(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.bank_transactions VALIDATE CONSTRAINT bank_transactions_transfer_pair_id_fkey;

-- The cascade of a bank delete: lock all lines first, and refresh one time.
CREATE FUNCTION public.ledger_bank_before_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM restaurants WHERE id = OLD.restaurant_id) THEN
    PERFORM ledger_reverse_bank_lines(
      ARRAY(SELECT id FROM bank_transactions WHERE connected_bank_id = OLD.id AND restaurant_id = OLD.restaurant_id),
      'The bank account was deleted', 'system');
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER ledger_bank_before_delete BEFORE DELETE ON public.connected_banks
  FOR EACH ROW EXECUTE FUNCTION public.ledger_bank_before_delete();

CREATE OR REPLACE FUNCTION public.delete_bank_transaction(p_transaction_id uuid, p_restaurant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_transaction RECORD;
  v_fingerprint TEXT;
BEGIN
  -- Verify user has access to this restaurant
  IF NOT EXISTS (
    SELECT 1
    FROM user_restaurants
    WHERE restaurant_id = p_restaurant_id
      AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Unauthorized: user does not have access to this restaurant' USING ERRCODE = '42501';
  END IF;
  PERFORM ledger_assert_access(p_restaurant_id);

  -- Get the transaction and verify it exists AND belongs to this restaurant
  SELECT * INTO v_transaction
  FROM bank_transactions
  WHERE id = p_transaction_id
  AND restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Transaction not found or does not belong to this restaurant'
    );
  END IF;

  -- Reverse the entries first. The delete trigger then finds none.
  BEGIN
    PERFORM ledger_reverse_bank_lines(ARRAY[p_transaction_id], 'The bank transaction was deleted');
  EXCEPTION WHEN SQLSTATE 'LG002' THEN
    RAISE EXCEPTION 'Cannot delete a transaction in closed fiscal period. %', SQLERRM USING ERRCODE = 'LG002';
  END;

  -- Compute fingerprint for CSV/PDF matching
  -- Cast transaction_date to DATE (column is TIMESTAMPTZ in bank_transactions)
  v_fingerprint := compute_transaction_fingerprint(
    v_transaction.transaction_date::DATE,
    v_transaction.amount,
    v_transaction.description
  );

  -- Insert tombstone record (ON CONFLICT DO NOTHING for idempotency)
  INSERT INTO deleted_bank_transactions (
    restaurant_id,
    connected_bank_id,
    source,
    external_transaction_id,
    fingerprint,
    transaction_date,
    amount,
    currency,
    description,
    merchant_name,
    deleted_by
  ) VALUES (
    v_transaction.restaurant_id,
    v_transaction.connected_bank_id,
    COALESCE(v_transaction.source, 'bank_integration'),
    v_transaction.stripe_transaction_id,
    v_fingerprint,
    v_transaction.transaction_date::DATE,
    v_transaction.amount,
    v_transaction.currency,
    v_transaction.description,
    v_transaction.merchant_name,
    auth.uid()
  )
  ON CONFLICT DO NOTHING;

  -- Delete related bank_transaction_splits first (foreign key constraint)
  DELETE FROM bank_transaction_splits
  WHERE transaction_id = p_transaction_id;

  -- Delete the bank transaction
  DELETE FROM bank_transactions
  WHERE id = p_transaction_id
  AND restaurant_id = p_restaurant_id;

  RETURN jsonb_build_object(
    'success', true,
    'transaction_id', p_transaction_id,
    'message', 'Transaction deleted (tombstone preserved for re-import prevention)'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.bulk_delete_bank_transactions(p_transaction_ids uuid[], p_restaurant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_deleted_count int := 0;
  v_invalid_ids uuid[] := '{}';
BEGIN
  -- Verify user has access to this restaurant
  IF NOT EXISTS (
    SELECT 1
    FROM user_restaurants
    WHERE restaurant_id = p_restaurant_id
      AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Unauthorized: user does not have access to this restaurant' USING ERRCODE = '42501';
  END IF;
  PERFORM ledger_assert_access(p_restaurant_id);

  -- Validate that all transaction IDs belong to this restaurant
  SELECT array_agg(id) INTO v_invalid_ids
  FROM unnest(p_transaction_ids) AS id
  WHERE id NOT IN (
    SELECT bt.id
    FROM bank_transactions bt
    WHERE bt.id = ANY(p_transaction_ids)
    AND bt.restaurant_id = p_restaurant_id
  );

  -- If any invalid IDs found, return error
  IF array_length(v_invalid_ids, 1) > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Some transactions do not belong to this restaurant or do not exist',
      'invalid_ids', v_invalid_ids
    );
  END IF;

  -- Reverse the entries first. The delete trigger then finds none.
  BEGIN
    PERFORM ledger_reverse_bank_lines(p_transaction_ids, 'The bank transaction was deleted');
  EXCEPTION WHEN SQLSTATE 'LG002' THEN
    RAISE EXCEPTION 'Cannot delete a transaction in closed fiscal period. %', SQLERRM USING ERRCODE = 'LG002';
  END;

  -- Bulk insert tombstone records (ON CONFLICT DO NOTHING for idempotency)
  INSERT INTO deleted_bank_transactions (
    restaurant_id,
    connected_bank_id,
    source,
    external_transaction_id,
    fingerprint,
    transaction_date,
    amount,
    currency,
    description,
    merchant_name,
    deleted_by
  )
  SELECT
    bt.restaurant_id,
    bt.connected_bank_id,
    COALESCE(bt.source, 'bank_integration'),
    bt.stripe_transaction_id,
    compute_transaction_fingerprint(bt.transaction_date::DATE, bt.amount, bt.description),
    bt.transaction_date::DATE,
    bt.amount,
    bt.currency,
    bt.description,
    bt.merchant_name,
    auth.uid()
  FROM bank_transactions bt
  WHERE bt.id = ANY(p_transaction_ids)
  AND bt.restaurant_id = p_restaurant_id
  ON CONFLICT DO NOTHING;

  -- Delete related bank_transaction_splits first (foreign key constraint)
  DELETE FROM bank_transaction_splits
  WHERE transaction_id = ANY(p_transaction_ids);

  -- Delete the bank transactions
  DELETE FROM bank_transactions
  WHERE id = ANY(p_transaction_ids)
  AND restaurant_id = p_restaurant_id;

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'success', true,
    'deleted_count', v_deleted_count,
    'message', format('%s transaction(s) deleted (tombstones preserved)', v_deleted_count)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.restore_deleted_transaction(p_tombstone_id uuid, p_restaurant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tombstone RECORD;
  v_existing_id UUID;
  v_stripe_txn_id TEXT;
BEGIN
  -- Verify user has access to this restaurant
  IF NOT EXISTS (
    SELECT 1
    FROM user_restaurants
    WHERE restaurant_id = p_restaurant_id
      AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Unauthorized: user does not have access to this restaurant' USING ERRCODE = '42501';
  END IF;
  PERFORM ledger_assert_access(p_restaurant_id);

  -- Read the tombstone row and verify restaurant
  SELECT * INTO v_tombstone
  FROM deleted_bank_transactions
  WHERE id = p_tombstone_id
  AND restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Tombstone not found or does not belong to this restaurant'
    );
  END IF;

  -- Check if an active transaction with the same external_transaction_id already exists
  -- (idempotent case: someone already restored or the transaction was re-imported)
  IF v_tombstone.external_transaction_id IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM bank_transactions
    WHERE stripe_transaction_id = v_tombstone.external_transaction_id
    AND restaurant_id = p_restaurant_id;

    IF FOUND THEN
      -- Active row exists; just remove the tombstone and return success
      DELETE FROM deleted_bank_transactions WHERE id = p_tombstone_id;

      RETURN jsonb_build_object(
        'success', true,
        'transaction_id', v_existing_id,
        'message', 'Active transaction already exists; tombstone removed'
      );
    END IF;
  END IF;

  -- Determine stripe_transaction_id for the restored row
  -- Use external_transaction_id if present, otherwise generate a unique ID
  v_stripe_txn_id := COALESCE(
    v_tombstone.external_transaction_id,
    'restored_' || p_tombstone_id::text
  );

  -- Re-insert into bank_transactions from tombstone data
  INSERT INTO bank_transactions (
    restaurant_id,
    connected_bank_id,
    stripe_transaction_id,
    transaction_date,
    description,
    merchant_name,
    amount,
    currency,
    source
  ) VALUES (
    v_tombstone.restaurant_id,
    v_tombstone.connected_bank_id,
    v_stripe_txn_id,
    v_tombstone.transaction_date,
    COALESCE(v_tombstone.description, ''),
    v_tombstone.merchant_name,
    v_tombstone.amount,
    COALESCE(v_tombstone.currency, 'USD'),
    COALESCE(v_tombstone.source, 'bank_integration')
  );

  -- Delete the tombstone
  DELETE FROM deleted_bank_transactions WHERE id = p_tombstone_id;

  RETURN jsonb_build_object(
    'success', true,
    'stripe_transaction_id', v_stripe_txn_id,
    'message', 'Transaction restored from tombstone'
  );
END;
$function$;

-- A delete of a bank line checks these keys. Without an index, each deleted row
-- reads the full table.
CREATE INDEX IF NOT EXISTS idx_bank_statement_lines_imported_txn
  ON public.bank_statement_lines (imported_transaction_id) WHERE imported_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bank_statement_lines_duplicate_txn
  ON public.bank_statement_lines (duplicate_transaction_id) WHERE duplicate_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transaction_reclassifications_entry
  ON public.transaction_reclassifications (reclass_journal_entry_id);

-- The bank disconnect with "delete the data" calls this in batches. A line
-- with an entry in a closed month stays, because the books of that month are
-- closed. Returns {deleted, remaining, kept_closed_month}. Only the edge function
-- calls it: it can delete more than the table policy of a client permits.
CREATE FUNCTION public.delete_connected_bank_data(p_connected_bank_id uuid, p_limit integer DEFAULT 500)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_kept       uuid[];
  v_ids        uuid[];
  v_deleted    integer;
  v_remaining  integer;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM connected_banks WHERE id = p_connected_bank_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Bank connection not found';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  PERFORM ledger_assert_access(v_restaurant, 'edit:banking');
  IF p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'p_limit must be 1 or more';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT bt.id), '{}') INTO v_kept
  FROM bank_transactions bt
  CROSS JOIN LATERAL ledger_bank_line_entries(bt.restaurant_id, bt.id, bt.transfer_pair_id) e
  JOIN fiscal_periods fp ON fp.restaurant_id = v_restaurant AND fp.is_closed
   AND e.entry_date BETWEEN fp.period_start AND fp.period_end
  WHERE bt.connected_bank_id = p_connected_bank_id AND bt.restaurant_id = v_restaurant;

  v_ids := ARRAY(SELECT id FROM bank_transactions
                 WHERE connected_bank_id = p_connected_bank_id AND restaurant_id = v_restaurant AND id <> ALL (v_kept)
                 ORDER BY id LIMIT p_limit);
  PERFORM ledger_reverse_bank_lines(v_ids, 'The bank data was deleted', 'system');
  DELETE FROM bank_transactions WHERE id = ANY (v_ids);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  SELECT count(*) INTO v_remaining FROM bank_transactions
  WHERE connected_bank_id = p_connected_bank_id AND restaurant_id = v_restaurant AND id <> ALL (v_kept);
  IF v_remaining = 0 THEN
    DELETE FROM bank_account_balances WHERE connected_bank_id = p_connected_bank_id;
  END IF;
  RETURN jsonb_build_object('deleted', v_deleted, 'remaining', v_remaining,
    'kept_closed_month', cardinality(v_kept));
END $$;

-- ---------------------------------------------------------------------------
-- 5. The rule sweep and the expense match
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.apply_rules_to_bank_transactions_internal(p_restaurant_id uuid, p_batch_limit integer DEFAULT 100, p_skip_rebuild boolean DEFAULT false)
 RETURNS TABLE(applied_count integer, total_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_transaction         RECORD;
  v_applied_count       INTEGER := 0;
  v_total_count         INTEGER := 0;
  v_rules_changed_at    TIMESTAMPTZ;
  v_batch_ids           UUID[];
BEGIN
  -- Guard: reject NULL or non-positive batch limits (LIMIT NULL removes cap; negative aborts loops).
  IF p_batch_limit IS NULL OR p_batch_limit < 1 THEN
    RAISE EXCEPTION 'p_batch_limit must be a positive integer, got %', p_batch_limit;
  END IF;

  -- No permission check: this function is for background/service-role callers.
  -- The public wrapper apply_rules_to_bank_transactions enforces owner/manager membership.

  PERFORM ledger_assert_cash_account(p_restaurant_id);

  -- Rule watermark. Single definition, shared with the POS sweep and with
  -- drain_categorization_backlog's retirement guard -- see the function's
  -- comment for why it must not be re-derived inline.
  v_rules_changed_at := public.categorization_rules_watermark(p_restaurant_id, 'bank_transactions');

  -- No rule can match: equivalent to running to completion with zero matches,
  -- minus all the work. Deliberately writes nothing.
  IF v_rules_changed_at IS NULL THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  -- Each entry keeps one advisory lock until the commit, and the drain job runs
  -- all restaurants in one transaction. The lock table has a limited size
  -- (max_locks_per_transaction * max_connections). Stop at 2000 locks. The next
  -- run continues.
  p_batch_limit := least(p_batch_limit, 2000 - (
    SELECT count(*)::int FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'advisory'));
  IF p_batch_limit < 1 THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  -- Statement 1: select and stamp the batch BEFORE any matching happens.
  -- MATERIALIZED is required -- PG12+ inlines single-reference CTEs, which
  -- would dissolve the LIMIT back into the outer query and reintroduce the
  -- bug.
  --
  -- This UPDATE fires reset_bank_transactions_rules_evaluated_at, but that
  -- trigger only resets when description/amount/supplier_id change, and this
  -- statement touches none of them -- so the stamp it just wrote survives.
  --
  -- FOR UPDATE SKIP LOCKED makes the batch a claim rather than a guess, for
  -- the same reason as the POS sweep above. It matters more here: the apply
  -- path INSERTs into bank_transaction_splits, which has no uniqueness
  -- constraint, so two sweeps claiming the same row would duplicate splits.
  WITH batch AS MATERIALIZED (
    SELECT bt.id
    FROM bank_transactions bt
    WHERE bt.restaurant_id = p_restaurant_id
      AND (bt.is_categorized = false OR bt.category_id IS NULL)
      AND bt.is_split = false
      AND bt.excluded_reason IS NULL
      AND bt.rules_evaluated_at < v_rules_changed_at
    ORDER BY bt.transaction_date DESC
    LIMIT p_batch_limit
    FOR UPDATE SKIP LOCKED
  ), stamped AS (
    UPDATE bank_transactions u
       SET rules_evaluated_at = v_rules_changed_at
      FROM batch b
     WHERE u.id = b.id
    RETURNING u.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]) INTO v_batch_ids FROM stamped;

  -- Candidates CLAIMED, not matched -- see the note in
  -- apply_rules_to_pos_sales_internal. Callers loop on this, not applied_count.
  v_total_count := COALESCE(array_length(v_batch_ids, 1), 0);

  -- ORDER BY restored: id = ANY(uuid[]) does not preserve the batch ordering.
  FOR v_transaction IN
    SELECT
      bt.id,
      bt.amount,
      bt.description,
      bt.supplier_id,
      bt.transaction_date,
      matched.rule_id,
      matched.rule_name,
      matched.category_id AS rule_category_id,
      matched.is_split_rule,
      matched.split_categories,
      matched.supplier_id AS rule_supplier_id   -- NEW: rule's supplier for assign-not-filter
    FROM bank_transactions bt
    CROSS JOIN LATERAL find_matching_rules_for_bank_transaction(
      p_restaurant_id,
      jsonb_build_object(
        'description', bt.description,
        'amount',      bt.amount,
        'supplier_id', bt.supplier_id
      )
    ) matched
    WHERE bt.id = ANY(v_batch_ids)
      AND matched.rule_id IS NOT NULL
      -- A rule must not change a transfer. The claim above still stamps it.
      AND bt.is_transfer = false
    ORDER BY bt.transaction_date DESC
  LOOP
    BEGIN
      -- The ledger functions check the closed month, the categories and the sum.
      IF v_transaction.is_split_rule AND v_transaction.split_categories IS NOT NULL THEN
        PERFORM ledger_set_bank_split(
          v_transaction.id,
          ledger_rule_parts(v_transaction.amount, v_transaction.split_categories),
          'rule', true, v_transaction.rule_id);
      ELSE
        PERFORM ledger_set_bank_category(
          v_transaction.id, v_transaction.rule_category_id,
          'Auto-categorized by rule: ' || v_transaction.rule_name, 'rule', true, v_transaction.rule_id);
        UPDATE bank_transactions
        SET notes = 'Auto-categorized by rule: ' || v_transaction.rule_name
        WHERE id = v_transaction.id;
      END IF;

      -- The supplier of the transaction wins. The rule fills an empty one.
      UPDATE bank_transactions
      SET supplier_id = COALESCE(v_transaction.supplier_id, v_transaction.rule_supplier_id, supplier_id)
      WHERE id = v_transaction.id;

      v_applied_count := v_applied_count + 1;
      UPDATE categorization_rules
      SET apply_count = apply_count + 1, last_applied_at = now()
      WHERE id = v_transaction.rule_id;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Error categorizing transaction %: %', v_transaction.id, SQLERRM;
      -- A rule matched, but the apply raised (closed fiscal period, inactive
      -- category, split-amount mismatch, etc.). Statement 1 already stamped
      -- this row at the current watermark; leaving that stamp in place would
      -- permanently exclude it from every future sweep even after the
      -- blocking condition clears (period reopened, category reactivated).
      -- Reset it so the row stays a candidate for retry.
      UPDATE bank_transactions SET rules_evaluated_at = '-infinity' WHERE id = v_transaction.id;
    END;
  END LOOP;

  IF v_applied_count > 0 AND NOT p_skip_rebuild THEN
    PERFORM rebuild_account_balances(p_restaurant_id);
  END IF;

  RETURN QUERY SELECT v_applied_count, v_total_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auto_link_pending_outflows_internal(p_restaurant_id uuid, p_batch_limit integer DEFAULT 100, p_skip_rebuild boolean DEFAULT false)
 RETURNS TABLE(linked_count integer, candidate_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_pair                    RECORD;
  v_po                      RECORD;
  v_bt                      RECORD;
  v_linked_count            INTEGER := 0;
  v_candidate_count         INTEGER := 0;
  v_category_id             UUID;
  v_timezone                TEXT;
  v_entry_day               DATE;
  v_merged_notes            TEXT;
  v_upload_id                UUID;
  v_wrote_ledger            BOOLEAN := false;
  v_link_only               BOOLEAN;
BEGIN
  IF p_batch_limit IS NULL OR p_batch_limit < 1 THEN
    RAISE EXCEPTION 'p_batch_limit must be a positive integer, got %', p_batch_limit;
  END IF;

  -- No permission check: this function is for background/service-role
  -- callers only (grants below).

  PERFORM ledger_assert_cash_account(p_restaurant_id);

  SELECT timezone INTO v_timezone
  FROM restaurants
  WHERE id = p_restaurant_id;

  -- Candidate pairs: deterministic criteria (design §5). Amount exact,
  -- forward window on the restaurant-local entry day (inclusive interval
  -- [issue_date, issue_date + 14], 15 calendar days), vendor match via
  -- vendor_text_match, and exactly one match on both sides -- any tie
  -- disqualifies both rows for this pass. A categorized transaction must
  -- also pass the linkability filter below.
  --
  -- Performance contract (performance review): the amount and the raw
  -- transaction_date predicates in the pairs join stay inline and
  -- sargable, so the planner can drive the join through a partial index
  -- on (restaurant_id, amount, transaction_date). Do not move them into
  -- a function. This file's widened predicate is served by
  -- idx_bank_transactions_auto_link_v2 (20260830130100) once that
  -- migration and the matching drop (20260830130200) both land; the old
  -- idx_bank_transactions_auto_link no longer matches this query's
  -- widened is_categorized scope. The post-claim re-validation below
  -- mirrors the amount and window predicates.
  FOR v_pair IN
    WITH eligible_outflows AS (
      SELECT po.id,
             po.amount,
             po.issue_date,
             po.vendor_name,
             po.category_id
      FROM pending_outflows po
      WHERE po.restaurant_id = p_restaurant_id
        AND po.status IN ('pending', 'stale_30', 'stale_60', 'stale_90')
        AND po.linked_bank_transaction_id IS NULL
        AND po.auto_link_suppressed_at IS NULL
    ),
    eligible_transactions AS (
      SELECT bt.id,
             bt.amount,
             bt.transaction_date,
             bank_txn_entry_day(bt.transaction_date, v_timezone) AS entry_day,
             bt.merchant_name,
             bt.description,
             bt.normalized_payee,
             bt.is_categorized,
             bt.category_id
      FROM bank_transactions bt
      WHERE bt.restaurant_id = p_restaurant_id
        AND bt.amount < 0
        AND bt.is_split = false
        AND bt.is_transfer = false
        AND bt.excluded_reason IS NULL
        AND bt.is_reconciled = false
        AND NOT EXISTS (
          SELECT 1 FROM pending_outflows po2
          WHERE po2.linked_bank_transaction_id = bt.id
        )
    ),
    pairs AS (
      SELECT eo.id AS pending_outflow_id,
             et.id AS bank_transaction_id,
             eo.category_id    AS eo_category_id,
             et.is_categorized AS et_is_categorized,
             et.category_id    AS et_category_id
      FROM eligible_outflows eo
      JOIN eligible_transactions et
        -- Sargable range, equivalent to ABS(eo.amount + et.amount) < 0.01.
        ON et.amount > (- eo.amount) - 0.01
       AND et.amount < (- eo.amount) + 0.01
        -- Sargable pre-filter on the raw timestamp. The 2-day slack on each
        -- side covers every timezone skew between transaction_date and
        -- entry_day; the entry_day predicates below stay authoritative.
       AND et.transaction_date >= eo.issue_date - interval '2 days'
       AND et.transaction_date <  eo.issue_date + interval '17 days'
       AND et.entry_day >= eo.issue_date
       AND et.entry_day <= eo.issue_date + 14
       AND (vendor_text_match(eo.vendor_name, et.merchant_name)
         OR vendor_text_match(eo.vendor_name, et.description)
         OR vendor_text_match(eo.vendor_name, et.normalized_payee))
    ),
    counted_pairs AS (
      -- Window counts, not correlated subqueries: one sort per partition
      -- instead of O(pairs^2) rescans (performance review).
      SELECT p.pending_outflow_id,
             p.bank_transaction_id,
             p.eo_category_id,
             p.et_is_categorized,
             p.et_category_id,
             count(*) OVER (PARTITION BY p.pending_outflow_id)  AS outflow_matches,
             count(*) OVER (PARTITION BY p.bank_transaction_id) AS transaction_matches
      FROM pairs p
    ),
    unique_pairs AS (
      SELECT cp.pending_outflow_id,
             cp.bank_transaction_id,
             cp.eo_category_id,
             cp.et_is_categorized,
             cp.et_category_id
      FROM counted_pairs cp
      WHERE cp.outflow_matches = 1
        AND cp.transaction_matches = 1
    ),
    linkable_pairs AS (
      -- Linkability filter (design §4/§5): an uncategorized transaction
      -- is always linkable. A categorized transaction is linkable only
      -- when a journal entry backs the categorization and, when the
      -- outflow already carries a category, the two categories agree.
      SELECT up.pending_outflow_id, up.bank_transaction_id
      FROM unique_pairs up
      WHERE up.et_is_categorized = false
         OR (
           EXISTS (
             SELECT 1 FROM journal_entries je
             WHERE je.reference_type = 'bank_transaction'
               AND je.reference_id = up.bank_transaction_id
               AND je.restaurant_id = p_restaurant_id
               AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
           )
           AND (up.eo_category_id IS NULL OR up.eo_category_id = up.et_category_id)
         )
    )
    SELECT * FROM linkable_pairs
    ORDER BY pending_outflow_id
    LIMIT p_batch_limit
  LOOP
    v_candidate_count := v_candidate_count + 1;

    BEGIN
      -- Claim both rows before the write. FOR UPDATE SKIP LOCKED makes the
      -- claim a fact, not a guess -- a concurrent categorize, bulk
      -- categorize, or rules sweep loses the race instead of racing this
      -- write.
      SELECT * INTO v_po
      FROM pending_outflows
      WHERE id = v_pair.pending_outflow_id
        AND restaurant_id = p_restaurant_id
      FOR UPDATE SKIP LOCKED;

      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      SELECT * INTO v_bt
      FROM bank_transactions
      WHERE id = v_pair.bank_transaction_id
        AND restaurant_id = p_restaurant_id
      FOR UPDATE SKIP LOCKED;

      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      -- Re-check eligibility after the claim. A plain read is not enough --
      -- something can commit between the candidate scan above and the lock.
      IF v_po.status NOT IN ('pending', 'stale_30', 'stale_60', 'stale_90')
         OR v_po.linked_bank_transaction_id IS NOT NULL
         OR v_po.auto_link_suppressed_at IS NOT NULL THEN
        CONTINUE;
      END IF;

      -- Re-check the NOT EXISTS guard from the candidate scan too. A concurrent
      -- call (the sweep and the Stripe-sync inline call can run at the same
      -- time) can commit a link to this same transaction, for a different
      -- outflow, between the candidate scan and this claim. The bank-row lock
      -- alone does not catch that once the other call has committed.
      IF v_bt.amount >= 0
         OR v_bt.is_split
         OR v_bt.is_transfer
         OR v_bt.excluded_reason IS NOT NULL
         OR v_bt.is_reconciled
         OR EXISTS (
           SELECT 1 FROM pending_outflows po2
           WHERE po2.linked_bank_transaction_id = v_bt.id
         ) THEN
        CONTINUE;
      END IF;

      -- Re-validate the match itself, not just the row flags above. Nothing
      -- in this function edits an outflow's amount/vendor or a transaction's
      -- amount/date/description, but the claim can still land after an
      -- unrelated edit committed between the candidate scan and this lock,
      -- so the match criteria from the scan (design §5) are recomputed here
      -- against the locked rows before either row is written. The amount
      -- and window predicates mirror the pairs join above; the vendor
      -- comparison is the same shared vendor_text_match function.
      v_entry_day := bank_txn_entry_day(v_bt.transaction_date, v_timezone);

      IF ABS(v_po.amount + v_bt.amount) >= 0.01
         OR v_entry_day < v_po.issue_date
         OR v_entry_day > v_po.issue_date + 14
         OR NOT (vendor_text_match(v_po.vendor_name, v_bt.merchant_name)
              OR vendor_text_match(v_po.vendor_name, v_bt.description)
              OR vendor_text_match(v_po.vendor_name, v_bt.normalized_payee)) THEN
        CONTINUE;
      END IF;

      -- Linkability re-check on the locked rows (design §4/§5), mirroring
      -- the linkable_pairs filter above. A categorized transaction needs a
      -- journal entry and, when the outflow already carries a category,
      -- agreement between the two categories.
      IF v_bt.is_categorized THEN
        IF NOT EXISTS (
             SELECT 1 FROM journal_entries je
             WHERE je.reference_type = 'bank_transaction'
               AND je.reference_id = v_bt.id
               AND je.restaurant_id = p_restaurant_id
               AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
           )
           OR (v_po.category_id IS NOT NULL AND v_po.category_id IS DISTINCT FROM v_bt.category_id) THEN
          CONTINUE;
        END IF;
      END IF;

      -- Merge notes. Skip the merge when the bank notes already contain the
      -- outflow notes, so a re-run of this pair does not duplicate text.
      IF v_bt.notes IS NOT NULL AND v_po.notes IS NOT NULL
         AND strpos(v_bt.notes, v_po.notes) > 0 THEN
        v_merged_notes := v_bt.notes;
      ELSE
        v_merged_notes := NULLIF(concat_ws(E'\n\n', v_bt.notes, v_po.notes), '');
      END IF;

      SELECT id INTO v_upload_id
      FROM expense_invoice_uploads
      WHERE pending_outflow_id = v_po.id
        AND restaurant_id = p_restaurant_id
      ORDER BY created_at
      LIMIT 1;

      -- v_link_only decides which UPDATE runs below: Case A/B (the
      -- transaction is already categorized, checked above) and "no
      -- usable category" both merge notes and match metadata only,
      -- leaving the transaction's category untouched -- one shared
      -- write instead of two copies of the same UPDATE.
      v_link_only := true;

      IF NOT v_bt.is_categorized THEN
        v_category_id := NULL;
        IF v_po.category_id IS NOT NULL THEN
          SELECT id INTO v_category_id
          FROM chart_of_accounts
          WHERE id = v_po.category_id
            AND restaurant_id = p_restaurant_id
            AND is_active = true;
        END IF;

        IF v_category_id IS NOT NULL THEN
          v_link_only := false;

          -- Category branch: post the entry and categorize the transaction. A
          -- closed month raises LG002, and the handler below skips the pair.
          PERFORM ledger_set_bank_category(
            v_bt.id, v_category_id, 'Matched pending outflow: ' || v_po.vendor_name, 'system', true);

          v_wrote_ledger := true;

          UPDATE bank_transactions
          SET suggested_category_id = v_po.category_id,
              notes                 = v_merged_notes,
              matched_at            = now(),
              matched_by            = NULL,
              expense_invoice_upload_id = COALESCE(v_upload_id, expense_invoice_upload_id),
              updated_at            = now()
          WHERE id = v_bt.id
            AND restaurant_id = p_restaurant_id;
        END IF;
        -- No usable category (none set, or the set category is inactive)
        -- falls through with v_link_only still true: the shared UPDATE
        -- below writes the merged notes only, and the transaction stays
        -- in For Review.
      END IF;

      IF v_link_only THEN
        -- Case A/B (already categorized) or no usable category resolved
        -- above: merge notes and match metadata only, leaving the
        -- transaction's journal entry, category_id, is_categorized, and
        -- suggested_category_id untouched.
        UPDATE bank_transactions
        SET notes                      = v_merged_notes,
            matched_at                 = now(),
            matched_by                 = NULL,
            expense_invoice_upload_id  = COALESCE(v_upload_id, expense_invoice_upload_id),
            updated_at                 = now()
        WHERE id = v_bt.id
          AND restaurant_id = p_restaurant_id;
      END IF;

      UPDATE pending_outflows
      SET status                     = 'cleared',
          linked_bank_transaction_id = v_bt.id,
          cleared_at                 = now(),
          auto_linked_at             = now(),
          -- Case B: the transaction carried a category and the outflow
          -- did not -- seed the outflow's category from the transaction
          -- so the outflow record is not left blank.
          category_id                = CASE
                                          WHEN v_bt.is_categorized AND v_po.category_id IS NULL
                                          THEN v_bt.category_id
                                          ELSE v_po.category_id
                                        END,
          updated_at                 = now()
      WHERE id = v_po.id
        AND restaurant_id = p_restaurant_id;

      v_linked_count := v_linked_count + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Error auto-linking outflow % to transaction %: %',
        v_pair.pending_outflow_id, v_pair.bank_transaction_id, SQLERRM;
      -- Per-pair failure (closed fiscal period, etc.) skips this pair. It
      -- does not abort the batch and does not stamp either row, so the pair
      -- is retried on the next tick once the blocking condition clears.
    END;
  END LOOP;

  IF v_wrote_ledger AND NOT p_skip_rebuild THEN
    PERFORM rebuild_account_balances(p_restaurant_id);
  END IF;

  RETURN QUERY SELECT v_linked_count, v_candidate_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.unlink_pending_outflow(p_pending_outflow_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_po                        RECORD;
  v_bt                        RECORD;
  v_timezone                  TEXT;
  v_entry_day                 DATE;
  v_fiscal_period_id          UUID;
  v_journal_entry_id          UUID;
  v_journal_entry_description TEXT;
  v_upload_id                 UUID;
  v_can_revert                BOOLEAN;
  v_category_kept             BOOLEAN;
  v_new_status                TEXT;
BEGIN
  SELECT * INTO v_po
  FROM pending_outflows
  WHERE id = p_pending_outflow_id
  FOR UPDATE;

  IF v_po.id IS NULL THEN
    RAISE EXCEPTION 'Pending outflow not found';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM user_restaurants
    WHERE restaurant_id = v_po.restaurant_id
      AND user_id = auth.uid()
      AND role IN ('owner', 'manager')
  ) THEN
    RAISE EXCEPTION 'Unauthorized: user does not have access to this restaurant';
  END IF;

  IF v_po.status != 'cleared' OR v_po.linked_bank_transaction_id IS NULL THEN
    RAISE EXCEPTION 'Pending outflow is not linked to a bank transaction';
  END IF;

  SELECT * INTO v_bt
  FROM bank_transactions
  WHERE id = v_po.linked_bank_transaction_id
    AND restaurant_id = v_po.restaurant_id
  FOR UPDATE;

  IF v_bt.id IS NULL THEN
    RAISE EXCEPTION 'Linked bank transaction not found';
  END IF;

  SELECT timezone INTO v_timezone
  FROM restaurants
  WHERE id = v_po.restaurant_id;

  v_entry_day := bank_txn_entry_day(v_bt.transaction_date, v_timezone);

  SELECT id INTO v_fiscal_period_id
  FROM fiscal_periods
  WHERE restaurant_id = v_po.restaurant_id
    AND v_entry_day >= period_start
    AND v_entry_day <= period_end
    AND is_closed = true
  LIMIT 1;

  SELECT id, description INTO v_journal_entry_id, v_journal_entry_description
  FROM journal_entries
  WHERE reference_type = 'bank_transaction'
    AND reference_id = v_bt.id
    AND restaurant_id = v_po.restaurant_id
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL;

  -- Revert-safety condition list (design §7 step 2, §4.3). All must hold,
  -- or the categorization stays and the UI is told to recategorize
  -- manually. The description check stops this function from reversing a
  -- journal entry the auto-link did not write -- a categorized
  -- transaction can now link without posting one of its own.
  v_can_revert := v_po.auto_linked_at IS NOT NULL
    AND v_bt.is_categorized = true
    AND v_bt.category_id = v_po.category_id
    AND v_bt.is_reconciled = false
    AND v_fiscal_period_id IS NULL
    AND v_journal_entry_id IS NOT NULL
    AND v_journal_entry_description LIKE 'Matched pending outflow: %';

  SELECT id INTO v_upload_id
  FROM expense_invoice_uploads
  WHERE pending_outflow_id = v_po.id
    AND restaurant_id = v_po.restaurant_id
  ORDER BY created_at
  LIMIT 1;

  IF v_can_revert THEN
    PERFORM ledger_reverse_bank_lines(ARRAY[v_bt.id], 'The match with the expense was undone');

    UPDATE bank_transactions
    SET is_categorized          = false,
        category_id             = NULL,
        suggested_category_id   = NULL,
        rules_evaluated_at      = '-infinity',
        matched_at               = NULL,
        matched_by               = NULL,
        expense_invoice_upload_id = CASE WHEN expense_invoice_upload_id = v_upload_id THEN NULL ELSE expense_invoice_upload_id END,
        updated_at                = now()
    WHERE id = v_bt.id;

    v_category_kept := false;
  ELSE
    UPDATE bank_transactions
    SET matched_at                = NULL,
        matched_by                = NULL,
        expense_invoice_upload_id = CASE WHEN expense_invoice_upload_id = v_upload_id THEN NULL ELSE expense_invoice_upload_id END,
        updated_at                = now()
    WHERE id = v_bt.id;

    v_category_kept := true;
  END IF;

  -- Same thresholds as mark_stale_pending_outflows
  -- (20251107141500_pending_outflows.sql:98-121). No cron job calls that
  -- function, so a plain 'pending' reset on an old outflow would stay
  -- wrong forever.
  v_new_status := CASE
    WHEN v_po.issue_date <= CURRENT_DATE - INTERVAL '90 days' THEN 'stale_90'
    WHEN v_po.issue_date <= CURRENT_DATE - INTERVAL '60 days' THEN 'stale_60'
    WHEN v_po.issue_date <= CURRENT_DATE - INTERVAL '30 days' THEN 'stale_30'
    ELSE 'pending'
  END;

  UPDATE pending_outflows
  SET status                     = v_new_status,
      linked_bank_transaction_id = NULL,
      cleared_at                 = NULL,
      auto_linked_at             = NULL,
      auto_link_suppressed_at    = now(),
      updated_at                 = now()
  WHERE id = v_po.id;

  RETURN jsonb_build_object('category_kept', v_category_kept, 'status', v_new_status);
END;
$function$;


-- ---------------------------------------------------------------------------
-- 6. Reconciliation difference and depreciation
-- ---------------------------------------------------------------------------

-- The difference that older transactions make. Only the access check is new.
DO $$
DECLARE
  v_old text := pg_get_functiondef('public.check_reconciliation_boundary(uuid)'::regprocedure);
  v_new text := regexp_replace(v_old, '\nBEGIN\s*\n',
    E'\nBEGIN\n  PERFORM ledger_assert_access(p_restaurant_id, ''view:transactions'');\n');
BEGIN
  IF v_new = v_old THEN
    RAISE EXCEPTION 'The function check_reconciliation_boundary does not have the expected form';
  END IF;
  EXECUTE v_new;
END $$;

-- The automatic adjustment is off. It put a bank difference in equity, where
-- nobody saw it. check_reconciliation_boundary shows the difference, and the
-- ledger check lists the old entries.
CREATE OR REPLACE FUNCTION public.apply_reconciliation_adjustment(p_restaurant_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  RAISE EXCEPTION 'The automatic reconciliation adjustment is off. Check the difference first';
END $$;
REVOKE ALL ON FUNCTION public.apply_reconciliation_adjustment(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- calculate_asset_depreciation decides the amount (package 8 owns it). The key is
-- the month of the depreciation, also when the entry date is in a later month.
DROP FUNCTION public.post_asset_depreciation(uuid, date, date);
CREATE FUNCTION public.post_asset_depreciation(
  p_asset_id uuid, p_period_start date, p_period_end date, p_entry_date date DEFAULT NULL,
  p_source text DEFAULT 'user', p_skip_rebuild boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_asset       assets%ROWTYPE;
  v_calc        record;
  v_base        numeric;
  v_amount      numeric;
  v_accumulated numeric;
  v_entry       uuid;
BEGIN
  -- A job can send each source. A signed-in user cannot say that a rule or the
  -- system posted the entry.
  IF auth.uid() IS NOT NULL AND (p_source IS NULL OR p_source NOT IN ('user', 'connector')) THEN
    RAISE EXCEPTION 'The source must be user or connector' USING ERRCODE = '22023';
  END IF;
  -- One message for a missing asset and for an asset of a different restaurant.
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id;
  BEGIN
    PERFORM ledger_assert_access(v_asset.restaurant_id, 'edit:assets');
  EXCEPTION WHEN insufficient_privilege THEN
    v_asset.id := NULL;
  END;
  IF v_asset.id IS NULL THEN
    RAISE EXCEPTION 'Asset not found' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_asset FROM assets WHERE id = p_asset_id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM asset_depreciation_schedule
    WHERE asset_id = p_asset_id AND period_start_date <= p_period_end AND period_end_date >= p_period_start
  ) THEN
    RAISE EXCEPTION 'Depreciation already posted for this period';
  END IF;
  IF v_asset.depreciation_expense_account_id IS NULL OR v_asset.accumulated_depreciation_account_id IS NULL THEN
    RAISE EXCEPTION 'Asset must have depreciation expense and accumulated depreciation accounts set';
  END IF;

  SELECT * INTO v_calc FROM calculate_asset_depreciation(p_asset_id, p_period_start, p_period_end);
  v_base := v_asset.purchase_cost - v_asset.salvage_value;
  v_amount := least(round(v_calc.depreciation_amount, 2), v_base - v_asset.accumulated_depreciation);
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'No depreciation to post (asset may be fully depreciated)';
  END IF;
  v_accumulated := v_asset.accumulated_depreciation + v_amount;

  v_entry := post_journal_entry(
    v_asset.restaurant_id, COALESCE(p_entry_date, p_period_end),
    'Depreciation: ' || v_asset.name || ' (' || to_char(p_period_start, 'Mon YYYY') || ' - ' || to_char(p_period_end, 'Mon YYYY') || ')',
    jsonb_build_array(
      jsonb_build_object('account_id', v_asset.depreciation_expense_account_id, 'debit', v_amount, 'credit', 0,
        'description', 'Depreciation expense for ' || v_asset.name),
      jsonb_build_object('account_id', v_asset.accumulated_depreciation_account_id, 'debit', 0, 'credit', v_amount,
        'description', 'Accumulated depreciation for ' || v_asset.name)),
    'asset_depreciation', p_asset_id, to_char(p_period_end, 'YYYY-MM'), p_source, 'recurring', p_skip_rebuild);

  INSERT INTO asset_depreciation_schedule (
    asset_id, restaurant_id, period_start_date, period_end_date, depreciation_amount,
    accumulated_after, net_book_value, journal_entry_id, posted_by)
  VALUES (
    p_asset_id, v_asset.restaurant_id, p_period_start, p_period_end, v_amount,
    v_accumulated, v_asset.purchase_cost - v_accumulated, v_entry, auth.uid());

  UPDATE assets
  SET accumulated_depreciation = v_accumulated,
      last_depreciation_date = greatest(last_depreciation_date, p_period_end),
      status = CASE WHEN v_accumulated >= v_base THEN 'fully_depreciated'::asset_status_enum ELSE status END,
      updated_at = now()
  WHERE id = p_asset_id;
  RETURN v_entry;
END $$;

-- ledger_refresh_balances locks the accounts in id order. The old loop did not,
-- so two callers could deadlock.
CREATE OR REPLACE FUNCTION public.rebuild_account_balances(p_restaurant_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_accounts uuid[];
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  SELECT COALESCE(array_agg(id), '{}') INTO v_accounts FROM chart_of_accounts
  WHERE restaurant_id = p_restaurant_id AND is_active;
  PERFORM ledger_refresh_balances(v_accounts);
  RETURN cardinality(v_accounts);
END $$;

-- ---------------------------------------------------------------------------
-- 7. Who can call these functions
-- ---------------------------------------------------------------------------
DO $$
DECLARE f regprocedure;
BEGIN
  -- Internal parts, and the function of the bank disconnect: no client.
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('ledger_category_lines', 'ledger_keep_split_brands', 'ledger_set_bank_category', 'ledger_set_bank_split',
               'ledger_rule_parts', 'ledger_assert_cash_account', 'ledger_bank_entry_missing',
               'delete_connected_bank_data',
               'ledger_bank_line_before_delete', 'ledger_bank_line_after_delete',
               'ledger_bank_before_delete', 'apply_rules_to_bank_transactions_internal',
               'auto_link_pending_outflows_internal')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  -- Functions for signed-in users. Each one checks the restaurant access.
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('categorize_bank_transaction', 'categorize_bank_transaction_split',
               'split_bank_transaction', 'bulk_categorize_bank_transactions', 'mark_as_transfer',
               'uncategorize_bank_transaction', 'exclude_bank_transaction', 'delete_bank_transaction',
               'bulk_delete_bank_transactions', 'restore_deleted_transaction', 'permanently_delete_tombstone',
               'apply_rules_to_bank_transactions', 'unlink_pending_outflow',
               'check_reconciliation_boundary', 'post_asset_depreciation',
               'rebuild_account_balances')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
