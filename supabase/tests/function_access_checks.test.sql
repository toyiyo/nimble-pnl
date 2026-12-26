-- pgTAP coverage for 20261224230000_function_access_checks.sql.
--
-- The callers are anon, a member of a different restaurant, a member with no
-- right, a permitted user, and the service role.
-- pg_temp.run_as() rolls back the effect of each call, so the cases do not
-- depend on each other. It returns 'ok:<value>' or the SQLSTATE of the error.
--
-- All data is invented and exists only in this transaction.
BEGIN;
SELECT plan(481);

-- ---------------------------------------------------------------------------
-- Fixtures: restaurant A (...a1) and restaurant B (...b1).
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE persona (name text PRIMARY KEY, uid uuid, role text, restaurant uuid);
INSERT INTO persona VALUES
  ('owner',              'fac00000-0000-4000-8000-000000000001', 'owner',                  'fac00000-0000-4000-8000-0000000000a1'),
  ('manager',            'fac00000-0000-4000-8000-000000000002', 'manager',                'fac00000-0000-4000-8000-0000000000a1'),
  ('operations_manager', 'fac00000-0000-4000-8000-000000000003', 'operations_manager',     'fac00000-0000-4000-8000-0000000000a1'),
  ('chef',               'fac00000-0000-4000-8000-000000000004', 'chef',                   'fac00000-0000-4000-8000-0000000000a1'),
  ('staff',              'fac00000-0000-4000-8000-000000000005', 'staff',                  'fac00000-0000-4000-8000-0000000000a1'),
  ('kiosk',              'fac00000-0000-4000-8000-000000000006', 'kiosk',                  'fac00000-0000-4000-8000-0000000000a1'),
  ('accountant',         'fac00000-0000-4000-8000-000000000007', 'collaborator_accountant','fac00000-0000-4000-8000-0000000000a1'),
  ('collab_inventory',   'fac00000-0000-4000-8000-000000000008', 'collaborator_inventory', 'fac00000-0000-4000-8000-0000000000a1'),
  ('collab_chef',        'fac00000-0000-4000-8000-000000000009', 'collaborator_chef',      'fac00000-0000-4000-8000-0000000000a1'),
  ('collab_operations',  'fac00000-0000-4000-8000-000000000011', 'collaborator_operations_manager', 'fac00000-0000-4000-8000-0000000000a1'),
  ('custom_scheduler',   'fac00000-0000-4000-8000-000000000012', 'collaborator_custom',    'fac00000-0000-4000-8000-0000000000a1'),
  ('custom_viewer',      'fac00000-0000-4000-8000-000000000013', 'collaborator_custom',    'fac00000-0000-4000-8000-0000000000a1'),
  ('outsider',           'fac00000-0000-4000-8000-000000000010', 'owner',                  'fac00000-0000-4000-8000-0000000000b1');

INSERT INTO auth.users (id, email) SELECT uid, 'fac-' || name || '@example.test' FROM persona;
INSERT INTO public.restaurants (id, name) VALUES
  ('fac00000-0000-4000-8000-0000000000a1', 'Access Check Restaurant A'),
  ('fac00000-0000-4000-8000-0000000000b1', 'Access Check Restaurant B');
INSERT INTO public.user_restaurants (user_id, restaurant_id, role)
  SELECT uid, restaurant, role FROM persona;


-- Two custom roles: one has scheduling at the manage level only. The other one
-- has the view level of scheduling and recipes.
INSERT INTO public.roles (id, restaurant_id, name, flavor, builtin) VALUES
  ('fac00000-0000-4000-8000-000000000201', 'fac00000-0000-4000-8000-0000000000a1', 'Invented Scheduler', 'collaborator', false),
  ('fac00000-0000-4000-8000-000000000202', 'fac00000-0000-4000-8000-0000000000a1', 'Invented Viewer', 'collaborator', false);
INSERT INTO public.role_areas (role_id, area_key, level) VALUES
  ('fac00000-0000-4000-8000-000000000201', 'scheduling', 'manage'),
  ('fac00000-0000-4000-8000-000000000202', 'scheduling', 'view'),
  ('fac00000-0000-4000-8000-000000000202', 'recipes', 'view');
UPDATE public.user_restaurants SET role_id = 'fac00000-0000-4000-8000-000000000201'
  WHERE user_id = 'fac00000-0000-4000-8000-000000000012';
UPDATE public.user_restaurants SET role_id = 'fac00000-0000-4000-8000-000000000202'
  WHERE user_id = 'fac00000-0000-4000-8000-000000000013';

INSERT INTO public.employees (id, restaurant_id, name, position) VALUES
  ('fac00000-0000-4000-8000-0000000000e1', 'fac00000-0000-4000-8000-0000000000a1', 'Employee A', 'Server'),
  ('fac00000-0000-4000-8000-0000000000e2', 'fac00000-0000-4000-8000-0000000000b1', 'Employee B', 'Server');
INSERT INTO public.shifts (id, restaurant_id, employee_id, start_time, end_time, position) VALUES
  ('fac00000-0000-4000-8000-0000000000f1', 'fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-0000000000e1', '2031-03-04 15:00+00', '2031-03-04 20:00+00', 'Server'),
  ('fac00000-0000-4000-8000-0000000000f2', 'fac00000-0000-4000-8000-0000000000b1', 'fac00000-0000-4000-8000-0000000000e2', '2031-03-04 15:00+00', '2031-03-04 20:00+00', 'Server');
INSERT INTO public.products (id, restaurant_id, sku, name, cost_per_unit) VALUES
  ('fac00000-0000-4000-8000-0000000000c1', 'fac00000-0000-4000-8000-0000000000a1', 'FAC-1', 'Zanzibar Pepper', 7),
  ('fac00000-0000-4000-8000-0000000000c2', 'fac00000-0000-4000-8000-0000000000b1', 'FAC-2', 'Zanzibar Pepper', 9);
