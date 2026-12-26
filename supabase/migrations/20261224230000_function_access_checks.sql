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
-- 5. Financial functions: the check of the restaurant.
--
-- can_use_books() is the right of the pages that start a rebuild or show a
-- balance. Other functions call the rebuild for the same user, so the right is
-- the same for each of these pages.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_use_books(p_restaurant_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT public.user_has_capability(p_restaurant_id, 'view:transactions')
      OR public.user_has_capability(p_restaurant_id, 'view:financial_statements')
      OR public.user_has_capability(p_restaurant_id, 'view:banking')
      OR public.user_has_capability(p_restaurant_id, 'view:chart_of_accounts')
      OR public.user_has_capability(p_restaurant_id, 'view:pending_outflows');
$$;

COMMENT ON FUNCTION public.can_use_books IS
'True when the signed-in user can open a page that shows or rebuilds the account balances of this restaurant.';

REVOKE EXECUTE ON FUNCTION public.can_use_books(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_use_books(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rebuild_account_balances(p_restaurant_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_account RECORD;
  v_updated_count INTEGER := 0;
BEGIN
  IF (
    public.is_server_call()
    OR public.can_use_books(p_restaurant_id)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  FOR v_account IN
    SELECT id FROM chart_of_accounts
    WHERE restaurant_id = p_restaurant_id AND is_active = true
  LOOP
    UPDATE chart_of_accounts
    SET current_balance = compute_account_balance(v_account.id)
    WHERE id = v_account.id;

    v_updated_count := v_updated_count + 1;
  END LOOP;

  RETURN v_updated_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_reconciliation_boundary(p_restaurant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_boundary RECORD;
  v_older_transactions_sum NUMERIC := 0;
  v_adjustment_needed NUMERIC := 0;
  v_earliest_transaction_date DATE;
  v_result JSONB;
BEGIN
  IF (
    public.is_server_call()
    OR public.can_use_books(p_restaurant_id)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Get the reconciliation boundary if it exists
  SELECT * INTO v_boundary
  FROM reconciliation_boundaries
  WHERE restaurant_id = p_restaurant_id;

  -- If no boundary exists, no violations possible
  IF v_boundary.id IS NULL THEN
    RETURN jsonb_build_object(
      'has_violation', false,
      'message', 'No reconciliation boundary set'
    );
  END IF;

  -- Find earliest transaction date
  SELECT MIN(transaction_date) INTO v_earliest_transaction_date
  FROM bank_transactions
  WHERE restaurant_id = p_restaurant_id;

  -- Check if any transactions precede the boundary
  IF v_earliest_transaction_date IS NULL OR v_earliest_transaction_date >= v_boundary.balance_start_date THEN
    RETURN jsonb_build_object(
      'has_violation', false,
      'message', 'No transactions precede reconciliation boundary'
    );
  END IF;

  -- Calculate sum of transactions that precede the boundary
  SELECT COALESCE(SUM(amount), 0) INTO v_older_transactions_sum
  FROM bank_transactions
  WHERE restaurant_id = p_restaurant_id
    AND transaction_date < v_boundary.balance_start_date
    AND is_categorized = true;

  -- Calculate adjustment needed
  v_adjustment_needed := -v_older_transactions_sum;

  RETURN jsonb_build_object(
    'has_violation', true,
    'boundary_date', v_boundary.balance_start_date,
    'earliest_transaction_date', v_earliest_transaction_date,
    'older_transactions_sum', v_older_transactions_sum,
    'adjustment_needed', v_adjustment_needed,
    'current_opening_balance', v_boundary.opening_balance,
    'new_opening_balance', v_boundary.opening_balance + v_adjustment_needed
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.compute_account_balance(p_account_id uuid, p_as_of_date date DEFAULT CURRENT_DATE)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_balance NUMERIC;
  v_normal_balance TEXT;
BEGIN
  -- An account that does not exist gives the same error.
  IF (
    public.is_server_call()
    OR public.can_use_books((SELECT c.restaurant_id FROM public.chart_of_accounts c WHERE c.id = p_account_id))
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  SELECT normal_balance INTO v_normal_balance
  FROM chart_of_accounts
  WHERE id = p_account_id;

  IF v_normal_balance = 'debit' THEN
    SELECT COALESCE(SUM(jel.debit_amount - jel.credit_amount), 0)
    INTO v_balance
    FROM journal_entry_lines jel
    JOIN journal_entries je ON jel.journal_entry_id = je.id
    WHERE jel.account_id = p_account_id
      AND je.entry_date <= p_as_of_date;
  ELSE
    SELECT COALESCE(SUM(jel.credit_amount - jel.debit_amount), 0)
    INTO v_balance
    FROM journal_entry_lines jel
    JOIN journal_entries je ON jel.journal_entry_id = je.id
    WHERE jel.account_id = p_account_id
      AND je.entry_date <= p_as_of_date;
  END IF;

  RETURN v_balance;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_reconciliation_adjustment(p_restaurant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_check_result JSONB;
  v_boundary RECORD;
  v_cash_account RECORD;
  v_equity_account RECORD;
  v_adjustment_amount NUMERIC;
  v_new_opening_balance NUMERIC;
  v_journal_entry_id UUID;
  v_earliest_date DATE;
BEGIN
  -- The Financial Statements page shows this action.
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'edit:transactions')
    OR public.user_has_capability(p_restaurant_id, 'view:financial_statements')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Check if adjustment is needed
  v_check_result := check_reconciliation_boundary(p_restaurant_id);

  IF NOT (v_check_result->>'has_violation')::boolean THEN
    RETURN jsonb_build_object(
      'adjusted', false,
      'message', v_check_result->>'message'
    );
  END IF;

  -- Get boundary info
  SELECT * INTO v_boundary
  FROM reconciliation_boundaries
  WHERE restaurant_id = p_restaurant_id;

  -- Get accounts
  SELECT * INTO v_cash_account
  FROM chart_of_accounts
  WHERE restaurant_id = p_restaurant_id
    AND account_code = '1000'
  LIMIT 1;

  SELECT * INTO v_equity_account
  FROM chart_of_accounts
  WHERE restaurant_id = p_restaurant_id
    AND account_code = '3000'
  LIMIT 1;

  IF v_cash_account.id IS NULL OR v_equity_account.id IS NULL THEN
    RAISE EXCEPTION 'Required accounts not found';
  END IF;

  v_adjustment_amount := (v_check_result->>'adjustment_needed')::numeric;
  v_new_opening_balance := (v_check_result->>'new_opening_balance')::numeric;
  v_earliest_date := (v_check_result->>'earliest_transaction_date')::date;

  -- Create adjustment journal entry
  INSERT INTO journal_entries (
    restaurant_id,
    entry_date,
    entry_number,
    description,
    reference_type,
    total_debit,
    total_credit
  ) VALUES (
    p_restaurant_id,
    v_earliest_date,
    'RECON-ADJ-' || TO_CHAR(now(), 'YYYYMMDD-HH24MISS'),
    'Reconciliation adjustment for historical transactions',
    'reconciliation_adjustment',
    ABS(v_adjustment_amount),
    ABS(v_adjustment_amount)
  )
  RETURNING id INTO v_journal_entry_id;

  -- Post adjustment lines (reverse the over-statement)
  IF v_adjustment_amount < 0 THEN
    -- Need to reduce opening balance (credit cash, debit equity)
    INSERT INTO journal_entry_lines (
      journal_entry_id,
      account_id,
      debit_amount,
      credit_amount,
      description
    ) VALUES
    (
      v_journal_entry_id,
      v_equity_account.id,
      ABS(v_adjustment_amount),
      0,
      'Reconciliation adjustment - reduce equity'
    ),
    (
      v_journal_entry_id,
      v_cash_account.id,
      0,
      ABS(v_adjustment_amount),
      'Reconciliation adjustment - reduce cash'
    );
  ELSE
    -- Need to increase opening balance (debit cash, credit equity)
    INSERT INTO journal_entry_lines (
      journal_entry_id,
      account_id,
      debit_amount,
      credit_amount,
      description
    ) VALUES
    (
      v_journal_entry_id,
      v_cash_account.id,
      ABS(v_adjustment_amount),
      0,
      'Reconciliation adjustment - increase cash'
    ),
    (
      v_journal_entry_id,
      v_equity_account.id,
      0,
      ABS(v_adjustment_amount),
      'Reconciliation adjustment - increase equity'
    );
  END IF;

  -- Update reconciliation boundary with new date and balance
  UPDATE reconciliation_boundaries
  SET
    balance_start_date = v_earliest_date,
    opening_balance = v_new_opening_balance,
    last_reconciled_at = now(),
    updated_at = now()
  WHERE restaurant_id = p_restaurant_id;

  -- Rebuild balances
  PERFORM rebuild_account_balances(p_restaurant_id);

  RETURN jsonb_build_object(
    'adjusted', true,
    'adjustment_amount', v_adjustment_amount,
    'old_opening_balance', v_boundary.opening_balance,
    'new_opening_balance', v_new_opening_balance,
    'old_boundary_date', v_boundary.balance_start_date,
    'new_boundary_date', v_earliest_date,
    'journal_entry_id', v_journal_entry_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.categorize_bank_transaction(p_transaction_id uuid, p_category_id uuid, p_restaurant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_transaction RECORD;
  v_category RECORD;
  v_cash_account RECORD;
  v_journal_entry_id UUID;
  v_entry_number TEXT;
BEGIN
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'edit:transactions')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Get transaction details
  SELECT * INTO v_transaction
  FROM bank_transactions
  WHERE id = p_transaction_id
    AND restaurant_id = p_restaurant_id;

  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;

  -- Get category account details
  SELECT * INTO v_category
  FROM chart_of_accounts
  WHERE id = p_category_id
    AND restaurant_id = p_restaurant_id;

  IF v_category.id IS NULL THEN
    RAISE EXCEPTION 'Category account not found';
  END IF;

  -- Get Cash account (account_code 1000)
  SELECT * INTO v_cash_account
  FROM chart_of_accounts
  WHERE restaurant_id = p_restaurant_id
    AND account_code = '1000'
  LIMIT 1;

  IF v_cash_account.id IS NULL THEN
    RAISE EXCEPTION 'Cash account not found';
  END IF;

  -- Generate entry number
  v_entry_number := 'BANK-' || TO_CHAR(v_transaction.transaction_date, 'YYYYMMDD') || '-' || SUBSTRING(v_transaction.id::TEXT, 1, 8);

  -- Create journal entry
  INSERT INTO journal_entries (
    restaurant_id,
    entry_date,
    entry_number,
    description,
    reference_type,
    reference_id,
    total_debit,
    total_credit
  ) VALUES (
    p_restaurant_id,
    v_transaction.transaction_date,
    v_entry_number,
    COALESCE(v_transaction.merchant_name, v_transaction.description),
    'bank_transaction',
    v_transaction.id,
    ABS(v_transaction.amount),
    ABS(v_transaction.amount)
  )
  RETURNING id INTO v_journal_entry_id;

  -- Create journal entry lines based on transaction type
  IF v_transaction.amount < 0 THEN
    -- Money going OUT (expense/asset purchase)
    -- Debit: Expense/Asset account
    -- Credit: Cash account
    INSERT INTO journal_entry_lines (
      journal_entry_id,
      account_id,
      debit_amount,
      credit_amount,
      description
    ) VALUES
    (
      v_journal_entry_id,
      v_category.id,
      ABS(v_transaction.amount),
      0,
      COALESCE(v_transaction.merchant_name, v_transaction.description)
    ),
    (
      v_journal_entry_id,
      v_cash_account.id,
      0,
      ABS(v_transaction.amount),
      'Payment from ' || v_cash_account.account_name
    );
  ELSE
    -- Money coming IN (revenue/refund)
    -- Debit: Cash account
    -- Credit: Revenue/Liability account
    INSERT INTO journal_entry_lines (
      journal_entry_id,
      account_id,
      debit_amount,
      credit_amount,
      description
    ) VALUES
    (
      v_journal_entry_id,
      v_cash_account.id,
      ABS(v_transaction.amount),
      0,
      'Deposit to ' || v_cash_account.account_name
    ),
    (
      v_journal_entry_id,
      v_category.id,
      0,
      ABS(v_transaction.amount),
      COALESCE(v_transaction.merchant_name, v_transaction.description)
    );
  END IF;

  -- Update transaction as categorized
  UPDATE bank_transactions
  SET
    category_id = p_category_id,
    is_categorized = true,
    updated_at = NOW()
  WHERE id = p_transaction_id;

  -- Rebuild account balances
  PERFORM rebuild_account_balances(p_restaurant_id);

  RETURN jsonb_build_object(
    'success', true,
    'journal_entry_id', v_journal_entry_id,
    'transaction_id', v_transaction.id,
    'amount', v_transaction.amount
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.categorize_bank_transaction(p_transaction_id uuid, p_category_id uuid, p_description text DEFAULT NULL::text, p_normalized_payee text DEFAULT NULL::text, p_supplier_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_transaction RECORD;
  v_category RECORD;
  v_is_reclassification boolean := false;
  v_original_category_id uuid;
  v_journal_entry_id uuid;
  v_cash_account RECORD;
  v_fiscal_period RECORD;
  v_existing_journal_entry uuid;
  v_reclass_reference_id uuid;
  v_timezone text;
  v_entry_day date;
BEGIN
  -- Get transaction details
  SELECT * INTO v_transaction
  FROM bank_transactions
  WHERE id = p_transaction_id;

  -- The Transactions, Banking, Expenses and Print Checks pages call this function.
  -- A transaction that does not exist gives the same error.
  IF (
    public.is_server_call()
    OR public.user_has_capability(v_transaction.restaurant_id, 'edit:transactions')
    OR public.user_has_capability(v_transaction.restaurant_id, 'edit:banking')
    OR public.user_has_capability(v_transaction.restaurant_id, 'edit:pending_outflows')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;

  -- Tenant-scope p_supplier_id before ANY write path uses it. This function is
  -- SECURITY DEFINER (bypasses RLS) and bank_transactions.supplier_id only has a
  -- plain FK to suppliers(id), so an unscoped write would let a user with access
  -- to this restaurant link the transaction to another tenant's supplier by UUID.
  -- If the supplier isn't visible to this restaurant, silently drop it (fall back
  -- to preserving the existing supplier_id via COALESCE downstream) rather than
  -- raising. Hoisted here so BOTH the no-op short-circuit and the main
  -- categorize/reclassify UPDATE below are covered by a single guard.
  IF p_supplier_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM suppliers
    WHERE id = p_supplier_id
      AND restaurant_id = v_transaction.restaurant_id
  ) THEN
    p_supplier_id := NULL;
  END IF;

  -- Check if this is a reclassification
  IF v_transaction.is_categorized AND v_transaction.category_id IS NOT NULL THEN
    v_is_reclassification := true;
    v_original_category_id := v_transaction.category_id;
  END IF;

  -- Short-circuit when category doesn't actually change (avoid no-op reclassifications)
  IF v_is_reclassification AND v_original_category_id = p_category_id THEN
    -- Category unchanged: no journal entry needed (skipping rebuild_account_balances
    -- is correct — no ledger movement), but still persist metadata edits
    -- (payee / supplier / notes) so a UI "Save" is not a silent no-op.
    -- p_supplier_id was already tenant-scoped above (hoisted guard).
    UPDATE bank_transactions
    SET
      normalized_payee = COALESCE(p_normalized_payee, normalized_payee),
      supplier_id      = COALESCE(p_supplier_id, supplier_id),
      -- COALESCE (preserve-on-null), NOT the main path's unconditional
      -- `notes = p_description`: Transactions.tsx calls this RPC with
      -- p_description = NULL, so an unconditional write here would wipe a user's
      -- note on a same-category call. Intentional asymmetry — do not "fix".
      notes            = COALESCE(p_description, notes),
      updated_at       = now()
    WHERE id = p_transaction_id;

    RETURN jsonb_build_object(
      'success', true,
      'journal_entry_id', NULL,
      'is_reclassification', false,
      'transaction_id', p_transaction_id
    );
  END IF;

  -- Block initial categorization of reconciled transactions
  IF v_transaction.is_reconciled AND NOT v_is_reclassification THEN
    RAISE EXCEPTION 'Cannot categorize a reconciled transaction. Use reclassification instead by updating the category of an already categorized transaction.';
  END IF;

  -- Get category details
  SELECT * INTO v_category
  FROM chart_of_accounts
  WHERE id = p_category_id
    AND restaurant_id = v_transaction.restaurant_id
    AND is_active = true;

  IF v_category.id IS NULL THEN
    RAISE EXCEPTION 'Category not found or inactive';
  END IF;

  -- One expression for the entry day; the guard below and both inserts use
  -- it. Never derive the day a second way (PR #766 lesson).
  SELECT timezone INTO v_timezone
  FROM restaurants
  WHERE id = v_transaction.restaurant_id;

  v_entry_day := bank_txn_entry_day(v_transaction.transaction_date, v_timezone);

  -- Check if transaction falls in a closed fiscal period
  SELECT * INTO v_fiscal_period
  FROM fiscal_periods
  WHERE restaurant_id = v_transaction.restaurant_id
    AND v_entry_day >= period_start
    AND v_entry_day <= period_end
    AND is_closed = true
  LIMIT 1;

  IF v_fiscal_period.id IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot categorize transaction in closed fiscal period. Period closed on %', v_fiscal_period.closed_at;
  END IF;

  -- Get cash account
  SELECT * INTO v_cash_account
  FROM chart_of_accounts
  WHERE restaurant_id = v_transaction.restaurant_id
    AND account_code = '1000'
  LIMIT 1;

  IF v_cash_account.id IS NULL THEN
    RAISE EXCEPTION 'Cash account (1000) not found';
  END IF;

  -- Check if a journal entry already exists
  SELECT id INTO v_existing_journal_entry
  FROM journal_entries
  WHERE reference_type = 'bank_transaction'
    AND reference_id = v_transaction.id
    AND restaurant_id = v_transaction.restaurant_id
  LIMIT 1;

  -- Handle reclassification
  IF v_is_reclassification THEN
    -- Generate a unique reference_id for this reclassification
    v_reclass_reference_id := gen_random_uuid();

    INSERT INTO journal_entries (
      restaurant_id, entry_date, entry_number, description,
      reference_type, reference_id, total_debit, total_credit, created_by
    ) VALUES (
      v_transaction.restaurant_id, v_entry_day,
      'RECLASS-' || v_transaction.id::text || '-' || TO_CHAR(now(), 'YYYYMMDD-HH24MISS-US'),
      COALESCE(p_description, 'Reclassification: ' || v_transaction.description),
      'reclassification', v_reclass_reference_id,  -- Use unique reference_id
      ABS(v_transaction.amount), ABS(v_transaction.amount), auth.uid()
    ) RETURNING id INTO v_journal_entry_id;

    IF v_transaction.amount < 0 THEN
      INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount, description)
      VALUES
        (v_journal_entry_id, p_category_id, ABS(v_transaction.amount), 0, 'Reclassify to ' || v_category.account_name),
        (v_journal_entry_id, v_original_category_id, 0, ABS(v_transaction.amount), 'Reclassify from previous category');
    ELSE
      INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount, description)
      VALUES
        (v_journal_entry_id, v_original_category_id, ABS(v_transaction.amount), 0, 'Reclassify from previous category'),
        (v_journal_entry_id, p_category_id, 0, ABS(v_transaction.amount), 'Reclassify to ' || v_category.account_name);
    END IF;

    INSERT INTO transaction_reclassifications (
      restaurant_id, bank_transaction_id, original_category_id,
      new_category_id, reclass_journal_entry_id, reason, created_by
    ) VALUES (
      v_transaction.restaurant_id, v_transaction.id, v_original_category_id,
      p_category_id, v_journal_entry_id, p_description, auth.uid()
    );
  ELSE
    IF v_existing_journal_entry IS NOT NULL THEN
      v_journal_entry_id := v_existing_journal_entry;
      DELETE FROM journal_entry_lines WHERE journal_entry_id = v_existing_journal_entry;
      UPDATE journal_entries
      SET entry_date = v_entry_day,
          description = COALESCE(p_description, v_transaction.description),
          total_debit = ABS(v_transaction.amount),
          total_credit = ABS(v_transaction.amount),
          updated_at = now()
      WHERE id = v_existing_journal_entry;
    ELSE
      INSERT INTO journal_entries (
        restaurant_id, entry_date, entry_number, description,
        reference_type, reference_id, total_debit, total_credit, created_by
      ) VALUES (
        v_transaction.restaurant_id, v_entry_day,
        'BANK-' || COALESCE(v_transaction.stripe_transaction_id, v_transaction.id::text) || '-' || TO_CHAR(now(), 'YYYYMMDD-HH24MISS-US'),
        COALESCE(p_description, v_transaction.description),
        'bank_transaction', v_transaction.id,
        ABS(v_transaction.amount), ABS(v_transaction.amount), auth.uid()
      ) RETURNING id INTO v_journal_entry_id;
    END IF;

    IF v_transaction.amount < 0 THEN
      INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount, description)
      VALUES
        (v_journal_entry_id, p_category_id, ABS(v_transaction.amount), 0, v_category.account_name),
        (v_journal_entry_id, v_cash_account.id, 0, ABS(v_transaction.amount), 'Cash payment');
    ELSE
      INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount, description)
      VALUES
        (v_journal_entry_id, v_cash_account.id, ABS(v_transaction.amount), 0, 'Cash received'),
        (v_journal_entry_id, p_category_id, 0, ABS(v_transaction.amount), v_category.account_name);
    END IF;
  END IF;

  -- Update transaction with notes, payee, and supplier (preserve supplier_id with COALESCE)
  UPDATE bank_transactions
  SET
    category_id = p_category_id,
    is_categorized = true,
    notes = p_description,
    normalized_payee = COALESCE(p_normalized_payee, normalized_payee),
    supplier_id = COALESCE(p_supplier_id, supplier_id),
    updated_at = now()
  WHERE id = p_transaction_id;

  -- Rebuild account balances
  PERFORM rebuild_account_balances(v_transaction.restaurant_id);

  RETURN jsonb_build_object(
    'success', true,
    'journal_entry_id', v_journal_entry_id,
    'is_reclassification', v_is_reclassification,
    'transaction_id', p_transaction_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.split_bank_transaction(p_transaction_id uuid, p_splits jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_transaction RECORD;
  v_split RECORD;
  v_total_split_amount NUMERIC := 0;
  v_journal_entry_id uuid;
  v_cash_account RECORD;
  v_fiscal_period RECORD;
  v_category RECORD;
  v_existing_journal_entry uuid;
BEGIN
  -- Get transaction details
  SELECT * INTO v_transaction
  FROM bank_transactions
  WHERE id = p_transaction_id;

  -- A transaction that does not exist gives the same error.
  IF (
    public.is_server_call()
    OR public.user_has_capability(v_transaction.restaurant_id, 'edit:transactions')
    OR public.user_has_capability(v_transaction.restaurant_id, 'edit:banking')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  IF v_transaction.id IS NULL THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;

  -- Cannot split reconciled transactions
  IF v_transaction.is_reconciled THEN
    RAISE EXCEPTION 'Cannot split a reconciled transaction';
  END IF;

  -- Validate splits total matches transaction amount
  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_splits) AS x(category_id uuid, amount numeric, description text)
  LOOP
    v_total_split_amount := v_total_split_amount + v_split.amount;
  END LOOP;

  IF ABS(ABS(v_transaction.amount) - v_total_split_amount) > 0.01 THEN
    RAISE EXCEPTION 'Split amounts (%) do not match transaction amount (%)',
      v_total_split_amount, ABS(v_transaction.amount);
  END IF;

  -- Check if transaction falls in a closed fiscal period
  SELECT * INTO v_fiscal_period
  FROM fiscal_periods
  WHERE restaurant_id = v_transaction.restaurant_id
    AND v_transaction.transaction_date >= period_start
    AND v_transaction.transaction_date <= period_end
    AND is_closed = true
  LIMIT 1;

  IF v_fiscal_period.id IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot split transaction in closed fiscal period';
  END IF;

  -- Get cash account
  SELECT * INTO v_cash_account
  FROM chart_of_accounts
  WHERE restaurant_id = v_transaction.restaurant_id
    AND account_code = '1000'
  LIMIT 1;

  IF v_cash_account.id IS NULL THEN
    RAISE EXCEPTION 'Cash account (1000) not found';
  END IF;

  -- If transaction is already split, delete existing splits
  IF v_transaction.is_split THEN
    DELETE FROM bank_transaction_splits
    WHERE transaction_id = v_transaction.id;
  END IF;

  -- Check if a journal entry already exists for this transaction
  SELECT id INTO v_existing_journal_entry
  FROM journal_entries
  WHERE reference_type = 'bank_transaction'
    AND reference_id = v_transaction.id
    AND restaurant_id = v_transaction.restaurant_id
  LIMIT 1;

  IF v_existing_journal_entry IS NOT NULL THEN
    -- Delete existing journal entry lines and reuse the entry
    DELETE FROM journal_entry_lines
    WHERE journal_entry_id = v_existing_journal_entry;

    v_journal_entry_id := v_existing_journal_entry;

    -- Update the journal entry
    UPDATE journal_entries
    SET
      entry_number = 'SPLIT-' || v_transaction.stripe_transaction_id || '-' || TO_CHAR(now(), 'YYYYMMDD-HH24MISS-US'),
      description = 'Split transaction: ' || v_transaction.description,
      updated_at = now()
    WHERE id = v_journal_entry_id;
  ELSE
    -- Create new journal entry for split transaction
    INSERT INTO journal_entries (
      restaurant_id,
      entry_date,
      entry_number,
      description,
      reference_type,
      reference_id,
      total_debit,
      total_credit,
      created_by
    ) VALUES (
      v_transaction.restaurant_id,
      v_transaction.transaction_date,
      'SPLIT-' || v_transaction.stripe_transaction_id || '-' || TO_CHAR(now(), 'YYYYMMDD-HH24MISS-US'),
      'Split transaction: ' || v_transaction.description,
      'bank_transaction',
      v_transaction.id,
      ABS(v_transaction.amount),
      ABS(v_transaction.amount),
      auth.uid()
    )
    RETURNING id INTO v_journal_entry_id;
  END IF;

  -- Post journal entry lines for each split
  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_splits) AS x(category_id uuid, amount numeric, description text)
  LOOP
    -- Get category details
    SELECT * INTO v_category
    FROM chart_of_accounts
    WHERE id = v_split.category_id
      AND restaurant_id = v_transaction.restaurant_id
      AND is_active = true;

    IF v_category.id IS NULL THEN
      RAISE EXCEPTION 'Category not found or inactive: %', v_split.category_id;
    END IF;

    -- Create split record
    INSERT INTO bank_transaction_splits (
      transaction_id,
      category_id,
      amount,
      description
    ) VALUES (
      v_transaction.id,
      v_split.category_id,
      v_split.amount,
      v_split.description
    );

    -- Post journal lines based on transaction type
    IF v_transaction.amount < 0 THEN
      -- Money out (expense/debit) - debit expense accounts
      INSERT INTO journal_entry_lines (
        journal_entry_id,
        account_id,
        debit_amount,
        credit_amount,
        description
      ) VALUES (
        v_journal_entry_id,
        v_split.category_id,
        v_split.amount,
        0,
        COALESCE(v_split.description, v_category.account_name)
      );
    ELSE
      -- Money in (revenue/credit) - credit revenue accounts
      INSERT INTO journal_entry_lines (
        journal_entry_id,
        account_id,
        debit_amount,
        credit_amount,
        description
      ) VALUES (
        v_journal_entry_id,
        v_split.category_id,
        0,
        v_split.amount,
        COALESCE(v_split.description, v_category.account_name)
      );
    END IF;
  END LOOP;

  -- Post the offsetting cash line
  IF v_transaction.amount < 0 THEN
    -- Money out - credit cash
    INSERT INTO journal_entry_lines (
      journal_entry_id,
      account_id,
      debit_amount,
      credit_amount,
      description
    ) VALUES (
      v_journal_entry_id,
      v_cash_account.id,
      0,
      ABS(v_transaction.amount),
      'Cash payment (split)'
    );
  ELSE
    -- Money in - debit cash
    INSERT INTO journal_entry_lines (
      journal_entry_id,
      account_id,
      debit_amount,
      credit_amount,
      description
    ) VALUES (
      v_journal_entry_id,
      v_cash_account.id,
      ABS(v_transaction.amount),
      0,
      'Cash received (split)'
    );
  END IF;

  -- Update transaction (removed invalid status = 'categorized' line)
  UPDATE bank_transactions
  SET
    is_split = true,
    is_categorized = true,
    category_id = NULL,
    updated_at = now()
  WHERE id = p_transaction_id;

  -- Rebuild account balances
  PERFORM rebuild_account_balances(v_transaction.restaurant_id);

  RETURN jsonb_build_object(
    'success', true,
    'journal_entry_id', v_journal_entry_id,
    'transaction_id', p_transaction_id,
    'split_count', jsonb_array_length(p_splits)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_as_transfer(p_transaction_id_1 uuid, p_transaction_id_2 uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_txn1 RECORD;
  v_txn2 RECORD;
  v_journal_entry_id uuid;
  v_account1 RECORD;
  v_account2 RECORD;
BEGIN
  -- Get both transactions
  SELECT * INTO v_txn1 FROM bank_transactions WHERE id = p_transaction_id_1;
  SELECT * INTO v_txn2 FROM bank_transactions WHERE id = p_transaction_id_2;

  -- The two transactions need the right. A transaction that does not exist
  -- gives the same error.
  IF (
    public.is_server_call()
    OR (
      (public.user_has_capability(v_txn1.restaurant_id, 'edit:transactions') OR public.user_has_capability(v_txn1.restaurant_id, 'edit:banking'))
      AND (public.user_has_capability(v_txn2.restaurant_id, 'edit:transactions') OR public.user_has_capability(v_txn2.restaurant_id, 'edit:banking'))
    )
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  IF v_txn1.id IS NULL OR v_txn2.id IS NULL THEN
    RAISE EXCEPTION 'One or both transactions not found';
  END IF;

  IF v_txn1.restaurant_id != v_txn2.restaurant_id THEN
    RAISE EXCEPTION 'Transactions must belong to the same restaurant';
  END IF;

  -- Verify amounts match (opposite signs)
  IF ABS(v_txn1.amount + v_txn2.amount) > 0.01 THEN
    RAISE EXCEPTION 'Transfer amounts must match';
  END IF;

  -- Get bank accounts
  SELECT coa.* INTO v_account1
  FROM chart_of_accounts coa
  JOIN connected_banks cb ON cb.id = v_txn1.connected_bank_id
  WHERE coa.restaurant_id = v_txn1.restaurant_id
    AND coa.account_code = '1000'
  LIMIT 1;

  SELECT coa.* INTO v_account2
  FROM chart_of_accounts coa
  JOIN connected_banks cb ON cb.id = v_txn2.connected_bank_id
  WHERE coa.restaurant_id = v_txn2.restaurant_id
    AND coa.account_code = '1000'
  LIMIT 1;

  -- Create journal entry for transfer
  INSERT INTO journal_entries (
    restaurant_id,
    entry_date,
    entry_number,
    description,
    reference_type,
    total_debit,
    total_credit,
    created_by
  ) VALUES (
    v_txn1.restaurant_id,
    GREATEST(v_txn1.transaction_date, v_txn2.transaction_date),
    'TRANSFER-' || TO_CHAR(now(), 'YYYYMMDD-HH24MISS'),
    'Transfer between accounts',
    'bank_transfer',
    ABS(v_txn1.amount),
    ABS(v_txn1.amount),
    auth.uid()
  )
  RETURNING id INTO v_journal_entry_id;

  -- Post transfer lines
  IF v_txn1.amount > 0 THEN
    -- txn1 is deposit, txn2 is withdrawal
    INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount, description)
    VALUES
      (v_journal_entry_id, v_account1.id, ABS(v_txn1.amount), 0, 'Transfer in'),
      (v_journal_entry_id, v_account2.id, 0, ABS(v_txn2.amount), 'Transfer out');
  ELSE
    -- txn1 is withdrawal, txn2 is deposit
    INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount, description)
    VALUES
      (v_journal_entry_id, v_account2.id, ABS(v_txn2.amount), 0, 'Transfer in'),
      (v_journal_entry_id, v_account1.id, 0, ABS(v_txn1.amount), 'Transfer out');
  END IF;

  -- Update both transactions
  UPDATE bank_transactions
  SET
    is_transfer = true,
    transfer_pair_id = p_transaction_id_2,
    status = 'categorized',
    is_categorized = true,
    updated_at = now()
  WHERE id = p_transaction_id_1;

  UPDATE bank_transactions
  SET
    is_transfer = true,
    transfer_pair_id = p_transaction_id_1,
    status = 'categorized',
    is_categorized = true,
    updated_at = now()
  WHERE id = p_transaction_id_2;

  PERFORM rebuild_account_balances(v_txn1.restaurant_id);

  RETURN jsonb_build_object(
    'success', true,
    'journal_entry_id', v_journal_entry_id,
    'transaction_ids', jsonb_build_array(p_transaction_id_1, p_transaction_id_2)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_asset_depreciation(p_asset_id uuid, p_period_start date, p_period_end date)
 RETURNS TABLE(monthly_depreciation numeric, months_in_period integer, depreciation_amount numeric, new_accumulated numeric, net_book_value numeric, is_fully_depreciated boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_asset RECORD;
  v_depreciable_amount NUMERIC;
  v_monthly_rate NUMERIC;
  v_months INTEGER;
  v_depreciation NUMERIC;
  v_new_accumulated NUMERIC;
  v_remaining NUMERIC;
BEGIN
  -- Get asset details
  SELECT * INTO v_asset FROM public.assets WHERE id = p_asset_id;

  -- An asset that does not exist gives the same error.
  IF (
    public.is_server_call()
    OR public.user_has_capability(v_asset.restaurant_id, 'view:assets')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  IF v_asset.id IS NULL THEN
    RAISE EXCEPTION 'Asset not found';
  END IF;

  IF v_asset.status = 'disposed' THEN
    RAISE EXCEPTION 'Cannot calculate depreciation for disposed asset';
  END IF;

  -- Calculate depreciable amount
  v_depreciable_amount := v_asset.purchase_cost - v_asset.salvage_value;

  -- Calculate monthly depreciation rate (straight-line)
  v_monthly_rate := v_depreciable_amount / v_asset.useful_life_months;

  -- Calculate months in period
  v_months := EXTRACT(YEAR FROM AGE(p_period_end, p_period_start)) * 12
             + EXTRACT(MONTH FROM AGE(p_period_end, p_period_start)) + 1;

  -- Calculate depreciation for this period
  v_depreciation := v_monthly_rate * v_months;

  -- Cap at remaining depreciable amount
  v_remaining := v_depreciable_amount - v_asset.accumulated_depreciation;
  IF v_depreciation > v_remaining THEN
    v_depreciation := v_remaining;
  END IF;

  IF v_depreciation < 0 THEN
    v_depreciation := 0;
  END IF;

  v_new_accumulated := v_asset.accumulated_depreciation + v_depreciation;

  RETURN QUERY SELECT
    v_monthly_rate,
    v_months,
    v_depreciation,
    v_new_accumulated,
    v_asset.purchase_cost - v_new_accumulated,
    v_new_accumulated >= v_depreciable_amount;
END;
$$;

CREATE OR REPLACE FUNCTION public.post_asset_depreciation(p_asset_id uuid, p_period_start date, p_period_end date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_asset RECORD;
  v_calc RECORD;
  v_entry_number TEXT;
  v_journal_entry_id UUID;
  v_schedule_id UUID;
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();

  -- Get asset
  SELECT * INTO v_asset FROM public.assets WHERE id = p_asset_id;

  -- An asset that does not exist gives the same error.
  IF (
    public.is_server_call()
    OR public.user_has_capability(v_asset.restaurant_id, 'edit:assets')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  IF v_asset.id IS NULL THEN
    RAISE EXCEPTION 'Asset not found';
  END IF;

  -- Check if already posted for this period
  IF EXISTS (
    SELECT 1 FROM public.asset_depreciation_schedule
    WHERE asset_id = p_asset_id
      AND period_start_date = p_period_start
  ) THEN
    RAISE EXCEPTION 'Depreciation already posted for this period';
  END IF;

  -- Calculate depreciation
  SELECT * INTO v_calc
  FROM public.calculate_asset_depreciation(p_asset_id, p_period_start, p_period_end);

  IF v_calc.depreciation_amount <= 0 THEN
    RAISE EXCEPTION 'No depreciation to post (asset may be fully depreciated)';
  END IF;

  -- Check that accounts are set
  IF v_asset.depreciation_expense_account_id IS NULL
     OR v_asset.accumulated_depreciation_account_id IS NULL THEN
    RAISE EXCEPTION 'Asset must have depreciation expense and accumulated depreciation accounts set';
  END IF;

  -- Generate entry number
  SELECT 'DEP-' || TO_CHAR(p_period_end, 'YYYYMMDD') || '-' ||
         LPAD(COALESCE(
           (SELECT COUNT(*) + 1 FROM public.journal_entries
            WHERE restaurant_id = v_asset.restaurant_id
            AND entry_number LIKE 'DEP-' || TO_CHAR(p_period_end, 'YYYYMMDD') || '%')::TEXT,
           '1'
         ), 4, '0')
  INTO v_entry_number;

  -- Create journal entry
  INSERT INTO public.journal_entries (
    restaurant_id,
    entry_number,
    entry_date,
    description,
    reference_type,
    reference_id,
    total_debit,
    total_credit,
    created_by
  ) VALUES (
    v_asset.restaurant_id,
    v_entry_number,
    p_period_end,
    'Depreciation: ' || v_asset.name || ' (' || TO_CHAR(p_period_start, 'Mon YYYY') || ' - ' || TO_CHAR(p_period_end, 'Mon YYYY') || ')',
    'asset_depreciation',
    p_asset_id,
    v_calc.depreciation_amount,
    v_calc.depreciation_amount,
    v_user_id
  ) RETURNING id INTO v_journal_entry_id;

  -- Create journal entry lines
  -- Debit: Depreciation Expense
  INSERT INTO public.journal_entry_lines (
    journal_entry_id,
    account_id,
    debit_amount,
    credit_amount,
    description
  ) VALUES (
    v_journal_entry_id,
    v_asset.depreciation_expense_account_id,
    v_calc.depreciation_amount,
    0,
    'Depreciation expense for ' || v_asset.name
  );

  -- Credit: Accumulated Depreciation
  INSERT INTO public.journal_entry_lines (
    journal_entry_id,
    account_id,
    debit_amount,
    credit_amount,
    description
  ) VALUES (
    v_journal_entry_id,
    v_asset.accumulated_depreciation_account_id,
    0,
    v_calc.depreciation_amount,
    'Accumulated depreciation for ' || v_asset.name
  );

  -- Record in depreciation schedule
  INSERT INTO public.asset_depreciation_schedule (
    asset_id,
    restaurant_id,
    period_start_date,
    period_end_date,
    depreciation_amount,
    accumulated_after,
    net_book_value,
    journal_entry_id,
    posted_by
  ) VALUES (
    p_asset_id,
    v_asset.restaurant_id,
    p_period_start,
    p_period_end,
    v_calc.depreciation_amount,
    v_calc.new_accumulated,
    v_calc.net_book_value,
    v_journal_entry_id,
    v_user_id
  );

  -- Update asset
  UPDATE public.assets
  SET
    accumulated_depreciation = v_calc.new_accumulated,
    last_depreciation_date = p_period_end,
    status = CASE
      WHEN v_calc.is_fully_depreciated THEN 'fully_depreciated'::asset_status_enum
      ELSE status
    END,
    updated_at = NOW()
  WHERE id = p_asset_id;

  RETURN v_journal_entry_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_pass_through_totals(p_restaurant_id uuid, p_date_from date, p_date_to date)
 RETURNS TABLE(adjustment_type text, total_amount numeric, transaction_count bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
  -- The SELECT policy of public.unified_sales permits each member.
  IF (
    public.is_server_call()
    OR public.user_has_restaurant_access(p_restaurant_id)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    us.adjustment_type::TEXT,
    COALESCE(SUM(us.total_price), 0)::DECIMAL AS total_amount,
    COUNT(*)::BIGINT AS transaction_count
  FROM unified_sales us
  WHERE us.restaurant_id = p_restaurant_id
    AND us.sale_date >= p_date_from
    AND us.sale_date <= p_date_to
    AND us.adjustment_type IN ('tax', 'tip', 'service_charge', 'discount', 'fee')
  GROUP BY us.adjustment_type;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_revenue_by_account(p_restaurant_id uuid, p_date_from date, p_date_to date)
 RETURNS TABLE(account_id uuid, account_code text, account_name text, account_type text, account_subtype text, total_amount numeric, transaction_count bigint, is_categorized boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
  -- The SELECT policy of public.unified_sales permits each member.
  IF (
    public.is_server_call()
    OR public.user_has_restaurant_access(p_restaurant_id)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Get categorized sales grouped by account
  RETURN QUERY
  SELECT
    coa.id as account_id,
    coa.account_code::TEXT,
    coa.account_name::TEXT,
    coa.account_type::TEXT,
    coa.account_subtype::TEXT,
    COALESCE(SUM(us.total_price), 0)::DECIMAL as total_amount,
    COUNT(*)::BIGINT as transaction_count,
    TRUE as is_categorized
  FROM unified_sales us
  INNER JOIN chart_of_accounts coa ON us.category_id = coa.id
  WHERE us.restaurant_id = p_restaurant_id
    AND us.sale_date >= p_date_from
    AND us.sale_date <= p_date_to
    AND us.adjustment_type IS NULL  -- Only regular sales, not adjustments
    AND us.item_type = 'sale'       -- Only sale-type rows; excludes discount/tip/tax with NULL adjustment_type
    AND us.is_categorized = TRUE
    AND us.category_id IS NOT NULL
    -- Exclude parent sales that have been split
    AND NOT EXISTS (
      SELECT 1 FROM unified_sales child
      WHERE child.parent_sale_id = us.id
    )
  GROUP BY coa.id, coa.account_code, coa.account_name, coa.account_type, coa.account_subtype

  UNION ALL

  -- Get uncategorized sales total as a single row
  SELECT
    NULL::UUID as account_id,
    'UNCATEGORIZED'::TEXT as account_code,
    'Uncategorized Sales'::TEXT as account_name,
    'revenue'::TEXT as account_type,
    'uncategorized'::TEXT as account_subtype,
    COALESCE(SUM(us.total_price), 0)::DECIMAL as total_amount,
    COUNT(*)::BIGINT as transaction_count,
    FALSE as is_categorized
  FROM unified_sales us
  WHERE us.restaurant_id = p_restaurant_id
    AND us.sale_date >= p_date_from
    AND us.sale_date <= p_date_to
    AND us.adjustment_type IS NULL  -- Only regular sales
    AND (us.is_categorized = FALSE OR us.category_id IS NULL)
    AND LOWER(COALESCE(us.item_type, 'sale')) = 'sale'  -- Only sale items
    -- Exclude parent sales that have been split
    AND NOT EXISTS (
      SELECT 1 FROM unified_sales child
      WHERE child.parent_sale_id = us.id
    )
  GROUP BY 1,2,3,4,5
  HAVING COUNT(*) > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.aggregate_unified_sales_to_daily(p_restaurant_id uuid, p_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_temp', 'public'
AS $$
DECLARE
  v_gross numeric;
  v_txn_count bigint;
BEGIN
  -- A trigger on unified_sales and the sales sync functions call this function.
  IF (
    public.is_server_call()
    OR pg_trigger_depth() > 0
    OR public.user_has_restaurant_access(p_restaurant_id)
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Guard against NULL parameters
  IF p_restaurant_id IS NULL OR p_date IS NULL THEN
    RETURN;
  END IF;

  -- Aggregate once, round once (better for money math)
  SELECT
    ROUND(
      COALESCE(SUM(COALESCE(us.total_price, us.unit_price * us.quantity, 0)), 0)
    , 2) AS gross,
    COUNT(DISTINCT us.external_order_id) AS txn
  INTO v_gross, v_txn_count
  FROM public.unified_sales us
  WHERE us.restaurant_id = p_restaurant_id
    AND us.sale_date::date = p_date
    AND us.adjustment_type IS NULL;  -- Exclude pass-throughs

  -- Upsert daily sales
  INSERT INTO public.daily_sales (
    restaurant_id, date, source, gross_revenue, discounts, comps, transaction_count
  )
  VALUES (
    p_restaurant_id, p_date, 'unified_pos', v_gross, 0::numeric, 0::numeric, v_txn_count
  )
  ON CONFLICT (restaurant_id, date, source)
  DO UPDATE SET
    gross_revenue = EXCLUDED.gross_revenue,
    discounts = EXCLUDED.discounts,
    comps = EXCLUDED.comps,
    transaction_count = EXCLUDED.transaction_count,
    updated_at = now();

  -- Trigger P&L recalculation
  PERFORM public.calculate_daily_pnl(p_restaurant_id, p_date);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_uncovered_bank_patterns(p_restaurant_id uuid, p_limit integer DEFAULT 200)
 RETURNS TABLE(description text, merchant_name text, normalized_payee text, typical_amount numeric, amount_range text, category_code text, category_name text, occurrence_count bigint, date_range text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'view:transactions')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH existing_rules AS (
    -- Get all active bank transaction rules for this restaurant
    SELECT
      cr.description_pattern,
      cr.description_match_type,
      cr.supplier_id,
      cr.amount_min,
      cr.amount_max
    FROM categorization_rules cr
    WHERE cr.restaurant_id = p_restaurant_id
      AND cr.applies_to IN ('bank_transactions', 'both')
      AND cr.is_active = true
  ),
  aggregated_transactions AS (
    SELECT
      bt.description,
      bt.merchant_name,
      bt.normalized_payee,
      ROUND(AVG(bt.amount)::numeric, 2) as typical_amount,
      ROUND(MIN(bt.amount)::numeric, 2) as min_amount,
      ROUND(MAX(bt.amount)::numeric, 2) as max_amount,
      coa.account_code as category_code,
      coa.account_name as category_name,
      COUNT(*) as occurrence_count,
      MIN(bt.transaction_date) as first_transaction,
      MAX(bt.transaction_date) as last_transaction
    FROM bank_transactions bt
    LEFT JOIN chart_of_accounts coa ON bt.category_id = coa.id
    WHERE bt.restaurant_id = p_restaurant_id
      AND bt.is_categorized = true
      AND bt.category_id IS NOT NULL
      AND bt.transaction_date >= CURRENT_DATE - INTERVAL '12 months'
    GROUP BY bt.description, bt.merchant_name, bt.normalized_payee,
             coa.account_code, coa.account_name
  )
  SELECT
    a.description,
    a.merchant_name,
    a.normalized_payee,
    a.typical_amount,
    '$' || a.min_amount::text || ' - $' || a.max_amount::text as amount_range,
    a.category_code,
    a.category_name,
    a.occurrence_count,
    a.first_transaction::text || ' to ' || a.last_transaction::text as date_range
  FROM aggregated_transactions a
  WHERE NOT EXISTS (
    -- Exclude transactions that match existing rules
    SELECT 1 FROM existing_rules r
    WHERE (
      (r.description_match_type = 'exact' AND LOWER(a.description) = LOWER(r.description_pattern))
      OR (r.description_match_type = 'contains' AND LOWER(a.description) LIKE '%' || LOWER(r.description_pattern) || '%')
      OR (r.description_match_type = 'starts_with' AND LOWER(a.description) LIKE LOWER(r.description_pattern) || '%')
      OR (r.description_match_type = 'ends_with' AND LOWER(a.description) LIKE '%' || LOWER(r.description_pattern))
      OR (
        r.amount_min IS NOT NULL
        AND r.amount_max IS NOT NULL
        AND a.typical_amount >= r.amount_min
        AND a.typical_amount <= r.amount_max
      )
    )
  )
  ORDER BY a.occurrence_count DESC
  LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_uncovered_pos_patterns(p_restaurant_id uuid, p_limit integer DEFAULT 200)
 RETURNS TABLE(item_name text, pos_category text, typical_price numeric, category_code text, category_name text, occurrence_count bigint, date_range text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'view:pos_sales')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH existing_rules AS (
    -- Get all active POS rules for this restaurant
    SELECT
      cr.item_name_pattern,
      cr.item_name_match_type,
      cr.pos_category as rule_pos_category
    FROM categorization_rules cr
    WHERE cr.restaurant_id = p_restaurant_id
      AND cr.applies_to IN ('pos_sales', 'both')
      AND cr.is_active = true
  ),
  aggregated_sales AS (
    SELECT
      us.item_name,
      us.pos_category,
      ROUND(us.total_price::numeric, 2) as typical_price,
      coa.account_code as category_code,
      coa.account_name as category_name,
      COUNT(*) as occurrence_count,
      MIN(us.sale_date) as first_sale,
      MAX(us.sale_date) as last_sale
    FROM unified_sales us
    LEFT JOIN chart_of_accounts coa ON us.category_id = coa.id
    WHERE us.restaurant_id = p_restaurant_id
      AND us.is_categorized = true
      AND us.category_id IS NOT NULL
      AND us.sale_date >= CURRENT_DATE - INTERVAL '12 months'
    GROUP BY us.item_name, us.pos_category, ROUND(us.total_price::numeric, 2),
             coa.account_code, coa.account_name
  )
  SELECT
    a.item_name,
    a.pos_category,
    a.typical_price,
    a.category_code,
    a.category_name,
    a.occurrence_count,
    a.first_sale::text || ' to ' || a.last_sale::text as date_range
  FROM aggregated_sales a
  WHERE NOT EXISTS (
    -- Exclude items that match existing rules
    SELECT 1 FROM existing_rules r
    WHERE (
      (r.item_name_match_type = 'exact' AND LOWER(a.item_name) = LOWER(r.item_name_pattern))
      OR (r.item_name_match_type = 'contains' AND LOWER(a.item_name) LIKE '%' || LOWER(r.item_name_pattern) || '%')
      OR (r.item_name_match_type = 'starts_with' AND LOWER(a.item_name) LIKE LOWER(r.item_name_pattern) || '%')
      OR (r.item_name_match_type = 'ends_with' AND LOWER(a.item_name) LIKE '%' || LOWER(r.item_name_pattern))
      OR (r.rule_pos_category IS NOT NULL AND LOWER(a.pos_category) = LOWER(r.rule_pos_category))
    )
  )
  ORDER BY a.occurrence_count DESC
  LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_clover_to_unified_sales(p_restaurant_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  synced_count INTEGER := 0;
  v_restaurant_timezone TEXT;
BEGIN
  -- The POS Sales page starts this sync.
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'view:pos_sales')
    OR public.user_has_capability(p_restaurant_id, 'view:integrations')
    OR public.user_has_capability(p_restaurant_id, 'edit:transactions')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Get restaurant timezone
  SELECT timezone INTO v_restaurant_timezone
  FROM restaurants
  WHERE id = p_restaurant_id;

  v_restaurant_timezone := COALESCE(v_restaurant_timezone, 'America/Chicago');

  -- Insert with ON CONFLICT matching the partial unique index
  INSERT INTO unified_sales (
    restaurant_id,
    pos_system,
    external_order_id,
    external_item_id,
    item_name,
    quantity,
    unit_price,
    total_price,
    sale_date,
    sale_time,
    pos_category,
    raw_data,
    parent_sale_id
  )
  SELECT
    co.restaurant_id,
    'clover' as pos_system,
    co.order_id as external_order_id,
    cli.line_item_id as external_item_id,
    COALESCE(cli.name, 'Unknown Item') as item_name,
    COALESCE(cli.unit_quantity, 1) as quantity,
    cli.price as unit_price,
    cli.price * COALESCE(cli.unit_quantity, 1) as total_price,
    co.service_date as sale_date,
    (co.closed_time AT TIME ZONE v_restaurant_timezone)::time as sale_time,
    cli.category_id as pos_category,
    jsonb_build_object(
      'clover_order', co.raw_json,
      'clover_line_item', cli.raw_json
    ) as raw_data,
    NULL as parent_sale_id
  FROM clover_orders co
  JOIN clover_order_line_items cli
    ON co.order_id = cli.order_id
    AND co.restaurant_id = cli.restaurant_id
  WHERE co.restaurant_id = p_restaurant_id
    AND co.state = 'locked'
    AND co.service_date IS NOT NULL
    AND co.closed_time IS NOT NULL
    AND cli.is_revenue = true
  ON CONFLICT (restaurant_id, pos_system, external_order_id, external_item_id)
    WHERE parent_sale_id IS NULL
  DO NOTHING;

  GET DIAGNOSTICS synced_count = ROW_COUNT;
  RETURN synced_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_square_to_unified_sales(p_restaurant_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  synced_count INTEGER := 0;
  adjustment_count INTEGER := 0;
  v_restaurant_timezone TEXT;
BEGIN
  -- The POS Sales page starts this sync.
  IF (
    public.is_server_call()
    OR public.user_has_capability(p_restaurant_id, 'view:pos_sales')
    OR public.user_has_capability(p_restaurant_id, 'view:integrations')
    OR public.user_has_capability(p_restaurant_id, 'edit:transactions')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  -- Get restaurant timezone
  SELECT timezone INTO v_restaurant_timezone
  FROM restaurants
  WHERE id = p_restaurant_id;

  v_restaurant_timezone := COALESCE(v_restaurant_timezone, 'America/Chicago');

  -- Sync line items (revenue items - EXCLUDING TAX)
  -- Use gross_sales_money (pre-tax amount) instead of total_money (includes tax)
  INSERT INTO unified_sales (
    restaurant_id,
    pos_system,
    external_order_id,
    external_item_id,
    item_name,
    quantity,
    unit_price,
    total_price,
    sale_date,
    sale_time,
    pos_category,
    raw_data,
    parent_sale_id,
    adjustment_type
  )
  SELECT
    so.restaurant_id,
    'square' as pos_system,
    so.order_id as external_order_id,
    soli.uid as external_item_id,
    COALESCE(soli.name, 'Unknown Item') as item_name,
    COALESCE(soli.quantity, 1) as quantity,
    soli.base_price_money as unit_price,
    -- Use gross_sales_money from line item (excludes tax, discounts, modifiers already applied)
    -- This is the REVENUE amount, not the total collected
    COALESCE(
      ((soli.raw_json->>'gross_sales_money')::jsonb->>'amount')::numeric / 100.0,
      soli.total_money
    ) as total_price,
    so.service_date as sale_date,
    (so.closed_at AT TIME ZONE v_restaurant_timezone)::time as sale_time,
    soli.category_id as pos_category,
    jsonb_build_object(
      'square_order', so.raw_json,
      'square_line_item', soli.raw_json
    ) as raw_data,
    NULL as parent_sale_id,
    NULL as adjustment_type  -- NULL for regular revenue items
  FROM square_orders so
  JOIN square_order_line_items soli
    ON so.order_id = soli.order_id
    AND so.restaurant_id = soli.restaurant_id
  WHERE so.restaurant_id = p_restaurant_id
    AND so.state = 'COMPLETED'
    AND so.service_date IS NOT NULL
    AND so.closed_at IS NOT NULL
  ON CONFLICT (restaurant_id, pos_system, external_order_id, external_item_id)
    WHERE parent_sale_id IS NULL
  DO UPDATE SET
    total_price = EXCLUDED.total_price,
    unit_price = EXCLUDED.unit_price,
    quantity = EXCLUDED.quantity,
    sale_date = EXCLUDED.sale_date,
    sale_time = EXCLUDED.sale_time,
    raw_data = EXCLUDED.raw_data;

  GET DIAGNOSTICS synced_count = ROW_COUNT;

  -- Sync tax adjustments
  -- Use unique constraint on (restaurant_id, pos_system, external_order_id, external_item_id)
  INSERT INTO unified_sales (
    restaurant_id,
    pos_system,
    external_order_id,
    external_item_id,
    item_name,
    item_type,
    adjustment_type,
    quantity,
    total_price,
    sale_date,
    sale_time,
    raw_data
  )
  SELECT
    so.restaurant_id,
    'square' as pos_system,
    so.order_id as external_order_id,
    so.order_id || '_tax' as external_item_id,  -- Unique ID for tax adjustment
    'Sales Tax' as item_name,
    'tax' as item_type,
    'tax' as adjustment_type,
    1 as quantity,
    so.total_tax_money as total_price,
    so.service_date as sale_date,
    (so.closed_at AT TIME ZONE v_restaurant_timezone)::time as sale_time,
    jsonb_build_object(
      'total_tax_money', (so.raw_json->'total_tax_money'),
      'taxes', (so.raw_json->'taxes')
    ) as raw_data
  FROM square_orders so
  WHERE so.restaurant_id = p_restaurant_id
    AND so.state = 'COMPLETED'
    AND so.service_date IS NOT NULL
    AND so.closed_at IS NOT NULL
    AND so.total_tax_money > 0
  ON CONFLICT (restaurant_id, pos_system, external_order_id, external_item_id)
    WHERE parent_sale_id IS NULL
  DO UPDATE SET
    total_price = EXCLUDED.total_price,
    sale_date = EXCLUDED.sale_date,
    sale_time = EXCLUDED.sale_time,
    raw_data = EXCLUDED.raw_data;

  GET DIAGNOSTICS adjustment_count = ROW_COUNT;

  -- Sync tip adjustments
  INSERT INTO unified_sales (
    restaurant_id,
    pos_system,
    external_order_id,
    external_item_id,
    item_name,
    item_type,
    adjustment_type,
    quantity,
    total_price,
    sale_date,
    sale_time,
    raw_data
  )
  SELECT
    so.restaurant_id,
    'square' as pos_system,
    so.order_id as external_order_id,
    so.order_id || '_tip' as external_item_id,  -- Unique ID for tip adjustment
    'Tips' as item_name,
    'tip' as item_type,
    'tip' as adjustment_type,
    1 as quantity,
    so.total_tip_money as total_price,
    so.service_date as sale_date,
    (so.closed_at AT TIME ZONE v_restaurant_timezone)::time as sale_time,
    jsonb_build_object(
      'total_tip_money', (so.raw_json->'total_tip_money')
    ) as raw_data
  FROM square_orders so
  WHERE so.restaurant_id = p_restaurant_id
    AND so.state = 'COMPLETED'
    AND so.service_date IS NOT NULL
    AND so.closed_at IS NOT NULL
    AND so.total_tip_money > 0
  ON CONFLICT (restaurant_id, pos_system, external_order_id, external_item_id)
    WHERE parent_sale_id IS NULL
  DO UPDATE SET
    total_price = EXCLUDED.total_price,
    sale_date = EXCLUDED.sale_date,
    sale_time = EXCLUDED.sale_time,
    raw_data = EXCLUDED.raw_data;

  -- Sync service charge adjustments
  INSERT INTO unified_sales (
    restaurant_id,
    pos_system,
    external_order_id,
    external_item_id,
    item_name,
    item_type,
    adjustment_type,
    quantity,
    total_price,
    sale_date,
    sale_time,
    raw_data
  )
  SELECT
    so.restaurant_id,
    'square' as pos_system,
    so.order_id as external_order_id,
    so.order_id || '_service_charge' as external_item_id,  -- Unique ID
    'Service Charge' as item_name,
    'service_charge' as item_type,
    'service_charge' as adjustment_type,
    1 as quantity,
    so.total_service_charge_money as total_price,
    so.service_date as sale_date,
    (so.closed_at AT TIME ZONE v_restaurant_timezone)::time as sale_time,
    jsonb_build_object(
      'total_service_charge_money', (so.raw_json->'total_service_charge_money')
    ) as raw_data
  FROM square_orders so
  WHERE so.restaurant_id = p_restaurant_id
    AND so.state = 'COMPLETED'
    AND so.service_date IS NOT NULL
    AND so.closed_at IS NOT NULL
    AND so.total_service_charge_money > 0
  ON CONFLICT (restaurant_id, pos_system, external_order_id, external_item_id)
    WHERE parent_sale_id IS NULL
  DO UPDATE SET
    total_price = EXCLUDED.total_price,
    sale_date = EXCLUDED.sale_date,
    sale_time = EXCLUDED.sale_time,
    raw_data = EXCLUDED.raw_data;

  -- Sync discount adjustments (negative amount)
  INSERT INTO unified_sales (
    restaurant_id,
    pos_system,
    external_order_id,
    external_item_id,
    item_name,
    item_type,
    adjustment_type,
    quantity,
    total_price,
    sale_date,
    sale_time,
    raw_data
  )
  SELECT
    so.restaurant_id,
    'square' as pos_system,
    so.order_id as external_order_id,
    so.order_id || '_discount' as external_item_id,  -- Unique ID
    'Discount' as item_name,
    'discount' as item_type,
    'discount' as adjustment_type,
    1 as quantity,
    -so.total_discount_money as total_price,  -- negative for discounts
    so.service_date as sale_date,
    (so.closed_at AT TIME ZONE v_restaurant_timezone)::time as sale_time,
    jsonb_build_object(
      'total_discount_money', (so.raw_json->'total_discount_money')
    ) as raw_data
  FROM square_orders so
  WHERE so.restaurant_id = p_restaurant_id
    AND so.state = 'COMPLETED'
    AND so.service_date IS NOT NULL
    AND so.closed_at IS NOT NULL
    AND so.total_discount_money > 0
  ON CONFLICT (restaurant_id, pos_system, external_order_id, external_item_id)
    WHERE parent_sale_id IS NULL
  DO UPDATE SET
    total_price = EXCLUDED.total_price,
    sale_date = EXCLUDED.sale_date,
    sale_time = EXCLUDED.sale_time,
    raw_data = EXCLUDED.raw_data;

  RETURN synced_count + adjustment_count;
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
-- The older functions need a signed-in user, or they are for the server only.
-- Only the grants change here.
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
REVOKE EXECUTE ON FUNCTION public.sync_square_to_unified_sales(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_square_to_unified_sales(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_toast_to_unified_sales(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_toast_to_unified_sales(uuid) TO authenticated, service_role;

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
REVOKE EXECUTE ON FUNCTION public.sync_shift4_to_unified_sales(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_shift4_to_unified_sales(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.sync_focus_transactions_to_unified_sales(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_focus_transactions_to_unified_sales(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.sync_focus_transactions_to_unified_sales(uuid,date,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_focus_transactions_to_unified_sales(uuid,date,date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.sync_toast_to_unified_sales(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_toast_to_unified_sales(uuid,date,date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.verify_employee_pin(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_employee_pin(uuid,text) TO service_role;
