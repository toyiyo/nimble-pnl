-- mcp_save_tip_split: the write of the allocate_tips connector tool.
--
-- The web Tips page saves a split in 3 or 4 requests: the split, a delete of
-- the items, an insert of the items (useTipSplits.tsx:121-235). This function
-- writes the split, its items, and its exclusion rows in one transaction.
--
-- SECURITY INVOKER: the RLS of tip_splits, tip_split_items, and
-- tip_split_exclusions applies. The function also checks edit:tips. A
-- transaction advisory lock on (restaurant, day) serializes two saves of the
-- same day.
--
-- An exclusion row records why a tip-eligible employee with hours gets no
-- share (20261207000000_labor_tip_fixes.sql). The trigger of that table sets
-- excluded_by and created_at.
--
-- Errors:
--   42501  no edit:tips for the restaurant
--   PT409  the split of the day changed after the preview
--   P0001  the split of the day is approved or archived
--   22023  a bad argument, or an item or exclusion employee of another
--          restaurant (the INSERT policy of tip_split_items does not check
--          the employee restaurant)
--
-- Each item can carry `applied_rule`: the role percentage rule that the split
-- math applied (an audit record, as the Tips page saves it).

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.mcp_save_tip_split(
  p_restaurant_id UUID,
  p_split_date DATE,
  p_expected_split_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_total_amount INTEGER,
  p_share_method TEXT,
  p_tip_source TEXT,
  p_notes TEXT,
  p_status TEXT,
  p_items JSONB,
  p_exclusions JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_split public.tip_splits;
  v_id UUID;
  v_sum BIGINT;
BEGIN
  IF auth.uid() IS NULL OR public.user_has_capability(p_restaurant_id, 'edit:tips') IS NOT TRUE THEN
    RAISE EXCEPTION 'Saving a tip split needs the edit:tips permission.' USING ERRCODE = '42501';
  END IF;
  IF p_split_date IS NULL OR p_total_amount IS NULL OR p_total_amount < 0 THEN
    RAISE EXCEPTION 'p_split_date and a total of 0 or more are required.' USING ERRCODE = '22023';
  END IF;
  IF p_status NOT IN ('draft', 'approved') THEN
    RAISE EXCEPTION 'p_status must be draft or approved.' USING ERRCODE = '22023';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be an array.' USING ERRCODE = '22023';
  END IF;
  IF p_exclusions IS NULL OR jsonb_typeof(p_exclusions) <> 'array' THEN
    RAISE EXCEPTION 'p_exclusions must be an array.' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(sum((i->>'amount')::bigint), 0) INTO v_sum FROM jsonb_array_elements(p_items) i;
  IF v_sum <> p_total_amount THEN
    RAISE EXCEPTION 'The item amounts (%) do not add up to the total (%).', v_sum, p_total_amount USING ERRCODE = '22023';
  END IF;
  IF p_status = 'approved' AND (jsonb_array_length(p_items) = 0 OR p_total_amount = 0) THEN
    RAISE EXCEPTION 'An approved split needs shares and a total more than 0.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) i
    JOIN jsonb_array_elements(p_exclusions) x ON x->>'employee_id' = i->>'employee_id'
  ) THEN
    RAISE EXCEPTION 'An employee cannot have a share and an exclusion.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT i->>'employee_id' AS employee_id FROM jsonb_array_elements(p_items) i
      UNION ALL
      SELECT x->>'employee_id' FROM jsonb_array_elements(p_exclusions) x
    ) e
    WHERE NOT EXISTS (
      SELECT 1 FROM public.employees emp
      WHERE emp.id = e.employee_id::uuid AND emp.restaurant_id = p_restaurant_id
    )
  ) THEN
    RAISE EXCEPTION 'Each item and exclusion employee must belong to the restaurant.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('mcp_save_tip_split:' || p_restaurant_id || ':' || p_split_date, 0));

  SELECT * INTO v_split FROM public.tip_splits
  WHERE restaurant_id = p_restaurant_id AND split_date = p_split_date
  FOR UPDATE;

  IF v_split.id IS DISTINCT FROM p_expected_split_id
     OR (v_split.id IS NOT NULL AND v_split.updated_at IS DISTINCT FROM p_expected_updated_at) THEN
    RAISE EXCEPTION 'The tip split of % changed after the preview.', p_split_date USING ERRCODE = 'PT409';
  END IF;
  IF v_split.id IS NOT NULL AND v_split.status <> 'draft' THEN
    RAISE EXCEPTION 'The tip split of % is %. Reopen an approved split first. An archived split is locked.',
      p_split_date, v_split.status USING ERRCODE = 'P0001';
  END IF;

  IF v_split.id IS NULL THEN
    INSERT INTO public.tip_splits
      (restaurant_id, split_date, total_amount, share_method, tip_source, notes, status,
       created_by, approved_by, approved_at)
    VALUES
      (p_restaurant_id, p_split_date, p_total_amount, p_share_method, p_tip_source, p_notes, p_status,
       auth.uid(),
       CASE WHEN p_status = 'approved' THEN auth.uid() END,
       CASE WHEN p_status = 'approved' THEN now() END)
    RETURNING id INTO v_id;
  ELSE
    v_id := v_split.id;
    UPDATE public.tip_splits SET
      total_amount = p_total_amount,
      share_method = p_share_method,
      tip_source = p_tip_source,
      notes = p_notes,
      status = p_status,
      approved_by = CASE WHEN p_status = 'approved' THEN auth.uid() END,
      approved_at = CASE WHEN p_status = 'approved' THEN now() END
    WHERE id = v_id;
    DELETE FROM public.tip_split_items WHERE tip_split_id = v_id;
    DELETE FROM public.tip_split_exclusions WHERE tip_split_id = v_id;
  END IF;

  INSERT INTO public.tip_split_items
    (tip_split_id, employee_id, amount, hours_worked, role, role_weight, manually_edited, applied_rule)
  SELECT v_id, (i->>'employee_id')::uuid, (i->>'amount')::integer, (i->>'hours_worked')::numeric,
         i->>'role', NULL, COALESCE((i->>'manually_edited')::boolean, false),
         CASE WHEN jsonb_typeof(i->'applied_rule') = 'object' THEN i->'applied_rule' END
  FROM jsonb_array_elements(p_items) i;

  INSERT INTO public.tip_split_exclusions (tip_split_id, restaurant_id, employee_id, reason)
  SELECT v_id, p_restaurant_id, (x->>'employee_id')::uuid, btrim(x->>'reason')
  FROM jsonb_array_elements(p_exclusions) x;

  RETURN jsonb_build_object(
    'split_id', v_id,
    'status', p_status,
    'items', jsonb_array_length(p_items),
    'exclusions', jsonb_array_length(p_exclusions));
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_save_tip_split(UUID, DATE, UUID, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_save_tip_split(UUID, DATE, UUID, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB)
  TO authenticated;

COMMENT ON FUNCTION public.mcp_save_tip_split(UUID, DATE, UUID, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB) IS
  'The allocate_tips connector tool. Writes a tip split, its items, and its exclusion rows in one '
  'transaction. SECURITY INVOKER. Needs edit:tips. PT409 on a stale preview.';
