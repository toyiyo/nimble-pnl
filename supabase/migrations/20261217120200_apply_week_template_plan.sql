-- apply_week_template_plan: the executor of a week template dry run.
--
-- The planner (supabase/functions/_shared/weekTemplatePlan.ts) makes the dry
-- run. This function has no plan logic. It checks that the state did not
-- change after the dry run, then runs the dry-run operations exactly as
-- listed. So the confirm cannot compute a different plan from the dry run.
-- Design: docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md (3.2)
--
-- p_operations: {delete: [id], change: [{id, start_time?, end_time?,
--   break_duration?, position?, notes?}], insert: [{employee_id, start_time,
--   end_time, break_duration, position, notes, post_for_trade?}], slots?: [text],
--   keep?: [id]}
-- p_expected:   {shifts: [{id, updated_at}], time_off: [{id, updated_at}],
--   employees: [{id, is_active}]}
--
-- A slot in the apply record is '<employee_id>:<local date>'. The function
-- adds the slot of each insert and each change. The caller can send more
-- slots in p_operations.slots (for example, the slots of equal shifts).
--
-- keep lists the equal live shifts of the week that the apply keeps. The
-- apply record column written gets the stored edit tuple of each inserted,
-- changed and kept shift. The planner uses it for the edited_after_apply flag.
--
-- The read range is the shifts with start_time <= week end + 24 h,
-- end_time >= week start - 24 h and start_time >= week start - 48 h. The
-- lower bound lets the (restaurant_id, start_time) index bound the scan. The
-- planner loader (loadWeekPlanInput) uses the same three predicates.
--
-- Errors: 42501 (no edit:scheduling), P0002 (template not found), PT409
-- (the state changed after the dry run), 22023 (an operation is not valid).

-- True when the approved time off of the week differs from p_expected.
-- Time off is in the week when start_date <= week end and end_date >= week start.
CREATE OR REPLACE FUNCTION public.apply_week_template_plan_time_off_changed(
  p_restaurant_id uuid,
  p_week_start    date,
  p_expected      jsonb
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    (SELECT t.id, t.updated_at FROM public.time_off_requests t
     WHERE t.restaurant_id = p_restaurant_id AND t.status = 'approved'
       AND t.start_date <= p_week_start + 6 AND t.end_date >= p_week_start
     EXCEPT
     SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_expected) e)
    UNION ALL
    (SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_expected) e
     EXCEPT
     SELECT t.id, t.updated_at FROM public.time_off_requests t
     WHERE t.restaurant_id = p_restaurant_id AND t.status = 'approved'
       AND t.start_date <= p_week_start + 6 AND t.end_date >= p_week_start)
  );
$$;

