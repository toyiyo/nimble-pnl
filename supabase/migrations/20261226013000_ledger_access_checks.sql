-- Add the restaurant access check to the other functions that write accounting
-- data, and revoke the anonymous role. Design: docs/accounting/packages/01-ledger.md.

-- For functions that read or write sales and daily results. A signed-in user
-- needs the right of the POS Sales page, or of the financial statements. A
-- trigger can call some of them. The check does not run there, because the access
-- rules of the table checked that write.
CREATE FUNCTION public.assert_sales_access(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF pg_trigger_depth() > 0 THEN
    RETURN;
  END IF;
  IF auth.uid() IS NOT NULL 
     AND NOT user_has_capability(p_restaurant_id, 'view:pos_sales')
     AND NOT user_has_capability(p_restaurant_id, 'view:financial_statements') THEN
    RAISE EXCEPTION 'Unauthorized: user does not have access to this restaurant' USING ERRCODE = '42501';
  ELSIF auth.uid() IS NULL AND (
       COALESCE(auth.role(), 'none') NOT IN ('service_role', 'none')
    OR COALESCE(current_setting('role', true), 'none') IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'Unauthorized: sign in first' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.assert_sales_access(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_sales_access(uuid) TO service_role;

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
    v_new := regexp_replace(v_old, '\nBEGIN\s*\n', E'\nBEGIN\n  PERFORM public.assert_sales_access(p_restaurant_id);\n', 'i');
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

-- Readers of sales and bank patterns. Each one gets its view check first.
DO $$
DECLARE
  r     record;
  v_old text;
  v_new text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('get_revenue_by_account(uuid,date,date)',    'assert_sales_access(p_restaurant_id)'),
    ('get_pass_through_totals(uuid,date,date)',   'assert_sales_access(p_restaurant_id)'),
    ('get_uncovered_pos_patterns(uuid,integer)',  'ledger_assert_access(p_restaurant_id, ''view:pos_sales'')'),
    ('get_uncovered_bank_patterns(uuid,integer)', 'ledger_assert_access(p_restaurant_id, ''view:transactions'')')
  ) AS t(name, chk)
  LOOP
    v_old := pg_get_functiondef(('public.' || r.name)::regprocedure);
    v_new := regexp_replace(v_old, '\nBEGIN\s*\n', E'\nBEGIN\n  PERFORM public.' || r.chk || E';\n', 'i');
    IF v_new = v_old THEN
      RAISE EXCEPTION 'The function % does not have the expected form', r.name;
    END IF;
    EXECUTE v_new;
    EXECUTE format('ALTER FUNCTION public.%s SET search_path TO public, pg_temp', r.name);
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', r.name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', r.name);
  END LOOP;
END $$;

-- The same edit check as restore_deleted_transaction.
DO $$
DECLARE
  v_old text := pg_get_functiondef('public.permanently_delete_tombstone(uuid,uuid)'::regprocedure);
  v_new text := replace(v_old, '  DELETE FROM deleted_bank_transactions',
    E'  PERFORM ledger_assert_access(p_restaurant_id);\n\n  DELETE FROM deleted_bank_transactions');
BEGIN
  IF v_new = v_old THEN
    RAISE EXCEPTION 'The function permanently_delete_tombstone does not have the expected form';
  END IF;
  EXECUTE v_new;
  ALTER FUNCTION public.permanently_delete_tombstone(uuid,uuid) SET search_path TO public, pg_temp;
END $$;

-- Only the server and other functions call these. No screen does.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'compute_account_balance(uuid,date)', 'calculate_daily_pnl(uuid,date)', 'calculate_square_daily_pnl(uuid,date)',
    'aggregate_inventory_usage_to_daily_food_costs(uuid,date)', 'revel_backfill_sold_at_for_restaurant(uuid)',
    'toast_sync_financial_breakdown(text,uuid)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
