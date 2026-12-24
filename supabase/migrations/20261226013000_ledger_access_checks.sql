-- Add the restaurant access check to the other functions that write accounting
-- data, and revoke the anonymous role. Design: docs/accounting/packages/01-ledger.md.

-- For functions that write sales or daily results. Each member passes, not only
-- an editor of the books. A trigger can call some of them. The check does not
-- run there, because the access rules of the table checked that write.
CREATE FUNCTION public.assert_restaurant_member(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF pg_trigger_depth() > 0 THEN
    RETURN;
  END IF;
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM user_restaurants WHERE restaurant_id = p_restaurant_id AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Unauthorized: user does not have access to this restaurant' USING ERRCODE = '42501';
  ELSIF auth.uid() IS NULL AND (
       COALESCE(auth.role(), 'none') NOT IN ('service_role', 'none')
    OR COALESCE(current_setting('role', true), 'none') IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'Unauthorized: sign in first' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.assert_restaurant_member(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_restaurant_member(uuid) TO service_role;

-- The check becomes the first statement of each function. The rest of the body
-- does not change, so this migration does not copy 600 lines.
DO $$
DECLARE
  v_name text;
  v_old  text;
  v_new  text;
  f      regprocedure;
BEGIN
  FOR v_name IN VALUES
    ('calculate_daily_pnl(uuid,date)'),
    ('calculate_square_daily_pnl(uuid,date)'),
    ('aggregate_unified_sales_to_daily(uuid,date)'),
    ('aggregate_inventory_usage_to_daily_food_costs(uuid,date)'),
    ('sync_clover_to_unified_sales(uuid)'),
    ('sync_square_to_unified_sales(uuid)'),
    ('sync_shift4_to_unified_sales(uuid)'),
    ('revel_backfill_sold_at_for_restaurant(uuid)')
  LOOP
    f := ('public.' || v_name)::regprocedure;
    v_old := pg_get_functiondef(f);
    v_new := regexp_replace(v_old, '\nBEGIN\s*\n', E'\nBEGIN\n  PERFORM public.assert_restaurant_member(p_restaurant_id);\n', 'i');
    IF v_new = v_old OR position('p_restaurant_id' IN pg_get_function_arguments(f)) = 0 THEN
      RAISE EXCEPTION 'The function % does not have the expected form', v_name;
    END IF;
    EXECUTE v_new;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;

-- split_asset: after its own test that the asset is in this restaurant.
DO $$
DECLARE
  v_old text := pg_get_functiondef('public.split_asset(uuid,integer,uuid)'::regprocedure);
  v_new text := replace(v_old, E'  IF v_asset.status = ''disposed'' THEN',
    E'  PERFORM ledger_assert_access(v_asset.restaurant_id, ''edit:assets'');\n\n  IF v_asset.status = ''disposed'' THEN');
BEGIN
  IF v_new = v_old THEN
    RAISE EXCEPTION 'The function split_asset does not have the expected form';
  END IF;
  EXECUTE v_new;
  REVOKE ALL ON FUNCTION public.split_asset(uuid,integer,uuid) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.split_asset(uuid,integer,uuid) TO authenticated, service_role;
END $$;

-- The anonymous role has no use for an account balance.
REVOKE ALL ON FUNCTION public.compute_account_balance(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_account_balance(uuid, date) TO authenticated, service_role;