INSERT INTO public.suppliers (id, restaurant_id, name) VALUES
  ('fac00000-0000-4000-8000-0000000000d1', 'fac00000-0000-4000-8000-0000000000a1', 'Invented Foods'),
  ('fac00000-0000-4000-8000-0000000000d2', 'fac00000-0000-4000-8000-0000000000b1', 'Invented Foods');
INSERT INTO public.inventory_transactions (restaurant_id, product_id, transaction_type, quantity, reference_id) VALUES
  ('fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-0000000000c1', 'usage', -1, 'Soup_2031-03-04');

-- A recipe that uses one unit of the product, and the automatic deduction.
INSERT INTO public.recipes (id, restaurant_id, name, pos_item_name, is_active) VALUES
  ('fac00000-0000-4000-8000-000000000301', 'fac00000-0000-4000-8000-0000000000a1', 'Soup', 'Soup', true);
INSERT INTO public.recipe_ingredients (recipe_id, product_id, quantity, unit) VALUES
  ('fac00000-0000-4000-8000-000000000301', 'fac00000-0000-4000-8000-0000000000c1', 1, 'unit');
INSERT INTO public.auto_deduction_settings (restaurant_id, enabled) VALUES
  ('fac00000-0000-4000-8000-0000000000a1', true);

CREATE FUNCTION pg_temp.run_as(p_who text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_uid    uuid;
  v_role   text := CASE p_who WHEN 'anon' THEN 'anon' WHEN 'service_role' THEN 'service_role' ELSE 'authenticated' END;
  v_claims jsonb := jsonb_build_object('role', v_role);
  v_value  text;
BEGIN
  IF v_role = 'authenticated' THEN
    SELECT uid INTO STRICT v_uid FROM persona WHERE name = p_who;
    v_claims := v_claims || jsonb_build_object('sub', v_uid);
  END IF;
  BEGIN
    PERFORM set_config('request.jwt.claims', v_claims::text, true);
    EXECUTE format('SET LOCAL ROLE %I', v_role);
    EXECUTE p_sql INTO v_value;
    RAISE EXCEPTION USING ERRCODE = 'P0T01', MESSAGE = COALESCE(v_value, '');
  EXCEPTION
    WHEN SQLSTATE 'P0T01' THEN RETURN 'ok:' || SQLERRM;
    WHEN OTHERS THEN RETURN SQLSTATE;
  END;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. The matrix. `expected` is a LIKE pattern.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE call (fn text PRIMARY KEY, sql text);
INSERT INTO call VALUES
  ('copy_week_shifts', $q$ SELECT (copy_week_shifts('fac00000-0000-4000-8000-0000000000a1', '2031-03-03 00:00+00', '2031-03-09 23:59+00',
      '[{"employee_id":"fac00000-0000-4000-8000-0000000000e1","start_time":"2031-03-05T15:00:00Z","end_time":"2031-03-05T20:00:00Z","break_duration":0,"position":"Server"}]'))->>'copied_count' $q$),
  ('delete_shift_series', $q$ SELECT deleted_count FROM delete_shift_series('fac00000-0000-4000-8000-0000000000f1', 'fac00000-0000-4000-8000-0000000000a1', 'all') $q$),
  ('publish_schedule', $q$ SELECT publish_schedule('fac00000-0000-4000-8000-0000000000a1', '2031-03-03', '2031-03-09') IS NOT NULL $q$),
  ('unpublish_schedule', $q$ SELECT unpublish_schedule('fac00000-0000-4000-8000-0000000000a1', '2031-03-03', '2031-03-09') $q$),
  ('upsert_product_supplier', $q$ SELECT upsert_product_supplier('fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-0000000000c1', 'fac00000-0000-4000-8000-0000000000d1', 3, 1) $q$),
  ('bulk_set_employee_availability', $q$ SELECT rows_inserted FROM bulk_set_employee_availability('fac00000-0000-4000-8000-0000000000a1', ARRAY['fac00000-0000-4000-8000-0000000000e1']::uuid[],
      '[{"day_of_week":1,"is_available":true,"start_time":"09:00","end_time":"17:00","start_time_local":"09:00","end_time_local":"17:00"}]') $q$),
  ('process_unified_inventory_deduction', $q$ SELECT process_unified_inventory_deduction('fac00000-0000-4000-8000-0000000000a1', 'Soup', 1, '2031-03-06')->>'recipe_name' $q$),
  ('bulk_process_historical_sales', $q$ SELECT bulk_process_historical_sales('fac00000-0000-4000-8000-0000000000a1', '2031-03-01', '2031-03-02')->>'done' $q$),
  ('generate_po_number', $q$ SELECT generate_po_number('fac00000-0000-4000-8000-0000000000a1') LIKE 'PO-____-______' $q$),
  ('search_products_by_name', $q$ SELECT count(*) FROM search_products_by_name('fac00000-0000-4000-8000-0000000000a1', 'Zanzibar') $q$),
  ('fulltext_product_search', $q$ SELECT count(*) > 0 FROM fulltext_product_search('fac00000-0000-4000-8000-0000000000a1', 'Zanzibar') $q$),
  ('advanced_product_search', $q$ SELECT count(*) FROM advanced_product_search('fac00000-0000-4000-8000-0000000000a1', 'Zanzibar Pepper') $q$),
  ('get_product_cost_per_recipe_unit', $q$ SELECT get_product_cost_per_recipe_unit('fac00000-0000-4000-8000-0000000000c1') > 0 $q$),
  ('check_sale_already_processed', $q$ SELECT check_sale_already_processed('fac00000-0000-4000-8000-0000000000a1', 'Soup', 1, '2031-03-04') $q$),
  ('suggest_supplier_for_payee', $q$ SELECT count(*) > 0 FROM suggest_supplier_for_payee('fac00000-0000-4000-8000-0000000000a1', 'Invented Foods') $q$),
  ('get_shift_series_info', $q$ SELECT series_count FROM get_shift_series_info('fac00000-0000-4000-8000-0000000000f1', 'fac00000-0000-4000-8000-0000000000a1') $q$),
  ('shift_template_assigned_count', $q$ SELECT shift_template_assigned_count('fac00000-0000-4000-8000-0000000000a1', gen_random_uuid(), '2031-03-04', 'UTC') $q$),
  ('sync_sling_to_shifts_and_punches', $q$ SELECT sync_sling_to_shifts_and_punches('fac00000-0000-4000-8000-0000000000a1', '2031-03-01', '2031-03-02') $q$),
  ('archive_old_ai_chat_sessions', $q$ SELECT archive_old_ai_chat_sessions('fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-000000000001') $q$),
  ('cleanup_expired_invitations', $q$ SELECT cleanup_expired_invitations() $q$),
  ('cleanup_old_audit_logs', $q$ SELECT cleanup_old_audit_logs() $q$),
  ('cleanup_rate_limit_logs', $q$ SELECT cleanup_rate_limit_logs() $q$),
  ('has_subscription_feature', $q$ SELECT has_subscription_feature('fac00000-0000-4000-8000-0000000000a1', 'basic_pnl') $q$),
  ('get_effective_subscription_tier', $q$ SELECT get_effective_subscription_tier('fac00000-0000-4000-8000-0000000000a1') IS NOT NULL $q$),
  ('get_owner_restaurant_count', $q$ SELECT get_owner_restaurant_count() $q$);

CREATE TEMP TABLE expectation (fn text, who text, expected text);

-- anon executes none of them.
INSERT INTO expectation SELECT fn, 'anon', '42501' FROM call;

-- Permitted users, per function.
INSERT INTO expectation
SELECT fn, unnest(ok_roles), ok_value FROM (VALUES
  ('copy_week_shifts',                 ARRAY['owner','manager','operations_manager','chef','custom_viewer','service_role'], 'ok:1'),
  ('delete_shift_series',              ARRAY['owner','manager','operations_manager','chef','custom_viewer','service_role'], 'ok:1'),
  ('publish_schedule',                 ARRAY['owner','manager','operations_manager','chef','custom_viewer'], 'ok:t%'),
  ('unpublish_schedule',               ARRAY['owner','manager','operations_manager','chef','custom_viewer'], 'ok:0'),
  ('upsert_product_supplier',          ARRAY['owner','manager','operations_manager','chef','collab_inventory','collab_chef','service_role'], 'ok:'),
  ('bulk_set_employee_availability',   ARRAY['owner','manager'], 'ok:1'),
  ('process_unified_inventory_deduction', ARRAY['owner','manager','operations_manager','chef','collab_inventory','collab_chef','custom_viewer','service_role'], 'ok:Soup'),
  ('bulk_process_historical_sales',    ARRAY['custom_viewer','owner','manager','operations_manager','chef','collab_inventory','collab_chef','service_role'], 'ok:t%'),
  ('generate_po_number',               ARRAY['owner','manager','operations_manager','collab_inventory','service_role'], 'ok:t%'),
  ('search_products_by_name',          ARRAY['owner','chef','collab_inventory','collab_chef','service_role'], 'ok:1'),
  ('fulltext_product_search',          ARRAY['owner','chef','collab_inventory','collab_chef','service_role'], 'ok:t%'),
  ('advanced_product_search',          ARRAY['owner','chef','collab_inventory','collab_chef','service_role'], 'ok:1'),
  ('get_product_cost_per_recipe_unit', ARRAY['owner','chef','collab_inventory','collab_chef','service_role'], 'ok:t%'),
  ('check_sale_already_processed',     ARRAY['owner','chef','collab_inventory','collab_chef','service_role'], 'ok:t%'),
  ('suggest_supplier_for_payee',       ARRAY['owner','manager','accountant','service_role'], 'ok:t%'),
  ('get_shift_series_info',            ARRAY['owner','manager','operations_manager','service_role'], 'ok:1'),
  ('shift_template_assigned_count',    ARRAY['service_role'], 'ok:0'),
  ('sync_sling_to_shifts_and_punches', ARRAY['service_role'], 'ok:%'),
  ('archive_old_ai_chat_sessions',     ARRAY['service_role'], 'ok:0'),
  ('cleanup_expired_invitations',      ARRAY['service_role'], 'ok:'),
  ('cleanup_old_audit_logs',           ARRAY['service_role'], 'ok:'),
  ('cleanup_rate_limit_logs',          ARRAY['service_role'], 'ok:'),
  ('has_subscription_feature',         ARRAY['owner','service_role'], 'ok:t%'),
  ('get_effective_subscription_tier',  ARRAY['owner','service_role'], 'ok:t%'),
  ('get_owner_restaurant_count',       ARRAY['owner'], 'ok:1')
) AS v(fn, ok_roles, ok_value);

-- A member of a different restaurant and a member with no right.
INSERT INTO expectation
SELECT fn, who, CASE fn WHEN 'search_products_by_name' THEN 'ok:0' ELSE '42501' END
FROM call CROSS JOIN unnest(ARRAY['outsider','staff','kiosk']) AS who
WHERE fn NOT IN ('has_subscription_feature','get_effective_subscription_tier','get_owner_restaurant_count')
  AND NOT (fn = 'suggest_supplier_for_payee' AND who <> 'outsider');
INSERT INTO expectation VALUES
  ('copy_week_shifts', 'custom_scheduler', 'ok:1'),
  ('publish_schedule', 'custom_scheduler', 'ok:t%'),
  ('get_shift_series_info', 'custom_scheduler', 'ok:1'),
  ('upsert_product_supplier', 'custom_scheduler', '42501'),
  ('advanced_product_search', 'custom_scheduler', '42501'),
  ('copy_week_shifts', 'collab_operations', 'ok:1'),
  ('upsert_product_supplier', 'collab_operations', 'ok:'),
  ('generate_po_number', 'collab_operations', 'ok:t%'),
  ('copy_week_shifts', 'accountant', '42501'),
  ('delete_shift_series', 'accountant', '42501'),
  ('publish_schedule', 'collab_chef', '42501'),
  ('upsert_product_supplier', 'accountant', '42501'),
  ('process_unified_inventory_deduction', 'accountant', '42501'),
  ('process_unified_inventory_deduction', 'custom_scheduler', '42501'),
  ('unpublish_schedule', 'collab_inventory', '42501'),
  ('generate_po_number', 'chef', '42501'),
  ('bulk_process_historical_sales', 'accountant', '42501'),
  ('advanced_product_search', 'accountant', '42501');

SELECT alike(pg_temp.run_as(e.who, c.sql), e.expected, e.fn || ' as ' || e.who || ' gives ' || e.expected)
FROM expectation e JOIN call c USING (fn) ORDER BY e.fn, e.who;

-- The HTTP call of this function must not run in a test, so check the grant.
SELECT is(
  (SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r
   WHERE has_function_privilege(r, 'public.trigger_square_periodic_sync()', 'EXECUTE')),
  'service_role', 'only the service role executes trigger_square_periodic_sync');

-- ---------------------------------------------------------------------------
-- 2. The ids in the input must belong to the restaurant.
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.run_as('owner', $q$ SELECT copy_week_shifts('fac00000-0000-4000-8000-0000000000a1', '2031-03-03 00:00+00', '2031-03-09 23:59+00',
  '[{"employee_id":"fac00000-0000-4000-8000-0000000000e2","start_time":"2031-03-05T15:00:00Z","end_time":"2031-03-05T20:00:00Z","break_duration":0,"position":"Server"}]') $q$),
  '42501', 'copy_week_shifts refuses an employee of a different restaurant');
