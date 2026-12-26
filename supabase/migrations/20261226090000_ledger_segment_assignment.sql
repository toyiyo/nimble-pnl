-- The brand of a ledger line. Design: docs/accounting/packages/09-brand.md.
-- Model: specs/tla/ledger-brand/LedgerBrand.tla.

-- ---------------------------------------------------------------------------
-- 1. Where a brand comes from
-- ---------------------------------------------------------------------------

-- The reports have columns with these two names.
ALTER TABLE public.ledger_segments
  ADD CONSTRAINT ledger_segments_name_not_reserved CHECK (lower(btrim(name)) NOT IN ('shared', 'total'));

ALTER TABLE public.chart_of_accounts
  ADD COLUMN default_segment_id uuid,
  ADD COLUMN shared_segment_id uuid,
  ADD CONSTRAINT chart_of_accounts_default_segment_fkey
    FOREIGN KEY (default_segment_id, restaurant_id) REFERENCES public.ledger_segments (id, restaurant_id),
  ADD CONSTRAINT chart_of_accounts_shared_segment_fkey
    FOREIGN KEY (shared_segment_id, restaurant_id) REFERENCES public.ledger_segments (id, restaurant_id);
COMMENT ON COLUMN public.chart_of_accounts.default_segment_id IS 'The brand of a new ledger line, when no user, rule or register item sets it.';
COMMENT ON COLUMN public.chart_of_accounts.shared_segment_id IS
  'The report gives the full Shared amount of this account to this brand. NULL: the report divides it by net sales. The ledger does not change.';
CREATE INDEX idx_chart_of_accounts_shared_segment
  ON public.chart_of_accounts (shared_segment_id) WHERE shared_segment_id IS NOT NULL;
CREATE INDEX idx_chart_of_accounts_default_segment
  ON public.chart_of_accounts (default_segment_id) WHERE default_segment_id IS NOT NULL;

ALTER TABLE public.categorization_rules
  ADD COLUMN segment_id uuid,
  ADD CONSTRAINT categorization_rules_segment_fkey
    FOREIGN KEY (segment_id, restaurant_id) REFERENCES public.ledger_segments (id, restaurant_id);
CREATE INDEX idx_categorization_rules_segment
  ON public.categorization_rules (restaurant_id, segment_id) WHERE segment_id IS NOT NULL;
COMMENT ON COLUMN public.categorization_rules.segment_id IS 'The brand that this rule sets. NULL means that the rule has no brand.';

-- A row with segment_id NULL makes the item Shared.
CREATE TABLE public.ledger_segment_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  match_type    text NOT NULL CHECK (match_type IN ('item', 'category')),
  match_value   text NOT NULL CHECK (match_value <> '' AND match_value = lower(btrim(match_value))),
  pos_system    text NOT NULL DEFAULT '',  -- '' means all registers
  segment_id    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, match_type, match_value, pos_system),
  FOREIGN KEY (segment_id, restaurant_id) REFERENCES public.ledger_segments (id, restaurant_id)
);
CREATE INDEX idx_ledger_segment_items_segment ON public.ledger_segment_items (segment_id);

ALTER TABLE public.bank_transactions
  ADD CONSTRAINT bank_transactions_id_restaurant_uniq UNIQUE (id, restaurant_id);

-- The choice of the user. account_id NULL means each account of the
-- transaction. segment_id NULL means Shared.
CREATE TABLE public.ledger_segment_choices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  transaction_id uuid NOT NULL,
  account_id     uuid,
  segment_id     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  UNIQUE NULLS NOT DISTINCT (transaction_id, account_id),
  FOREIGN KEY (transaction_id, restaurant_id) REFERENCES public.bank_transactions (id, restaurant_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id) ON DELETE CASCADE,
  FOREIGN KEY (segment_id, restaurant_id) REFERENCES public.ledger_segments (id, restaurant_id)
);
CREATE INDEX idx_ledger_segment_choices_account ON public.ledger_segment_choices (account_id);
CREATE INDEX idx_ledger_segment_choices_segment ON public.ledger_segment_choices (segment_id);
CREATE INDEX idx_ledger_segment_choices_restaurant ON public.ledger_segment_choices (restaurant_id);