CREATE OR REPLACE FUNCTION public.apply_week_template_plan(
  p_restaurant_id uuid,
  p_template_id   uuid,
  p_week_start    date,
  p_mode          text,
  p_operations    jsonb,
  p_expected      jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
AS $$
DECLARE
  v_tz            text;
  v_week_start    timestamptz;
  v_week_end      timestamptz;
  v_read_start    timestamptz;
  v_read_end      timestamptz;
  v_read_floor    timestamptz;
  v_deletes       jsonb;
  v_changes       jsonb;
  v_inserts       jsonb;
  v_keeps         jsonb;
  v_exp_shifts    jsonb;
  v_exp_time_off  jsonb;
  v_exp_employees jsonb;
  v_delete_ids    uuid[];
  v_change_ids    uuid[];
  v_keep_ids      uuid[];
  v_op_ids        uuid[];
  v_inserted_ids  uuid[] := '{}';
  v_trade_ids     uuid[] := '{}';
  v_slots         text[];
  v_count         int;
  v_elem          jsonb;
  v_new_id        uuid;
  v_application   uuid;
  v_written       jsonb;
BEGIN
  -- Step 1: the permission.
  IF public.user_has_capability(p_restaurant_id, 'edit:scheduling') IS NOT TRUE THEN
    RAISE EXCEPTION 'Applying a week template needs the edit:scheduling permission.' USING ERRCODE = '42501';
  END IF;

  -- The shape of the arguments.
  IF p_mode IS NULL OR p_mode NOT IN ('replace', 'fill_gaps') THEN
    RAISE EXCEPTION 'p_mode must be replace or fill_gaps.' USING ERRCODE = '22023';
  END IF;
  IF p_week_start IS NULL OR extract(isodow FROM p_week_start) <> 1 THEN
    RAISE EXCEPTION 'p_week_start must be a Monday.' USING ERRCODE = '22023';
  END IF;
  IF p_operations IS NULL OR jsonb_typeof(p_operations) <> 'object'
     OR p_expected IS NULL OR jsonb_typeof(p_expected) <> 'object' THEN
    RAISE EXCEPTION 'p_operations and p_expected must be objects.' USING ERRCODE = '22023';
  END IF;
  v_deletes       := coalesce(p_operations->'delete', '[]');
  v_changes       := coalesce(p_operations->'change', '[]');
  v_inserts       := coalesce(p_operations->'insert', '[]');
  v_keeps         := coalesce(p_operations->'keep', '[]');
  v_exp_shifts    := coalesce(p_expected->'shifts', '[]');
  v_exp_time_off  := coalesce(p_expected->'time_off', '[]');
  v_exp_employees := coalesce(p_expected->'employees', '[]');
  IF jsonb_typeof(v_deletes) <> 'array' OR jsonb_typeof(v_changes) <> 'array'
     OR jsonb_typeof(v_inserts) <> 'array' OR jsonb_typeof(v_keeps) <> 'array'
     OR jsonb_typeof(v_exp_shifts) <> 'array'
     OR jsonb_typeof(v_exp_time_off) <> 'array' OR jsonb_typeof(v_exp_employees) <> 'array'
     OR (p_operations ? 'slots' AND jsonb_typeof(p_operations->'slots') <> 'array') THEN
    RAISE EXCEPTION 'Each list in p_operations and p_expected must be an array.' USING ERRCODE = '22023';
  END IF;
  -- The template limit (20261006120000_editable_week_templates.sql).
  IF jsonb_array_length(v_inserts) > 500 THEN
    RAISE EXCEPTION 'An apply can insert 500 shifts or less.' USING ERRCODE = '22023';
  END IF;
  IF p_mode = 'fill_gaps' AND (jsonb_array_length(v_deletes) > 0 OR jsonb_array_length(v_changes) > 0) THEN
    RAISE EXCEPTION 'fill_gaps cannot delete or change a shift.' USING ERRCODE = '22023';
  END IF;

  -- The week is [start, end) in the restaurant time zone. The read range is
  -- the week +/- 1 day, with the overlap rule of mcp_apply_week_template.
  -- A shift that starts before v_read_floor is not in the read range, also
  -- when it ends after v_read_start (design 7).
  SELECT coalesce(r.timezone, 'America/Chicago') INTO v_tz
  FROM public.restaurants r WHERE r.id = p_restaurant_id;
  v_week_start := p_week_start::timestamp AT TIME ZONE v_tz;
  v_week_end   := (p_week_start + 7)::timestamp AT TIME ZONE v_tz;
  -- Use 24 hours, not 1 day: the loader adds a fixed 24 h, and '1 day'
  -- follows the session TimeZone across a DST change.
  v_read_start := v_week_start - interval '24 hours';
  v_read_end   := v_week_end + interval '24 hours';
  v_read_floor := v_read_start - interval '24 hours';

  v_delete_ids := ARRAY(SELECT jsonb_array_elements_text(v_deletes)::uuid);
  v_change_ids := ARRAY(SELECT (c->>'id')::uuid FROM jsonb_array_elements(v_changes) c);
  v_op_ids     := v_delete_ids || v_change_ids;
  v_keep_ids   := ARRAY(SELECT jsonb_array_elements_text(v_keeps)::uuid);

  -- Step 2: the locks. The same keys and order as mcp_apply_week_template:
  -- the restaurant lock, then the employee activity locks in id order, then
  -- the shift rows of the read range. Lock only the employees of this
  -- restaurant, so a caller cannot hold the locks of another tenant. A
  -- foreign id fails later with 22023 or PT409.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('mcp_apply_week_template:' || p_restaurant_id::text, 0));
  PERFORM pg_advisory_xact_lock(public.employee_activity_lock_key(x.employee_id))
  FROM (
    SELECT DISTINCT u.employee_id FROM (
      SELECT (i->>'employee_id')::uuid AS employee_id FROM jsonb_array_elements(v_inserts) i
      UNION
      SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_exp_employees) e
    ) u
    JOIN public.employees emp ON emp.id = u.employee_id AND emp.restaurant_id = p_restaurant_id
    ORDER BY 1
  ) x;
  -- The mcp_create_draft_shift lock of each insert employee, in id order.
  -- READ COMMITTED lets a draft shift commit after the post-check. With this
  -- lock, that call waits until the apply commits, and its duplicate check
  -- then sees the new rows. That function takes only this one lock, so the
  -- order cannot deadlock.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'mcp_create_draft_shift:' || p_restaurant_id::text || ':' || x.employee_id::text, 0))
  FROM (
    SELECT DISTINCT (i->>'employee_id')::uuid AS employee_id
    FROM jsonb_array_elements(v_inserts) i
    JOIN public.employees emp
      ON emp.id = (i->>'employee_id')::uuid AND emp.restaurant_id = p_restaurant_id
    ORDER BY 1
  ) x;
  PERFORM 1 FROM public.shifts s
  WHERE s.restaurant_id = p_restaurant_id
    AND s.start_time <= v_read_end AND s.end_time >= v_read_start
    AND s.start_time >= v_read_floor
  ORDER BY s.id
  FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM public.schedule_plan_templates t
    WHERE t.id = p_template_id AND t.restaurant_id = p_restaurant_id
  ) THEN
    RAISE EXCEPTION 'Week template not found.' USING ERRCODE = 'P0002';
  END IF;

  -- Step 3: the state must be the state of the dry run.
  IF EXISTS (
    (SELECT s.id, s.updated_at FROM public.shifts s
     WHERE s.restaurant_id = p_restaurant_id
       AND s.start_time <= v_read_end AND s.end_time >= v_read_start
       AND s.start_time >= v_read_floor
     EXCEPT
     SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(v_exp_shifts) e)
    UNION ALL
    (SELECT (e->>'id')::uuid, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(v_exp_shifts) e
     EXCEPT
     SELECT s.id, s.updated_at FROM public.shifts s
     WHERE s.restaurant_id = p_restaurant_id
       AND s.start_time <= v_read_end AND s.end_time >= v_read_start
       AND s.start_time >= v_read_floor)
  ) THEN
    RAISE EXCEPTION 'The shifts of the week changed after the dry run.' USING ERRCODE = 'PT409';
  END IF;
  IF public.apply_week_template_plan_time_off_changed(p_restaurant_id, p_week_start, v_exp_time_off) THEN
    RAISE EXCEPTION 'The approved time off of the week changed after the dry run.' USING ERRCODE = 'PT409';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_exp_employees) e
    WHERE NOT EXISTS (
      SELECT 1 FROM public.employees emp
      WHERE emp.id = (e->>'id')::uuid
        AND emp.restaurant_id = p_restaurant_id
        AND emp.is_active = (e->>'is_active')::boolean
    )
  ) THEN
    RAISE EXCEPTION 'An employee of the template changed after the dry run.' USING ERRCODE = 'PT409';
  END IF;

  -- Step 4: the operations.
  IF cardinality(v_op_ids) <> (SELECT count(DISTINCT x) FROM unnest(v_op_ids) x)
     OR array_position(v_op_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'An id is two times in the operations.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(v_op_ids) op(id)
    WHERE op.id NOT IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_exp_shifts) e)
  ) THEN
    RAISE EXCEPTION 'An operation names a shift that is not in the dry run.' USING ERRCODE = '22023';
  END IF;
  -- Each delete or change id is live, starts in the week and is not pinned.
  -- The FK insert of a punch or a trade takes a KEY SHARE lock on the shift,
  -- and step 2 holds FOR UPDATE, so this check is free of races.
  SELECT count(*)::int INTO v_count
  FROM public.shifts s
  WHERE s.id = ANY (v_op_ids)
    AND s.restaurant_id = p_restaurant_id
    AND s.status <> 'cancelled'
    AND s.start_time >= v_week_start AND s.start_time < v_week_end
    AND s.locked = false
    AND NOT EXISTS (SELECT 1 FROM public.time_punches tp WHERE tp.shift_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM public.shift_trades st
                    WHERE st.offered_shift_id = s.id AND st.status IN ('open', 'pending_approval'));
  IF v_count <> cardinality(v_op_ids) THEN
    RAISE EXCEPTION 'An operation names a shift that is cancelled, pinned or not in the week.' USING ERRCODE = '22023';
  END IF;
  -- Each keep id is in expected, is a live shift of the week, and no
  -- operation names it.
  IF array_position(v_keep_ids, NULL) IS NOT NULL
     OR v_keep_ids && v_op_ids
     OR EXISTS (
       SELECT 1 FROM unnest(v_keep_ids) k(id)
       WHERE k.id NOT IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_exp_shifts) e)
          OR NOT EXISTS (
            SELECT 1 FROM public.shifts s
            WHERE s.id = k.id
              AND s.restaurant_id = p_restaurant_id
              AND s.status <> 'cancelled'
              AND s.start_time >= v_week_start AND s.start_time < v_week_end
          )
     ) THEN
    RAISE EXCEPTION 'A keep id is not a live shift of the week, or an operation names it.' USING ERRCODE = '22023';
  END IF;
  -- A change sets only the five fields of the equality tuple.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_changes) c, jsonb_object_keys(c) k
    WHERE k NOT IN ('id', 'start_time', 'end_time', 'break_duration', 'position', 'notes')
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_changes) c
    WHERE (c ? 'position' AND c->>'position' IS NULL)
       OR (c ? 'start_time' AND c->>'start_time' IS NULL)
       OR (c ? 'end_time' AND c->>'end_time' IS NULL)
  ) THEN
    RAISE EXCEPTION 'A change can set only start_time, end_time, break_duration, position and notes.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_changes) c
    JOIN public.shifts s ON s.id = (c->>'id')::uuid
    CROSS JOIN LATERAL (SELECT
      CASE WHEN c ? 'start_time' THEN (c->>'start_time')::timestamptz ELSE s.start_time END AS start_time,
      CASE WHEN c ? 'end_time' THEN (c->>'end_time')::timestamptz ELSE s.end_time END AS end_time,
      CASE WHEN c ? 'break_duration' THEN coalesce((c->>'break_duration')::int, 0) ELSE s.break_duration END AS break_duration
    ) n
    WHERE n.start_time < v_week_start OR n.start_time >= v_week_end
       OR n.end_time <= n.start_time
       OR n.break_duration < 0
  ) THEN
    RAISE EXCEPTION 'A change has a start out of the week, an end before the start, or a negative break.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_inserts) i
    WHERE i->>'start_time' IS NULL OR i->>'end_time' IS NULL OR i->>'position' IS NULL
       OR (i->>'start_time')::timestamptz < v_week_start
       OR (i->>'start_time')::timestamptz >= v_week_end
       OR (i->>'end_time')::timestamptz <= (i->>'start_time')::timestamptz
       OR coalesce((i->>'break_duration')::int, 0) < 0
       OR NOT EXISTS (
         SELECT 1 FROM public.employees e
         WHERE e.id = (i->>'employee_id')::uuid
           AND e.restaurant_id = p_restaurant_id
           AND e.is_active
       )
  ) THEN
    RAISE EXCEPTION 'An insert is out of the week, has no length, has a negative break, or names an employee who is not active in the restaurant.' USING ERRCODE = '22023';
  END IF;

  -- Step 5: the writes. DELETE, then UPDATE, then INSERT.
  DELETE FROM public.shifts s
  WHERE s.restaurant_id = p_restaurant_id AND s.id = ANY (v_delete_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> cardinality(v_delete_ids) THEN
    RAISE EXCEPTION 'A shift to delete was not deleted.' USING ERRCODE = 'PT409';
  END IF;

  UPDATE public.shifts s SET
    start_time     = CASE WHEN c ? 'start_time' THEN (c->>'start_time')::timestamptz ELSE s.start_time END,
    end_time       = CASE WHEN c ? 'end_time' THEN (c->>'end_time')::timestamptz ELSE s.end_time END,
    break_duration = CASE WHEN c ? 'break_duration' THEN coalesce((c->>'break_duration')::int, 0) ELSE s.break_duration END,
    position       = CASE WHEN c ? 'position' THEN c->>'position' ELSE s.position END,
    notes          = CASE WHEN c ? 'notes' THEN c->>'notes' ELSE s.notes END
  FROM jsonb_array_elements(v_changes) c
  WHERE s.restaurant_id = p_restaurant_id AND s.id = (c->>'id')::uuid;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> cardinality(v_change_ids) THEN
    RAISE EXCEPTION 'A shift to change was not changed.' USING ERRCODE = 'PT409';
  END IF;

  FOR v_elem IN SELECT i FROM jsonb_array_elements(v_inserts) i LOOP
    INSERT INTO public.shifts (
      restaurant_id, employee_id, start_time, end_time, break_duration,
      position, notes, status, is_published, locked, source
    ) VALUES (
      p_restaurant_id,
      (v_elem->>'employee_id')::uuid,
      (v_elem->>'start_time')::timestamptz,
      (v_elem->>'end_time')::timestamptz,
      coalesce((v_elem->>'break_duration')::int, 0),
      v_elem->>'position',
      v_elem->>'notes',
      'scheduled', false, false, 'template'
    )
    RETURNING id INTO v_new_id;
    v_inserted_ids := v_inserted_ids || v_new_id;
    IF coalesce((v_elem->>'post_for_trade')::boolean, false) THEN
      v_trade_ids := v_trade_ids || public.create_shift_trade_for_employee(
        p_restaurant_id, v_new_id, (v_elem->>'employee_id')::uuid);
    END IF;
  END LOOP;

  -- Step 6: the post-check. The shifts of the read range must be
  -- (expected - deleted) + inserted, and the approved time off must match.
  IF EXISTS (
    (SELECT s.id FROM public.shifts s
     WHERE s.restaurant_id = p_restaurant_id
       AND s.start_time <= v_read_end AND s.end_time >= v_read_start
       AND s.start_time >= v_read_floor
     EXCEPT
     (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_exp_shifts) e
      EXCEPT SELECT unnest(v_delete_ids)
      UNION SELECT unnest(v_inserted_ids)))
    UNION ALL
    ((SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_exp_shifts) e
      EXCEPT SELECT unnest(v_delete_ids)
      UNION SELECT unnest(v_inserted_ids))
     EXCEPT
     SELECT s.id FROM public.shifts s
     WHERE s.restaurant_id = p_restaurant_id
       AND s.start_time <= v_read_end AND s.end_time >= v_read_start
       AND s.start_time >= v_read_floor)
  ) THEN
    RAISE EXCEPTION 'The shifts of the week changed during the apply.' USING ERRCODE = 'PT409';
  END IF;
  IF public.apply_week_template_plan_time_off_changed(p_restaurant_id, p_week_start, v_exp_time_off) THEN
    RAISE EXCEPTION 'The approved time off of the week changed during the apply.' USING ERRCODE = 'PT409';
  END IF;

  -- Step 7: the apply record. applied_at is now(), the same value as the
  -- updated_at of the rows that this apply wrote. written holds the edit
  -- tuple of each inserted, changed and kept shift, as the rows are after
  -- the writes. jsonb keeps the timestamptz text format of PostgREST.
  v_slots := ARRAY(
    SELECT DISTINCT slot FROM (
      SELECT (i->>'employee_id') || ':' || ((i->>'start_time')::timestamptz AT TIME ZONE v_tz)::date::text AS slot
      FROM jsonb_array_elements(v_inserts) i
      UNION
      SELECT s.employee_id::text || ':' || (s.start_time AT TIME ZONE v_tz)::date::text
      FROM public.shifts s WHERE s.id = ANY (v_change_ids)
      UNION
      SELECT jsonb_array_elements_text(coalesce(p_operations->'slots', '[]'))
    ) u
    ORDER BY slot
  );
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id,
           'start_time', s.start_time,
           'end_time', s.end_time,
           'break_duration', s.break_duration,
           'position', s.position,
           'notes', s.notes) ORDER BY s.id), '[]'::jsonb)
  INTO v_written
  FROM public.shifts s
  WHERE s.restaurant_id = p_restaurant_id
    AND s.id = ANY (v_change_ids || v_inserted_ids || v_keep_ids)
    AND s.status <> 'cancelled';
  INSERT INTO public.schedule_template_applications (
    restaurant_id, template_id, week_start, mode, applied_at, applied_by, slots, written
  ) VALUES (
    p_restaurant_id, p_template_id, p_week_start, p_mode, now(), auth.uid(), v_slots, v_written
  )
  RETURNING id INTO v_application;

  RETURN jsonb_build_object(
    'application_id', v_application,
    'deleted_count',  cardinality(v_delete_ids),
    'changed_count',  cardinality(v_change_ids),
    'inserted_count', cardinality(v_inserted_ids),
    'trade_count',    cardinality(v_trade_ids),
    'deleted_ids',    to_jsonb(v_delete_ids),
    'changed_ids',    to_jsonb(v_change_ids),
    'inserted_ids',   to_jsonb(v_inserted_ids),
    'trade_ids',      to_jsonb(v_trade_ids)
  );
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow
       OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'A value in p_operations or p_expected has the wrong type: %', SQLERRM USING ERRCODE = '22023';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.apply_week_template_plan_time_off_changed(uuid, date, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_week_template_plan_time_off_changed(uuid, date, jsonb) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_week_template_plan(uuid, uuid, date, text, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_week_template_plan(uuid, uuid, date, text, jsonb, jsonb) TO authenticated;

-- The old apply paths stay for old clients. New code calls
-- apply_week_template_plan.
COMMENT ON FUNCTION public.apply_schedule_plan_template(uuid, timestamptz, timestamptz, jsonb, text) IS
  'DEPRECATED: use apply_week_template_plan. This function has its own plan logic and takes no lock.';
COMMENT ON FUNCTION public.mcp_apply_week_template(uuid, uuid, timestamptz, timestamptz, timestamptz, jsonb, text, jsonb) IS
  'DEPRECATED: use apply_week_template_plan. This function has its own plan logic.';