SELECT is(pg_temp.run_as('owner', $q$ SELECT deleted_count FROM delete_shift_series('fac00000-0000-4000-8000-0000000000f2', 'fac00000-0000-4000-8000-0000000000a1', 'all') $q$),
  'ok:0', 'delete_shift_series deletes no shift of a different restaurant');
SELECT is(pg_temp.run_as('owner', $q$ SELECT upsert_product_supplier('fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-0000000000c2', 'fac00000-0000-4000-8000-0000000000d1', 3, 1) $q$),
  '42501', 'upsert_product_supplier refuses a product of a different restaurant');
SELECT is(pg_temp.run_as('owner', $q$ SELECT upsert_product_supplier('fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-0000000000c1', 'fac00000-0000-4000-8000-0000000000d2', 3, 1) $q$),
  '42501', 'upsert_product_supplier refuses a supplier of a different restaurant');

-- ---------------------------------------------------------------------------
-- 3. Purchase order numbers.
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.run_as('collab_inventory', $q$ INSERT INTO purchase_orders (restaurant_id) VALUES ('fac00000-0000-4000-8000-0000000000a1') RETURNING po_number LIKE 'PO-____-______' $q$),
  'ok:true', 'a new purchase order still gets its number');
SELECT is(pg_temp.run_as('service_role', $q$ INSERT INTO purchase_orders (restaurant_id) VALUES ('fac00000-0000-4000-8000-0000000000a1') RETURNING po_number LIKE 'PO-____-______' $q$),
  'ok:true', 'a purchase order from the server still gets its number');
