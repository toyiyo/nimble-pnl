-- The tax preparer reads the tables of the books, and writes no table directly.
-- Many older rules ask only for a membership. This file adds restrictive rules
-- for this role alone. For each other role the new condition is always true.
-- Design: docs/accounting/packages/11-tax-package.md.

-- 1. The restaurants where the caller is a tax preparer. Empty for other roles.
CREATE FUNCTION public.tax_preparer_restaurant_ids()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(array_agg(ur.restaurant_id), '{}') FROM user_restaurants ur
  WHERE ur.user_id = auth.uid()
    AND (ur.role = 'collaborator_tax_preparer' OR ur.role_id = 'b0000000-0000-0000-0000-00000000000b');
$$;
REVOKE ALL ON FUNCTION public.tax_preparer_restaurant_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tax_preparer_restaurant_ids() TO authenticated, service_role;

-- 2. The tables. A child table with no restaurant_id asks its parent.
--    91_tax_preparer_tables.test.sql fails if a new table does not have the rule.
DO $$
DECLARE
  -- The sub-select runs one time for each query, not for each row.
  v_rule constant text := '(restaurant_id <> ALL ((SELECT public.tax_preparer_restaurant_ids())::uuid[])) IS NOT FALSE';
  v_readable constant text[] := ARRAY[
    'chart_of_accounts', 'journal_entries', 'ledger_history', 'ledger_segments', 'ledger_segment_items',
    'ledger_segment_choices', 'ledger_account_roles', 'ledger_export_layouts', 'ledger_occurrences',
    'recurring_journal_entries', 'fiscal_periods', 'transaction_reclassifications',
    'connected_banks', 'bank_transactions', 'bank_reconciliations', 'bank_statement_uploads',
    'categorization_rules', 'suppliers',
    'assets', 'asset_photos', 'asset_purchases', 'asset_depreciation_schedule', 'monthly_entry_settings',
    'loans', 'loan_disbursements', 'loan_payments', 'amortization_schedules',
    'tax_line_map', 'tax_packages', 'tax_package_pages'];
  -- A rule for a signed-in user is for PUBLIC (0) or for authenticated.
  v_users constant oid[] := ARRAY[0, 'authenticated'::regrole::oid];
  r record;
  w record;
BEGIN
  FOR r IN
    SELECT c.oid, c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relrowsecurity
      AND a.attname = 'restaurant_id' AND NOT a.attisdropped
      -- With no rule that permits an access, each client is refused already.
      AND EXISTS (SELECT 1 FROM pg_policy q WHERE q.polrelid = c.oid AND q.polpermissive AND q.polroles && v_users)
      -- The app reads this table to find the role. Its own rules refuse each write.
      AND c.relname <> 'user_restaurants'
    ORDER BY c.relname
  LOOP
    IF r.relname = ANY (v_readable) THEN
      -- Only for a command that a different rule permits.
      FOR w IN
        SELECT * FROM (VALUES ('a', 'insert', 'WITH CHECK'), ('w', 'update', 'USING'), ('d', 'delete', 'USING')) v(cmd, word, clause)
        WHERE EXISTS (SELECT 1 FROM pg_policy q WHERE q.polrelid = r.oid AND q.polpermissive AND q.polroles && v_users
                      AND q.polcmd::text IN (v.cmd, '*'))
      LOOP
        EXECUTE format('CREATE POLICY tax_preparer_no_%s ON public.%I AS RESTRICTIVE FOR %s TO authenticated %s (%s)',
          w.word, r.relname, w.word, w.clause, v_rule);
      END LOOP;
    ELSE
      EXECUTE format('CREATE POLICY tax_preparer_no_access ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (%s)', r.relname, v_rule);
    END IF;
  END LOOP;
END $$;

-- 3. The profiles of the team: name, email and phone. The caller keeps the own profile.
CREATE FUNCTION public.shares_restaurant_beyond_tax_role(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM user_restaurants me JOIN user_restaurants other USING (restaurant_id)
    WHERE me.user_id = auth.uid() AND other.user_id = p_user_id
      AND me.restaurant_id <> ALL (tax_preparer_restaurant_ids()));
