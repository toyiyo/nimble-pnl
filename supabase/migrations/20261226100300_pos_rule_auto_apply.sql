-- Point of sale rules follow the same rule as bank rules (decision of Jose):
--   in the background only a rule with auto_apply on runs;
--   a user who applies rules by hand applies all active rules.
-- Design: docs/accounting/packages/10-ai.md, "Point of sale rules".
-- The history: docs/superpowers/specs/2026-08-03-pos-sync-categorization-rescan-design.md, 3.2.

-- ---------------------------------------------------------------------------
-- 1. One stamp for each kind of run
-- ---------------------------------------------------------------------------

-- rules_evaluated_at: a background run read the sale with the rules that are on.
-- all_rules_evaluated_at: a run by hand read it with all active rules. With one
-- stamp, a background run hides a sale from the user who applies the other rules.
ALTER TABLE public.unified_sales
  ADD COLUMN all_rules_evaluated_at timestamptz NOT NULL DEFAULT '-infinity';

CREATE OR REPLACE FUNCTION public.reset_unified_sales_rules_evaluated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  IF NEW.item_name    IS DISTINCT FROM OLD.item_name
  OR NEW.total_price  IS DISTINCT FROM OLD.total_price
  OR NEW.pos_category IS DISTINCT FROM OLD.pos_category THEN
    NEW.rules_evaluated_at := '-infinity';
  END IF;
  -- A caller that makes a sale due again sets only rules_evaluated_at.
  IF NEW.rules_evaluated_at = '-infinity' AND OLD.rules_evaluated_at <> '-infinity' THEN
    NEW.all_rules_evaluated_at := '-infinity';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 2. The watermark and the matcher read the same set of rules
-- ---------------------------------------------------------------------------

-- The switch from off to on moves updated_at, so the open lines are due again.
DROP FUNCTION public.categorization_rules_watermark(uuid, text);
CREATE FUNCTION public.categorization_rules_watermark(p_restaurant_id uuid, p_scope text, p_only_auto boolean DEFAULT false)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
  SELECT max(GREATEST(cr.created_at, COALESCE(cr.updated_at, cr.created_at)))
  FROM public.categorization_rules cr
  WHERE cr.restaurant_id = p_restaurant_id
    AND cr.is_active = true
    AND (cr.auto_apply OR NOT p_only_auto)
    AND (cr.applies_to = p_scope OR cr.applies_to = 'both');
$$;
COMMENT ON FUNCTION public.categorization_rules_watermark(uuid, text, boolean) IS
  'The latest change of the rules that a run can apply. It must never read fewer rules than the matcher of the same run, or a match is lost.';

