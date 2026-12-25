-- Add the access checks to older functions.
--
-- This migration gives older functions the access check and the pinned
-- search_path that newer functions of this schema have. The rest of each
-- function body stays the same.
--
-- Criteria:
--   1. A signed-in user needs the capability that the related RLS policy uses.
--   2. Each id in the input must belong to the restaurant of the call.
--   3. The server (service_role, pg_cron, a migration) has no auth.uid().
--      is_server_call() identifies it.
--   4. anon cannot execute these functions.

-- True for the service_role key and for a direct database session (pg_cron, a
-- migration, psql). PostgREST connects as `authenticator` and always sets the
-- role claim, so a request through the API is a server call only with the
-- service_role key.
CREATE OR REPLACE FUNCTION public.is_server_call()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT COALESCE(auth.role() = 'service_role', false)
      OR (auth.role() IS NULL AND auth.uid() IS NULL AND session_user <> 'authenticator');
$$;

COMMENT ON FUNCTION public.is_server_call IS
'True when the caller is the server: the service_role key, or a direct database session with no JWT (pg_cron, a migration). SECURITY DEFINER functions use it together with user_has_capability().';

-- --------------------------------------------------------------------------
-- 1. user_restaurants: a membership row keeps its user and its restaurant.
--
-- The check compares OLD with NEW, so it is a trigger. The function is
-- SECURITY INVOKER on purpose: current_user then shows if the write comes
-- from the API client or from a SECURITY DEFINER function.
--
-- Flows that continue:
--   * accept-invitation, create-kiosk-service-account, scim-v2: service_role.
--   * accept_my_invitation, create_restaurant_with_owner: INSERT only.
--   * assign_membership_role: SECURITY DEFINER, it checks the invite matrix.
--   * An owner who changes the role of a member of the same restaurant.
--   * A DELETE of a membership (Team page, account deletion).
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.user_restaurants_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF (NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id)
     AND (auth.uid() IS NOT NULL OR current_user IN ('authenticated', 'anon')) THEN
    RAISE EXCEPTION 'A membership cannot move to a different user or restaurant'
      USING ERRCODE = '42501';
  END IF;

  IF (NEW.role IS DISTINCT FROM OLD.role
      OR NEW.role_id IS DISTINCT FROM OLD.role_id)
     AND current_user IN ('authenticated', 'anon')
     AND NOT public.is_restaurant_owner(OLD.restaurant_id, auth.uid()) THEN
    RAISE EXCEPTION 'Only an owner can change the role of a membership'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.user_restaurants_guard_update IS
'Keeps user_id and restaurant_id of a membership constant for signed-in users, and lets only an owner change role or role_id directly. Other role changes go through assign_membership_role().';

REVOKE EXECUTE ON FUNCTION public.user_restaurants_guard_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS user_restaurants_guard_update ON public.user_restaurants;
CREATE TRIGGER user_restaurants_guard_update
  BEFORE UPDATE ON public.user_restaurants
  FOR EACH ROW
  EXECUTE FUNCTION public.user_restaurants_guard_update();

