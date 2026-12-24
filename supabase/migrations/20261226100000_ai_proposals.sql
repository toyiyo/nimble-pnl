-- AI proposals for bank lines. Design: docs/accounting/packages/10-ai.md.
-- Model: specs/tla/ledger-ai-proposals/LedgerAiProposals.tla.
--
-- Error codes of this file:
--   LG008 this account needs a person
--   LG009 the proposal is stale

-- ---------------------------------------------------------------------------
-- 1. The accounts that AI and rules cannot use
-- ---------------------------------------------------------------------------

-- A loan payment has principal and interest. A posting of the full amount to the
-- loan account hides the interest, so only the loan screen or a person posts it.
CREATE FUNCTION public.ledger_account_is_loan(p_account_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_used boolean := false;
BEGIN
  IF EXISTS (SELECT 1 FROM chart_of_accounts WHERE id = p_account_id AND account_subtype = 'loan') THEN
    RETURN true;
  END IF;
  -- Package 8 makes this table. Its migrations can run after this one.
  IF to_regclass('public.loans') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.loans WHERE liability_account_id = $1)' INTO v_used USING p_account_id;
  END IF;
  RETURN v_used;
END $$;

CREATE FUNCTION public.ledger_account_needs_person(p_account_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE((
    SELECT coa.account_type = 'equity'
        OR (coa.account_type = 'liability' AND ledger_account_is_loan(coa.id))
        OR COALESCE(coa.account_subtype = 'accumulated_depreciation', false)
        OR EXISTS (
          SELECT 1 FROM ledger_account_roles r
          WHERE r.account_id = coa.id AND r.restaurant_id = coa.restaurant_id
            AND r.role IN ('transfer_clearing', 'opening_balance_equity', 'retained_earnings', 'accumulated_amortization'))
        -- The name is the fallback for a chart with no roles. The seeded chart
        -- gives its clearing accounts the subtype 'cash'. A linked bank account
        -- must always pass, whatever its name is.
        OR (coa.account_type IN ('asset', 'liability')
            AND coa.account_name ~* '(clearing|undeposited|opening balance)'
            AND NOT EXISTS (SELECT 1 FROM connected_banks cb WHERE cb.ledger_account_id = coa.id))
    FROM chart_of_accounts coa WHERE coa.id = p_account_id), false);
$$;

-- The connector and the AI chat ask this before a preview.
CREATE FUNCTION public.account_needs_person(p_restaurant_id uuid, p_account_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  RETURN EXISTS (SELECT 1 FROM chart_of_accounts WHERE id = p_account_id AND restaurant_id = p_restaurant_id)
     AND ledger_account_needs_person(p_account_id);
END $$;

-- The check is on the table, so no function and no direct write goes around it.
CREATE FUNCTION public.ledger_block_automation_line()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_entry journal_entries%ROWTYPE;
BEGIN
  SELECT * INTO v_entry FROM journal_entries WHERE id = NEW.journal_entry_id;
  -- A reversal always passes. Undo must work.
  IF v_entry.entry_source IN ('ai', 'rule') AND v_entry.reverses_entry_id IS NULL
     AND ledger_automation_blocked(v_entry.reference_type, NEW.account_id)
     AND NOT ledger_is_same_posting(v_entry, NEW) THEN
    RAISE EXCEPTION 'A person must pick this account' USING ERRCODE = 'LG008';
  END IF;
  RETURN NEW;
END $$;

-- True when a job posts a line of an entry again, for example with a new brand.
-- The old entry of the same record has the same account and amount, and the same
-- transaction reversed it. This places nothing new.
CREATE FUNCTION public.ledger_is_same_posting(p_entry public.journal_entries, p_line public.journal_entry_lines)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT p_entry.entry_source = 'rule' AND EXISTS (
    SELECT 1 FROM journal_entries old
    JOIN journal_entries reversal ON reversal.id = old.reversed_by_entry_id AND reversal.created_at = now()
    JOIN journal_entry_lines l ON l.journal_entry_id = old.id
    WHERE old.restaurant_id = p_entry.restaurant_id AND old.reference_type = p_entry.reference_type
      AND old.reference_id = p_entry.reference_id AND old.reference_key = p_entry.reference_key
      AND l.account_id = p_line.account_id AND l.debit_amount = COALESCE(p_line.debit_amount, 0)
      AND l.credit_amount = COALESCE(p_line.credit_amount, 0));
$$;

-- An accepted transfer needs the account with the role transfer_clearing.
CREATE FUNCTION public.ledger_automation_blocked(p_reference_type text, p_account_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT ledger_account_needs_person(p_account_id)
     AND NOT (p_reference_type = 'bank_transfer' AND EXISTS (
       SELECT 1 FROM ledger_account_roles WHERE account_id = p_account_id AND role = 'transfer_clearing'));
$$;

CREATE FUNCTION public.ledger_block_automation_entry()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NEW.entry_source IN ('ai', 'rule') AND NEW.reverses_entry_id IS NULL AND EXISTS (
    SELECT 1 FROM journal_entry_lines l
    WHERE l.journal_entry_id = NEW.id AND ledger_automation_blocked(NEW.reference_type, l.account_id)
  ) THEN
    RAISE EXCEPTION 'A person must pick this account' USING ERRCODE = 'LG008';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER journal_entry_lines_block_automation
  BEFORE INSERT OR UPDATE OF account_id, journal_entry_id ON public.journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION public.ledger_block_automation_line();
CREATE TRIGGER journal_entries_block_automation
  BEFORE UPDATE OF entry_source, reverses_entry_id, reference_type ON public.journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.ledger_block_automation_entry();

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------

-- A person undid an automatic posting of this line. Only a person posts it now.
ALTER TABLE public.bank_transactions ADD COLUMN automation_hold boolean NOT NULL DEFAULT false;

CREATE TABLE public.bank_transaction_proposals (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id     uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  transaction_id    uuid NOT NULL REFERENCES public.bank_transactions(id) ON DELETE CASCADE,
  source            text NOT NULL CHECK (source IN ('transfer', 'match', 'rule', 'history', 'ai')),
  action            text NOT NULL CHECK (action IN ('categorize', 'split', 'match', 'transfer', 'ask')),
  account_id        uuid,
  split_lines       jsonb,   -- [{"account_id": uuid, "amount": n}]
  candidate_id      uuid,    -- the open item or the other bank line
  candidate_kind    text,
  rule_id           uuid REFERENCES public.categorization_rules(id) ON DELETE SET NULL,
  confidence        text NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  agree_count       integer NOT NULL DEFAULT 0,
  total_count       integer NOT NULL DEFAULT 0,
  reason            text NOT NULL DEFAULT '',
  similar_ids       uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(similar_ids) <= 3),
  model             text,
  fingerprint       text NOT NULL,
  candidate_fingerprint text,  -- the other bank line of a transfer
  vendor_key        text,
  direction         text NOT NULL CHECK (direction IN ('debit', 'credit')),
  -- pending; posted: accepted, or a rule posted it; agreed: a person picked the
  -- same by hand; corrected: a person picked something else; superseded; undone.
  status            text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'posted', 'agreed', 'corrected', 'superseded', 'undone')),
  chosen_account_id uuid,
  prior             jsonb,   -- the line before the posting, for undo
  journal_entry_id  uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,  -- the entry of the posting
  decided_by        uuid,    -- NULL: a rule posted it with no approval
  decided_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((action = 'categorize') = (account_id IS NOT NULL)),
  CHECK ((action = 'split') = (split_lines IS NOT NULL)),
  CHECK ((action IN ('match', 'transfer')) = (candidate_id IS NOT NULL)),
  FOREIGN KEY (account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id) ON DELETE CASCADE,
  FOREIGN KEY (chosen_account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id) ON DELETE CASCADE
);
-- One live proposal for each line.
CREATE UNIQUE INDEX bank_transaction_proposals_one_live
  ON public.bank_transaction_proposals (transaction_id) WHERE status IN ('pending', 'posted');
