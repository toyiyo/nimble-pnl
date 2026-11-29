-- get_slot_conflicts: time-off and availability conflicts of every active
-- employee of one restaurant for one proposed slot. The find_coverage
-- connector tool calls it. The rules stay in check_timeoff_conflict and
-- check_availability_conflict, the same functions that get_shift_conflicts
-- calls. SECURITY INVOKER, so RLS on the source tables applies to the caller.
--
-- One row for each active employee, so the row count is the employee count.
-- PostgREST stops one response at max_rows (1000). A row for each conflict
-- could pass that limit and drop conflicts with no error.
--
-- A bad window raises 22023. Zero rows would read as "no conflict".
-- Design: docs/superpowers/specs/2026-11-28-find-coverage-design.md section 5.1.

CREATE OR REPLACE FUNCTION public.get_slot_conflicts(
  p_restaurant_id uuid, p_start timestamptz, p_end timestamptz)
RETURNS TABLE (employee_id uuid, has_recurring_availability boolean,
               conflicts jsonb)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_catalog
AS $$
BEGIN
  -- 24 hours plus one hour of slack: a fall-back DST night adds one real hour.
  IF p_start IS NULL OR p_end IS NULL OR p_end <= p_start
     OR p_end - p_start > interval '25 hours' THEN
    RAISE EXCEPTION 'get_slot_conflicts: bad window % to %', p_start, p_end
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT e.id,
         EXISTS (SELECT 1 FROM employee_availability ea
                 WHERE ea.employee_id = e.id
                   AND ea.restaurant_id = p_restaurant_id),
         COALESCE((
           SELECT jsonb_agg(to_jsonb(c)) FROM (
             SELECT 'time_off'::text AS type, NULL::text AS source,
                    t.status::text AS status,
                    t.start_date AS start_date, t.end_date AS end_date,
                    format('Time off %s (%s to %s)', t.status, t.start_date, t.end_date) AS message
             FROM check_timeoff_conflict(e.id, p_start, p_end) t
             WHERE t.has_conflict
             UNION ALL
             SELECT 'availability'::text, a.conflict_type::text, NULL::text,
                    NULL::date, NULL::date, a.message::text
             FROM check_availability_conflict(e.id, p_restaurant_id, p_start, p_end) a
             WHERE a.has_conflict
           ) c
         ), '[]'::jsonb)
  FROM employees e
  WHERE e.restaurant_id = p_restaurant_id
    AND e.is_active
  ORDER BY e.id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_slot_conflicts(uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_slot_conflicts(uuid, timestamptz, timestamptz) TO authenticated;