SELECT is(pg_temp.run_as(who, $q$ INSERT INTO po_number_counters (restaurant_id, year, counter) VALUES ('fac00000-0000-4000-8000-0000000000a1', 2031, 5) RETURNING counter $q$),
  expected, 'po_number_counters as ' || who)
FROM (VALUES ('anon','42501'), ('owner','42501'), ('outsider','42501'), ('service_role','ok:5')) v(who, expected);

-- ---------------------------------------------------------------------------
-- 4. user_restaurants.
-- ---------------------------------------------------------------------------
SELECT is(pg_temp.run_as('staff', $q$ UPDATE user_restaurants SET restaurant_id = 'fac00000-0000-4000-8000-0000000000b1' WHERE user_id = auth.uid() RETURNING role $q$),
  '42501', 'a member cannot change restaurant_id');
SELECT is(pg_temp.run_as('owner', $q$ UPDATE user_restaurants SET user_id = 'fac00000-0000-4000-8000-000000000010' WHERE user_id = 'fac00000-0000-4000-8000-000000000005' RETURNING role $q$),
  '42501', 'an owner cannot change user_id');
SELECT is(pg_temp.run_as('service_role', $q$ UPDATE user_restaurants SET restaurant_id = 'fac00000-0000-4000-8000-0000000000b1' WHERE user_id = 'fac00000-0000-4000-8000-000000000005' RETURNING role $q$),
  'ok:staff', 'the server can still change restaurant_id');
SELECT is(pg_temp.run_as('staff', $q$ UPDATE user_restaurants SET role = 'kiosk' WHERE user_id = auth.uid() RETURNING role $q$),
  '42501', 'a member cannot change the own role');
SELECT is(pg_temp.run_as('manager', $q$ UPDATE user_restaurants SET role = 'staff' WHERE user_id = auth.uid() RETURNING role $q$),
  '42501', 'a manager cannot change the own role directly');
SELECT is(pg_temp.run_as('staff', $q$ UPDATE user_restaurants SET role_id = builtin_role_id_for('staff') WHERE user_id = auth.uid() RETURNING role $q$),
  '42501', 'a member cannot change the own role_id');
SELECT is(pg_temp.run_as('staff', $q$ UPDATE user_restaurants SET role = 'staff' WHERE user_id = auth.uid() RETURNING role $q$),
  'ok:staff', 'an update that changes nothing still works');