CREATE INDEX idx_bank_transaction_proposals_restaurant ON public.bank_transaction_proposals (restaurant_id, status);
CREATE INDEX idx_bank_transaction_proposals_transaction ON public.bank_transaction_proposals (transaction_id);
CREATE INDEX idx_bank_transaction_proposals_account ON public.bank_transaction_proposals (account_id);
CREATE INDEX idx_bank_transaction_proposals_chosen ON public.bank_transaction_proposals (chosen_account_id);
CREATE INDEX idx_bank_transaction_proposals_entry ON public.bank_transaction_proposals (journal_entry_id);
CREATE INDEX idx_bank_transaction_proposals_rule ON public.bank_transaction_proposals (rule_id);
CREATE INDEX idx_bank_transaction_proposals_corrected
  ON public.bank_transaction_proposals (restaurant_id, vendor_key, direction, decided_at DESC) WHERE status = 'corrected';

CREATE TABLE public.categorization_rule_proposals (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id     uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  vendor_key        text NOT NULL,
  direction         text NOT NULL CHECK (direction IN ('debit', 'credit')),
  account_id        uuid NOT NULL,
  connected_bank_id uuid,    -- NULL means each bank account
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'dismissed')),
  rule_id           uuid REFERENCES public.categorization_rules(id) ON DELETE SET NULL,
  decided_by        uuid,
  decided_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (restaurant_id, vendor_key, direction, account_id, connected_bank_id),
  FOREIGN KEY (account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id) ON DELETE CASCADE,
  FOREIGN KEY (connected_bank_id, restaurant_id) REFERENCES public.connected_banks (id, restaurant_id) ON DELETE CASCADE
);
CREATE INDEX idx_categorization_rule_proposals_account ON public.categorization_rule_proposals (account_id);
CREATE INDEX idx_categorization_rule_proposals_bank ON public.categorization_rule_proposals (connected_bank_id);
CREATE INDEX idx_categorization_rule_proposals_rule ON public.categorization_rule_proposals (rule_id);

ALTER TABLE public.bank_transaction_proposals    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categorization_rule_proposals ENABLE ROW LEVEL SECURITY;
-- No write policy: only the functions below write these tables.
CREATE POLICY "Members view bank proposals" ON public.bank_transaction_proposals FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view rule proposals" ON public.categorization_rule_proposals FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
REVOKE ALL ON public.bank_transaction_proposals, public.categorization_rule_proposals FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.bank_transaction_proposals, public.categorization_rule_proposals FROM authenticated;

-- ---------------------------------------------------------------------------
-- 3. Facts about a bank line
-- ---------------------------------------------------------------------------

