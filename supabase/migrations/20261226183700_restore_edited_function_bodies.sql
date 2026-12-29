-- Write two functions again, because production has an older text of each one.
--
-- The migration files below changed after production applied them. Supabase
-- records a version one time. It does not read the file again. A new database
-- has the later text. Production has the earlier text.
--
--   1. get_pos_tips_by_date
--      File: 20260302120001_fix_pos_tips_keyword_matching.sql
--      Missing in production: AND coa.account_type = 'liability' (two places).
--   2. link_invited_employee
--      File: 20260723170000_link_invited_employee.sql
--      Missing in production: the ambiguity check for a shared email.
--
-- Each body is an exact copy of the text in its file. Do not change the
-- whitespace or the comments in a body: pg_get_functiondef() includes them, and
-- the check after the deploy compares its md5.
--
-- CREATE OR REPLACE keeps the owner, the grants and the comment of a function.
-- This file thus has no GRANT, no REVOKE and no COMMENT.

CREATE OR REPLACE FUNCTION public.get_pos_tips_by_date(
  p_restaurant_id UUID,
  p_start_date DATE,
  p_end_date DATE
)
RETURNS TABLE (
  tip_date DATE,
  total_amount_cents INTEGER,
  transaction_count INTEGER,
  pos_source TEXT
)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
BEGIN
  -- Authorization check
  IF NOT EXISTS (
    SELECT 1 FROM user_restaurants
    WHERE restaurant_id = p_restaurant_id
    AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Access denied: User does not have access to restaurant %', p_restaurant_id;
  END IF;

  RETURN QUERY
  WITH categorized_tips AS (
    SELECT
      us.sale_date AS t_date,
      SUM(uss.amount * 100)::INTEGER AS t_cents,
      COUNT(DISTINCT us.external_order_id)::INTEGER AS t_count,
      us.pos_system AS t_source
    FROM unified_sales us
    INNER JOIN unified_sales_splits uss ON us.id = uss.sale_id
    INNER JOIN chart_of_accounts coa ON uss.category_id = coa.id
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date >= p_start_date
      AND us.sale_date <= p_end_date
      AND coa.account_type = 'liability'
      AND (
        LOWER(COALESCE(coa.account_subtype::TEXT, '')) IN ('tips', 'tips_payable', 'tips payable')
        OR (LOWER(COALESCE(coa.account_subtype::TEXT, '')) IN ('', 'liability', 'other_current_liability', 'other_current_liabilities', 'other_liabilities', 'payroll_liabilities', 'other')
            AND LOWER(COALESCE(coa.account_name, '')) ~ '(^|[^a-z])(tip|tips|gratuity)([^a-z]|$)')
      )
    GROUP BY us.sale_date, us.pos_system
  ),
  uncategorized_tips AS (
    SELECT
      us.sale_date AS t_date,
      SUM(COALESCE(us.total_price, us.unit_price * us.quantity, 0) * 100)::INTEGER AS t_cents,
      COUNT(DISTINCT us.external_order_id)::INTEGER AS t_count,
      us.pos_system AS t_source
    FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date >= p_start_date
      AND us.sale_date <= p_end_date
      AND (us.item_type = 'tip' OR us.adjustment_type = 'tip')
      AND NOT EXISTS (
        SELECT 1 FROM unified_sales_splits uss
        INNER JOIN chart_of_accounts coa ON uss.category_id = coa.id
        WHERE uss.sale_id = us.id
        AND coa.account_type = 'liability'
        AND (
          LOWER(COALESCE(coa.account_subtype::TEXT, '')) IN ('tips', 'tips_payable', 'tips payable')
          OR (LOWER(COALESCE(coa.account_subtype::TEXT, '')) IN ('', 'liability', 'other_current_liability', 'other_current_liabilities', 'other_liabilities', 'payroll_liabilities', 'other')
              AND LOWER(COALESCE(coa.account_name, '')) ~ '(^|[^a-z])(tip|tips|gratuity)([^a-z]|$)')
        )
      )
    GROUP BY us.sale_date, us.pos_system
  ),
  combined_tips AS (
    SELECT t_date, t_cents, t_count, t_source FROM categorized_tips
    UNION ALL
    SELECT t_date, t_cents, t_count, t_source FROM uncategorized_tips
  )
  SELECT
    ct.t_date,
    SUM(ct.t_cents)::INTEGER,
    SUM(ct.t_count)::INTEGER,
    ct.t_source
  FROM combined_tips ct
  GROUP BY ct.t_date, ct.t_source
  ORDER BY ct.t_date DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.link_invited_employee(
  p_user_id       UUID,
  p_restaurant_id UUID,
  p_employee_id   UUID DEFAULT NULL,
  p_email         TEXT DEFAULT NULL
)
RETURNS TABLE (
  linked      BOOLEAN,
  reason      TEXT,
  employee_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_target        RECORD;
  v_other_owned   UUID;
  v_rows_updated  INTEGER;
  v_post_user_id  UUID;
BEGIN
  -- Serialize per (user, restaurant): two concurrent calls for the same user
  -- must not both pass the "not already linked" guard against different
  -- target rows and each attach their own row to the same user_id.
  PERFORM pg_advisory_xact_lock(
    hashtext(p_user_id::text),
    hashtext(p_restaurant_id::text)
  );

  -- Resolve the target row: active, in this restaurant, matched by explicit
  -- p_employee_id if given, else by p_email (trim + lower equality -- never
  -- ILIKE, whose _/% are wildcards and _ is valid in email local-parts).
  -- Deliberately NOT restricted by current ownership here -- a row that's
  -- already linked to someone else must still be FOUND so it can be
  -- reported as 'conflict' below, rather than indistinguishable from
  -- 'no_match' (which would hide a real double-booking from the caller).
  -- A single query is used (rather than two separate SELECT INTOs gated by
  -- IF) so v_target/FOUND are always set by exactly one query -- an
  -- untaken IF branch would leave FOUND holding whatever the PRIOR
  -- statement (the advisory lock PERFORM) set it to, which could either
  -- skip resolution entirely or leave v_target unassigned.
  SELECT e.* INTO v_target
  FROM public.employees e
  WHERE e.restaurant_id = p_restaurant_id
    AND e.status = 'active'
    AND (
      (p_employee_id IS NOT NULL AND e.id = p_employee_id)
      OR (p_employee_id IS NULL AND p_email IS NOT NULL AND lower(trim(e.email)) = lower(trim(p_email)))
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'no_match'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  -- Ambiguity check (email-fallback path only -- an explicit p_employee_id
  -- is already a unique-key match). If a second active employee in this
  -- restaurant shares the invited email, the LIMIT 1 above picked one
  -- arbitrarily under Postgres's undefined tie-break order. Fail closed the
  -- same way send-team-invitation's resolveAccountlessEmployeeLink already
  -- does at invite time (see fix(invitations): deterministic
  -- accountless-employee linking) rather than silently linking the wrong
  -- row -- see lessons.md #641 (duplicate employee -> fail closed, not an
  -- arbitrary pick).
  IF p_employee_id IS NULL AND p_email IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM public.employees e2
      WHERE e2.restaurant_id = p_restaurant_id
        AND e2.status = 'active'
        AND e2.id <> v_target.id
        AND lower(trim(e2.email)) = lower(trim(p_email))
    ) THEN
      RETURN QUERY SELECT FALSE, 'no_match'::TEXT, NULL::UUID;
      RETURN;
    END IF;
  END IF;

  -- Idempotency: the resolved target is already this user's row.
  IF v_target.user_id = p_user_id THEN
    RETURN QUERY SELECT TRUE, 'already_linked'::TEXT, v_target.id;
    RETURN;
  END IF;

  -- Guard: this user already owns a DIFFERENT employee row in this
  -- restaurant. useCurrentEmployee resolves the signed-in user's employee
  -- row with .single() on (user_id, restaurant_id); a second row sharing
  -- this user_id makes that query return multiple rows, which the hook
  -- treats as "no employee" -- silently breaking clock-in/schedule views.
  SELECT e.id INTO v_other_owned
  FROM public.employees e
  WHERE e.user_id = p_user_id
    AND e.restaurant_id = p_restaurant_id
    AND e.id <> v_target.id
  LIMIT 1;

  IF FOUND THEN
    RETURN QUERY SELECT FALSE, 'user_already_linked'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  -- The resolved target itself is already claimed by someone else entirely
  -- (not p_user_id, not unclaimed): a genuine conflict, reported directly.
  IF v_target.user_id IS NOT NULL THEN
    RETURN QUERY SELECT FALSE, 'conflict'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  UPDATE public.employees
  SET user_id = p_user_id, updated_at = NOW()
  WHERE id = v_target.id
    AND user_id IS NULL; -- guard against a concurrent link racing this call

  GET DIAGNOSTICS v_rows_updated = ROW_COUNT;

  IF v_rows_updated = 0 THEN
    -- Lost a race despite the advisory lock (e.g. a direct UPDATE bypassing
    -- this RPC). Re-read and mirror the idempotency contract.
    SELECT user_id INTO v_post_user_id FROM public.employees WHERE id = v_target.id;
    IF v_post_user_id = p_user_id THEN
      RETURN QUERY SELECT TRUE, 'already_linked'::TEXT, v_target.id;
    ELSE
      RETURN QUERY SELECT FALSE, 'conflict'::TEXT, NULL::UUID;
    END IF;
    RETURN;
  END IF;

  RETURN QUERY SELECT TRUE, 'linked'::TEXT, v_target.id;
END;
$$;