SELECT is(pg_temp.run_as('owner', $q$ UPDATE user_restaurants SET role = 'chef' WHERE user_id = 'fac00000-0000-4000-8000-000000000005' RETURNING role $q$),
  'ok:chef', 'an owner can change the role of a member');
SELECT is(pg_temp.run_as('owner', $q$ UPDATE user_restaurants SET role = 'manager' WHERE user_id = auth.uid() RETURNING role $q$),
  'ok:manager', 'an owner can change the own role');
SELECT is(pg_temp.run_as('manager', $q$ SELECT assign_membership_role((SELECT id FROM user_restaurants WHERE user_id = 'fac00000-0000-4000-8000-000000000005'), 'chef') $q$),
  'ok:', 'a manager can change a role through assign_membership_role');
SELECT is(pg_temp.run_as('service_role', $q$ INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('fac00000-0000-4000-8000-000000000006', 'fac00000-0000-4000-8000-0000000000a1', 'kiosk')
  ON CONFLICT (user_id, restaurant_id) DO UPDATE SET user_id = EXCLUDED.user_id, restaurant_id = EXCLUDED.restaurant_id, role = EXCLUDED.role RETURNING role $q$),
  'ok:kiosk', 'the kiosk upsert of the server still works');
SELECT is(pg_temp.run_as('owner', $q$ DELETE FROM user_restaurants WHERE user_id = 'fac00000-0000-4000-8000-000000000005' RETURNING role $q$),
  'ok:staff', 'an owner can still delete a membership');

-- ---------------------------------------------------------------------------
-- 5. A new sale still deducts the stock through the trigger. The second
--    statement of the call reads the stock transaction of the sale.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.sale_deducts(p_id text) RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT count(*) FROM inventory_transactions WHERE reference_id LIKE p_id || '_Soup_%' AND transaction_type = 'usage';
$$;
CREATE FUNCTION pg_temp.add_sale(p_id text) RETURNS bigint
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.unified_sales (restaurant_id, pos_system, external_order_id, item_name, quantity, sale_date)
  VALUES ('fac00000-0000-4000-8000-0000000000a1', 'manual', p_id, 'Soup', 1, '2031-03-07');
  RETURN pg_temp.sale_deducts(p_id);
END;
$$;
SELECT is(pg_temp.run_as(who, $q$ SELECT pg_temp.add_sale('fac-sale') $q$), expected, 'a sale as ' || who || ' gives ' || expected)
FROM (VALUES ('owner','ok:1'), ('chef','ok:1'), ('staff','ok:1'), ('service_role','ok:1'),
             -- The INSERT policy of unified_sales does not include these roles.
             ('kiosk','42501'), ('outsider','42501')) v(who, expected);