-- aiVendorKey.ts must give the same result.
CREATE FUNCTION public.bank_vendor_key(p_merchant_name text, p_description text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog' AS $$
  SELECT NULLIF(array_to_string(ARRAY(
    SELECT word
    FROM regexp_split_to_table(
      lower(CASE WHEN p_merchant_name ~ '\S' THEN p_merchant_name ELSE COALESCE(p_description, '') END),
      '[^a-z0-9]+') WITH ORDINALITY AS t(word, position)
    WHERE word <> '' AND word !~ '[0-9]'
    ORDER BY position), ' '), '');
$$;

-- A different value means that a proposal for this line is stale.
CREATE FUNCTION public.bank_txn_fingerprint(p_txn public.bank_transactions)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'pg_catalog' AS $$
  SELECT md5(jsonb_build_array(
    p_txn.amount, p_txn.description, p_txn.merchant_name, extract(epoch FROM p_txn.transaction_date),
    p_txn.connected_bank_id, p_txn.category_id, p_txn.is_categorized, p_txn.is_split,
    p_txn.is_transfer, p_txn.excluded_reason)::text);
$$;

-- True when the line has no final treatment. "Uncategorized" is not final.
CREATE FUNCTION public.bank_txn_is_open(p_txn public.bank_transactions)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT NOT p_txn.is_split AND NOT p_txn.is_transfer AND NOT p_txn.is_reconciled
     AND p_txn.excluded_reason IS NULL AND p_txn.amount <> 0
     AND (NOT p_txn.is_categorized OR p_txn.category_id IS NULL OR EXISTS (
       SELECT 1 FROM chart_of_accounts
       WHERE id = p_txn.category_id AND account_name IN ('Uncategorized Expense', 'Uncategorized Income')));
$$;

-- An account that a proposal can name.
CREATE FUNCTION public.ledger_account_can_be_proposed(p_restaurant_id uuid, p_account_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (
    SELECT 1 FROM chart_of_accounts coa
    WHERE coa.id = p_account_id AND coa.restaurant_id = p_restaurant_id AND coa.is_active
      AND coa.account_name NOT IN ('Uncategorized Expense', 'Uncategorized Income')
      AND NOT ledger_account_needs_person(coa.id)
      AND NOT EXISTS (SELECT 1 FROM connected_banks cb WHERE cb.ledger_account_id = coa.id));
$$;

-- True when a transfer can take the line without the loss of an earlier choice.
CREATE FUNCTION public.bank_txn_is_free(p_txn public.bank_transactions)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bank_txn_is_open(p_txn) AND NOT p_txn.is_categorized
     AND NOT EXISTS (SELECT 1 FROM ledger_bank_line_entries(p_txn.restaurant_id, p_txn.id, p_txn.transfer_pair_id));
$$;

-- The open expenses with the same amount as an open bank line. An exact match has
-- a similar name, or a date in the same 7 days. The AI context and the rule sweep
-- use this one definition. An expense with no category posts nothing, so a person
-- matches it.
CREATE FUNCTION public.bank_open_expense_matches(p_restaurant_id uuid)
RETURNS TABLE (line_id uuid, expense_id uuid, vendor_name text, issue_date date, amount numeric, is_exact boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bt.id, po.id, po.vendor_name, po.issue_date, po.amount,
         COALESCE(abs(d.day - po.issue_date) <= 7
           OR vendor_text_match(po.vendor_name, bt.merchant_name)
           OR vendor_text_match(po.vendor_name, bt.description), false)
  FROM pending_outflows po
  JOIN restaurants r ON r.id = po.restaurant_id
  JOIN bank_transactions bt ON bt.restaurant_id = po.restaurant_id AND bt.amount = -po.amount
   AND bt.transaction_date BETWEEN po.issue_date - interval '32 days' AND po.issue_date + interval '32 days'
  CROSS JOIN LATERAL (SELECT bank_txn_entry_day(bt.transaction_date, r.timezone) AS day) d
  WHERE po.restaurant_id = p_restaurant_id
    AND po.status IN ('pending', 'stale_30', 'stale_60', 'stale_90')
    AND po.linked_bank_transaction_id IS NULL AND po.category_id IS NOT NULL AND po.amount > 0
    AND abs(d.day - po.issue_date) <= 30
    AND bank_txn_is_open(bt)
    AND NOT EXISTS (SELECT 1 FROM pending_outflows linked WHERE linked.linked_bank_transaction_id = bt.id);
$$;

-- ---------------------------------------------------------------------------
-- 4. The bank account and the vendor as rule conditions
-- ---------------------------------------------------------------------------

ALTER TABLE public.categorization_rules
  ADD COLUMN vendor_key text CHECK (vendor_key <> ''),
  ADD COLUMN connected_bank_id uuid,
  ADD CONSTRAINT categorization_rules_connected_bank_fkey
    FOREIGN KEY (connected_bank_id, restaurant_id)
    REFERENCES public.connected_banks (id, restaurant_id) ON DELETE CASCADE,
  DROP CONSTRAINT at_least_one_pattern,
  ADD CONSTRAINT at_least_one_pattern CHECK (
    description_pattern IS NOT NULL OR amount_min IS NOT NULL OR amount_max IS NOT NULL
    OR supplier_id IS NOT NULL OR transaction_type IS NOT NULL OR pos_category IS NOT NULL
    OR item_name_pattern IS NOT NULL OR vendor_key IS NOT NULL OR connected_bank_id IS NOT NULL);
CREATE INDEX idx_categorization_rules_connected_bank
  ON public.categorization_rules (connected_bank_id) WHERE connected_bank_id IS NOT NULL;
COMMENT ON COLUMN public.categorization_rules.vendor_key IS 'Condition: bank_vendor_key of the bank line. NULL means each vendor.';
COMMENT ON COLUMN public.categorization_rules.connected_bank_id IS 'Condition: the bank account of the line. NULL means each account.';

-- The body of 20260703090000 plus two conditions: vendor_key and
-- connected_bank_id. A caller that does not send the bank or the merchant gets
-- no match for a rule that needs it.
CREATE OR REPLACE FUNCTION public.find_matching_rules_for_bank_transaction(p_restaurant_id uuid, p_transaction jsonb)
RETURNS TABLE (rule_id uuid, rule_name text, category_id uuid, priority integer,
               is_split_rule boolean, split_categories jsonb, supplier_id uuid)
LANGUAGE plpgsql STABLE SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  RETURN QUERY
  SELECT cr.id, cr.rule_name, cr.category_id, cr.priority, cr.is_split_rule, cr.split_categories, cr.supplier_id
  FROM categorization_rules cr
  WHERE cr.restaurant_id = p_restaurant_id
    AND cr.is_active = true
    AND (cr.applies_to = 'bank_transactions' OR cr.applies_to = 'both')
    AND (cr.connected_bank_id IS NULL
      OR COALESCE((p_transaction->>'connected_bank_id')::uuid = cr.connected_bank_id, false))
    AND (cr.vendor_key IS NULL
      OR COALESCE(bank_vendor_key(p_transaction->>'merchant_name', p_transaction->>'description') = cr.vendor_key, false))
    -- NULL means "any description".
    AND (cr.description_pattern IS NULL OR (
      CASE cr.description_match_type
        WHEN 'exact'       THEN LOWER(p_transaction->>'description') = LOWER(cr.description_pattern)
        WHEN 'contains'    THEN LOWER(p_transaction->>'description') LIKE '%' || LOWER(cr.description_pattern) || '%'
        WHEN 'starts_with' THEN LOWER(p_transaction->>'description') LIKE LOWER(cr.description_pattern) || '%'
        WHEN 'ends_with'   THEN LOWER(p_transaction->>'description') LIKE '%' || LOWER(cr.description_pattern)
        WHEN 'regex'       THEN (p_transaction->>'description') ~ cr.description_pattern
        ELSE false
      END))
    AND (cr.amount_min IS NULL OR ABS((p_transaction->>'amount')::numeric) >= cr.amount_min)
    AND (cr.amount_max IS NULL OR ABS((p_transaction->>'amount')::numeric) <= cr.amount_max)
    -- A supplier is a condition only when the rule names no description, amount
    -- or vendor. Else the rule assigns the supplier after the match.
    AND (cr.supplier_id IS NULL
      OR cr.description_pattern IS NOT NULL
      OR cr.amount_min IS NOT NULL
      OR cr.amount_max IS NOT NULL
      OR cr.vendor_key IS NOT NULL
      OR COALESCE((p_transaction->>'supplier_id')::uuid = cr.supplier_id, false))
    AND (cr.transaction_type IS NULL
      OR cr.transaction_type = 'any'
      OR (cr.transaction_type = 'debit'  AND (p_transaction->>'amount')::numeric < 0)
      OR (cr.transaction_type = 'credit' AND (p_transaction->>'amount')::numeric > 0))
  ORDER BY cr.priority DESC, cr.created_at ASC
  LIMIT 1;
END $$;

-- All fields of a bank line that a rule can read.
CREATE FUNCTION public.bank_txn_rule_input(p_txn public.bank_transactions)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog' AS $$
  SELECT jsonb_build_object(
    'description', p_txn.description, 'merchant_name', p_txn.merchant_name, 'amount', p_txn.amount,
    'supplier_id', p_txn.supplier_id, 'connected_bank_id', p_txn.connected_bank_id);
$$;

-- The parts of a split rule for one line: [{"account_id": uuid, "amount": n}].
-- NULL when the parts do not add up to the amount.
CREATE FUNCTION public.rule_split_lines(p_split_categories jsonb, p_amount numeric)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN sum(x.amount) = abs(p_amount) AND bool_and(x.amount > 0)
    THEN jsonb_agg(jsonb_build_object('account_id', x.category_id, 'amount', x.amount)) END
  FROM jsonb_to_recordset(ledger_rule_parts(p_amount, p_split_categories)) AS x(category_id uuid, amount numeric);
$$;

-- ---------------------------------------------------------------------------
-- 5. The context for the AI
-- ---------------------------------------------------------------------------

-- {"accounts": [...], "lines": [...]} for aiPipeline.ts. The history holds
-- totals, so its size does not grow with the number of past lines.
CREATE FUNCTION public.get_ai_categorization_context(p_restaurant_id uuid, p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_timezone text;
  v_accounts jsonb;
  v_lines    jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  SELECT timezone INTO v_timezone FROM restaurants WHERE id = p_restaurant_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', coa.id, 'code', coa.account_code, 'name', coa.account_name, 'type', coa.account_type,
      'description', coa.description, 'brand', (SELECT name FROM ledger_segments WHERE id = coa.default_segment_id),
      'needsPerson', ledger_account_needs_person(coa.id),
      'isLoan', coa.account_type = 'liability' AND ledger_account_is_loan(coa.id),
      'isBank', EXISTS (SELECT 1 FROM connected_banks cb WHERE cb.ledger_account_id = coa.id))
    ORDER BY coa.account_code), '[]')
    INTO v_accounts
  FROM chart_of_accounts coa
  WHERE coa.restaurant_id = p_restaurant_id AND coa.is_active
    AND coa.account_name NOT IN ('Uncategorized Expense', 'Uncategorized Income');

  WITH open_line AS MATERIALIZED (
    SELECT bt AS txn, bt.id, bt.transaction_date, bank_vendor_key(bt.merchant_name, bt.description) AS vendor_key,
           bt.amount > 0 AS money_in
    FROM bank_transactions bt
    WHERE bt.restaurant_id = p_restaurant_id AND NOT bt.automation_hold
      -- Plain conditions first: most lines are final, and the function call is slow.
      AND (NOT bt.is_categorized OR bt.category_id IS NULL OR bt.category_id IN (
        SELECT id FROM chart_of_accounts
        WHERE restaurant_id = p_restaurant_id AND account_name IN ('Uncategorized Expense', 'Uncategorized Income')))
      AND NOT bt.is_split AND NOT bt.is_transfer AND bt.excluded_reason IS NULL
      AND bank_txn_is_open(bt)
      AND NOT EXISTS (
        SELECT 1 FROM bank_transaction_proposals p
        WHERE p.transaction_id = bt.id AND p.status = 'pending' AND p.fingerprint = bank_txn_fingerprint(bt))
    ORDER BY bt.transaction_date DESC, bt.id
    LIMIT greatest(1, least(p_limit, 100))
  ), pair AS MATERIALIZED (
    -- Package 4 gives the best pair for each line. Each pair serves two lines.
    SELECT outflow_id, inflow_id, outflow_bank, inflow_bank, outflow_date, inflow_date, amount, other_choices = 0 AS is_exact
    FROM suggest_bank_transfers(p_restaurant_id, 1000)
  ), transfer AS (
    SELECT outflow_id AS line_id, jsonb_build_object('id', inflow_id, 'amount', amount, 'date', inflow_date,
                                                     'bankName', inflow_bank, 'exact', is_exact) AS other FROM pair
    UNION ALL
    SELECT inflow_id, jsonb_build_object('id', outflow_id, 'amount', -amount, 'date', outflow_date,
                                         'bankName', outflow_bank, 'exact', is_exact) FROM pair
  ), item AS (
    SELECT line_id, jsonb_agg(jsonb_build_object(
        'id', expense_id, 'kind', 'pending_outflow', 'amount', m.amount, 'date', issue_date,
        'name', vendor_name, 'exact', is_exact) ORDER BY is_exact DESC, issue_date DESC, expense_id) AS items
    FROM bank_open_expense_matches(p_restaurant_id) m GROUP BY line_id
  ), past AS MATERIALIZED (
    SELECT v.vendor_key, v.money_in, h.id, h.description, h.amount, h.connected_bank_id,
           bank_txn_entry_day(h.transaction_date, v_timezone) AS day,
           CASE WHEN h.is_transfer THEN 'transfer'
                WHEN h.is_split THEN (
                  SELECT 'split:' || string_agg(DISTINCT s.category_id::text, '+' ORDER BY s.category_id::text)
                  FROM bank_transaction_splits s WHERE s.transaction_id = h.id)
                ELSE 'account:' || h.category_id END AS treatment
    FROM (SELECT DISTINCT vendor_key, money_in FROM open_line WHERE vendor_key IS NOT NULL) v
    JOIN bank_transactions h
      ON h.restaurant_id = p_restaurant_id
     AND bank_vendor_key(h.merchant_name, h.description) = v.vendor_key
     AND h.is_categorized AND (h.amount > 0) = v.money_in AND h.amount <> 0
    LEFT JOIN chart_of_accounts coa ON coa.id = h.category_id
    WHERE h.excluded_reason IS NULL
      AND COALESCE(coa.account_name, '') NOT IN ('Uncategorized Expense', 'Uncategorized Income')
      -- A rule posted this line and no person approved it.
      AND NOT EXISTS (SELECT 1 FROM bank_transaction_proposals p
                      WHERE p.transaction_id = h.id AND p.status = 'posted' AND p.decided_by IS NULL)
  ), history AS (
    SELECT vendor_key, money_in, jsonb_agg(jsonb_build_object(
        'treatment', treatment, 'bankId', connected_bank_id, 'count', lines,
        'lastDate', last_day, 'minAmount', min_amount, 'maxAmount', max_amount) ORDER BY lines DESC) AS groups
    FROM (SELECT vendor_key, money_in, treatment, connected_bank_id, count(*) AS lines, max(day) AS last_day,
                 min(abs(amount)) AS min_amount, max(abs(amount)) AS max_amount
          FROM past WHERE treatment IS NOT NULL GROUP BY 1, 2, 3, 4) g
    GROUP BY 1, 2
  ), latest AS (
    SELECT vendor_key, money_in, jsonb_agg(jsonb_build_object(
        'id', id, 'date', day, 'amount', amount, 'description', description, 'treatment', treatment) ORDER BY rank) AS lines
    FROM (SELECT *, row_number() OVER (PARTITION BY vendor_key, money_in ORDER BY day DESC, id) AS rank
          FROM past WHERE treatment IS NOT NULL) r
    WHERE rank <= 3 GROUP BY 1, 2
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', o.id, 'date', bank_txn_entry_day(o.transaction_date, v_timezone), 'amount', (o.txn).amount,
      'description', (o.txn).description, 'merchantName', (o.txn).merchant_name,
      'bankId', cb.id, 'bankName', concat_ws(' ', cb.institution_name, cb.account_mask),
      -- A line has a brand only when the user chose one.
      'brand', (SELECT s.name FROM ledger_segment_choices ch JOIN ledger_segments s ON s.id = ch.segment_id
                WHERE ch.transaction_id = o.id AND ch.account_id IS NULL),
      'transfers', COALESCE((SELECT jsonb_agg(t.other) FROM transfer t WHERE t.line_id = o.id), '[]'),
      'openItems', COALESCE((SELECT item.items FROM item WHERE item.line_id = o.id), '[]'),
      'rule', (
        SELECT jsonb_build_object('id', m.rule_id, 'name', m.rule_name, 'accountId', m.category_id, 'splitLines', (
            SELECT jsonb_agg(jsonb_build_object('accountId', s->'account_id', 'amount', s->'amount'))
            FROM jsonb_array_elements(sl.lines) s))
        FROM find_matching_rules_for_bank_transaction(p_restaurant_id, bank_txn_rule_input(o.txn)) m
        CROSS JOIN LATERAL (SELECT CASE WHEN m.is_split_rule
          THEN rule_split_lines(m.split_categories, (o.txn).amount) END AS lines) sl
        WHERE NOT m.is_split_rule OR sl.lines IS NOT NULL),
      'history', jsonb_build_object('groups', COALESCE(h.groups, '[]'), 'similar', COALESCE(l.lines, '[]')),
      'fingerprint', bank_txn_fingerprint(o.txn))
    ORDER BY o.transaction_date DESC, o.id), '[]')
    INTO v_lines
  FROM open_line o
  JOIN connected_banks cb ON cb.id = (o.txn).connected_bank_id
  LEFT JOIN history h ON h.vendor_key = o.vendor_key AND h.money_in = o.money_in
  LEFT JOIN latest l ON l.vendor_key = o.vendor_key AND l.money_in = o.money_in;

  RETURN jsonb_build_object('accounts', v_accounts, 'lines', v_lines);
