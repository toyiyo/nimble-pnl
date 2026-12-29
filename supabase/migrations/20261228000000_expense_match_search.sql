-- Find each bank line that can match an expense.
-- Design: docs/superpowers/specs/2026-12-26-manual-match-search-design.md
--
-- 1. search_expense_match_lines: the server search of the manual match dialog.
--    The dialog filtered the newest 1,000 lines in the browser, so an older
--    line never showed.
-- 2. suggest_pending_outflow_matches: also reads lines with a category when the
--    caller names one expense, and returns the values of the line.
--
-- Both functions leave out the lines that confirm_pending_outflow_match refuses
-- (20261226040300_bank_review.sql). They only read. The automatic link
-- (auto_link_pending_outflows_internal) does not call them and does not change.

CREATE FUNCTION public.search_expense_match_lines(
  p_pending_outflow_id uuid, p_search text DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS TABLE (bank_transaction_id uuid, line_date date, amount numeric, payee text, description text,
  institution_name text, category_id uuid, category_name text, has_loan_or_asset boolean, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_expense  record;
  v_timezone text;
  v_search   text := btrim(regexp_replace(lower(translate(COALESCE(p_search, ''), '$,', '')), '\s+', ' ', 'g'));
  v_words    text[];
BEGIN
  SELECT id, restaurant_id, amount, issue_date, category_id INTO v_expense
  FROM pending_outflows WHERE id = p_pending_outflow_id;
  IF v_expense.id IS NULL THEN
    RAISE EXCEPTION 'Expense not found' USING ERRCODE = 'LG042';
  END IF;
  -- The read policies of the two tables ask for these rights.
  PERFORM ledger_assert_access(v_expense.restaurant_id, 'view:pending_outflows');
  PERFORM ledger_assert_access(v_expense.restaurant_id, 'view:transactions');
  SELECT timezone INTO v_timezone FROM restaurants WHERE id = v_expense.restaurant_id;
  v_words := CASE WHEN v_search = '' THEN '{}'::text[] ELSE string_to_array(v_search, ' ') END;

  RETURN QUERY
  WITH lines AS (
    SELECT bt.id, bt.amount, bt.merchant_name, bt.normalized_payee, bt.description, bt.category_id, bt.connected_bank_id,
           bank_txn_entry_day(bt.transaction_date, v_timezone) AS day
    FROM bank_transactions bt
    WHERE bt.restaurant_id = v_expense.restaurant_id
      AND bt.amount < 0 AND NOT bt.is_transfer AND NOT bt.is_split AND bt.excluded_reason IS NULL
      AND NOT EXISTS (SELECT 1 FROM pending_outflows po WHERE po.linked_bank_transaction_id = bt.id)
      -- A reconciled line with no category cannot get the category of the expense.
      AND NOT (bt.is_reconciled AND NOT (bt.is_categorized AND bt.category_id IS NOT NULL)
               AND v_expense.category_id IS NOT NULL AND v_expense.category_id IS DISTINCT FROM bt.category_id)
  ), found AS (
    SELECT l.*, abs(l.amount + v_expense.amount) AS amount_gap, abs(l.day - v_expense.issue_date) AS day_gap,
           t.txt
    FROM lines l
    -- With no search, no line needs the text.
    LEFT JOIN LATERAL (
      SELECT ' ' || regexp_replace(lower(translate(concat_ws(' ', l.merchant_name, l.normalized_payee, l.description,
               abs(l.amount), l.amount, to_char(l.day, 'YYYY-MM-DD FMMonth FMDD YYYY Mon FMDD YYYY MM/DD/YYYY FMMM/FMDD/YYYY')),
               '$,', '')), '\s+', ' ', 'g') || ' ' AS txt
    ) t ON v_search <> ''
    WHERE NOT EXISTS (SELECT 1 FROM unnest(v_words) w WHERE strpos(t.txt, w) = 0)
  ), page AS (
    SELECT f.*, count(*) OVER () AS total_count,
           (v_search <> '' AND strpos(f.txt, ' ' || v_search || ' ') > 0) AS has_full_text,
           (f.amount_gap < 0.01) AS same_amount,
           -- One percent of the expense has the same weight as one day.
           f.amount_gap * 100 / GREATEST(abs(v_expense.amount), 1) + f.day_gap AS distance
    FROM found f
    ORDER BY has_full_text DESC, same_amount DESC, distance, day_gap, id
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500)
  )
  SELECT p.id, p.day, p.amount, COALESCE(p.merchant_name, p.normalized_payee), p.description,
         cb.institution_name, p.category_id, a.account_name,
         -- A different category ends the loan payment or the asset purchase of the line.
         EXISTS (SELECT 1 FROM active_loan_payments y WHERE y.bank_transaction_id = p.id)
           OR EXISTS (SELECT 1 FROM active_asset_purchases s WHERE s.bank_transaction_id = p.id),
         p.total_count
  FROM page p
  LEFT JOIN connected_banks cb ON cb.id = p.connected_bank_id
  LEFT JOIN chart_of_accounts a ON a.id = p.category_id
  -- The joins do not keep the order of the page.
  ORDER BY p.has_full_text DESC, p.same_amount DESC, p.distance, p.day_gap, p.id;
END $$;

COMMENT ON FUNCTION public.search_expense_match_lines(uuid, text, integer) IS
  'Bank lines that can match one expense, for the manual match dialog. Each word of p_search must be in the payee, '
  'the description, the amount or the day. total_count counts all the lines, also after the limit (1 to 500).';

REVOKE ALL ON FUNCTION public.search_expense_match_lines(uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_expense_match_lines(uuid, text, integer) TO authenticated, service_role;

-- The result has new columns, so CREATE OR REPLACE is not possible.
-- The score does not change (20260830100400_suggest_matches_per_transaction_rank.sql).
DROP FUNCTION public.suggest_pending_outflow_matches(uuid, uuid);
CREATE FUNCTION public.suggest_pending_outflow_matches(p_restaurant_id uuid, p_pending_outflow_id uuid DEFAULT NULL)
RETURNS TABLE (pending_outflow_id uuid, bank_transaction_id uuid, match_score integer, amount_delta numeric,
  date_delta integer, payee_similarity text, line_date date, line_amount numeric, line_description text,
  category_id uuid, category_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_timezone text;
BEGIN
  PERFORM refuse_tax_preparer(p_restaurant_id);
  IF NOT EXISTS (SELECT 1 FROM user_restaurants WHERE user_id = auth.uid() AND restaurant_id = p_restaurant_id) THEN
    RAISE EXCEPTION 'Access denied: User does not have permission to access this restaurant';
  END IF;
  -- The read policies of the two tables ask for these rights. The expense page
  -- calls this function for each expense, so a member with fewer rights gets no rows.
  IF NOT user_has_capability(p_restaurant_id, 'view:pending_outflows')
     OR NOT user_has_capability(p_restaurant_id, 'view:transactions') THEN
    RETURN;
  END IF;
  SELECT timezone INTO v_timezone FROM restaurants WHERE id = p_restaurant_id;

  RETURN QUERY
  WITH scored AS (
    SELECT
      po.id AS outflow_id,
      bt.id AS line_id,
      (CASE
        WHEN abs(po.amount + bt.amount) < 0.01 THEN 60
        WHEN abs(po.amount + bt.amount) < 1.00 THEN 45
        WHEN abs(po.amount + bt.amount) < 5.00 THEN 20
        ELSE 0
      END +
      CASE
        WHEN bt.transaction_date = po.issue_date THEN 20
        WHEN abs(extract(epoch FROM (bt.transaction_date - po.issue_date)) / 86400) <= 3 THEN 15
        WHEN abs(extract(epoch FROM (bt.transaction_date - po.issue_date)) / 86400) <= 7 THEN 10
        WHEN abs(extract(epoch FROM (bt.transaction_date - po.issue_date)) / 86400) <= 10 THEN 5
        ELSE 0
      END +
      CASE
        WHEN lower(bt.merchant_name) LIKE '%' || lower(substring(po.vendor_name, 1, 5)) || '%' THEN 20
        WHEN lower(bt.description) LIKE '%' || lower(substring(po.vendor_name, 1, 5)) || '%' THEN 10
        ELSE 0
      END)::integer AS score,
      po.amount + bt.amount AS delta,
      po.issue_date,
      COALESCE(bt.merchant_name, bt.description) AS payee,
      bt.transaction_date, bt.amount, bt.description, bt.category_id, bt.is_categorized
    FROM pending_outflows po
    JOIN bank_transactions bt ON bt.restaurant_id = po.restaurant_id
    WHERE po.restaurant_id = p_restaurant_id
      AND (p_pending_outflow_id IS NULL OR po.id = p_pending_outflow_id)
      AND po.status IN ('pending', 'stale_30', 'stale_60', 'stale_90')
      AND po.linked_bank_transaction_id IS NULL
      -- The "For review" tab reads the full restaurant. It shows only lines with
      -- no category, so other lines use up the row limit for no result.
      AND (p_pending_outflow_id IS NOT NULL OR NOT bt.is_categorized)
      AND bt.amount < 0 AND NOT bt.is_transfer AND NOT bt.is_split AND bt.excluded_reason IS NULL
      AND NOT EXISTS (SELECT 1 FROM pending_outflows linked WHERE linked.linked_bank_transaction_id = bt.id)
      -- A reconciled line with no category cannot get the category of the expense.
      AND NOT (bt.is_reconciled AND NOT (bt.is_categorized AND bt.category_id IS NOT NULL)
               AND po.category_id IS NOT NULL AND po.category_id IS DISTINCT FROM bt.category_id)
      -- A different category ends a loan payment or an asset purchase. The dialog
      -- shows these lines with a warning. They are not a suggestion.
      AND (NOT bt.is_categorized OR (
        NOT EXISTS (SELECT 1 FROM active_loan_payments y WHERE y.bank_transaction_id = bt.id)
        AND NOT EXISTS (SELECT 1 FROM active_asset_purchases s WHERE s.bank_transaction_id = bt.id)))
      -- Less than $10 and at most 30 days apart. The ranges let the planner use an index.
      AND bt.amount > -po.amount - 10 AND bt.amount < -po.amount + 10
      AND bt.transaction_date BETWEEN po.issue_date - interval '30 days' AND po.issue_date + interval '30 days'
  ), ranked AS (
    SELECT s.*, row_number() OVER (PARTITION BY s.line_id ORDER BY s.score DESC, abs(s.delta), s.outflow_id) AS line_rank
    FROM scored s
  )
  SELECT r.outflow_id, r.line_id, r.score, r.delta, d.day - r.issue_date, r.payee, d.day, r.amount, r.description, r.category_id, a.account_name
  FROM ranked r
  -- The card shows this day and the difference in days, so the two agree.
  CROSS JOIN LATERAL (SELECT bank_txn_entry_day(r.transaction_date, v_timezone) AS day) d
  LEFT JOIN chart_of_accounts a ON a.id = r.category_id
  WHERE r.line_rank <= 3
  ORDER BY r.score DESC, abs(r.delta), r.is_categorized, r.line_id
  -- This limit is a second protection. The rank filter keeps at most 3 rows for each line.
  LIMIT 1000;
END $$;

COMMENT ON FUNCTION public.suggest_pending_outflow_matches(uuid, uuid) IS
  'Suggestions for a person to confirm. With p_pending_outflow_id: also lines with a category. '
  'With no p_pending_outflow_id: only lines with no category. At most 3 expenses for each line and 1,000 rows.';

REVOKE ALL ON FUNCTION public.suggest_pending_outflow_matches(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_pending_outflow_matches(uuid, uuid) TO authenticated, service_role;