-- ---------------------------------------------------------------------------
-- 6. Functions that need a signed-in user. The arguments name the restaurant
--    or a row that does not exist, so a permitted call gives a value or an
--    error of the function itself. It does not give 42501.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE signed_in_call (sig text PRIMARY KEY, sql text);
INSERT INTO signed_in_call VALUES
  ('aggregate_inventory_usage_to_daily_food_costs(uuid,date)', $q$ SELECT count(*) FROM aggregate_inventory_usage_to_daily_food_costs('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date) $q$),
  ('aggregate_unified_sales_to_daily(uuid,date)', $q$ SELECT count(*) FROM aggregate_unified_sales_to_daily('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date) $q$),
  ('apply_reconciliation_adjustment(uuid)', $q$ SELECT count(*) FROM apply_reconciliation_adjustment('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('calculate_asset_depreciation(uuid,date,date)', $q$ SELECT count(*) FROM calculate_asset_depreciation('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date, '2031-03-04'::date) $q$),
  ('calculate_daily_pnl(uuid,date)', $q$ SELECT count(*) FROM calculate_daily_pnl('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date) $q$),
  ('calculate_square_daily_pnl(uuid,date)', $q$ SELECT count(*) FROM calculate_square_daily_pnl('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date) $q$),
  ('categorize_bank_transaction(uuid,uuid,text,text,uuid)', $q$ SELECT count(*) FROM categorize_bank_transaction('fac00000-0000-4000-8000-0000000000a1'::uuid, 'fac00000-0000-4000-8000-0000000000a1'::uuid, 'fac'::text, 'fac'::text, 'fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('categorize_bank_transaction(uuid,uuid,uuid)', $q$ SELECT count(*) FROM categorize_bank_transaction('fac00000-0000-4000-8000-0000000000a1'::uuid, 'fac00000-0000-4000-8000-0000000000a1'::uuid, 'fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('categorize_bank_transaction_split(uuid,jsonb,uuid)', $q$ SELECT count(*) FROM categorize_bank_transaction_split('fac00000-0000-4000-8000-0000000000a1'::uuid, '[]'::jsonb, 'fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('check_reconciliation_boundary(uuid)', $q$ SELECT count(*) FROM check_reconciliation_boundary('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('compute_account_balance(uuid,date)', $q$ SELECT count(*) FROM compute_account_balance('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date) $q$),
  ('exclude_bank_transaction(uuid,text)', $q$ SELECT count(*) FROM exclude_bank_transaction('fac00000-0000-4000-8000-0000000000a1'::uuid, 'fac'::text) $q$),
  ('get_pass_through_totals(uuid,date,date)', $q$ SELECT count(*) FROM get_pass_through_totals('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date, '2031-03-04'::date) $q$),
  ('get_revenue_by_account(uuid,date,date)', $q$ SELECT count(*) FROM get_revenue_by_account('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date, '2031-03-04'::date) $q$),
  ('get_uncovered_bank_patterns(uuid,integer)', $q$ SELECT count(*) FROM get_uncovered_bank_patterns('fac00000-0000-4000-8000-0000000000a1'::uuid, 2) $q$),
  ('get_uncovered_pos_patterns(uuid,integer)', $q$ SELECT count(*) FROM get_uncovered_pos_patterns('fac00000-0000-4000-8000-0000000000a1'::uuid, 2) $q$),
  ('log_security_event(text,uuid,jsonb,text)', $q$ SELECT count(*) FROM log_security_event('fac'::text, 'fac00000-0000-4000-8000-0000000000a1'::uuid, '[]'::jsonb, 'fac'::text) $q$),
  ('mark_as_transfer(uuid,uuid)', $q$ SELECT count(*) FROM mark_as_transfer('fac00000-0000-4000-8000-0000000000a1'::uuid, 'fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('post_asset_depreciation(uuid,date,date)', $q$ SELECT count(*) FROM post_asset_depreciation('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date, '2031-03-04'::date) $q$),
  ('rebuild_account_balances(uuid)', $q$ SELECT count(*) FROM rebuild_account_balances('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('revel_backfill_sold_at_for_restaurant(uuid)', $q$ SELECT count(*) FROM revel_backfill_sold_at_for_restaurant('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('revel_sync_financial_breakdown(text,uuid)', $q$ SELECT count(*) FROM revel_sync_financial_breakdown('fac'::text, 'fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('split_asset(uuid,integer,uuid)', $q$ SELECT count(*) FROM split_asset('fac00000-0000-4000-8000-0000000000a1'::uuid, 2, 'fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('split_bank_transaction(uuid,jsonb)', $q$ SELECT count(*) FROM split_bank_transaction('fac00000-0000-4000-8000-0000000000a1'::uuid, '[]'::jsonb) $q$),
  ('split_pos_sale(uuid,jsonb)', $q$ SELECT count(*) FROM split_pos_sale('fac00000-0000-4000-8000-0000000000a1'::uuid, '[]'::jsonb) $q$),
  ('sync_clover_to_unified_sales(uuid)', $q$ SELECT count(*) FROM sync_clover_to_unified_sales('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('sync_focus_transactions_to_unified_sales(uuid)', $q$ SELECT count(*) FROM sync_focus_transactions_to_unified_sales('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('sync_focus_transactions_to_unified_sales(uuid,date,date)', $q$ SELECT count(*) FROM sync_focus_transactions_to_unified_sales('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date, '2031-03-04'::date) $q$),
  ('sync_shift4_to_unified_sales(uuid)', $q$ SELECT count(*) FROM sync_shift4_to_unified_sales('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('sync_square_to_unified_sales(uuid)', $q$ SELECT count(*) FROM sync_square_to_unified_sales('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('sync_toast_to_unified_sales(uuid)', $q$ SELECT count(*) FROM sync_toast_to_unified_sales('fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('sync_toast_to_unified_sales(uuid,date,date)', $q$ SELECT count(*) FROM sync_toast_to_unified_sales('fac00000-0000-4000-8000-0000000000a1'::uuid, '2031-03-04'::date, '2031-03-04'::date) $q$),
  ('toast_sync_financial_breakdown(text,uuid)', $q$ SELECT count(*) FROM toast_sync_financial_breakdown('fac'::text, 'fac00000-0000-4000-8000-0000000000a1'::uuid) $q$),
  ('verify_employee_pin(uuid,text)', $q$ SELECT count(*) FROM verify_employee_pin('fac00000-0000-4000-8000-0000000000a1'::uuid, 'fac'::text) $q$);

SELECT is(pg_temp.run_as('anon', sql), '42501', sig || ' refuses anon') FROM signed_in_call ORDER BY sig;
SELECT isnt(pg_temp.run_as('service_role', sql), '42501', sig || ' accepts the service role') FROM signed_in_call
WHERE sig NOT IN ('apply_reconciliation_adjustment(uuid)', 'post_asset_depreciation(uuid,date,date)') ORDER BY sig;
-- The ledger closes the old adjustment for each caller. The depreciation needs a user.
SELECT is(pg_temp.run_as('service_role', sql), '42501', sig || ' refuses the service role') FROM signed_in_call
WHERE sig IN ('apply_reconciliation_adjustment(uuid)', 'post_asset_depreciation(uuid,date,date)') ORDER BY sig;
-- These functions are for the server only.
CREATE TEMP TABLE server_only (sig text PRIMARY KEY);
INSERT INTO server_only SELECT sig FROM signed_in_call
WHERE split_part(sig, '(', 1) IN (
  'aggregate_inventory_usage_to_daily_food_costs',
  'calculate_daily_pnl',
  'calculate_square_daily_pnl',
  'apply_reconciliation_adjustment',
  'compute_account_balance',
  'mark_as_transfer',
  'revel_backfill_sold_at_for_restaurant',
  'revel_sync_financial_breakdown',
  'toast_sync_financial_breakdown',
  'sync_focus_transactions_to_unified_sales',
  'verify_employee_pin',
  'log_security_event'
);
SELECT isnt(pg_temp.run_as('owner', sql), '42501', sig || ' accepts an owner')
FROM signed_in_call WHERE sig NOT IN (SELECT sig FROM server_only)
  -- These find the restaurant from an id. Section 7 gives them an id that exists.
  AND sig NOT LIKE ALL (ARRAY['compute_account_balance(%', 'calculate_asset_depreciation(%',
    'post_asset_depreciation(%', 'mark_as_transfer(%', 'split_bank_transaction(%', 'categorize_bank_transaction(uuid,uuid,text,%'])
ORDER BY sig;
SELECT is(pg_temp.run_as('owner', sql), '42501', sig || ' refuses a signed-in user')
FROM signed_in_call WHERE sig IN (SELECT sig FROM server_only) ORDER BY sig;

-- ---------------------------------------------------------------------------
-- 7. The check of the restaurant in the financial functions.
-- ---------------------------------------------------------------------------
INSERT INTO public.chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('fac00000-0000-4000-8000-000000000401', 'fac00000-0000-4000-8000-0000000000a1', '1000', 'Invented Cash', 'asset', 'cash', 'debit'),
  ('fac00000-0000-4000-8000-000000000402', 'fac00000-0000-4000-8000-0000000000a1', '6000', 'Invented Expense', 'expense', 'operating_expenses', 'debit'),
  ('fac00000-0000-4000-8000-000000000403', 'fac00000-0000-4000-8000-0000000000a1', '1500', 'Invented Depreciation', 'asset', 'fixed_assets', 'credit');
INSERT INTO public.connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('fac00000-0000-4000-8000-000000000501', 'fac00000-0000-4000-8000-0000000000a1', 'fca_invented_a', 'Invented Bank');
INSERT INTO public.bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount) VALUES
  ('fac00000-0000-4000-8000-000000000601', 'fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-000000000501', 'txn_invented_1', '2031-03-04', 'Out', -50),
  ('fac00000-0000-4000-8000-000000000602', 'fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-000000000501', 'txn_invented_2', '2031-03-04', 'In', 50);
INSERT INTO public.bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized) VALUES
  ('fac00000-0000-4000-8000-000000000603', 'fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-000000000501', 'txn_invented_3', '2031-03-04', 'Out', -20, 'fac00000-0000-4000-8000-000000000402', true);
INSERT INTO public.assets (id, restaurant_id, name, category, purchase_date, unit_cost, salvage_value, useful_life_months,
    depreciation_expense_account_id, accumulated_depreciation_account_id) VALUES
  ('fac00000-0000-4000-8000-000000000701', 'fac00000-0000-4000-8000-0000000000a1', 'Invented Oven', 'Kitchen Equipment', '2031-01-01', 1200, 0, 12,
    'fac00000-0000-4000-8000-000000000402', 'fac00000-0000-4000-8000-000000000403');

CREATE TEMP TABLE money_call (fn text PRIMARY KEY, allowed text[], ok_value text, sql text);
INSERT INTO money_call VALUES
  ('rebuild_account_balances', ARRAY['owner','manager','accountant','service_role'], 'ok:3',
    $q$ SELECT rebuild_account_balances('fac00000-0000-4000-8000-0000000000a1') $q$),
  ('compute_account_balance', ARRAY['service_role'], 'ok:0',
    $q$ SELECT compute_account_balance('fac00000-0000-4000-8000-000000000401', '2031-03-04') $q$),
  ('check_reconciliation_boundary', ARRAY['owner','manager','accountant','service_role'], 'ok:false',
    $q$ SELECT check_reconciliation_boundary('fac00000-0000-4000-8000-0000000000a1')->>'has_violation' $q$),
  ('apply_reconciliation_adjustment', ARRAY[]::text[], NULL,
    $q$ SELECT apply_reconciliation_adjustment('fac00000-0000-4000-8000-0000000000a1')->>'adjusted' $q$),
  ('categorize_bank_transaction', ARRAY['owner','manager','accountant','service_role'], 'ok:true',
    $q$ SELECT categorize_bank_transaction(p_transaction_id => 'fac00000-0000-4000-8000-000000000601', p_category_id => 'fac00000-0000-4000-8000-000000000402', p_restaurant_id => 'fac00000-0000-4000-8000-0000000000a1')->>'success' $q$),
  ('categorize_bank_transaction, five arguments', ARRAY['owner','manager','accountant'], 'ok:true',
    $q$ SELECT categorize_bank_transaction(p_transaction_id => 'fac00000-0000-4000-8000-000000000601', p_category_id => 'fac00000-0000-4000-8000-000000000402', p_description => 'x', p_normalized_payee => NULL, p_supplier_id => NULL)->>'success' $q$),
  ('categorize_bank_transaction, the same category', ARRAY['owner','manager','accountant'], 'ok:true',
    $q$ SELECT categorize_bank_transaction(p_transaction_id => 'fac00000-0000-4000-8000-000000000603', p_category_id => 'fac00000-0000-4000-8000-000000000402', p_description => 'x', p_normalized_payee => NULL, p_supplier_id => NULL)->>'success' $q$),
  ('sync_toast_to_unified_sales, a date range', ARRAY['owner','manager','chef','accountant','service_role'], 'ok:0',
    $q$ SELECT sync_toast_to_unified_sales('fac00000-0000-4000-8000-0000000000a1', '2031-03-01', '2031-03-31') $q$),
  ('split_bank_transaction', ARRAY['owner','manager','accountant','service_role'], 'ok:true',
    $q$ SELECT split_bank_transaction('fac00000-0000-4000-8000-000000000601', '[{"category_id":"fac00000-0000-4000-8000-000000000402","amount":50,"description":"x"}]')->>'success' $q$),
  -- The next block tests the service role.
  ('mark_as_transfer', ARRAY[]::text[], NULL,
    $q$ SELECT mark_as_transfer('fac00000-0000-4000-8000-000000000601', 'fac00000-0000-4000-8000-000000000602')->>'success' $q$),
  ('calculate_asset_depreciation', ARRAY['owner','manager','accountant','service_role'], 'ok:1',
    $q$ SELECT count(*) FROM calculate_asset_depreciation('fac00000-0000-4000-8000-000000000701', '2031-01-01', '2031-01-31') $q$),
  ('post_asset_depreciation', ARRAY['owner','manager','accountant'], 'ok:true',
    $q$ SELECT post_asset_depreciation('fac00000-0000-4000-8000-000000000701', '2031-01-01', '2031-01-31') IS NOT NULL $q$),
  ('get_pass_through_totals', ARRAY['owner','manager','chef','accountant','service_role'], 'ok:0',
    $q$ SELECT count(*) FROM get_pass_through_totals('fac00000-0000-4000-8000-0000000000a1', '2031-03-01', '2031-03-31') $q$),
  ('get_revenue_by_account', ARRAY['owner','manager','chef','accountant','service_role'], 'ok:0',
    $q$ SELECT count(*) FROM get_revenue_by_account('fac00000-0000-4000-8000-0000000000a1', '2031-03-01', '2031-03-31') $q$),
  ('get_uncovered_bank_patterns', ARRAY['owner','manager','accountant','service_role'], 'ok:1',
    $q$ SELECT count(*) FROM get_uncovered_bank_patterns('fac00000-0000-4000-8000-0000000000a1', 5) $q$),
  ('get_uncovered_pos_patterns', ARRAY['owner','manager','chef','service_role'], 'ok:0',
    $q$ SELECT count(*) FROM get_uncovered_pos_patterns('fac00000-0000-4000-8000-0000000000a1', 5) $q$),
  ('sync_clover_to_unified_sales', ARRAY['owner','manager','chef','accountant','service_role'], 'ok:0',
    $q$ SELECT sync_clover_to_unified_sales('fac00000-0000-4000-8000-0000000000a1') $q$),
  ('sync_square_to_unified_sales', ARRAY['owner','manager','chef','accountant','service_role'], 'ok:0',
    $q$ SELECT sync_square_to_unified_sales('fac00000-0000-4000-8000-0000000000a1') $q$),
  ('aggregate_unified_sales_to_daily', ARRAY['owner','manager','chef','accountant','service_role'], 'ok:',
    $q$ SELECT aggregate_unified_sales_to_daily('fac00000-0000-4000-8000-0000000000a1', '2031-03-04') $q$);

SELECT is(pg_temp.run_as(who, sql), CASE WHEN who = ANY (allowed) THEN ok_value ELSE '42501' END,
  fn || ' as ' || who || CASE WHEN who = ANY (allowed) THEN ' works' ELSE ' is refused' END)
FROM money_call CROSS JOIN unnest(ARRAY['owner','manager','chef','accountant','staff','outsider']) AS who
ORDER BY fn, who;
SELECT is(pg_temp.run_as('service_role', sql), ok_value, fn || ' as the service role works')
FROM money_call WHERE 'service_role' = ANY (allowed) ORDER BY fn;

-- The service role goes past the access check of mark_as_transfer.
SELECT isnt(pg_temp.run_as('service_role', sql), '42501', fn || ' accepts the service role')
FROM money_call WHERE fn = 'mark_as_transfer';

-- These have a check of the ledger. A user of a different restaurant gives an id that exists.
SELECT is(pg_temp.run_as(who, sql), '42501', fn || ' as ' || who || ' is refused')
FROM (VALUES
  ('split_asset', $q$ SELECT split_asset('fac00000-0000-4000-8000-000000000701', 1, 'fac00000-0000-4000-8000-0000000000a1') $q$),
  ('exclude_bank_transaction', $q$ SELECT exclude_bank_transaction('fac00000-0000-4000-8000-000000000601', 'x') $q$),
  ('categorize_bank_transaction_split', $q$ SELECT categorize_bank_transaction_split('fac00000-0000-4000-8000-000000000601', '[{"category_id":"fac00000-0000-4000-8000-000000000402","amount":50,"description":"x"}]', 'fac00000-0000-4000-8000-0000000000a1') $q$),
  ('sync_shift4_to_unified_sales', $q$ SELECT sync_shift4_to_unified_sales('fac00000-0000-4000-8000-0000000000a1') $q$)) c(fn, sql)
CROSS JOIN unnest(ARRAY['outsider','staff']) AS who ORDER BY fn, who;

-- An id that does not exist is refused. Three functions of the ledger say "not found".
SELECT is(pg_temp.run_as('owner', sql), CASE WHEN sig LIKE ANY (ARRAY['calculate_asset_depreciation(%', 'categorize_bank_transaction(%',
  'split_bank_transaction(%']) THEN 'P0001' ELSE '42501' END, sig || ' refuses an id that does not exist')
FROM signed_in_call WHERE sig LIKE ANY (ARRAY['compute_account_balance(%', 'calculate_asset_depreciation(%',
  'post_asset_depreciation(%', 'mark_as_transfer(%', 'split_bank_transaction(%', 'categorize_bank_transaction(uuid,uuid,text,%']) ORDER BY sig;

-- ---------------------------------------------------------------------------
-- 8. A database session with no JWT (pg_cron, a migration) is a server call.
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claims', '', true);
SELECT ok(is_server_call(), 'a session with no JWT is a server call');
SELECT is(delete_shift_series('fac00000-0000-4000-8000-0000000000f1', 'fac00000-0000-4000-8000-0000000000a1', 'all')::text,
  '(1,0)', 'a session with no JWT can call a checked function');

SELECT lives_ok($q$ SELECT sync_sling_to_shifts_and_punches('fac00000-0000-4000-8000-0000000000a1', '2031-03-01', '2031-03-02') $q$, 'postgres calls sync_sling_to_shifts_and_punches');
SELECT lives_ok($q$ SELECT archive_old_ai_chat_sessions('fac00000-0000-4000-8000-0000000000a1', 'fac00000-0000-4000-8000-000000000001') $q$, 'postgres calls archive_old_ai_chat_sessions');
SELECT lives_ok($q$ SELECT cleanup_expired_invitations() $q$, 'postgres calls cleanup_expired_invitations');
SELECT lives_ok($q$ SELECT cleanup_old_audit_logs() $q$, 'postgres calls cleanup_old_audit_logs');
SELECT lives_ok($q$ SELECT cleanup_rate_limit_logs() $q$, 'postgres calls cleanup_rate_limit_logs');
SELECT ok(has_function_privilege('postgres', 'public.trigger_square_periodic_sync()', 'EXECUTE'), 'postgres executes trigger_square_periodic_sync');

SELECT * FROM finish();
ROLLBACK;