$$;
REVOKE ALL ON FUNCTION public.shares_restaurant_beyond_tax_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shares_restaurant_beyond_tax_role(uuid) TO authenticated, service_role;
CREATE POLICY tax_preparer_own_profile ON public.profiles AS RESTRICTIVE FOR ALL TO authenticated
  USING (cardinality((SELECT public.tax_preparer_restaurant_ids())) = 0
         OR user_id = (SELECT auth.uid()) OR public.shares_restaurant_beyond_tax_role(user_id));

-- 4. This view runs with the rights of its owner, so the table rules do not apply.
DO $$
DECLARE
  v_old text := pg_get_viewdef('public.employees_secure'::regclass);
  v_new text := regexp_replace(v_old, '\(e\.user_id = auth\.uid\(\)\)\);\s*$',
    '(e.user_id = auth.uid())) AND (e.restaurant_id <> ALL ((SELECT public.tax_preparer_restaurant_ids())::uuid[]));');
BEGIN
  IF v_new = v_old THEN
    RAISE EXCEPTION 'The view employees_secure does not have the expected form';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.employees_secure WITH (security_barrier = true) AS ' || v_new;
END $$;

-- 5. The files. The first folder is the restaurant.
CREATE POLICY tax_preparer_no_files ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
  USING (((storage.foldername(name))[1] <> ALL ((SELECT public.tax_preparer_restaurant_ids())::text[])) IS NOT FALSE);