DROP FUNCTION public.find_matching_rules_for_pos_sale(uuid, jsonb);
CREATE FUNCTION public.find_matching_rules_for_pos_sale(p_restaurant_id uuid, p_sale jsonb, p_only_auto boolean DEFAULT false)
RETURNS TABLE (rule_id uuid, rule_name text, category_id uuid, priority integer, is_split_rule boolean, split_categories jsonb)
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY
  SELECT
    cr.id AS rule_id,
    cr.rule_name,
    cr.category_id,
    cr.priority,
    cr.is_split_rule,
    cr.split_categories
  FROM categorization_rules cr
  WHERE cr.restaurant_id = p_restaurant_id
    AND cr.is_active = true
    AND (cr.auto_apply OR NOT p_only_auto)
    AND (cr.applies_to = 'pos_sales' OR cr.applies_to = 'both')
    -- A rule for both can hold only a bank condition. It says nothing about a sale.
    AND (cr.item_name_pattern IS NOT NULL OR cr.pos_category IS NOT NULL
      OR cr.amount_min IS NOT NULL OR cr.amount_max IS NOT NULL)
    -- Item name pattern matching
    AND (
      cr.item_name_pattern IS NULL
      OR (
        CASE cr.item_name_match_type
          WHEN 'exact' THEN LOWER(p_sale->>'item_name') = LOWER(cr.item_name_pattern)
          WHEN 'contains' THEN LOWER(p_sale->>'item_name') LIKE '%' || LOWER(cr.item_name_pattern) || '%'
          WHEN 'starts_with' THEN LOWER(p_sale->>'item_name') LIKE LOWER(cr.item_name_pattern) || '%'
          WHEN 'ends_with' THEN LOWER(p_sale->>'item_name') LIKE '%' || LOWER(cr.item_name_pattern)
          WHEN 'regex' THEN (p_sale->>'item_name') ~ cr.item_name_pattern
          ELSE false
        END
      )
    )
    -- POS category matching
    AND (cr.pos_category IS NULL OR LOWER(p_sale->>'pos_category') = LOWER(cr.pos_category))
    -- Amount range matching
    AND (cr.amount_min IS NULL OR (p_sale->>'total_price')::NUMERIC >= cr.amount_min)
    AND (cr.amount_max IS NULL OR (p_sale->>'total_price')::NUMERIC <= cr.amount_max)
  ORDER BY cr.priority DESC, cr.created_at ASC
  LIMIT 1;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. The insert trigger
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.auto_apply_pos_categorization_rules()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_rule record;
BEGIN
  -- A bulk sync sets this flag and runs the sweep after it.
  IF current_setting('app.skip_unified_sales_triggers', true) = 'true' THEN
    RETURN NEW;
  END IF;
  IF NEW.is_categorized = false OR NEW.category_id IS NULL THEN
    SELECT * INTO v_rule FROM find_matching_rules_for_pos_sale(NEW.restaurant_id, jsonb_build_object(
      'item_name', NEW.item_name, 'total_price', NEW.total_price, 'pos_category', NEW.pos_category), true);
    -- A split writes more rows, so the sweep does it. The older version marked such
    -- a sale as categorized with no category.
    IF v_rule.rule_id IS NOT NULL AND NOT COALESCE(v_rule.is_split_rule, false) THEN
      NEW.category_id := v_rule.category_id;
      NEW.is_categorized := true;
      UPDATE categorization_rules SET apply_count = apply_count + 1, last_applied_at = now() WHERE id = v_rule.rule_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Production has this trigger, but no migration makes it (section 7 of the design
-- above). It splits a sale on insert, and nothing here shows that it reads
-- auto_apply. The sweep splits these sales in the next 5 minutes.
DROP TRIGGER IF EXISTS trigger_auto_apply_pos_split_rules ON public.unified_sales;

-- ---------------------------------------------------------------------------
-- 4. The sweep
-- ---------------------------------------------------------------------------