-- --------------------------------------------------------------------------
-- 2. Schedule actions. One helper holds the rule for the four functions.
-- --------------------------------------------------------------------------
-- The Scheduling page shows these actions to each role that opens the page, for
-- example chef. To require the edit right, delete the line with view:scheduling.
CREATE OR REPLACE FUNCTION public.can_run_schedule_actions(p_restaurant_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT public.user_has_capability(p_restaurant_id, 'edit:scheduling')
      OR public.user_has_capability(p_restaurant_id, 'view:scheduling');
$$;

COMMENT ON FUNCTION public.can_run_schedule_actions IS
'True when the signed-in user can publish, unpublish, copy a week or delete a shift series. The rule is the access to the Scheduling page.';

CREATE OR REPLACE FUNCTION public.copy_week_shifts(p_restaurant_id uuid, p_target_start timestamp with time zone, p_target_end timestamp with time zone, p_shifts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_deleted_count int;
  v_inserted_count int;
BEGIN
  IF (
    public.is_server_call()
    OR public.can_run_schedule_actions(p_restaurant_id)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to edit the schedule of this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Each employee in the input must belong to this restaurant. This check
  -- runs before the DELETE, so an incorrect input changes no row.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_shifts) AS elem
    WHERE NOT EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = (elem->>'employee_id')::uuid
        AND e.restaurant_id = p_restaurant_id
    )
  ) THEN
    RAISE EXCEPTION 'Each employee must belong to this restaurant' USING ERRCODE = '42501';
  END IF;

  -- 1. Delete existing non-locked shifts in the target range
  DELETE FROM shifts
  WHERE restaurant_id = p_restaurant_id
    AND locked = false
    AND start_time >= p_target_start
    AND start_time <= p_target_end;

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  -- 2. Insert new shifts from the JSONB array
  INSERT INTO shifts (
    restaurant_id, employee_id, start_time, end_time,
    break_duration, position, notes, status, is_published, locked
  )
  SELECT
    p_restaurant_id,
    (elem->>'employee_id')::uuid,
    (elem->>'start_time')::timestamptz,
    (elem->>'end_time')::timestamptz,
    (elem->>'break_duration')::int,
    elem->>'position',
    NULLIF(elem->>'notes', 'null'),
    'scheduled'::text,
    false,
    false
  FROM jsonb_array_elements(p_shifts) AS elem;

  GET DIAGNOSTICS v_inserted_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'deleted_count', v_deleted_count,
    'copied_count', v_inserted_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_shift_series(p_parent_id uuid, p_restaurant_id uuid, p_scope text, p_from_time timestamp with time zone DEFAULT NULL::timestamp with time zone, p_include_locked boolean DEFAULT false)
 RETURNS TABLE(deleted_count integer, locked_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_deleted_count INT := 0;
  v_locked_count INT := 0;
BEGIN
  IF (
    public.is_server_call()
    OR public.can_run_schedule_actions(p_restaurant_id)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to edit the schedule of this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Each statement below also filters on p_restaurant_id. A series id of a
  -- different restaurant therefore matches no row and returns (0, 0), the same
  -- result as a series that does not exist.

  IF p_scope NOT IN ('all', 'following') THEN
    RAISE EXCEPTION 'Invalid scope: %. Must be "all" or "following".', p_scope;
  END IF;

  IF p_scope = 'following' THEN
    -- Count locked shifts that will NOT be deleted (only when not force-deleting)
    IF NOT p_include_locked THEN
      SELECT COUNT(*) INTO v_locked_count
      FROM shifts
      WHERE (id = p_parent_id OR recurrence_parent_id = p_parent_id)
        AND restaurant_id = p_restaurant_id
        AND start_time >= p_from_time
        AND locked = true;
    END IF;

    -- Delete shifts (include locked if requested)
    WITH deleted AS (
      DELETE FROM shifts
      WHERE (id = p_parent_id OR recurrence_parent_id = p_parent_id)
        AND restaurant_id = p_restaurant_id
        AND start_time >= p_from_time
        AND (locked = false OR p_include_locked = true)
      RETURNING id
    )
    SELECT COUNT(*) INTO v_deleted_count FROM deleted;
  ELSE -- 'all'
    -- Count locked shifts that will NOT be deleted (only when not force-deleting)
    IF NOT p_include_locked THEN
      SELECT COUNT(*) INTO v_locked_count
      FROM shifts
      WHERE (id = p_parent_id OR recurrence_parent_id = p_parent_id)
        AND restaurant_id = p_restaurant_id
        AND locked = true;
    END IF;

    -- Delete shifts (include locked if requested)
    WITH deleted AS (
      DELETE FROM shifts
      WHERE (id = p_parent_id OR recurrence_parent_id = p_parent_id)
        AND restaurant_id = p_restaurant_id
        AND (locked = false OR p_include_locked = true)
      RETURNING id
    )
    SELECT COUNT(*) INTO v_deleted_count FROM deleted;
  END IF;

  RETURN QUERY SELECT v_deleted_count, v_locked_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_schedule(p_restaurant_id uuid, p_week_start date, p_week_end date, p_notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_shift_count INTEGER;
  v_publication_id UUID;
  v_tz TEXT;
BEGIN
  -- The audit columns need auth.uid(), so there is no server exception here.
  IF public.can_run_schedule_actions(p_restaurant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to publish schedules for restaurant %', p_restaurant_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Resolve the restaurant's IANA zone ONCE, before any use of v_tz below.
  SELECT r.timezone INTO v_tz
  FROM public.restaurants r
  WHERE r.id = p_restaurant_id;

  -- Covers both a NULL timezone and an empty string; also covers no such
  -- restaurant, where SELECT ... INTO leaves v_tz NULL.
  v_tz := COALESCE(NULLIF(v_tz, ''), 'UTC');

  -- An invalid IANA string raises invalid_parameter_value (22023) on first use,
  -- which would abort the whole publish. Probe once with a throwaway
  -- expression: the error depends only on the zone string, not on the
  -- timestamptz being converted, so now() raises exactly when s.start_time
  -- would. Reassigning v_tz itself is what makes every later reference safe.
  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_tz := 'UTC';
  END;

  -- Update shifts to published
  UPDATE public.shifts s
  SET
    is_published = true,
    locked = true,
    published_at = NOW(),
    published_by = auth.uid()
  WHERE s.restaurant_id = p_restaurant_id
    AND (s.start_time AT TIME ZONE v_tz)::date >= p_week_start
    AND (s.start_time AT TIME ZONE v_tz)::date <= p_week_end
    AND s.is_published = false;

  -- Derive the count from the UPDATE rather than a preceding COUNT(*). Two
  -- concurrent publishes of the same week would both see the same draft rows
  -- under READ COMMITTED; the loser updates zero rows but would still have
  -- recorded the pre-update count, inserting a publication that claims shifts
  -- it did not publish. unpublish_schedule below already does it this way.
  GET DIAGNOSTICS v_shift_count = ROW_COUNT;

  -- Create publication record
  INSERT INTO public.schedule_publications (
    restaurant_id,
    week_start_date,
    week_end_date,
    published_by,
    shift_count,
    notes
  ) VALUES (
    p_restaurant_id,
    p_week_start,
    p_week_end,
    auth.uid(),
    v_shift_count,
    p_notes
  ) RETURNING id INTO v_publication_id;

  RETURN v_publication_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.unpublish_schedule(p_restaurant_id uuid, p_week_start date, p_week_end date, p_reason text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_shift_count INTEGER;
  v_employee_ids UUID[];
  v_publication_id UUID;
  v_tz TEXT;
BEGIN
  -- The audit columns need auth.uid(), so there is no server exception here.
  IF public.can_run_schedule_actions(p_restaurant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to unpublish schedules for restaurant %', p_restaurant_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Same resolution as publish_schedule; see the comment there.
  SELECT r.timezone INTO v_tz
  FROM public.restaurants r
  WHERE r.id = p_restaurant_id;

  v_tz := COALESCE(NULLIF(v_tz, ''), 'UTC');

  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_tz := 'UTC';
  END;

  -- The count and the audience both come from the UPDATE's RETURNING rather
  -- than from GET DIAGNOSTICS. Once this UPDATE feeds a CTE, GET DIAGNOSTICS
  -- would report the *enclosing* statement's row count, so a 63-shift unpublish
  -- would return 1 and the manager's toast would read "1 shift".
  --
  -- array_agg over zero rows yields NULL, not '{}', hence the COALESCE.
  -- shifts.employee_id is NOT NULL today, so the FILTER is defensive rather
  -- than load-bearing: employee_ids is NOT NULL as an array but would happily
  -- store a NULL *element*, and the notifier would then look up an employee
  -- that does not exist.
  WITH updated_shifts AS (
    UPDATE public.shifts s
    SET
      is_published = false,
      locked = false,
      published_at = NULL,
      published_by = NULL
    WHERE s.restaurant_id = p_restaurant_id
      AND (s.start_time AT TIME ZONE v_tz)::date >= p_week_start
      AND (s.start_time AT TIME ZONE v_tz)::date <= p_week_end
      AND s.is_published = true
    RETURNING s.employee_id
  )
  SELECT
    count(*)::int,
    COALESCE(array_agg(DISTINCT employee_id) FILTER (WHERE employee_id IS NOT NULL), '{}')
  INTO v_shift_count, v_employee_ids
  FROM updated_shifts;

  -- Unpublishing a week with nothing currently published is routine (a
  -- double-tap, or a week already retracted). Recording an empty retraction
  -- would leave the notifier a row with no audience to special-case.
  IF v_shift_count > 0 THEN
    -- Republishing appends, so a week can have several publication rows; the
    -- latest one is what employees were last told about.
    SELECT sp.id INTO v_publication_id
    FROM public.schedule_publications sp
    WHERE sp.restaurant_id = p_restaurant_id
      AND sp.week_start_date = p_week_start
    ORDER BY sp.published_at DESC
    LIMIT 1;

    INSERT INTO public.schedule_retractions (
      restaurant_id,
      publication_id,
      week_start_date,
      week_end_date,
      employee_ids,
      shift_count,
      reason,
      retracted_by
    ) VALUES (
      p_restaurant_id,
      v_publication_id,
      p_week_start,
      p_week_end,
      v_employee_ids,
      v_shift_count,
      p_reason,
      auth.uid()
    );
  END IF;

  -- Log the unpublish action
  INSERT INTO public.schedule_change_logs (
    restaurant_id,
    change_type,
    changed_by,
    reason
  ) VALUES (
    p_restaurant_id,
    'unpublished',
    auth.uid(),
    COALESCE(p_reason, 'Schedule unpublished for date range: ' || p_week_start || ' to ' || p_week_end)
  );

  RETURN v_shift_count;
END;
$$;


-- --------------------------------------------------------------------------
-- 3. Inventory and purchase order writes.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_product_supplier(p_restaurant_id uuid, p_product_id uuid, p_supplier_id uuid, p_unit_cost numeric, p_quantity numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_existing_record RECORD;
  v_new_avg_cost NUMERIC;
  v_new_purchase_count INTEGER;
BEGIN
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'edit:inventory')
    OR public.user_has_capability(p_restaurant_id, 'edit:receipt_import')
    OR public.user_has_capability(p_restaurant_id, 'edit:recipes')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to edit the inventory of this restaurant' USING ERRCODE = '42501';
  END IF;

  -- The product and the supplier must belong to this restaurant.
  IF NOT EXISTS (
    SELECT 1 FROM public.products p
    WHERE p.id = p_product_id AND p.restaurant_id = p_restaurant_id
  ) OR NOT EXISTS (
    SELECT 1 FROM public.suppliers s
    WHERE s.id = p_supplier_id AND s.restaurant_id = p_restaurant_id
  ) THEN
    RAISE EXCEPTION 'The product and the supplier must belong to this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Check if relationship already exists
  SELECT * INTO v_existing_record
  FROM product_suppliers
  WHERE restaurant_id = p_restaurant_id
    AND product_id = p_product_id
    AND supplier_id = p_supplier_id;

  IF FOUND THEN
    -- Update existing record
    -- Calculate new average cost: ((old_avg * old_count) + new_cost) / (old_count + 1)
    v_new_purchase_count := COALESCE(v_existing_record.purchase_count, 0) + 1;
    v_new_avg_cost := (
      (COALESCE(v_existing_record.average_unit_cost, 0) * COALESCE(v_existing_record.purchase_count, 0)) + p_unit_cost
    ) / v_new_purchase_count;

    UPDATE product_suppliers
    SET
      last_unit_cost = p_unit_cost,
      last_purchase_date = NOW(),
      last_purchase_quantity = p_quantity,
      average_unit_cost = v_new_avg_cost,
      purchase_count = v_new_purchase_count,
      updated_at = NOW()
    WHERE restaurant_id = p_restaurant_id
      AND product_id = p_product_id
      AND supplier_id = p_supplier_id;
  ELSE
    -- Insert new record
    INSERT INTO product_suppliers (
      restaurant_id,
      product_id,
      supplier_id,
      last_unit_cost,
      last_purchase_date,
      last_purchase_quantity,
      average_unit_cost,
      purchase_count,
      is_preferred
    ) VALUES (
      p_restaurant_id,
      p_product_id,
      p_supplier_id,
      p_unit_cost,
      NOW(),
      p_quantity,
      p_unit_cost,  -- First purchase, so avg = current
      1,
      -- Set as preferred if this is the first supplier for this product
      NOT EXISTS (
        SELECT 1 FROM product_suppliers
        WHERE restaurant_id = p_restaurant_id
          AND product_id = p_product_id
      )
    );
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.bulk_process_historical_sales(p_restaurant_id uuid, p_start_date date, p_end_date date, p_batch_size integer DEFAULT 500, p_after_sale_date date DEFAULT NULL::date, p_after_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '120s'
AS $$
DECLARE
    v_sale RECORD;
    v_processed_count integer := 0;
    v_skipped_count integer := 0;
    v_error_count integer := 0;
    v_batch_count integer := 0;
    v_deduction_result jsonb;
    v_restaurant_timezone text;
    v_last_sale_date date;
    v_last_created_at timestamptz;
    v_last_id uuid;
BEGIN
    -- The Recipes page shows this job, so each role with view:recipes can start it.
    IF (
        public.is_server_call()
        OR public.user_has_capability(p_restaurant_id, 'edit:inventory')
        OR public.user_has_capability(p_restaurant_id, 'view:recipes')
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
    END IF;

    -- Keep the batch size between 1 and 500. The hook sends 500.
    p_batch_size := LEAST(GREATEST(COALESCE(p_batch_size, 500), 1), 500);

    -- Get restaurant timezone
    SELECT timezone INTO v_restaurant_timezone
    FROM restaurants
    WHERE id = p_restaurant_id;

    v_restaurant_timezone := COALESCE(v_restaurant_timezone, 'America/Chicago');

    -- Process a bounded batch of sales in the date range, ordered by a
    -- strict total order (sale_date, created_at, id) so keyset pagination
    -- never skips or duplicates a row -- even when two rows share both
    -- sale_date and created_at (id, the PK, is always unique).
    --
    -- The cursor predicate uses sentinel COALESCE (not `p_after_id IS NULL
    -- OR ...`) so it stays a single pushable row-comparison bound on the
    -- (restaurant_id, sale_date, created_at, id) index -- an OR disjunct
    -- would force a Filter that re-walks the range from the start on every
    -- call (O(n^2) total cost across a full backfill).
    FOR v_sale IN
        SELECT item_name, quantity, sale_date, created_at, id,
               sale_date::text AS sale_date_text, sale_time::text AS sale_time_text,
               external_order_id
        FROM unified_sales
        WHERE restaurant_id = p_restaurant_id
          AND sale_date BETWEEN p_start_date AND p_end_date
          AND (sale_date, created_at, id) > (
                COALESCE(p_after_sale_date,  '-infinity'::date),
                COALESCE(p_after_created_at, '-infinity'::timestamptz),
                COALESCE(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid))
        ORDER BY sale_date, created_at, id
        LIMIT p_batch_size
    LOOP
        v_batch_count := v_batch_count + 1;
        v_last_sale_date := v_sale.sale_date;
        v_last_created_at := v_sale.created_at;
        v_last_id := v_sale.id;

        BEGIN
            v_deduction_result := public.process_unified_inventory_deduction(
                p_restaurant_id,
                v_sale.item_name,
                v_sale.quantity::integer,
                v_sale.sale_date_text,
                v_sale.external_order_id,
                v_sale.sale_time_text,
                v_restaurant_timezone
            );

            IF (v_deduction_result->>'already_processed')::boolean THEN
                v_skipped_count := v_skipped_count + 1;
            ELSIF v_deduction_result->>'recipe_name' != '' THEN
                v_processed_count := v_processed_count + 1;
            ELSE
                v_skipped_count := v_skipped_count + 1;
            END IF;

        EXCEPTION WHEN OTHERS THEN
            v_error_count := v_error_count + 1;
            RAISE NOTICE 'Error processing sale %: %', v_sale.item_name, SQLERRM;
        END;
    END LOOP;

    RETURN jsonb_build_object(
        'processed',   v_processed_count,
        'skipped',     v_skipped_count,
        'errors',      v_error_count,
        'batch_count', v_batch_count,
        'done',        (v_batch_count < p_batch_size),  -- short batch = finished
        'next_cursor', CASE WHEN v_batch_count < p_batch_size THEN NULL
                            ELSE jsonb_build_object(
                                'sale_date',  v_last_sale_date,
                                'created_at', v_last_created_at,
                                'id',         v_last_id) END
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.process_unified_inventory_deduction(p_restaurant_id uuid, p_pos_item_name text, p_quantity_sold integer, p_sale_date text, p_external_order_id text DEFAULT NULL::text, p_sale_time text DEFAULT NULL::text, p_restaurant_timezone text DEFAULT 'America/Chicago'::text, p_transaction_type text DEFAULT 'usage'::text, p_reason_prefix text DEFAULT 'POS sale'::text, p_recipe_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
    v_recipe_record RECORD;
    v_ingredient_record RECORD;
    v_deduction_amount NUMERIC;
    v_purchase_unit_deduction NUMERIC;
    v_current_stock NUMERIC;
    v_result jsonb;
    v_ingredients_deducted jsonb := '[]'::jsonb;
    v_conversion_warnings jsonb := '[]'::jsonb;
    v_total_cost NUMERIC := 0;
    v_cost_per_recipe_unit NUMERIC;
    v_reference_id text;
    v_recipe_unit_lower text;
    v_purchase_unit_lower text;
    v_conversion_result NUMERIC;
    v_conversion_method text;
    v_transaction_timestamp timestamp with time zone;
    v_local_datetime text;
    v_reason_text text;
    v_size_unit_lower text;
    v_transaction_type text;

    v_volume_units text[] := ARRAY['fl oz', 'ml', 'l', 'cup', 'tbsp', 'tsp', 'gal', 'qt', 'pint'];
    v_weight_units text[] := ARRAY['g', 'kg', 'lb', 'oz'];
    v_container_units text[] := ARRAY['bag', 'box', 'case', 'package', 'container'];
    v_individual_units text[] := ARRAY['each', 'piece', 'unit'];
BEGIN
    -- The callers are:
    --   * the trigger on unified_sales. The rules of that table checked the sale;
    --   * the POS Sales page and the Recipes page;
    --   * bulk_process_historical_sales() and complete_production_run(), which
    --     the Recipes page and the Prep Recipes page start.
    IF (
        public.is_server_call()
        OR pg_trigger_depth() > 0
        OR public.user_has_capability(p_restaurant_id, 'edit:inventory')
        OR public.user_has_capability(p_restaurant_id, 'view:recipes')
        OR public.user_has_capability(p_restaurant_id, 'view:prep_recipes')
        OR public.user_has_capability(p_restaurant_id, 'view:pos_sales')
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
    END IF;

    v_transaction_type := COALESCE(p_transaction_type, 'usage');
    IF v_transaction_type NOT IN ('usage', 'transfer', 'adjustment', 'waste') THEN
        v_transaction_type := 'usage';
    END IF;

    IF p_sale_time IS NOT NULL AND p_sale_time != '' THEN
        v_local_datetime := p_sale_date || ' ' || p_sale_time;
    ELSE
        v_local_datetime := p_sale_date || ' 00:00:00';
    END IF;

    v_transaction_timestamp := (v_local_datetime::timestamp AT TIME ZONE p_restaurant_timezone) AT TIME ZONE 'UTC';

    IF p_external_order_id IS NOT NULL THEN
        v_reference_id := p_external_order_id || '_' || p_pos_item_name || '_' || p_sale_date;
    ELSE
        v_reference_id := p_pos_item_name || '_' || p_sale_date;
    END IF;

    IF EXISTS (
        SELECT 1 FROM inventory_transactions
        WHERE restaurant_id = p_restaurant_id
        AND reference_id = v_reference_id
        AND transaction_type = v_transaction_type
    ) THEN
        RETURN jsonb_build_object(
            'recipe_name', 'Already processed',
            'ingredients_deducted', '[]'::jsonb,
            'total_cost', 0,
            'conversion_warnings', '[]'::jsonb,
            'already_processed', true
        );
    END IF;

    v_result := jsonb_build_object(
        'recipe_name', '',
        'ingredients_deducted', '[]'::jsonb,
        'total_cost', 0,
        'conversion_warnings', '[]'::jsonb
    );

    IF p_recipe_id IS NOT NULL THEN
        -- Production-run path: direct by-id lookup. The is_active filter is
        -- bypassed ONLY when the recipe is confirmed to be a prep-linked
        -- "shadow" recipe (backs a row in prep_recipes) — that's the sole
        -- case a soft-deleted row must not silently disable deductions for.
        -- This gate is required because process_unified_inventory_deduction
        -- is SECURITY DEFINER and callable directly via PostgREST RPC by any
        -- authenticated client with restaurant access: without it, a caller
        -- could pass an arbitrary p_recipe_id to deduct against any
        -- soft-deleted/hidden recipe, bypassing the is_active gate POS sales
        -- are held to (flagged in review, see PR #582).
        -- Tenant guard (restaurant_id) is preserved in all cases.
        SELECT * INTO v_recipe_record
        FROM recipes r
        WHERE r.id = p_recipe_id
          AND r.restaurant_id = p_restaurant_id
          AND (
            r.is_active = true
            OR EXISTS (
              SELECT 1 FROM prep_recipes pr
              WHERE pr.recipe_id = r.id AND pr.restaurant_id = r.restaurant_id
            )
          );
    ELSE
        -- POS-sale path: unchanged name-based lookup, active recipes only.
        SELECT * INTO v_recipe_record
        FROM recipes
        WHERE restaurant_id = p_restaurant_id
          AND (pos_item_name = p_pos_item_name OR name = p_pos_item_name)
          AND is_active = true
        LIMIT 1;
    END IF;

    IF v_recipe_record.id IS NULL THEN
        RAISE NOTICE 'No recipe found for POS item "%". Skipping deduction.', p_pos_item_name;
        RETURN v_result;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM recipe_ingredients ri WHERE ri.recipe_id = v_recipe_record.id
    ) THEN
        RAISE NOTICE 'Recipe "%" has no ingredients. Skipping deduction.', v_recipe_record.name;
        RETURN v_result;
    END IF;

    v_result := jsonb_set(v_result, '{recipe_name}', to_jsonb(v_recipe_record.name));

    FOR v_ingredient_record IN
        SELECT ri.*, p.name as product_name, p.current_stock, p.cost_per_unit,
               p.uom_purchase, p.uom_recipe, p.size_value, p.size_unit, p.id as product_id,
               COALESCE(ri.yield_pct_override, p.yield_pct, 100) AS effective_yield_pct
        FROM recipe_ingredients ri
        JOIN products p ON ri.product_id = p.id
        WHERE ri.recipe_id = v_recipe_record.id
    LOOP
        v_deduction_amount := (v_ingredient_record.quantity * p_quantity_sold)
            / (v_ingredient_record.effective_yield_pct / 100.0);
        v_recipe_unit_lower := lower(v_ingredient_record.unit::text);
        v_purchase_unit_lower := lower(COALESCE(v_ingredient_record.uom_purchase, ''));
        v_size_unit_lower := lower(COALESCE(v_ingredient_record.size_unit, ''));

        v_conversion_result := NULL;
        v_conversion_method := NULL;

        -- Direct unit match
        IF v_recipe_unit_lower = v_purchase_unit_lower THEN
            v_purchase_unit_deduction := v_deduction_amount;
            v_cost_per_recipe_unit := COALESCE(v_ingredient_record.cost_per_unit, 0);
            v_conversion_method := '1:1';
            v_conversion_result := 1;

        -- Count-to-Container Conversion
        ELSIF v_recipe_unit_lower = ANY(v_individual_units)
              AND v_purchase_unit_lower = ANY(v_container_units)
              AND COALESCE(v_ingredient_record.size_value, 0) > 0
              AND v_size_unit_lower = ANY(v_individual_units) THEN
            v_purchase_unit_deduction := v_deduction_amount / v_ingredient_record.size_value;
            v_cost_per_recipe_unit := COALESCE(v_ingredient_record.cost_per_unit, 0) / v_ingredient_record.size_value;
            v_conversion_result := 1;
            v_conversion_method := 'count_to_container';

        -- Volume-to-Volume Conversion
        ELSIF v_recipe_unit_lower = ANY(v_volume_units) AND v_size_unit_lower = ANY(v_volume_units) THEN
            DECLARE
                v_recipe_in_ml NUMERIC := 0;
                v_package_size_ml NUMERIC;
            BEGIN
                IF v_ingredient_record.size_value IS NOT NULL AND v_ingredient_record.size_value > 0 THEN
                    CASE v_recipe_unit_lower
                        WHEN 'fl oz' THEN v_recipe_in_ml := v_deduction_amount * 29.5735;
                        WHEN 'ml' THEN v_recipe_in_ml := v_deduction_amount;
                        WHEN 'l' THEN v_recipe_in_ml := v_deduction_amount * 1000;
                        WHEN 'cup' THEN v_recipe_in_ml := v_deduction_amount * 236.588;
                        WHEN 'tbsp' THEN v_recipe_in_ml := v_deduction_amount * 14.7868;
                        WHEN 'tsp' THEN v_recipe_in_ml := v_deduction_amount * 4.92892;
                        WHEN 'gal' THEN v_recipe_in_ml := v_deduction_amount * 3785.41;
                        WHEN 'qt' THEN v_recipe_in_ml := v_deduction_amount * 946.353;
                        WHEN 'pint' THEN v_recipe_in_ml := v_deduction_amount * 473.176;
                        ELSE v_recipe_in_ml := 0;
                    END CASE;

                    IF v_recipe_in_ml > 0 THEN
                        v_package_size_ml := v_ingredient_record.size_value;
                        CASE v_size_unit_lower
                            WHEN 'ml' THEN NULL;
                            WHEN 'l' THEN v_package_size_ml := v_package_size_ml * 1000;
                            WHEN 'gal' THEN v_package_size_ml := v_package_size_ml * 3785.41;
                            WHEN 'qt' THEN v_package_size_ml := v_package_size_ml * 946.353;
                            WHEN 'fl oz' THEN v_package_size_ml := v_package_size_ml * 29.5735;
                            WHEN 'cup' THEN v_package_size_ml := v_package_size_ml * 236.588;
                            WHEN 'tbsp' THEN v_package_size_ml := v_package_size_ml * 14.7868;
                            WHEN 'tsp' THEN v_package_size_ml := v_package_size_ml * 4.92892;
                            WHEN 'pint' THEN v_package_size_ml := v_package_size_ml * 473.176;
                            ELSE NULL;
                        END CASE;

                        v_purchase_unit_deduction := v_recipe_in_ml / v_package_size_ml;
                        v_cost_per_recipe_unit := (COALESCE(v_ingredient_record.cost_per_unit, 0) / v_package_size_ml) * (v_recipe_in_ml / v_deduction_amount);
                        v_conversion_result := 1;
                        v_conversion_method := 'volume_to_volume';
                    END IF;
                END IF;
            END;

        -- Weight-to-Weight Conversion
        ELSIF v_recipe_unit_lower = ANY(v_weight_units) AND v_size_unit_lower = ANY(v_weight_units) THEN
            DECLARE
                v_recipe_in_g NUMERIC := 0;
                v_package_size_g NUMERIC;
            BEGIN
                IF v_ingredient_record.size_value IS NOT NULL AND v_ingredient_record.size_value > 0 THEN
                    CASE v_recipe_unit_lower
                        WHEN 'g' THEN v_recipe_in_g := v_deduction_amount;
                        WHEN 'kg' THEN v_recipe_in_g := v_deduction_amount * 1000;
                        WHEN 'lb' THEN v_recipe_in_g := v_deduction_amount * 453.592;
                        WHEN 'oz' THEN v_recipe_in_g := v_deduction_amount * 28.3495;
                        ELSE v_recipe_in_g := 0;
                    END CASE;

                    IF v_recipe_in_g > 0 THEN
                        v_package_size_g := v_ingredient_record.size_value;
                        CASE v_size_unit_lower
                            WHEN 'g' THEN NULL;
                            WHEN 'kg' THEN v_package_size_g := v_package_size_g * 1000;
                            WHEN 'lb' THEN v_package_size_g := v_package_size_g * 453.592;
                            WHEN 'oz' THEN v_package_size_g := v_package_size_g * 28.3495;
                            ELSE NULL;
                        END CASE;

                        v_purchase_unit_deduction := v_recipe_in_g / v_package_size_g;
                        v_cost_per_recipe_unit := (COALESCE(v_ingredient_record.cost_per_unit, 0) / v_package_size_g) * (v_recipe_in_g / v_deduction_amount);
                        v_conversion_result := 1;
                        v_conversion_method := 'weight_to_weight';
                    END IF;
                END IF;
            END;

        -- Density Conversion (Volume to Weight)
        ELSIF v_recipe_unit_lower IN ('cup', 'tsp', 'tbsp') AND v_size_unit_lower = ANY(v_weight_units) THEN
            DECLARE
                v_recipe_in_g NUMERIC := 0;
                v_package_size_g NUMERIC;
            BEGIN
                IF v_ingredient_record.size_value IS NOT NULL AND v_ingredient_record.size_value > 0 THEN
                    IF lower(v_ingredient_record.product_name) LIKE '%rice%' AND v_recipe_unit_lower = 'cup' THEN
                        v_recipe_in_g := v_deduction_amount * 185;
                    ELSIF lower(v_ingredient_record.product_name) LIKE '%flour%' AND v_recipe_unit_lower = 'cup' THEN
                        v_recipe_in_g := v_deduction_amount * 120;
                    ELSIF lower(v_ingredient_record.product_name) LIKE '%sugar%' AND v_recipe_unit_lower = 'cup' THEN
                        v_recipe_in_g := v_deduction_amount * 200;
                    ELSIF lower(v_ingredient_record.product_name) LIKE '%butter%' AND v_recipe_unit_lower = 'cup' THEN
                        v_recipe_in_g := v_deduction_amount * 227;
                    END IF;

                    IF v_recipe_in_g > 0 THEN
                        v_package_size_g := v_ingredient_record.size_value;
                        CASE v_size_unit_lower
                            WHEN 'g' THEN NULL;
                            WHEN 'kg' THEN v_package_size_g := v_package_size_g * 1000;
                            WHEN 'lb' THEN v_package_size_g := v_package_size_g * 453.592;
                            WHEN 'oz' THEN v_package_size_g := v_package_size_g * 28.3495;
                            ELSE NULL;
                        END CASE;

                        v_purchase_unit_deduction := v_recipe_in_g / v_package_size_g;
                        v_cost_per_recipe_unit := (COALESCE(v_ingredient_record.cost_per_unit, 0) / v_package_size_g) * (v_recipe_in_g / v_deduction_amount);
                        v_conversion_result := 1;
                        v_conversion_method := 'density_to_weight';
                    END IF;
                END IF;
            END;
        END IF;

        -- Fallback to 1:1
        IF v_conversion_result IS NULL THEN
            v_purchase_unit_deduction := v_deduction_amount;
            v_cost_per_recipe_unit := COALESCE(v_ingredient_record.cost_per_unit, 0);
            v_conversion_method := 'fallback_1:1';

            v_conversion_warnings := v_conversion_warnings || jsonb_build_object(
                'product_name', v_ingredient_record.product_name,
                'recipe_quantity', v_deduction_amount,
                'recipe_unit', v_recipe_unit_lower,
                'purchase_unit', v_purchase_unit_lower,
                'package_size_unit', v_size_unit_lower,
                'deduction_amount', v_purchase_unit_deduction,
                'warning_type', 'fallback_1:1',
                'message', format('Could not convert %s %s to %s. Using 1:1 ratio.',
                    v_deduction_amount, v_recipe_unit_lower, v_purchase_unit_lower)
            );
        END IF;

        UPDATE products
        SET current_stock = GREATEST(0, current_stock - v_purchase_unit_deduction),
            updated_at = now()
        WHERE id = v_ingredient_record.product_id;

        SELECT current_stock INTO v_current_stock
        FROM products WHERE id = v_ingredient_record.product_id;

        v_total_cost := v_total_cost + (v_deduction_amount * v_cost_per_recipe_unit);

        v_reason_text := format('%s: %s (Recipe: %s) [%s: %s %s → %s %s]%s',
            COALESCE(p_reason_prefix, 'POS sale'),
            p_pos_item_name,
            v_recipe_record.name,
            CASE
                WHEN v_conversion_method = 'fallback_1:1' THEN '⚠️ FALLBACK'
                WHEN v_conversion_method = '1:1' THEN '✓ 1:1'
                WHEN v_conversion_method = 'count_to_container' THEN '✓ CNT-CNTR'
                WHEN v_conversion_method = 'volume_to_volume' THEN '✓ VOL-VOL'
                WHEN v_conversion_method = 'weight_to_weight' THEN '✓ WGT-WGT'
                WHEN v_conversion_method = 'density_to_weight' THEN '✓ DENSITY'
                ELSE '✓'
            END,
            ROUND(v_deduction_amount, 2),
            v_recipe_unit_lower,
            ROUND(v_purchase_unit_deduction, 3),
            v_purchase_unit_lower,
            CASE
                WHEN v_ingredient_record.effective_yield_pct < 100
                    THEN format(' [yield %s%%]', v_ingredient_record.effective_yield_pct)
                ELSE ''
            END
        );

        INSERT INTO inventory_transactions (
            restaurant_id, product_id, quantity, unit_cost, total_cost,
            transaction_type, reason, reference_id, performed_by, created_at
        ) VALUES (
            p_restaurant_id,
            v_ingredient_record.product_id,
            -v_purchase_unit_deduction,
            v_ingredient_record.cost_per_unit,
            -(v_purchase_unit_deduction * COALESCE(v_ingredient_record.cost_per_unit, 0)),
            v_transaction_type,
            v_reason_text,
            v_reference_id,
            auth.uid(),
            v_transaction_timestamp
        );

        v_ingredients_deducted := v_ingredients_deducted || jsonb_build_object(
            'product_name', v_ingredient_record.product_name,
            'quantity_recipe_units', v_deduction_amount,
            'recipe_unit', v_ingredient_record.unit::text,
            'quantity_purchase_units', v_purchase_unit_deduction,
            'purchase_unit', COALESCE(v_ingredient_record.uom_purchase, 'unit'),
            'remaining_stock_purchase_units', v_current_stock,
            'conversion_method', v_conversion_method
        );
    END LOOP;

    v_result := jsonb_set(v_result, '{ingredients_deducted}', v_ingredients_deducted);
    v_result := jsonb_set(v_result, '{total_cost}', to_jsonb(v_total_cost));
    v_result := jsonb_set(v_result, '{conversion_warnings}', v_conversion_warnings);

    RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_po_number(p_restaurant_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_year INTEGER;
  v_counter INTEGER;
  v_po_number TEXT;
BEGIN
  -- The set_po_number trigger calls this function for each new purchase order.
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'edit:purchase_orders')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to edit the purchase orders of this restaurant' USING ERRCODE = '42501';
  END IF;

  v_year := EXTRACT(YEAR FROM NOW())::INTEGER;

  -- Atomically increment counter for this restaurant + year
  -- INSERT ... ON CONFLICT ... DO UPDATE ensures no race condition
  INSERT INTO po_number_counters (restaurant_id, year, counter)
  VALUES (p_restaurant_id, v_year, 1)
  ON CONFLICT (restaurant_id, year)
  DO UPDATE SET
    counter = po_number_counters.counter + 1,
    updated_at = NOW()
  RETURNING counter INTO v_counter;

  -- Format: PO-YYYY-NNNNNN
  v_po_number := 'PO-' || v_year::TEXT || '-' || LPAD(v_counter::TEXT, 6, '0');

  RETURN v_po_number;
END;
$$;

-- Only generate_po_number() and the server use the counter table.
DROP POLICY IF EXISTS "Service role can manage PO number counters" ON public.po_number_counters;
CREATE POLICY "Service role can manage PO number counters"
  ON public.po_number_counters
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
REVOKE ALL ON TABLE public.po_number_counters FROM PUBLIC, anon, authenticated;

-- --------------------------------------------------------------------------
-- 4. Reads: the caller must have the view right of the table that the function
--    reads.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.advanced_product_search(p_restaurant_id uuid, p_search_term text, p_similarity_threshold double precision DEFAULT 0.25, p_limit integer DEFAULT 20)
 RETURNS TABLE(id uuid, name text, sku text, brand text, category text, current_stock numeric, uom_purchase text, receipt_item_names text[], similarity_score real, levenshtein_score real, combined_score real, match_type text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  normalized_term TEXT;
BEGIN
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'view:inventory')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to view the inventory of this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Normalize the search term (same logic as searchable_text)
  normalized_term := lower(regexp_replace(p_search_term, '[^a-zA-Z0-9 ]','','g'));

  RETURN QUERY
  WITH candidates AS (
    -- Stage 1: Candidate generation using multiple methods
    SELECT DISTINCT
      p.id,
      p.name,
      p.sku,
      p.brand,
      p.category,
      p.current_stock,
      p.uom_purchase,
      p.receipt_item_names,
      -- Trigram similarity scores (with fallback)
      COALESCE(similarity(p.searchable_text, normalized_term), 0.0)::real as trgm_score,
      -- Exact match bonuses with better scoring for very similar names
      CASE
        WHEN lower(p.name) = lower(p_search_term) THEN 1.0
        WHEN p.searchable_text = normalized_term THEN 1.0
        WHEN p.searchable_text LIKE normalized_term || '%' THEN 0.9
        WHEN EXISTS (
          SELECT 1 FROM unnest(p.receipt_item_names) AS receipt_name
          WHERE lower(receipt_name) = lower(p_search_term)
        ) THEN 0.95
        -- NEW: Add bonus for very similar names (like PREST vs Prst)
        WHEN levenshtein(lower(p.name), lower(p_search_term)) <= 3
             AND length(p.name) > 10 THEN 0.85  -- For long similar names
        ELSE 0.0
      END::real as exact_bonus,
      -- Match type for debugging
      CASE
        WHEN lower(p.name) = lower(p_search_term) THEN 'exact'
        WHEN p.searchable_text = normalized_term THEN 'exact'
        WHEN p.searchable_text LIKE normalized_term || '%' THEN 'prefix'
        WHEN EXISTS (
          SELECT 1 FROM unnest(p.receipt_item_names) AS receipt_name
          WHERE lower(receipt_name) = lower(p_search_term)
        ) THEN 'receipt_exact'
        WHEN levenshtein(lower(p.name), lower(p_search_term)) <= 3
             AND length(p.name) > 10 THEN 'very_similar'
        WHEN similarity(p.searchable_text, normalized_term) > p_similarity_threshold THEN 'trigram'
        ELSE 'fallback'
      END as match_type
    FROM products p
    WHERE p.restaurant_id = p_restaurant_id
      AND (
        -- Exact matches
        lower(p.name) = lower(p_search_term)
        OR p.searchable_text = normalized_term
        OR p.searchable_text LIKE normalized_term || '%'
        -- Very similar names (like PREST vs Prst)
        OR (levenshtein(lower(p.name), lower(p_search_term)) <= 3 AND length(p.name) > 10)
        -- Trigram matches (with safe fallback)
        OR (similarity(p.searchable_text, normalized_term) > p_similarity_threshold)
        -- Receipt name exact matches
        OR EXISTS (
          SELECT 1 FROM unnest(p.receipt_item_names) AS receipt_name
          WHERE lower(receipt_name) = lower(p_search_term)
        )
        -- Fallback ILIKE for partial matches
        OR p.searchable_text ILIKE '%' || normalized_term || '%'
      )
  ),
  scored AS (
    -- Stage 2: Re-ranking with Levenshtein distance
    SELECT
      c.*,
      -- Levenshtein distance normalized to 0-1 score
      CASE
        WHEN length(c.name) = 0 OR length(p_search_term) = 0 THEN 0.0
        ELSE LEAST(1.0, 1.0 - (levenshtein(lower(c.name), lower(p_search_term))::float /
                   GREATEST(length(c.name), length(p_search_term))))
      END::real as lev_score,
      -- Combined weighted score - CAPPED at 1.0
      LEAST(1.0,
        (c.trgm_score * 0.3 +
         c.exact_bonus * 0.5 +
         (CASE
           WHEN length(c.name) = 0 OR length(p_search_term) = 0 THEN 0.0
           ELSE LEAST(1.0, 1.0 - (levenshtein(lower(c.name), lower(p_search_term))::float /
                      GREATEST(length(c.name), length(p_search_term))))
         END) * 0.2)
      )::real as final_score
    FROM candidates c
  )
  SELECT
    s.id,
    s.name,
    s.sku,
    s.brand,
    s.category,
    s.current_stock,
    s.uom_purchase,
    s.receipt_item_names,
    s.trgm_score,
    s.lev_score,
    s.final_score,
    s.match_type
  FROM scored s
  WHERE s.final_score > 0.1  -- Filter out very low scores
  ORDER BY
    s.final_score DESC,
    s.exact_bonus DESC,
    s.trgm_score DESC,
    length(s.name) ASC  -- Prefer shorter names when scores are equal
  LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.fulltext_product_search(p_restaurant_id uuid, p_search_term text, p_limit integer DEFAULT 20)
 RETURNS TABLE(id uuid, name text, sku text, brand text, category text, current_stock numeric, uom_purchase text, receipt_item_names text[], similarity_score real, match_type text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  search_query tsquery;
  plain_query tsquery;
BEGIN
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'view:inventory')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to view the inventory of this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Create search query with multiple strategies
  search_query := plainto_tsquery('english', p_search_term);
  plain_query := to_tsquery('english', regexp_replace(trim(p_search_term), '\s+', ' & ', 'g') || ':*');

  RETURN QUERY
  WITH fulltext_results AS (
    -- Full-text search with ranking
    SELECT
      p.id,
      p.name,
      p.sku,
      p.brand,
      p.category,
      p.current_stock,
      p.uom_purchase,
      p.receipt_item_names,
      -- Use ts_rank for scoring with normalization
      ts_rank_cd(p.search_vector, search_query, 32) as ft_score,
      'fulltext' as match_type
    FROM products p
    WHERE p.restaurant_id = p_restaurant_id
      AND p.search_vector @@ search_query

    UNION ALL

    -- Prefix search for partial matches
    SELECT
      p.id,
      p.name,
      p.sku,
      p.brand,
      p.category,
      p.current_stock,
      p.uom_purchase,
      p.receipt_item_names,
      ts_rank_cd(p.search_vector, plain_query, 32) * 0.8 as ft_score, -- Slightly lower weight
      'prefix' as match_type
    FROM products p
    WHERE p.restaurant_id = p_restaurant_id
      AND p.search_vector @@ plain_query
      AND NOT EXISTS (
        SELECT 1 FROM products p2
        WHERE p2.id = p.id AND p2.search_vector @@ search_query
      )

    UNION ALL

    -- Fallback to ILIKE for very short terms or when no FT results
    SELECT
      p.id,
      p.name,
      p.sku,
      p.brand,
      p.category,
      p.current_stock,
      p.uom_purchase,
      p.receipt_item_names,
      0.3 as ft_score, -- Lower score for fallback matches
      'ilike_fallback' as match_type
    FROM products p
    WHERE p.restaurant_id = p_restaurant_id
      AND (
        p.name ILIKE '%' || p_search_term || '%'
        OR p.brand ILIKE '%' || p_search_term || '%'
        OR p.sku ILIKE '%' || p_search_term || '%'
        OR EXISTS (
          SELECT 1 FROM unnest(p.receipt_item_names) AS receipt_name
          WHERE receipt_name ILIKE '%' || p_search_term || '%'
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM products p2
        WHERE p2.id = p.id
          AND (p2.search_vector @@ search_query OR p2.search_vector @@ plain_query)
      )
  )
  SELECT
    fr.id,
    fr.name,
    fr.sku,
    fr.brand,
    fr.category,
    fr.current_stock,
    fr.uom_purchase,
    fr.receipt_item_names,
    fr.ft_score::real as similarity_score,
    fr.match_type
  FROM fulltext_results fr
  ORDER BY
    fr.ft_score DESC,
    length(fr.name) ASC  -- Prefer shorter names when scores are equal
  LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.search_products_by_name(p_restaurant_id uuid, p_search_term text)
 RETURNS TABLE(id uuid, name text, sku text, current_stock numeric, uom_purchase text, receipt_item_names text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT
    p.id,
    p.name,
    p.sku,
    p.current_stock,
    p.uom_purchase,
    p.receipt_item_names
  FROM products p
  WHERE p.restaurant_id = p_restaurant_id
    -- The sub-select runs one time for the query, not one time for each row.
    AND (SELECT public.is_server_call()
             OR public.user_has_capability(p_restaurant_id, 'view:inventory'))
    AND (
      p.name ILIKE '%' || p_search_term || '%'
      OR EXISTS (
        SELECT 1 FROM unnest(p.receipt_item_names) AS receipt_name
        WHERE receipt_name ILIKE '%' || p_search_term || '%'
      )
      OR p.sku ILIKE '%' || p_search_term || '%'
    )
  ORDER BY
    CASE WHEN p.name ILIKE p_search_term || '%' THEN 1 ELSE 2 END,
    p.name
  LIMIT 20;
$$;

CREATE OR REPLACE FUNCTION public.get_product_cost_per_recipe_unit(product_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  product_record RECORD;
BEGIN
  SELECT restaurant_id, cost_per_unit, conversion_factor INTO product_record
  FROM products
  WHERE id = product_id;

  -- A product that does not exist gives the same error as a product that the
  -- caller cannot view.
  IF (
    public.is_server_call()
    OR public.user_has_capability(product_record.restaurant_id, 'view:inventory')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to view this product' USING ERRCODE = '42501';
  END IF;

  IF product_record.cost_per_unit IS NULL THEN
    RETURN 0;
  END IF;

  -- Return cost per recipe unit = cost per purchase unit / conversion factor
  RETURN product_record.cost_per_unit / COALESCE(product_record.conversion_factor, 1);
END;
$$;

CREATE OR REPLACE FUNCTION public.check_sale_already_processed(p_restaurant_id uuid, p_pos_item_name text, p_quantity_sold integer, p_sale_date text, p_external_order_id text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
    v_reference_id text;
BEGIN
    -- The POS Sales page and the Recipes page call this function.
    IF (
      public.is_server_call()
      OR public.user_has_capability(p_restaurant_id, 'view:inventory')
      OR public.user_has_capability(p_restaurant_id, 'view:pos_sales')
      OR public.user_has_capability(p_restaurant_id, 'view:recipes')
    ) IS NOT TRUE THEN
      RAISE EXCEPTION 'Not authorized to view the sales of this restaurant' USING ERRCODE = '42501';
    END IF;

    -- Create reference ID with external_order_id for true uniqueness
    -- If no external_order_id provided, fall back to old format for backwards compatibility
    IF p_external_order_id IS NOT NULL THEN
        v_reference_id := p_external_order_id || '_' || p_pos_item_name || '_' || p_sale_date;
    ELSE
        v_reference_id := p_pos_item_name || '_' || p_sale_date;
    END IF;

    -- Check if this exact sale has already been processed
    RETURN EXISTS (
        SELECT 1 FROM inventory_transactions
        WHERE restaurant_id = p_restaurant_id
        AND reference_id = v_reference_id
        AND transaction_type = 'usage'
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.suggest_supplier_for_payee(p_restaurant_id uuid, p_payee_name text)
 RETURNS TABLE(supplier_id uuid, supplier_name text, match_confidence numeric, match_type text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
  -- The SELECT policy of public.suppliers permits each member.
  IF (
    public.is_server_call()
    OR public.user_has_restaurant_access(p_restaurant_id)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH all_matches AS (
    -- Exact matches on supplier name
    SELECT
      s.id as supplier_id,
      s.name as supplier_name,
      1.0::numeric as match_confidence,
      'exact'::text as match_type
    FROM suppliers s
    WHERE s.restaurant_id = p_restaurant_id
      AND s.is_active = true
      AND LOWER(s.name) = LOWER(p_payee_name)

    UNION ALL

    -- Exact matches on name variations
    SELECT
      s.id,
      s.name,
      0.95::numeric,
      'alias'::text
    FROM suppliers s
    JOIN supplier_name_variations snv ON snv.supplier_id = s.id
    WHERE s.restaurant_id = p_restaurant_id
      AND s.is_active = true
      AND snv.match_type = 'exact'
      AND LOWER(snv.name_variation) = LOWER(p_payee_name)

    UNION ALL

    -- Fuzzy matches (contains)
    SELECT
      s.id,
      s.name,
      0.7::numeric,
      'fuzzy'::text
    FROM suppliers s
    WHERE s.restaurant_id = p_restaurant_id
      AND s.is_active = true
      AND (
        LOWER(p_payee_name) LIKE '%' || LOWER(s.name) || '%'
        OR LOWER(s.name) LIKE '%' || LOWER(p_payee_name) || '%'
      )
  )
  SELECT * FROM all_matches
  ORDER BY match_confidence DESC, supplier_name
  LIMIT 5;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_shift_series_info(p_parent_id uuid, p_restaurant_id uuid)
 RETURNS TABLE(series_count integer, locked_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_series_count INT := 0;
  v_locked_count INT := 0;
BEGIN
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'view:scheduling')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized to view the schedule of this restaurant' USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*), COUNT(*) FILTER (WHERE locked = true)
  INTO v_series_count, v_locked_count
  FROM shifts
  WHERE (id = p_parent_id OR recurrence_parent_id = p_parent_id)
    AND restaurant_id = p_restaurant_id;

  RETURN QUERY SELECT v_series_count, v_locked_count;
END;
$$;


-- --------------------------------------------------------------------------
-- Execute grants. CREATE OR REPLACE keeps the old grants, so each change is
-- explicit. PUBLIC and anon have separate grants, so each REVOKE names the two.
-- --------------------------------------------------------------------------
-- Signed-in users and the server.
REVOKE EXECUTE ON FUNCTION public.copy_week_shifts(uuid, timestamp with time zone, timestamp with time zone, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.copy_week_shifts(uuid, timestamp with time zone, timestamp with time zone, jsonb) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.delete_shift_series(uuid, uuid, text, timestamp with time zone, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_shift_series(uuid, uuid, text, timestamp with time zone, boolean) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.publish_schedule(uuid, date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_schedule(uuid, date, date, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.unpublish_schedule(uuid, date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unpublish_schedule(uuid, date, date, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.upsert_product_supplier(uuid, uuid, uuid, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_product_supplier(uuid, uuid, uuid, numeric, numeric) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.bulk_set_employee_availability(uuid, uuid[], jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_set_employee_availability(uuid, uuid[], jsonb) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.bulk_process_historical_sales(uuid, date, date, integer, date, timestamp with time zone, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_process_historical_sales(uuid, date, date, integer, date, timestamp with time zone, uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.generate_po_number(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_po_number(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.advanced_product_search(uuid, text, double precision, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.advanced_product_search(uuid, text, double precision, integer) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fulltext_product_search(uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fulltext_product_search(uuid, text, integer) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.search_products_by_name(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_products_by_name(uuid, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_product_cost_per_recipe_unit(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_product_cost_per_recipe_unit(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.check_sale_already_processed(uuid, text, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_sale_already_processed(uuid, text, integer, text, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.suggest_supplier_for_payee(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_supplier_for_payee(uuid, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_shift_series_info(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shift_series_info(uuid, uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.has_subscription_feature(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_subscription_feature(uuid, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_effective_subscription_tier(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_effective_subscription_tier(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_owner_restaurant_count(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_owner_restaurant_count(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.process_unified_inventory_deduction(uuid, text, integer, text, text, text, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_unified_inventory_deduction(uuid, text, integer, text, text, text, text, text, text, uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.process_inventory_deduction(uuid,text,integer,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_inventory_deduction(uuid,text,integer,text) TO authenticated, service_role;

-- The server only. get_open_shifts() and claim_open_shift() are SECURITY DEFINER
-- functions, so they can still call shift_template_assigned_count().
REVOKE EXECUTE ON FUNCTION public.can_run_schedule_actions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_run_schedule_actions(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.is_server_call() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_server_call() TO service_role;
REVOKE EXECUTE ON FUNCTION public.shift_template_assigned_count(uuid, uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shift_template_assigned_count(uuid, uuid, date, text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.sync_sling_to_shifts_and_punches(uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_sling_to_shifts_and_punches(uuid, date, date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.archive_old_ai_chat_sessions(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.archive_old_ai_chat_sessions(uuid, uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.cleanup_expired_invitations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_invitations() TO service_role;
REVOKE EXECUTE ON FUNCTION public.cleanup_old_audit_logs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_audit_logs() TO service_role;
REVOKE EXECUTE ON FUNCTION public.cleanup_rate_limit_logs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_rate_limit_logs() TO service_role;
REVOKE EXECUTE ON FUNCTION public.trigger_square_periodic_sync() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_square_periodic_sync() TO service_role;

-- --------------------------------------------------------------------------
-- The older functions need a signed-in user. Only the grants change here.
-- --------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.aggregate_unified_sales_to_daily(uuid,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aggregate_unified_sales_to_daily(uuid,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.apply_reconciliation_adjustment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_reconciliation_adjustment(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.calculate_asset_depreciation(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculate_asset_depreciation(uuid,date,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.categorize_bank_transaction(uuid,uuid,text,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.categorize_bank_transaction(uuid,uuid,text,text,uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.categorize_bank_transaction(uuid,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.categorize_bank_transaction(uuid,uuid,uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.check_reconciliation_boundary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_reconciliation_boundary(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.compute_account_balance(uuid,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_account_balance(uuid,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_pass_through_totals(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pass_through_totals(uuid,date,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_revenue_by_account(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_revenue_by_account(uuid,date,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_uncovered_bank_patterns(uuid,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_uncovered_bank_patterns(uuid,integer) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_uncovered_pos_patterns(uuid,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_uncovered_pos_patterns(uuid,integer) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.mark_as_transfer(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_as_transfer(uuid,uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.post_asset_depreciation(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_asset_depreciation(uuid,date,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.rebuild_account_balances(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rebuild_account_balances(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.split_bank_transaction(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.split_bank_transaction(uuid,jsonb) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.split_pos_sale(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.split_pos_sale(uuid,jsonb) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_clover_to_unified_sales(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_clover_to_unified_sales(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_focus_transactions_to_unified_sales(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_focus_transactions_to_unified_sales(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_focus_transactions_to_unified_sales(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_focus_transactions_to_unified_sales(uuid,date,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_shift4_to_unified_sales(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_shift4_to_unified_sales(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_square_to_unified_sales(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_square_to_unified_sales(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_toast_to_unified_sales(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_toast_to_unified_sales(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_toast_to_unified_sales(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_toast_to_unified_sales(uuid,date,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.verify_employee_pin(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_employee_pin(uuid,text) TO authenticated, service_role;

-- The server only: an edge function with the service role, a trigger or another
-- SECURITY DEFINER function calls these functions.
REVOKE EXECUTE ON FUNCTION public.aggregate_inventory_usage_to_daily_food_costs(uuid,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aggregate_inventory_usage_to_daily_food_costs(uuid,date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.calculate_daily_pnl(uuid,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calculate_daily_pnl(uuid,date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.calculate_square_daily_pnl(uuid,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calculate_square_daily_pnl(uuid,date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.categorize_bank_transaction_split(uuid,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.categorize_bank_transaction_split(uuid,jsonb,uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.exclude_bank_transaction(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.exclude_bank_transaction(uuid,text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.revel_backfill_sold_at_for_restaurant(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revel_backfill_sold_at_for_restaurant(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.revel_sync_financial_breakdown(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revel_sync_financial_breakdown(text,uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.split_asset(uuid,integer,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.split_asset(uuid,integer,uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.toast_sync_financial_breakdown(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.toast_sync_financial_breakdown(text,uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.log_security_event(text,uuid,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_security_event(text,uuid,jsonb,text) TO service_role;