ALTER TABLE public.ledger_segment_items   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_segment_choices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Members view ledger segment items" ON public.ledger_segment_items FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions')
      OR public.user_has_capability(restaurant_id, 'view:financial_statements'));
CREATE POLICY "Editors manage ledger segment items" ON public.ledger_segment_items FOR ALL TO authenticated
  USING (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'))
  WITH CHECK (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'));
-- No write policy: only set_transaction_segment writes a choice.
CREATE POLICY "Members view ledger segment choices" ON public.ledger_segment_choices FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
REVOKE ALL ON public.ledger_segment_items, public.ledger_segment_choices FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.ledger_segment_choices FROM authenticated;

-- ---------------------------------------------------------------------------
-- 2. The order: user, rule, register item, account default, Shared
-- ---------------------------------------------------------------------------

-- This replaces the base of 20261225110000_ledger_segment_contract.sql.
-- Call this after the row lock on the bank transaction. An earlier call can
-- read an old choice (LedgerBrand_EarlyResolve.cfg).
CREATE OR REPLACE FUNCTION public.resolve_segment(
  p_restaurant_id  uuid,
  p_account_id     uuid,
  p_transaction_id uuid DEFAULT NULL,
  p_rule_id        uuid DEFAULT NULL,
  p_pos_system     text DEFAULT NULL,
  p_item_name      text DEFAULT NULL,
  p_pos_category   text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_type    account_type_enum;
  v_default uuid;
  v_segment uuid;
BEGIN
  SELECT account_type, default_segment_id INTO v_type, v_default
  FROM chart_of_accounts WHERE id = p_account_id AND restaurant_id = p_restaurant_id;
  -- Only a P&L line has a brand.
  IF v_type IS NULL OR v_type NOT IN ('revenue', 'cogs', 'expense') THEN
    RETURN NULL;
  END IF;

  IF p_transaction_id IS NOT NULL THEN
    SELECT segment_id INTO v_segment FROM ledger_segment_choices
    WHERE restaurant_id = p_restaurant_id AND transaction_id = p_transaction_id
      AND (account_id = p_account_id OR account_id IS NULL)
    ORDER BY account_id NULLS LAST LIMIT 1;
    IF FOUND THEN
      RETURN v_segment;
    END IF;
  END IF;

  IF p_rule_id IS NOT NULL THEN
    SELECT segment_id INTO v_segment FROM categorization_rules
    WHERE id = p_rule_id AND restaurant_id = p_restaurant_id;
  ELSIF (p_transaction_id IS NOT NULL OR p_item_name IS NOT NULL OR p_pos_category IS NOT NULL)
    AND EXISTS (SELECT 1 FROM categorization_rules
                WHERE restaurant_id = p_restaurant_id AND segment_id IS NOT NULL AND is_active) THEN
    IF p_transaction_id IS NOT NULL THEN
      -- The rule counts only for the category that it sets.
      SELECT cr.segment_id INTO v_segment
      FROM bank_transactions bt
      CROSS JOIN LATERAL find_matching_rules_for_bank_transaction(p_restaurant_id, jsonb_build_object(
        'description', bt.description, 'amount', bt.amount, 'supplier_id', bt.supplier_id,
        'merchant_name', bt.merchant_name, 'connected_bank_id', bt.connected_bank_id)) m
      JOIN categorization_rules cr ON cr.id = m.rule_id
      WHERE bt.id = p_transaction_id AND bt.restaurant_id = p_restaurant_id
        AND CASE WHEN m.is_split_rule
              THEN m.split_categories @> jsonb_build_array(jsonb_build_object('category_id', p_account_id))
              ELSE m.category_id = p_account_id END;
    ELSE
      SELECT cr.segment_id INTO v_segment
      FROM find_matching_rules_for_pos_sale(p_restaurant_id, jsonb_build_object(
        'item_name', p_item_name, 'pos_category', p_pos_category)) m
      JOIN categorization_rules cr ON cr.id = m.rule_id;
    END IF;
  END IF;
  IF v_segment IS NOT NULL THEN
    RETURN v_segment;
  END IF;

  IF p_item_name IS NOT NULL OR p_pos_category IS NOT NULL THEN
    SELECT segment_id INTO v_segment FROM ledger_segment_items
    WHERE restaurant_id = p_restaurant_id
      AND ((match_type = 'item' AND match_value = lower(btrim(p_item_name)))
        OR (match_type = 'category' AND match_value = lower(btrim(p_pos_category))))
      AND pos_system IN (COALESCE(p_pos_system, ''), '')
    ORDER BY (match_type = 'item') DESC, (pos_system <> '') DESC
    LIMIT 1;
    IF FOUND THEN
      RETURN v_segment;
    END IF;
  END IF;

  RETURN v_default;
END $$;

-- ---------------------------------------------------------------------------
-- 3. A new brand on a posted entry: reverse and post again
-- ---------------------------------------------------------------------------

-- The active entry of a bank transaction, with the brands of today.
-- A split line with a brand of its own keeps it. The k-th ledger line of an
-- account and amount goes with the k-th split row of the same account and
-- amount. Both lists are in the order of the brand, so equal lists give no change.
-- can_post is false when the kernel refuses a line, when an old
-- reclassification entry holds a part of the amount, or when a split row with a
-- brand has no ledger line.
CREATE FUNCTION public.ledger_segment_plan(p_restaurant_id uuid, p_transaction_id uuid)
RETURNS TABLE (entry_id uuid, needs_change boolean, can_post boolean, new_lines jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH lines AS MATERIALIZED (
    SELECT je.id AS entry_id, l.id, l.account_id, l.debit_amount, l.credit_amount, l.description, l.segment_id,
           l.debit_amount + l.credit_amount AS amount,
           row_number() OVER (PARTITION BY l.account_id, l.debit_amount + l.credit_amount ORDER BY l.segment_id, l.id) AS k
    FROM journal_entries je
    JOIN journal_entry_lines l ON l.journal_entry_id = je.id
    WHERE je.restaurant_id = p_restaurant_id AND je.reference_type = 'bank_transaction'
      AND je.reference_id = p_transaction_id AND je.reference_key = ''
      AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
  ), split_rows AS MATERIALIZED (
    -- Only a P&L line has a brand.
    SELECT s.category_id AS account_id, s.amount,
           CASE WHEN c.account_type IN ('revenue', 'cogs', 'expense') THEN s.segment_id END AS segment_id
    FROM bank_transaction_splits s
    JOIN chart_of_accounts c ON c.id = s.category_id
    JOIN bank_transactions bt ON bt.id = s.transaction_id AND bt.is_split
    WHERE s.transaction_id = p_transaction_id
  ), accounts AS MATERIALIZED (
    SELECT a.account_id, resolve_segment(p_restaurant_id, a.account_id, p_transaction_id) AS segment_id
    FROM (SELECT account_id FROM lines UNION SELECT account_id FROM split_rows) a
  ), splits AS (
    SELECT s.account_id, s.amount, s.segment_id AS own_segment, COALESCE(s.segment_id, a.segment_id) AS segment_id,
           row_number() OVER (PARTITION BY s.account_id, s.amount ORDER BY COALESCE(s.segment_id, a.segment_id)) AS k
    FROM split_rows s JOIN accounts a USING (account_id)
  ), planned AS (
    SELECT l.*, coa.is_active, CASE WHEN s.k IS NULL THEN a.segment_id ELSE s.segment_id END AS new_segment
    FROM lines l
    JOIN chart_of_accounts coa ON coa.id = l.account_id
    JOIN accounts a ON a.account_id = l.account_id
    LEFT JOIN splits s ON s.account_id = l.account_id AND s.amount = l.amount AND s.k = l.k
  )
  SELECT p.entry_id,
         bool_or(p.segment_id IS DISTINCT FROM p.new_segment),
         bool_and(p.is_active) AND ledger_entry_is_clean(p.entry_id)
           AND NOT EXISTS (SELECT 1 FROM ledger_bank_line_entries(p_restaurant_id, p_transaction_id) e
                           WHERE e.reference_type = 'reclassification')
           AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.own_segment IS NOT NULL AND NOT EXISTS (
                             SELECT 1 FROM lines l WHERE l.account_id = s.account_id AND l.amount = s.amount AND l.k = s.k)),
         jsonb_agg(jsonb_build_object('account_id', p.account_id, 'debit', p.debit_amount, 'credit', p.credit_amount,
                                      'description', p.description, 'segment_id', p.new_segment))
  FROM planned p
  GROUP BY p.entry_id;
$$;

-- The caller holds the row lock on the bank transaction. The amounts of each
-- account stay the same, so the balance refresh is not necessary.
--
-- The new entry keeps the source of the old one: it says who chose the account,
-- and a brand change does not choose an account. The guard of package 10 refuses
-- an account that needs a person when the source is 'rule' or 'ai' (LG008). An
-- old entry can have such an account. No account changes here, so that entry
-- gets the source 'system'. ledger_history keeps the reason of the change.
CREATE FUNCTION public.ledger_repost_segments(p_transaction_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_plan  record;
  v_entry journal_entries%ROWTYPE;
BEGIN
  SELECT p.* INTO v_plan FROM bank_transactions bt
  CROSS JOIN LATERAL ledger_segment_plan(bt.restaurant_id, bt.id) p
  WHERE bt.id = p_transaction_id;
  IF v_plan.entry_id IS NULL THEN
    RETURN jsonb_build_object('action', 'not_posted');
  END IF;
  IF NOT v_plan.needs_change THEN
    RETURN jsonb_build_object('action', 'unchanged', 'journal_entry_id', v_plan.entry_id);
  END IF;
  IF NOT v_plan.can_post THEN
    RAISE EXCEPTION 'This entry cannot be posted again. Save the category of the transaction again first'
      USING ERRCODE = 'LG006';
  END IF;
  SELECT * INTO v_entry FROM journal_entries WHERE id = v_plan.entry_id;
  BEGIN
    RETURN replace_journal_entry(
      v_entry.restaurant_id, v_entry.entry_date, v_entry.description, v_plan.new_lines, 'bank_transaction',
      p_transaction_id, '', v_entry.entry_source, v_entry.entry_kind, p_reason, true);
  EXCEPTION WHEN SQLSTATE 'LG008' THEN
    RETURN replace_journal_entry(
      v_entry.restaurant_id, v_entry.entry_date, v_entry.description, v_plan.new_lines, 'bank_transaction',
      p_transaction_id, '', 'system', v_entry.entry_kind, p_reason, true);
  END;
END $$;

-- p_account_id NULL sets the brand of each P&L account of the transaction.
-- p_segment_id NULL means Shared. p_clear deletes the choice.
CREATE FUNCTION public.set_transaction_segment(
  p_transaction_id uuid, p_account_id uuid DEFAULT NULL, p_segment_id uuid DEFAULT NULL, p_clear boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id;
  IF v_restaurant IS NULL THEN
    RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM ledger_assert_access(v_restaurant);
  IF p_segment_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM ledger_segments WHERE id = p_segment_id AND restaurant_id = v_restaurant) THEN
    RAISE EXCEPTION 'The brand is not in this restaurant' USING ERRCODE = 'LG004';
  END IF;
  IF p_account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM chart_of_accounts WHERE id = p_account_id AND restaurant_id = v_restaurant) THEN
    RAISE EXCEPTION 'The account is not in this restaurant' USING ERRCODE = 'LG004';
  END IF;

  PERFORM ledger_lock_bank_lines(ARRAY[p_transaction_id]);

  -- A clear for one account keeps the choice for the full transaction on the
  -- other posted accounts.
  IF p_clear AND p_account_id IS NOT NULL THEN
    INSERT INTO ledger_segment_choices (restaurant_id, transaction_id, account_id, segment_id, updated_by)
    SELECT DISTINCT v_restaurant, p_transaction_id, l.account_id, c.segment_id, auth.uid()
    FROM ledger_segment_choices c
    JOIN journal_entries je ON je.restaurant_id = v_restaurant AND je.reference_type = 'bank_transaction'
      AND je.reference_id = c.transaction_id AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
    JOIN journal_entry_lines l ON l.journal_entry_id = je.id AND l.account_id <> p_account_id
    JOIN chart_of_accounts coa ON coa.id = l.account_id AND coa.account_type IN ('revenue', 'cogs', 'expense')
    WHERE c.transaction_id = p_transaction_id AND c.account_id IS NULL
    ON CONFLICT (transaction_id, account_id) DO NOTHING;
    DELETE FROM ledger_segment_choices WHERE transaction_id = p_transaction_id AND account_id IS NULL;
  END IF;

  -- A new choice replaces the brands of the split lines. A clear keeps them.
  UPDATE bank_transaction_splits SET segment_id = NULL
  WHERE NOT p_clear AND transaction_id = p_transaction_id AND segment_id IS NOT NULL
    AND (p_account_id IS NULL OR category_id = p_account_id);
  -- A choice for the full transaction replaces the choices for one account.
  DELETE FROM ledger_segment_choices
  WHERE transaction_id = p_transaction_id AND (p_account_id IS NULL OR account_id = p_account_id);
  IF NOT p_clear THEN
    INSERT INTO ledger_segment_choices (restaurant_id, transaction_id, account_id, segment_id, updated_by)
    VALUES (v_restaurant, p_transaction_id, p_account_id, p_segment_id, auth.uid());
  END IF;
  RETURN ledger_repost_segments(p_transaction_id, 'The user changed the brand');
END $$;

-- Apply the brand settings of today to old bank entries. The default is a
-- preview. Call it again while "remaining" is more than 0. The plan reads each
-- entry of the period, so call it for one month at a time.
CREATE FUNCTION public.retag_ledger_segments(
  p_restaurant_id uuid, p_start date, p_end date, p_confirm boolean DEFAULT false, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_open    uuid[];
  v_closed  integer;
  v_blocked integer;
  v_id      uuid;
  v_changed integer := 0;
  v_limit   integer := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF p_start IS NULL OR p_end IS NULL THEN
    RAISE EXCEPTION 'The period is missing' USING ERRCODE = '22023';
  END IF;

  WITH plan AS (
    SELECT bt.id, p.can_post,
           EXISTS (SELECT 1 FROM fiscal_periods fp WHERE fp.restaurant_id = p_restaurant_id AND fp.is_closed
                   AND je.entry_date BETWEEN fp.period_start AND fp.period_end) AS closed
    FROM journal_entries je
    JOIN bank_transactions bt ON bt.id = je.reference_id AND bt.restaurant_id = p_restaurant_id
    CROSS JOIN LATERAL ledger_segment_plan(p_restaurant_id, bt.id) p
    WHERE je.restaurant_id = p_restaurant_id AND je.reference_type = 'bank_transaction' AND je.reference_key = ''
      AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
      AND je.entry_date BETWEEN p_start AND p_end AND p.needs_change
  )
  SELECT COALESCE(array_agg(id ORDER BY id) FILTER (WHERE can_post AND NOT closed), '{}'),
         count(*) FILTER (WHERE closed), count(*) FILTER (WHERE NOT can_post AND NOT closed)
    INTO v_open, v_closed, v_blocked
  FROM plan;

  IF p_confirm THEN
    -- Lock all rows of the batch before the first kernel call. A row lock
    -- after the period lock can deadlock (LedgerBrand_LockPerEntry.cfg).
    PERFORM ledger_lock_bank_lines(v_open[1:v_limit]);
    FOREACH v_id IN ARRAY v_open[1:v_limit] LOOP
      IF ledger_repost_segments(v_id, 'The brand settings changed') ->> 'action' = 'replaced' THEN
        v_changed := v_changed + 1;
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'confirm', p_confirm, 'to_change', cardinality(v_open), 'changed', v_changed,
    'remaining', cardinality(v_open) - CASE WHEN p_confirm THEN LEAST(cardinality(v_open), v_limit) ELSE 0 END,
    'closed', v_closed, 'blocked', v_blocked);
END $$;

-- ---------------------------------------------------------------------------
-- 4. Lists for the screens and the connector
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_transaction_segments(p_restaurant_id uuid, p_transaction_ids uuid[])
RETURNS TABLE (transaction_id uuid, account_id uuid, account_name text, segment_id uuid, segment_name text,
               amount numeric, is_user_choice boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT je.reference_id, coa.id, coa.account_name, l.segment_id, s.name,
         abs(sum(l.debit_amount - l.credit_amount)),
         EXISTS (SELECT 1 FROM ledger_segment_choices c
                 WHERE c.transaction_id = je.reference_id AND (c.account_id = coa.id OR c.account_id IS NULL))
  FROM journal_entries je
  JOIN journal_entry_lines l ON l.journal_entry_id = je.id
  JOIN chart_of_accounts coa ON coa.id = l.account_id AND coa.account_type IN ('revenue', 'cogs', 'expense')
  LEFT JOIN ledger_segments s ON s.id = l.segment_id
  WHERE je.restaurant_id = p_restaurant_id AND je.reference_type = 'bank_transaction'
    AND je.reference_id = ANY (p_transaction_ids) AND je.reference_key = ''
    AND je.reversed_by_entry_id IS NULL AND je.reverses_entry_id IS NULL
  GROUP BY je.reference_id, coa.id, l.segment_id, s.name
  ORDER BY je.reference_id, coa.account_name;
END $$;

-- The register items and categories of the last days, with their brand.
CREATE FUNCTION public.get_segment_pos_candidates(
  p_restaurant_id uuid, p_search text DEFAULT NULL, p_days integer DEFAULT 90, p_limit integer DEFAULT 100)
RETURNS TABLE (match_type text, match_value text, label text, pos_category text, sale_count bigint,
               is_set boolean, segment_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  RETURN QUERY
  WITH sales AS (
    SELECT us.item_name AS item, us.pos_category AS cat, count(*) AS n
    FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= current_date - LEAST(GREATEST(p_days, 1), 400)
      AND us.adjustment_type IS NULL AND us.parent_sale_id IS NULL
    GROUP BY us.item_name, us.pos_category
  ), found AS (
    SELECT 'category'::text AS kind, lower(btrim(cat)) AS val, min(btrim(cat)) AS lbl, NULL::text AS cat, sum(n)::bigint AS n
    FROM sales WHERE btrim(cat) <> '' GROUP BY lower(btrim(cat))
    UNION ALL
    SELECT 'item', lower(btrim(item)), min(btrim(item)), min(btrim(sales.cat)), sum(n)::bigint
    FROM sales WHERE btrim(item) <> '' GROUP BY lower(btrim(item))
  )
  SELECT f.kind, f.val, f.lbl, f.cat, f.n, i.id IS NOT NULL, i.segment_id
  FROM found f
  LEFT JOIN ledger_segment_items i ON i.restaurant_id = p_restaurant_id
    AND i.match_type = f.kind AND i.match_value = f.val AND i.pos_system = ''
  WHERE COALESCE(btrim(p_search), '') = '' OR strpos(f.val, lower(btrim(p_search))) > 0
  ORDER BY f.kind, f.n DESC, f.val
  LIMIT LEAST(GREATEST(p_limit, 1), 500);
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('resolve_segment', 'ledger_segment_plan', 'ledger_repost_segments',
               'set_transaction_segment', 'retag_ledger_segments', 'get_transaction_segments', 'get_segment_pos_candidates')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION
  public.set_transaction_segment(uuid, uuid, uuid, boolean),
  public.retag_ledger_segments(uuid, date, date, boolean, integer),
  public.get_transaction_segments(uuid, uuid[]),
  public.get_segment_pos_candidates(uuid, text, integer, integer)
TO authenticated;
