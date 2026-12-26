-- ============================================================================
-- The `goals` area (item sales goals).
--
-- 1. Add the area row in the Main band at sort_order 4, after sales. The
--    renumber moves reviews 5 -> 6 and returning_guests 6 -> 7.
-- 2. Grant the builtin roles: Owner, Manager, Operations Manager manage;
--    Chef view. Employee, Kiosk, and the collaborator builtins get nothing.
-- 3. Add view:goals and manage:goals to public.user_has_capability with a
--    dynamic rewrite of the live body (pg_get_functiondef -> regexp_replace
--    -> EXECUTE). Each environment rewrites its own body, so drift between
--    production and local does not matter. CREATE OR REPLACE keeps the ACL.
--
-- Every step is safe to run again.
-- Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md section 6
-- ============================================================================

-- 1. Area row and Main band renumber. Run only when no goals row exists, so
--    a second run does not shift the band again.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.area_catalog WHERE area_key = 'goals') THEN
    UPDATE public.area_catalog
       SET sort_order = sort_order + 1
     WHERE band = 'Main'
       AND sort_order >= 4;

    INSERT INTO public.area_catalog (area_key, ui_group, band, sort_order, max_level_collaborator)
    VALUES ('goals', 'Main', 'Main', 4, 'view');
  END IF;
END;
$$;

-- 2. Builtin grants. role_areas_block_builtin_mutation fires BEFORE UPDATE OR
--    DELETE only, so an INSERT of a builtin row is permitted.
INSERT INTO public.role_areas (role_id, area_key, level) VALUES
  ('b0000000-0000-0000-0000-000000000001', 'goals', 'manage'),  -- Owner
  ('b0000000-0000-0000-0000-000000000002', 'goals', 'manage'),  -- Manager
  ('b0000000-0000-0000-0000-000000000003', 'goals', 'manage'),  -- Operations Manager
  ('b0000000-0000-0000-0000-000000000004', 'goals', 'view')     -- Chef
ON CONFLICT DO NOTHING;

-- 3. Rewrite user_has_capability.
DO $$
DECLARE
  v_def      text;
  v_new      text;
  v_count    int;
  -- Anchor 1: the full legacy CASE line for manage:reviews.
  v_anchor_1 constant text :=
    '^([ \t]*)WHEN ''manage:reviews'' THEN v_role IN \(''owner'', ''manager'', ''operations_manager''\)$';
  -- Anchor 2: the full VALUES map line for view:pos_sales, any spaces between.
  v_anchor_2 constant text :=
    '^([ \t]*)\(''view:pos_sales'',[ \t]*''sales'',[ \t]*''view''\),$';
BEGIN
  v_def := pg_get_functiondef('public.user_has_capability(uuid,text)'::regprocedure);

  -- Skip when an earlier run already added the goals capabilities.
  IF v_def LIKE '%''view:goals''%' THEN
    RAISE NOTICE 'user_has_capability already answers view:goals; skip the rewrite';
    RETURN;
  END IF;

  SELECT count(*) INTO v_count FROM regexp_matches(v_def, v_anchor_1, 'gn');
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'user_has_capability: anchor 1 (legacy CASE manage:reviews) matched % times, expected 1', v_count;
  END IF;

  SELECT count(*) INTO v_count FROM regexp_matches(v_def, v_anchor_2, 'gn');
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'user_has_capability: anchor 2 (VALUES map view:pos_sales) matched % times, expected 1', v_count;
  END IF;

  -- \& is the matched line. \1 is its indent.
  v_new := regexp_replace(
    v_def,
    v_anchor_1,
    '\&' || chr(10)
      || '\1WHEN ''view:goals'' THEN v_role IN (''owner'', ''manager'', ''operations_manager'', ''chef'')' || chr(10)
      || '\1WHEN ''manage:goals'' THEN v_role IN (''owner'', ''manager'', ''operations_manager'')',
    'n'
  );

  v_new := regexp_replace(
    v_new,
    v_anchor_2,
    '\&' || chr(10)
      || '\1(''view:goals'',                  ''goals'',               ''view''),' || chr(10)
      || '\1(''manage:goals'',                ''goals'',               ''manage''),',
    'n'
  );

  EXECUTE v_new;
END;
$$;