-- The body of 20260804090300 with p_only_auto.
CREATE FUNCTION public.run_pos_rules(p_restaurant_id uuid, p_batch_limit integer, p_only_auto boolean)
RETURNS TABLE (applied_count integer, total_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
DECLARE
  v_sale                RECORD;
  v_applied_count       INTEGER := 0;
  v_total_count         INTEGER := 0;
  v_split_result        RECORD;
  v_splits_with_amounts JSONB;
  v_split               JSONB;
  v_splits_array        JSONB[] := ARRAY[]::JSONB[];
  v_rules_changed_at    TIMESTAMPTZ;
  v_batch_ids           UUID[];
  v_applied_dates       DATE[] := ARRAY[]::DATE[];
  v_prev_skip           TEXT;
BEGIN
  -- Guard: reject NULL or non-positive batch limits (LIMIT NULL removes cap; negative aborts loops).
  IF p_batch_limit IS NULL OR p_batch_limit < 1 THEN
    RAISE EXCEPTION 'p_batch_limit must be a positive integer, got %', p_batch_limit;
  END IF;

  -- No permission check: only the two functions below call this one.

  -- Rule watermark. Single definition, shared with the bank sweep and with
  -- drain_categorization_backlog's retirement guard -- see the function's
  -- comment for why it must not be re-derived inline.
  -- The matcher below gets the same p_only_auto. A narrower watermark loses a match.
  v_rules_changed_at := public.categorization_rules_watermark(p_restaurant_id, 'pos_sales', p_only_auto);

  -- No rule can match: equivalent to running to completion with zero matches,
  -- minus all the work. Deliberately writes nothing.
  IF v_rules_changed_at IS NULL THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  -- Suppress trigger_unified_sales_aggregation for the duration of the sweep and
  -- re-aggregate once at the end. aggregate_unified_sales_to_daily sums
  -- COALESCE(total_price, unit_price*quantity, 0) and never reads category_id,
  -- so categorising a row cannot change a daily total -- the suppression is
  -- end-state-equivalent, not a behaviour change. Save and restore rather than
  -- forcing 'false': sync_revel_to_unified_sales calls this from inside its own
  -- suppression window (before it re-enables the trigger and re-aggregates the
  -- whole sync window itself) and must keep it -- otherwise both it and this
  -- function re-aggregate the same dates.
  v_prev_skip := COALESCE(current_setting('app.skip_unified_sales_triggers', true), 'false');
  PERFORM set_config('app.skip_unified_sales_triggers', 'true', true);

  -- Statement 1: select and stamp the batch BEFORE any matching happens.
  -- MATERIALIZED is required -- PG12+ inlines single-reference CTEs, which would
  -- dissolve the LIMIT back into the outer query and reintroduce the bug.
  --
  -- This UPDATE fires reset_unified_sales_rules_evaluated_at, but that trigger
  -- only resets when item_name/total_price/pos_category change, and this
  -- statement touches none of them -- so the stamp it just wrote survives.
  --
  -- FOR UPDATE SKIP LOCKED makes the batch a claim rather than a guess. Two
  -- sweeps can overlap (the 5-minute rollup, the backlog drain, an interactive
  -- apply); without it both would read the same unlocked ids, and re-checking
  -- u.id = b.id in the stamping UPDATE proves nothing under READ COMMITTED
  -- because that predicate still holds after the other transaction commits.
  -- Both would then apply the same rules -- double apply_count increments and,
  -- on the bank side, duplicate bank_transaction_splits (no unique constraint).
  WITH batch AS MATERIALIZED (
    SELECT s.id
    FROM unified_sales s
    WHERE s.restaurant_id = p_restaurant_id
      AND (s.is_categorized = false OR s.category_id IS NULL)
      AND s.is_split = false
      AND ((p_only_auto AND s.rules_evaluated_at < v_rules_changed_at)
        OR (NOT p_only_auto AND s.all_rules_evaluated_at < v_rules_changed_at))
    ORDER BY s.sale_date DESC
    LIMIT p_batch_limit
    FOR UPDATE SKIP LOCKED
  ), stamped AS (
    UPDATE unified_sales u
       SET rules_evaluated_at = v_rules_changed_at,
           -- A run by hand reads all active rules, so its stamp is also correct for
           -- the background. A background stamp says nothing about the other rules.
           all_rules_evaluated_at = CASE WHEN p_only_auto THEN u.all_rules_evaluated_at ELSE v_rules_changed_at END
      FROM batch b
     WHERE u.id = b.id
    RETURNING u.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]) INTO v_batch_ids FROM stamped;

  -- total_count is the number of candidates CLAIMED by this call, not the
  -- number that matched a rule. Callers use it to decide whether to keep
  -- going: since the batch is bounded, "applied 0" no longer means "nothing
  -- left to do" -- only an empty claim proves the backlog is drained. See
  -- drain_categorization_backlog and useCategorizationRulesV2's apply loop.
  v_total_count := COALESCE(array_length(v_batch_ids, 1), 0);

  -- Statement 2: matcher runs against exactly the stamped ids -- at most
  -- p_batch_limit calls, regardless of how many candidates exist.
  -- ORDER BY is restored here because id = ANY(uuid[]) does not preserve the
  -- batch's ordering; rules are applied newest-first, as they were before.
  FOR v_sale IN
    SELECT s.id, s.sale_date, s.total_price, matched.rule_id, matched.rule_name,
           matched.category_id AS rule_category_id,
           matched.is_split_rule, matched.split_categories
    FROM unified_sales s
    CROSS JOIN LATERAL find_matching_rules_for_pos_sale(
      p_restaurant_id,
      jsonb_build_object('item_name', s.item_name, 'total_price', s.total_price,
                         'pos_category', s.pos_category),
      p_only_auto
    ) matched
    WHERE s.id = ANY(v_batch_ids)
      AND matched.rule_id IS NOT NULL
    ORDER BY s.sale_date DESC
  LOOP
    BEGIN
      IF v_sale.is_split_rule AND v_sale.split_categories IS NOT NULL THEN
        v_splits_array := ARRAY[]::JSONB[];
        FOR v_split IN SELECT * FROM jsonb_array_elements(v_sale.split_categories)
        LOOP
          v_splits_array := v_splits_array || jsonb_build_object(
            'category_id', v_split->>'category_id',
            'amount', CASE
              WHEN v_split->>'percentage' IS NOT NULL
              THEN ROUND((v_sale.total_price * (v_split->>'percentage')::NUMERIC / 100.0), 2)
              ELSE (v_split->>'amount')::NUMERIC
            END,
            'description', COALESCE(v_split->>'description', '')
          );
        END LOOP;
        v_splits_with_amounts := to_jsonb(v_splits_array);
        SELECT * INTO v_split_result FROM split_pos_sale(v_sale.id, v_splits_with_amounts);
        IF NOT v_split_result.success THEN
          RAISE NOTICE 'Failed to split sale %: %', v_sale.id, v_split_result.message;
          -- A rule genuinely matched this row, but applying it failed. Statement 1
          -- already stamped this row at the current watermark; leaving that stamp
          -- in place would permanently exclude it from every future sweep even
          -- after the blocking condition (bad split config, etc.) is fixed. Reset
          -- it so the row stays a candidate. See EXCEPTION handler below for the
          -- same reasoning applied to the non-split path.
          UPDATE unified_sales SET rules_evaluated_at = '-infinity' WHERE id = v_sale.id;
          CONTINUE;
        END IF;
      ELSE
        UPDATE unified_sales
        SET category_id = v_sale.rule_category_id, is_categorized = true, updated_at = now()
        WHERE id = v_sale.id;
      END IF;
      v_applied_count := v_applied_count + 1;
      -- Split children inherit the parent's sale_date, so recording the
      -- parent's date covers both the child INSERTs and the parent's UPDATE.
      v_applied_dates := v_applied_dates || v_sale.sale_date::date;
      UPDATE categorization_rules
      SET apply_count = apply_count + 1, last_applied_at = now()
      WHERE id = v_sale.rule_id;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Error categorizing sale %: %', v_sale.id, SQLERRM;
      -- Same reasoning as the split-failure branch above: a rule matched, the
      -- apply raised (FK violation, check constraint, etc.), but statement 1's
      -- stamp is already on this row. Reset it so a transient failure does not
      -- become a silent, permanent miscategorization once the negative cache
      -- excludes the row from every subsequent sweep.
      UPDATE unified_sales SET rules_evaluated_at = '-infinity' WHERE id = v_sale.id;
    END;
  END LOOP;

  PERFORM set_config('app.skip_unified_sales_triggers', v_prev_skip, true);

  -- Re-aggregate the touched dates once each. Skipped when the caller had
  -- suppression on already -- that caller owns the re-aggregation.
  IF v_applied_count > 0 AND v_prev_skip IS DISTINCT FROM 'true' THEN
    PERFORM aggregate_unified_sales_to_daily(p_restaurant_id, d.sale_date)
    FROM (SELECT DISTINCT unnest(v_applied_dates) AS sale_date) d;
  END IF;

  RETURN QUERY SELECT v_applied_count, v_total_count;