-- 6. The functions with the rights of their owner. The table rules do not apply
--    there. Each function below asked for a membership or for nothing, so this
--    check becomes its first statement. The rest of the body does not change.
CREATE FUNCTION public.refuse_tax_preparer(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_restaurant_id = ANY (tax_preparer_restaurant_ids()) THEN
    RAISE EXCEPTION 'Unauthorized: a tax preparer cannot use this function' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.refuse_tax_preparer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refuse_tax_preparer(uuid) TO authenticated, service_role;

-- 7. The functions that write the sales. This check replaces assert_sales_access,
--    which also accepts the right to view the statements. A signed-in user needs the right to
--    change transactions, or the right of the POS Sales page, which starts them.
--    A trigger can call some of them. The rules of the table checked that write.
CREATE FUNCTION public.assert_sales_write_access(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF pg_trigger_depth() > 0 THEN
    RETURN;
  END IF;
  IF auth.uid() IS NOT NULL
     AND NOT user_has_capability(p_restaurant_id, 'edit:transactions')
     AND NOT user_has_capability(p_restaurant_id, 'view:pos_sales') THEN
    RAISE EXCEPTION 'Unauthorized: user does not have access to this restaurant' USING ERRCODE = '42501';
  ELSIF auth.uid() IS NULL AND (
       COALESCE(auth.role(), 'none') NOT IN ('service_role', 'none')
    OR COALESCE(current_setting('role', true), 'none') IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'Unauthorized: sign in first' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.assert_sales_write_access(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_sales_write_access(uuid) TO service_role;

DO $$
DECLARE
  v_by_restaurant constant text[] := ARRAY[
    'advanced_product_search', 'fulltext_product_search', 'search_products_by_name', 'get_recipe_sales_stats',
    'archive_old_ai_chat_sessions', 'bulk_process_historical_sales', 'process_inventory_deduction',
    'process_unified_inventory_deduction', 'calculate_inventory_impact_for_product', 'check_sale_already_processed',
    'generate_po_number', 'upsert_product_supplier', 'claim_open_shift', 'copy_week_shifts', 'get_open_shifts',
    'publish_schedule', 'unpublish_schedule', 'delete_shift_series', 'get_shift_series_info', 'get_shift_protection_settings',
    'get_timeoff_day_counts', 'sync_sling_to_shifts_and_punches', 'get_labor_sales_analytics', 'get_sales_trends',
    'get_unified_sales_grouped_by_item', 'get_unified_sales_totals', 'restaurant_has_commissions', 'verify_employee_pin',
    'suggest_pending_outflow_matches', 'log_security_event'];
  v_sales_writers constant text[] := ARRAY[
    'aggregate_unified_sales_to_daily', 'sync_clover_to_unified_sales', 'sync_square_to_unified_sales', 'sync_shift4_to_unified_sales',
    'sync_toast_to_unified_sales', 'sync_focus_to_unified_sales', 'sync_focus_transactions_to_unified_sales',
    'sync_revel_to_unified_sales', 'revel_sync_financial_breakdown'];
  v_checks constant text := '\n\s*PERFORM (public\.)?assert_sales_access\(p_restaurant_id\);';
  r record;
  v_old text;
  v_new text;
BEGIN
  FOR r IN
    SELECT p.oid, l.lanname, c.chk
    FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
    JOIN (SELECT unnest(v_by_restaurant) AS name, 'refuse_tax_preparer(p_restaurant_id)' AS chk
          UNION ALL SELECT unnest(v_sales_writers), 'assert_sales_write_access(p_restaurant_id)'
          -- The restaurant comes from the row that the argument names.
          UNION ALL VALUES
            ('accept_shift_trade',     'refuse_tax_preparer((SELECT x.restaurant_id FROM public.shift_trades x WHERE x.id = p_trade_id))'),
            ('cancel_shift_trade',     'refuse_tax_preparer((SELECT x.restaurant_id FROM public.shift_trades x WHERE x.id = p_trade_id))'),
            ('calculate_worked_hours', 'refuse_tax_preparer((SELECT x.restaurant_id FROM public.employees x WHERE x.id = p_employee_id))'),
            ('get_employee_punch_status', 'refuse_tax_preparer((SELECT x.restaurant_id FROM public.employees x WHERE x.id = p_employee_id))'),
            ('complete_production_run', 'refuse_tax_preparer((SELECT x.restaurant_id FROM public.production_runs x WHERE x.id = p_run_id))'),
            ('get_product_cost_per_recipe_unit', 'refuse_tax_preparer((SELECT x.restaurant_id FROM public.products x WHERE x.id = product_id))'),
            -- These have no restaurant. No screen calls them.
            ('cleanup_expired_invitations',  'refuse_tax_preparer((public.tax_preparer_restaurant_ids())[1])'),
            ('cleanup_old_audit_logs',       'refuse_tax_preparer((public.tax_preparer_restaurant_ids())[1])'),
            ('cleanup_rate_limit_logs',      'refuse_tax_preparer((public.tax_preparer_restaurant_ids())[1])'),
            ('trigger_square_periodic_sync', 'refuse_tax_preparer((public.tax_preparer_restaurant_ids())[1])')
         ) AS c(name, chk) ON c.name = p.proname
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
      AND p.prorettype <> 'trigger'::regtype
  LOOP
    v_old := pg_get_functiondef(r.oid);
    IF r.lanname = 'sql' THEN
      v_new := regexp_replace(v_old, '(\nAS \$function\$)', E'\\1\n  SELECT public.' || r.chk || ';');
    ELSE
      -- One check in each function: this one replaces the older one.
      v_new := regexp_replace(regexp_replace(v_old, v_checks, ''), '\nBEGIN\s*\n', E'\nBEGIN\n  PERFORM public.' || r.chk || E';\n', 'i');
    END IF;
    IF position(r.chk IN v_new) = 0 THEN
      RAISE EXCEPTION 'The function % does not have the expected form', r.oid::regprocedure;
    END IF;
    EXECUTE v_new;
  END LOOP;
END $$;

-- The names and the email of the team
DO $$
DECLARE
  v_old text := pg_get_functiondef('public.get_users_by_ids(uuid[])'::regprocedure);
  v_new text := replace(v_old, 'WHERE mine.user_id = auth.uid()',
    'WHERE mine.user_id = auth.uid()' || chr(10) || '        AND mine.restaurant_id <> ALL (public.tax_preparer_restaurant_ids())');
BEGIN
  IF v_new = v_old THEN
    RAISE EXCEPTION 'The function get_users_by_ids does not have the expected form';
  END IF;
  EXECUTE v_new;
END $$;