END $$;

-- ---------------------------------------------------------------------------
-- 6. Save, accept and undo a proposal
-- ---------------------------------------------------------------------------

-- Returns the number of saved proposals. It does not save a proposal that
-- breaks a rule or that is for an old version of the line. Writes no entry.
CREATE FUNCTION public.save_bank_proposals(p_restaurant_id uuid, p_proposals jsonb, p_model text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_json  jsonb;
  v_item  record;
  v_txn   bank_transactions%ROWTYPE;
  v_other text;  -- the fingerprint of the other line of a transfer
  v_ok    boolean;
  v_count integer := 0;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  FOR v_json IN
    SELECT DISTINCT ON (x->>'transaction_id') x FROM jsonb_array_elements(p_proposals) x
    ORDER BY x->>'transaction_id'
  LOOP
    -- One bad line must not stop the others.
    BEGIN
      SELECT * INTO v_item FROM jsonb_to_record(v_json) AS x(
        transaction_id uuid, source text, action text, account_id uuid, split_lines jsonb, candidate_id uuid,
        candidate_kind text, rule_id uuid, confidence text, agree integer, total integer, reason text,
        similar_ids uuid[], fingerprint text);
      SELECT * INTO v_txn FROM bank_transactions
      WHERE id = v_item.transaction_id AND restaurant_id = p_restaurant_id FOR UPDATE;
      CONTINUE WHEN v_txn.id IS NULL OR v_txn.automation_hold OR NOT bank_txn_is_open(v_txn)
        OR v_item.fingerprint IS DISTINCT FROM bank_txn_fingerprint(v_txn);

      SELECT bank_txn_fingerprint(other) INTO v_other FROM bank_transactions other
      WHERE v_item.action = 'transfer' AND other.id = v_item.candidate_id AND other.restaurant_id = p_restaurant_id
        AND other.amount = -v_txn.amount AND bank_txn_is_free(other);
      v_ok := CASE v_item.action
        WHEN 'categorize' THEN ledger_account_can_be_proposed(p_restaurant_id, v_item.account_id)
        WHEN 'split' THEN (
          SELECT count(*) >= 2 AND sum(s.amount) = abs(v_txn.amount) AND bool_and(COALESCE(s.amount, 0) > 0)
             AND bool_and(ledger_account_can_be_proposed(p_restaurant_id, s.account_id))
          FROM jsonb_to_recordset(v_item.split_lines) AS s(account_id uuid, amount numeric))
        WHEN 'match' THEN v_item.candidate_kind = 'pending_outflow' AND EXISTS (
          SELECT 1 FROM pending_outflows po
          WHERE po.id = v_item.candidate_id AND po.restaurant_id = p_restaurant_id
            -- With no category the match posts nothing, so a person does it.
            AND po.linked_bank_transaction_id IS NULL AND po.category_id IS NOT NULL AND po.amount = -v_txn.amount)
        WHEN 'transfer' THEN v_other IS NOT NULL AND bank_txn_is_free(v_txn)
        WHEN 'ask' THEN true
        ELSE false END;
      CONTINUE WHEN v_ok IS NOT TRUE;

      -- The line is open, so a live 'posted' proposal has no posting now. The next
      -- insert would raise a duplicate key error.
      UPDATE bank_transaction_proposals
      SET status = CASE status WHEN 'posted' THEN 'undone' ELSE 'superseded' END, decided_at = now()
      WHERE transaction_id = v_txn.id AND status IN ('pending', 'posted');
      INSERT INTO bank_transaction_proposals (
        restaurant_id, transaction_id, source, action, account_id, split_lines, candidate_id, candidate_kind, rule_id,
        confidence, agree_count, total_count, reason, similar_ids, model, fingerprint, candidate_fingerprint, vendor_key, direction)
      VALUES (
        p_restaurant_id, v_txn.id, v_item.source, v_item.action,
        CASE WHEN v_item.action = 'categorize' THEN v_item.account_id END,
        CASE WHEN v_item.action = 'split' THEN v_item.split_lines END,
        CASE WHEN v_item.action IN ('match', 'transfer') THEN v_item.candidate_id END, v_item.candidate_kind,
        (SELECT id FROM categorization_rules WHERE id = v_item.rule_id AND restaurant_id = p_restaurant_id),
        v_item.confidence, COALESCE(v_item.agree, 0), COALESCE(v_item.total, 0), left(COALESCE(v_item.reason, ''), 300),
        ARRAY(SELECT id FROM bank_transactions WHERE id = ANY (v_item.similar_ids) AND restaurant_id = p_restaurant_id LIMIT 3),
        p_model, v_item.fingerprint, v_other, bank_vendor_key(v_txn.merchant_name, v_txn.description),
        CASE WHEN v_txn.amount > 0 THEN 'credit' ELSE 'debit' END);

      -- The transaction list reads these columns.
      UPDATE bank_transactions
      SET suggested_category_id = CASE WHEN v_item.action = 'categorize' THEN v_item.account_id END,
          ai_confidence = v_item.confidence, ai_reasoning = left(v_item.reason, 300)
      WHERE id = v_txn.id;
      v_count := v_count + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'The proposal for the line % was not saved: %', v_json->>'transaction_id', SQLERRM;
    END;
  END LOOP;
  RETURN v_count;
END $$;

-- The fields of a bank line that a posting changes.
CREATE FUNCTION public.bank_txn_state(p_txn public.bank_transactions)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog' AS $$
  SELECT jsonb_build_object(
    'category_id', p_txn.category_id, 'is_categorized', p_txn.is_categorized, 'is_split', p_txn.is_split,
    'supplier_id', p_txn.supplier_id, 'notes', p_txn.notes);
$$;

-- Keep the entry of a posting. A proposal with no entry must not be live: it
-- blocks each later proposal for the line.
CREATE FUNCTION public.record_proposal_entry(p_proposal_id uuid, p_entry_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_entry_id IS NULL THEN
    RAISE EXCEPTION 'The suggestion made no journal entry. Place this transaction by hand' USING ERRCODE = 'LG009';
  END IF;
  UPDATE bank_transaction_proposals SET journal_entry_id = p_entry_id WHERE id = p_proposal_id;
END $$;

-- True while the ledger still has the posting of the proposal: the stored entry,
-- or a new entry with the same accounts and amounts (a brand change, a bank
-- repair). False when a person posted something else on one of the lines.
CREATE FUNCTION public.proposal_posting_is_active(
  p_proposal public.bank_transaction_proposals, p_txn public.bank_transactions)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_active uuid[];
  v_type   text;
BEGIN
  SELECT array_agg(e.entry_id), min(e.reference_type) INTO v_active, v_type
  FROM ledger_bank_line_entries(p_txn.restaurant_id, p_txn.id, p_txn.transfer_pair_id) e;
  IF p_proposal.journal_entry_id IS NULL OR cardinality(v_active) IS DISTINCT FROM 1 THEN
    RETURN false;
  END IF;
  IF p_proposal.action = 'transfer' THEN
    RETURN v_type = 'bank_transfer' AND EXISTS (
      SELECT 1 FROM bank_transactions other
      WHERE other.id = p_proposal.candidate_id AND other.id = p_txn.transfer_pair_id
        AND other.transfer_pair_id = p_txn.id AND other.is_transfer);
  END IF;
  RETURN v_active[1] = p_proposal.journal_entry_id OR NOT EXISTS (
    WITH part AS (
      -- Ignore the bank side: a repair can move it to a different bank account.
      SELECT l.journal_entry_id AS entry, l.account_id, l.debit_amount, l.credit_amount
      FROM journal_entry_lines l
      WHERE l.journal_entry_id IN (v_active[1], p_proposal.journal_entry_id)
        AND NOT (l.debit_amount = greatest(p_txn.amount, 0) AND l.credit_amount = greatest(-p_txn.amount, 0))
    ), old AS (
      SELECT account_id, debit_amount, credit_amount FROM part WHERE entry = p_proposal.journal_entry_id
    ), new AS (
      SELECT account_id, debit_amount, credit_amount FROM part WHERE entry = v_active[1]
    )
    (TABLE old EXCEPT ALL TABLE new) UNION ALL (TABLE new EXCEPT ALL TABLE old));
END $$;

-- Post a proposal of the kind categorize or split. The caller holds the row
-- lock, did the checks, and set the status. The source is a constant of the caller.
CREATE FUNCTION public.post_bank_proposal(
  p_proposal public.bank_transaction_proposals, p_description text DEFAULT NULL, p_skip_rebuild boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_source text := CASE WHEN p_proposal.source = 'rule' THEN 'rule' ELSE 'ai' END;
  v_entry  uuid;
BEGIN
  IF p_proposal.action = 'split' THEN
    v_entry := ledger_set_bank_split(p_proposal.transaction_id, (
      SELECT jsonb_agg(jsonb_build_object('category_id', s.account_id, 'amount', s.amount, 'description', ''))
      FROM jsonb_to_recordset(p_proposal.split_lines) AS s(account_id uuid, amount numeric)),
      v_source, p_skip_rebuild, p_proposal.rule_id);
  ELSE
    v_entry := (ledger_set_bank_category(p_proposal.transaction_id, p_proposal.account_id, p_description,
      v_source, p_skip_rebuild, p_proposal.rule_id)->>'journal_entry_id')::uuid;
  END IF;
  -- The supplier of the transaction wins. The rule fills an empty one.
  UPDATE bank_transactions bt SET supplier_id = r.supplier_id
  FROM categorization_rules r
  WHERE bt.id = p_proposal.transaction_id AND r.id = p_proposal.rule_id
    AND bt.supplier_id IS NULL AND r.supplier_id IS NOT NULL;
  PERFORM record_proposal_entry(p_proposal.id, v_entry);
  RETURN v_entry;
END $$;

-- True when the split rows of the line are the parts of the proposal.
CREATE FUNCTION public.bank_splits_match(p_transaction_id uuid, p_split_lines jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH actual AS (
    SELECT category_id, amount FROM bank_transaction_splits WHERE transaction_id = p_transaction_id
  ), proposed AS (
    SELECT account_id, amount::numeric(15,2) FROM jsonb_to_recordset(p_split_lines) AS x(account_id uuid, amount numeric)
  )
  SELECT NOT EXISTS ((TABLE actual EXCEPT ALL TABLE proposed) UNION ALL (TABLE proposed EXCEPT ALL TABLE actual));
$$;

-- A proposal that does not exist has the restaurant NULL. It gets the answer of
-- a different restaurant, so the answer does not tell which ids exist.
CREATE FUNCTION public.assert_proposal_access(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: you cannot change the books of this restaurant' USING ERRCODE = '42501';
  END IF;
  PERFORM ledger_assert_access(p_restaurant_id);
END $$;

-- Take the locks of package 4 in its order: the transfer lock or the expense
-- comes before the bank line.
CREATE FUNCTION public.lock_proposal_partner(p_proposal public.bank_transaction_proposals)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_proposal.action = 'transfer' THEN
    PERFORM ledger_lock_transfers(p_proposal.restaurant_id);
    PERFORM ledger_lock_bank_lines(ARRAY[p_proposal.transaction_id, p_proposal.candidate_id]);
  ELSIF p_proposal.action = 'match' THEN
    PERFORM 1 FROM pending_outflows WHERE id = p_proposal.candidate_id FOR UPDATE;
  END IF;
END $$;

-- The user accepts what the screen shows. There is no account argument: a
-- person who wants a different account picks it, and that entry is their own.
CREATE FUNCTION public.accept_bank_proposal(p_proposal_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_proposal bank_transaction_proposals%ROWTYPE;
  v_txn      bank_transactions%ROWTYPE;
  v_match    jsonb;
  v_entry    uuid;
BEGIN
  SELECT * INTO v_proposal FROM bank_transaction_proposals WHERE id = p_proposal_id;
  PERFORM assert_proposal_access(v_proposal.restaurant_id);
  PERFORM lock_proposal_partner(v_proposal);

  SELECT * INTO v_txn FROM bank_transactions WHERE id = v_proposal.transaction_id FOR UPDATE;
  -- Read the proposal again: the lock can wait for a different user.
  SELECT * INTO v_proposal FROM bank_transaction_proposals WHERE id = p_proposal_id FOR UPDATE;
  IF v_txn.id IS NULL OR v_proposal.status <> 'pending' OR NOT bank_txn_is_open(v_txn)
     OR v_proposal.fingerprint <> bank_txn_fingerprint(v_txn) THEN
    RAISE EXCEPTION 'This transaction changed after the suggestion. Refresh the list' USING ERRCODE = 'LG009';
  END IF;
  -- A transfer replaces the entry of each line, so both lines must have none.
  IF v_proposal.action = 'transfer' AND NOT (bank_txn_is_free(v_txn) AND EXISTS (
    SELECT 1 FROM bank_transactions other
    WHERE other.id = v_proposal.candidate_id AND bank_txn_is_free(other)
      AND bank_txn_fingerprint(other) = v_proposal.candidate_fingerprint)) THEN
    RAISE EXCEPTION 'The other side of this transfer changed after the suggestion. Refresh the list' USING ERRCODE = 'LG009';
  END IF;
  IF v_proposal.action = 'ask' THEN
    RAISE EXCEPTION 'This transaction needs your choice of an account' USING ERRCODE = 'LG008';
  END IF;
  -- The match posts the category of the expense with the source 'user', so the
  -- trigger does not see that AI proposed it.
  IF v_proposal.action = 'match' AND EXISTS (
    SELECT 1 FROM pending_outflows WHERE id = v_proposal.candidate_id AND ledger_account_needs_person(category_id)) THEN
    RAISE EXCEPTION 'A person must pick this account. Match the expense by hand' USING ERRCODE = 'LG008';
  END IF;

  UPDATE bank_transaction_proposals
  SET status = 'posted', prior = bank_txn_state(v_txn), decided_by = auth.uid(), decided_at = now()
  WHERE id = p_proposal_id;
  IF v_proposal.action = 'transfer' THEN
    v_entry := (accept_bank_transfer(v_txn.id, v_proposal.candidate_id)->>'journal_entry_id')::uuid;
    PERFORM record_proposal_entry(p_proposal_id, v_entry);
  ELSIF v_proposal.action = 'match' THEN
    v_match := confirm_pending_outflow_match(v_proposal.candidate_id, v_txn.id);
    -- An error returns the proposal to pending. The expense changed after it.
    IF v_match->>'action' = 'amount_differs' THEN
      RAISE EXCEPTION 'The expense is % and the bank line is %. Match them by hand',
        v_match->>'expense_amount', v_match->>'bank_amount' USING ERRCODE = 'LG009';
    ELSIF (v_match->>'categorized')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'The expense has no category. Match it by hand' USING ERRCODE = 'LG009';
    END IF;
    SELECT entry_id INTO v_entry FROM ledger_bank_line_entries(v_proposal.restaurant_id, v_txn.id) LIMIT 1;
    PERFORM record_proposal_entry(p_proposal_id, v_entry);
  ELSE
    v_entry := post_bank_proposal(v_proposal);
  END IF;
  PERFORM log_ledger_event(v_proposal.restaurant_id, 'proposal_accepted', 'bank_transaction', v_txn.id,
    NULL, jsonb_build_object('proposal_id', p_proposal_id, 'journal_entry_id', v_entry),
    v_proposal.reason, CASE WHEN v_proposal.source = 'rule' THEN 'rule' ELSE 'ai' END);
  RETURN jsonb_build_object('success', true, 'transaction_id', v_txn.id, 'journal_entry_id', v_entry);
END $$;

-- Undo a posting of AI or of a rule. The line and the ledger go back to the
-- state before. The hold stops the rules, so the line waits for a person.
CREATE FUNCTION public.undo_bank_automation(p_proposal_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_proposal bank_transaction_proposals%ROWTYPE;
  v_txn      bank_transactions%ROWTYPE;
  v_prior    uuid;
BEGIN
  SELECT * INTO v_proposal FROM bank_transaction_proposals WHERE id = p_proposal_id;
  PERFORM assert_proposal_access(v_proposal.restaurant_id);
  PERFORM lock_proposal_partner(v_proposal);

  SELECT * INTO v_txn FROM bank_transactions WHERE id = v_proposal.transaction_id FOR UPDATE;
  SELECT * INTO v_proposal FROM bank_transaction_proposals WHERE id = p_proposal_id FOR UPDATE;
  -- The status alone is not sufficient: a loan payment or a split can keep it. A
  -- change of the split parts does not always change the entry, so compare both.
  IF v_txn.id IS NULL OR v_proposal.status <> 'posted' OR NOT proposal_posting_is_active(v_proposal, v_txn)
     OR (v_proposal.action = 'split' AND NOT bank_splits_match(v_txn.id, v_proposal.split_lines)) THEN
    RAISE EXCEPTION 'This transaction changed after the posting. Refresh the list' USING ERRCODE = 'LG009';
  END IF;
  IF v_txn.is_reconciled THEN
    RAISE EXCEPTION 'This transaction is reconciled. Unreconcile it, then undo the posting' USING ERRCODE = 'LG006';
  END IF;

  UPDATE bank_transaction_proposals SET status = 'undone', decided_by = auth.uid(), decided_at = now()
  WHERE id = p_proposal_id;
  v_prior := (v_proposal.prior->>'category_id')::uuid;
  BEGIN
    IF v_proposal.action = 'transfer' THEN
      -- The trigger bank_transactions_hold sets the hold on both lines.
      PERFORM undo_bank_transfer(v_txn.id, 'Undo of an accepted suggestion');
    ELSE
      IF v_proposal.action = 'match' AND EXISTS (
        SELECT 1 FROM pending_outflows WHERE id = v_proposal.candidate_id AND linked_bank_transaction_id = v_txn.id) THEN
        PERFORM unlink_pending_outflow(v_proposal.candidate_id);
      END IF;
      PERFORM reverse_bank_transaction_entries(v_txn.id, 'Undo of an automatic posting', 'user');
    END IF;
    -- The line was in "Uncategorized" before, and that also has an entry.
    IF v_prior IS NOT NULL AND (v_proposal.prior->>'is_categorized')::boolean THEN
      PERFORM ledger_set_bank_category(v_txn.id, v_prior, NULL, 'user', false);
    END IF;
  EXCEPTION WHEN SQLSTATE 'LG002' THEN
    RAISE EXCEPTION 'This month is closed. Reopen the month, then undo the posting' USING ERRCODE = 'LG002';
  END;

  DELETE FROM bank_transaction_splits WHERE transaction_id = v_txn.id AND v_txn.is_split;
  UPDATE bank_transactions
  SET category_id = v_prior,
      is_categorized = (v_proposal.prior->>'is_categorized')::boolean,
      is_split = (v_proposal.prior->>'is_split')::boolean,
      -- Restore only what the posting wrote. A person can change these later.
      supplier_id = CASE WHEN EXISTS (
          SELECT 1 FROM categorization_rules WHERE id = v_proposal.rule_id AND supplier_id = v_txn.supplier_id)
        THEN (v_proposal.prior->>'supplier_id')::uuid ELSE supplier_id END,
      notes = CASE WHEN notes LIKE 'Auto-categorized by rule: %'
          -- A match adds the notes of the expense.
          OR (v_proposal.action = 'match' AND notes = (
            SELECT concat_ws(E'\n\n', v_proposal.prior->>'notes', po.notes) FROM pending_outflows po WHERE po.id = v_proposal.candidate_id))
        THEN v_proposal.prior->>'notes' ELSE notes END,
      suggested_category_id = NULL, ai_confidence = NULL, ai_reasoning = NULL,
      automation_hold = true, updated_at = now()
  WHERE id = v_txn.id;
  PERFORM log_ledger_event(v_proposal.restaurant_id, 'automation_undone', 'bank_transaction', v_txn.id,
    NULL, jsonb_build_object('proposal_id', p_proposal_id), NULL, 'user');
  RETURN jsonb_build_object('success', true, 'transaction_id', v_txn.id);
END $$;

-- ---------------------------------------------------------------------------
-- 7. A choice of a person closes the proposal. Two equal corrections propose a rule.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.propose_rule_from_corrections(p_proposal_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_new  bank_transaction_proposals%ROWTYPE;
  v_last uuid[];
  v_banks uuid[];
  v_bank uuid;
BEGIN
  SELECT * INTO v_new FROM bank_transaction_proposals WHERE id = p_proposal_id;
  IF v_new.vendor_key IS NULL OR v_new.chosen_account_id IS NULL
     OR NOT ledger_account_can_be_proposed(v_new.restaurant_id, v_new.chosen_account_id) THEN
    RETURN;
  END IF;

  -- The two latest corrections of this vendor, on two different lines.
  SELECT array_agg(chosen_account_id), array_agg(DISTINCT connected_bank_id) INTO v_last, v_banks
  FROM (
    SELECT line.chosen_account_id, line.connected_bank_id
    FROM (
      SELECT DISTINCT ON (p.transaction_id) p.chosen_account_id, p.decided_at, bt.connected_bank_id
      FROM bank_transaction_proposals p JOIN bank_transactions bt ON bt.id = p.transaction_id
      WHERE p.restaurant_id = v_new.restaurant_id AND p.vendor_key = v_new.vendor_key
        AND p.direction = v_new.direction AND p.status = 'corrected'
      ORDER BY p.transaction_id, p.decided_at DESC) line
    ORDER BY line.decided_at DESC
    LIMIT 2) c;
  IF cardinality(v_last) < 2 OR v_last[1] IS DISTINCT FROM v_last[2] THEN
    RETURN;
  END IF;

  -- The rule needs the bank account when the vendor has a different account on
  -- a different bank account.
  IF cardinality(v_banks) = 1 AND EXISTS (
    SELECT 1 FROM bank_transactions h
    WHERE h.restaurant_id = v_new.restaurant_id AND h.is_categorized
      AND bank_vendor_key(h.merchant_name, h.description) = v_new.vendor_key
      AND (h.amount > 0) = (v_new.direction = 'credit')
      AND h.connected_bank_id <> v_banks[1] AND h.category_id <> v_new.chosen_account_id
  ) THEN
    v_bank := v_banks[1];
  END IF;

  IF EXISTS (
    SELECT 1 FROM bank_transactions bt
    CROSS JOIN LATERAL find_matching_rules_for_bank_transaction(v_new.restaurant_id, bank_txn_rule_input(bt)) m
    WHERE bt.id = v_new.transaction_id AND m.category_id = v_new.chosen_account_id
  ) THEN
    RETURN;  -- A rule for this already exists.
  END IF;
  INSERT INTO categorization_rule_proposals (restaurant_id, vendor_key, direction, account_id, connected_bank_id)
  VALUES (v_new.restaurant_id, v_new.vendor_key, v_new.direction, v_new.chosen_account_id, v_bank)
  ON CONFLICT DO NOTHING;  -- A dismissed proposal stays dismissed.
END $$;

-- accept, undo and the rule sweep change the status before they change the
-- line, so this trigger sees only the changes of other writers.
CREATE FUNCTION public.settle_bank_proposal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_proposal bank_transaction_proposals%ROWTYPE;
  v_same     boolean;
  v_status   text;
BEGIN
  SELECT * INTO v_proposal FROM bank_transaction_proposals
  WHERE transaction_id = NEW.id AND status IN ('pending', 'posted') FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_same := CASE v_proposal.action
    WHEN 'categorize' THEN NOT NEW.is_split AND NOT NEW.is_transfer AND NEW.category_id IS NOT DISTINCT FROM v_proposal.account_id
    WHEN 'split' THEN NEW.is_split AND bank_splits_match(NEW.id, v_proposal.split_lines)
    WHEN 'transfer' THEN NEW.is_transfer
    WHEN 'match' THEN NOT NEW.is_split AND NOT NEW.is_transfer AND NEW.category_id IS NOT DISTINCT FROM (
      SELECT category_id FROM pending_outflows WHERE id = v_proposal.candidate_id)
    ELSE false END AND NEW.is_categorized AND NEW.excluded_reason IS NULL;

  IF bank_txn_is_open(NEW) THEN
    IF v_proposal.status = 'pending' THEN
      RETURN NULL;
    END IF;
    v_status := 'undone';
  ELSIF v_same THEN
    IF v_proposal.status = 'posted' THEN
      RETURN NULL;
    END IF;
    v_status := 'agreed';
  ELSIF auth.uid() IS NULL OR (NEW.is_transfer AND NOT NEW.is_categorized) THEN
    v_status := 'superseded';  -- A job changed the line, or it waits for its other side.
  ELSE
    v_status := 'corrected';
  END IF;

  UPDATE bank_transaction_proposals
  SET status = v_status, decided_by = auth.uid(), decided_at = clock_timestamp(),
      chosen_account_id = CASE WHEN v_status = 'corrected' AND NOT NEW.is_split AND NOT NEW.is_transfer
                                AND NEW.excluded_reason IS NULL THEN NEW.category_id END
  WHERE id = v_proposal.id;
  IF v_status = 'corrected' THEN
    PERFORM propose_rule_from_corrections(v_proposal.id);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER bank_transactions_settle_proposal
  AFTER UPDATE OF category_id, is_categorized, is_split, is_transfer, excluded_reason ON public.bank_transactions
  FOR EACH ROW
  WHEN ((OLD.category_id, OLD.is_categorized, OLD.is_split, OLD.is_transfer, OLD.excluded_reason)
        IS DISTINCT FROM (NEW.category_id, NEW.is_categorized, NEW.is_split, NEW.is_transfer, NEW.excluded_reason))
  EXECUTE FUNCTION public.settle_bank_proposal();

-- A person who clears a line does not want the same posting again. The hold does
-- not depend on a proposal. The check for a transfer is a job, also when a user
-- starts it, so it sets no hold.
CREATE FUNCTION public.hold_cleared_bank_line()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  -- Package 4 adds the column transfer_check_pending. to_jsonb also works before that.
  NEW.automation_hold := NEW.automation_hold OR OLD.is_categorized OR OLD.is_split
    OR (to_jsonb(OLD)->>'transfer_check_pending')::boolean IS NOT TRUE;
  RETURN NEW;
END $$;

CREATE TRIGGER bank_transactions_hold
  BEFORE UPDATE OF is_categorized, is_split, is_transfer ON public.bank_transactions
  FOR EACH ROW
  WHEN (auth.uid() IS NOT NULL
    AND (OLD.is_categorized OR OLD.is_split OR OLD.is_transfer)
    AND NOT (NEW.is_categorized OR NEW.is_split OR NEW.is_transfer)
    AND NEW.excluded_reason IS NULL)
  EXECUTE FUNCTION public.hold_cleared_bank_line();

-- The rules table permits a write only by an owner or a manager. These
-- functions go around its policy, so they check the same roles.
CREATE FUNCTION public.assert_rule_editor(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM assert_proposal_access(p_restaurant_id);
  IF auth.uid() IS NOT NULL AND NOT user_has_role(p_restaurant_id, ARRAY['owner', 'manager']) THEN
    RAISE EXCEPTION 'Only an owner or a manager can change rules' USING ERRCODE = '42501';
  END IF;
END $$;

CREATE FUNCTION public.accept_rule_proposal(p_rule_proposal_id uuid, p_auto_apply boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_proposal categorization_rule_proposals%ROWTYPE;
  v_rule     uuid;
BEGIN
  SELECT * INTO v_proposal FROM categorization_rule_proposals WHERE id = p_rule_proposal_id;
  PERFORM assert_rule_editor(v_proposal.restaurant_id);
  SELECT * INTO v_proposal FROM categorization_rule_proposals WHERE id = p_rule_proposal_id FOR UPDATE;
  IF v_proposal.status <> 'open' THEN
    RAISE EXCEPTION 'This rule suggestion is already closed. Refresh the list' USING ERRCODE = 'LG009';
  END IF;
  IF NOT ledger_account_can_be_proposed(v_proposal.restaurant_id, v_proposal.account_id) THEN
    RAISE EXCEPTION 'A person must pick this account' USING ERRCODE = 'LG008';
  END IF;

  INSERT INTO categorization_rules (
    restaurant_id, rule_name, applies_to, vendor_key, transaction_type, connected_bank_id, category_id, auto_apply)
  VALUES (
    v_proposal.restaurant_id, initcap(v_proposal.vendor_key), 'bank_transactions', v_proposal.vendor_key,
    v_proposal.direction, v_proposal.connected_bank_id, v_proposal.account_id, COALESCE(p_auto_apply, false))
  RETURNING id INTO v_rule;
  UPDATE categorization_rule_proposals
  SET status = 'accepted', rule_id = v_rule, decided_by = auth.uid(), decided_at = now()
  WHERE id = p_rule_proposal_id;
  RETURN v_rule;
END $$;

CREATE FUNCTION public.dismiss_rule_proposal(p_rule_proposal_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM categorization_rule_proposals WHERE id = p_rule_proposal_id;
  PERFORM assert_rule_editor(v_restaurant);
  UPDATE categorization_rule_proposals SET status = 'dismissed', decided_by = auth.uid(), decided_at = now()
  WHERE id = p_rule_proposal_id AND status = 'open';
END $$;

-- ---------------------------------------------------------------------------
-- 8. Rights
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  f      record;
  v_open text[] := ARRAY['accept_bank_proposal', 'undo_bank_automation', 'accept_rule_proposal', 'dismiss_rule_proposal',
                          'account_needs_person'];
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_open || ARRAY[
             'ledger_account_needs_person', 'ledger_automation_blocked', 'ledger_block_automation_line',
             'ledger_block_automation_entry', 'bank_txn_is_open', 'ledger_account_can_be_proposed',
             'get_ai_categorization_context', 'save_bank_proposals', 'post_bank_proposal',
             'assert_rule_editor', 'assert_proposal_access', 'bank_splits_match', 'lock_proposal_partner',
             'ledger_account_is_loan', 'bank_txn_is_free', 'bank_open_expense_matches', 'record_proposal_entry',
             'proposal_posting_is_active', 'hold_cleared_bank_line',
             'ledger_is_same_posting', 'propose_rule_from_corrections', 'settle_bank_proposal'])
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.signature);
    IF f.proname = ANY (v_open) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
    END IF;
  END LOOP;
END $$;