END;
$$;

-- The background run: the cron job and each register sync, also a sync that a
-- user starts. That user did not ask for the rules.
CREATE OR REPLACE FUNCTION public.apply_rules_to_pos_sales_internal(p_restaurant_id uuid, p_batch_limit integer DEFAULT 100)
RETURNS TABLE (applied_count integer, total_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  RETURN QUERY SELECT * FROM run_pos_rules(p_restaurant_id, p_batch_limit, true);
END $$;

-- The button "Apply to existing".
CREATE OR REPLACE FUNCTION public.apply_rules_to_pos_sales(p_restaurant_id uuid, p_batch_limit integer DEFAULT 100)
RETURNS TABLE (applied_count integer, total_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM user_restaurants
    WHERE restaurant_id = p_restaurant_id AND user_id = auth.uid() AND role IN ('owner', 'manager')
  ) THEN
    RAISE EXCEPTION 'Permission denied: user does not have access to apply rules for this restaurant';
  END IF;
  RETURN QUERY SELECT * FROM run_pos_rules(p_restaurant_id, p_batch_limit, false);
END $$;

REVOKE ALL ON FUNCTION public.run_pos_rules(uuid, integer, boolean),
  public.categorization_rules_watermark(uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_pos_rules(uuid, integer, boolean),
  public.categorization_rules_watermark(uuid, text, boolean) TO service_role;
