-- MCP availability write tools: token and write functions.
-- Design: docs/superpowers/specs/2026-11-28-mcp-availability-tools-design.md
--   section 6 (token and lock), section 7.1 (SQL functions).
--
-- The edge function calls availability_write_token for the preview. The
-- confirm calls one write function. That function takes the locks, computes
-- the token again, compares, and then deletes and inserts.
--
-- Errors:
--   42501  forbidden (no edit:scheduling)
--   23503  employee not in restaurant
--   PT409  stale token (message STALE_PREVIEW)
--   PT422  bad input
-- The custom codes do not collide with 40001 (serialization failure) or
-- 22007 (malformed input).

-- ---------------------------------------------------------------------------
-- Input check. Internal helper. It raises PT422 on bad input.
-- p_start and p_end are local clocks. p_start_utc and p_end_utc are the UTC
-- clocks of an exception. A closed day ignores all times.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_availability_check_input(
  p_kind         text,
  p_day_of_week  integer,
  p_date         date,
  p_is_available boolean,
  p_start        time,
  p_end          time,
  p_start_utc    time,
  p_end_utc      time
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('recurring', 'exception') THEN
    RAISE EXCEPTION 'invalid kind: %', p_kind USING ERRCODE = 'PT422';
  END IF;

  IF p_is_available IS NULL THEN
    RAISE EXCEPTION 'is_available is required' USING ERRCODE = 'PT422';
  END IF;

  IF p_kind = 'recurring' AND (p_day_of_week IS NULL OR p_day_of_week NOT BETWEEN 0 AND 6) THEN
    RAISE EXCEPTION 'day_of_week must be 0 to 6' USING ERRCODE = 'PT422';
  END IF;

  IF p_kind = 'exception' AND p_date IS NULL THEN
    RAISE EXCEPTION 'date is required' USING ERRCODE = 'PT422';
  END IF;

  IF NOT p_is_available THEN
    RETURN;
  END IF;

  IF p_start IS NULL OR p_end IS NULL THEN
    RAISE EXCEPTION 'start and end are both required' USING ERRCODE = 'PT422';
  END IF;

  IF p_start = p_end THEN
    RAISE EXCEPTION 'start and end must differ' USING ERRCODE = 'PT422';
  END IF;

  IF p_kind = 'exception' THEN
    IF p_start_utc IS NULL OR p_end_utc IS NULL THEN
      RAISE EXCEPTION 'start_utc and end_utc are both required' USING ERRCODE = 'PT422';
    END IF;
    IF p_start_utc = p_end_utc THEN
      RAISE EXCEPTION 'start_utc and end_utc must differ' USING ERRCODE = 'PT422';
    END IF;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mcp_availability_check_input(text, integer, date, boolean, time, time, time, time)
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- availability_write_token
-- md5 of one jsonb value: the keys, the restaurant time zone, every row of
-- the key (ordered by id), and the normalized input of the write.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.availability_write_token(
  p_restaurant_id uuid,
  p_employee_id   uuid,
  p_kind          text,
  p_day_of_week   integer,
  p_date          date,
  p_is_available  boolean,
  p_start         time,
  p_end           time,
  p_note          text,
  p_start_utc     time DEFAULT NULL,
  p_end_utc       time DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_tz    text;
  v_rows  jsonb;
  v_input jsonb;
BEGIN
  IF NOT public.user_has_capability(p_restaurant_id, 'edit:scheduling') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  PERFORM public.mcp_availability_check_input(
    p_kind, p_day_of_week, p_date, p_is_available, p_start, p_end, p_start_utc, p_end_utc);

  IF NOT EXISTS (
    SELECT 1 FROM employees WHERE id = p_employee_id AND restaurant_id = p_restaurant_id
  ) THEN
    RAISE EXCEPTION 'employee_not_in_restaurant' USING ERRCODE = '23503';
  END IF;

  SELECT timezone INTO v_tz FROM restaurants WHERE id = p_restaurant_id;

  IF p_kind = 'recurring' THEN
    SELECT jsonb_agg(jsonb_build_object(
             'id', ea.id,
             'is_available', ea.is_available,
             'start_time_local', ea.start_time_local,
             'end_time_local', ea.end_time_local,
             'notes', ea.notes
           ) ORDER BY ea.id)
    INTO v_rows
    FROM employee_availability ea
    WHERE ea.restaurant_id = p_restaurant_id
      AND ea.employee_id = p_employee_id
      AND ea.day_of_week = p_day_of_week;
  ELSE
    SELECT jsonb_agg(jsonb_build_object(
             'id', ax.id,
             'is_available', ax.is_available,
             'start_time', ax.start_time,
             'end_time', ax.end_time,
             'reason', ax.reason
           ) ORDER BY ax.id)
    INTO v_rows
    FROM availability_exceptions ax
    WHERE ax.restaurant_id = p_restaurant_id
      AND ax.employee_id = p_employee_id
      AND ax.date = p_date;
  END IF;

  -- A closed day ignores the times. Unused keys are NULL.
  v_input := jsonb_build_object(
    'kind', p_kind,
    'day', CASE WHEN p_kind = 'recurring' THEN p_day_of_week END,
    'date', CASE WHEN p_kind = 'exception' THEN p_date END,
    'available', p_is_available,
    'start', CASE WHEN p_is_available THEN p_start END,
    'end', CASE WHEN p_is_available THEN p_end END,
    'start_utc', CASE WHEN p_is_available AND p_kind = 'exception' THEN p_start_utc END,
    'end_utc', CASE WHEN p_is_available AND p_kind = 'exception' THEN p_end_utc END,
    'note', NULLIF(btrim(p_note), '')
  );

  RETURN md5(jsonb_build_object(
    'restaurant_id', p_restaurant_id,
    'employee_id', p_employee_id,
    'tz', v_tz,
    'rows', COALESCE(v_rows, '[]'::jsonb),
    'input', v_input
  )::text);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.availability_write_token(uuid, uuid, text, integer, date, boolean, time, time, text, time, time)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.availability_write_token(uuid, uuid, text, integer, date, boolean, time, time, text, time, time)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- mcp_set_recurring_availability
-- Replaces every row of (employee_id, day_of_week) with one row. The write
-- sends only the local columns. The sync trigger fills the legacy columns.
-- A closed day stores the placeholder 00:00 to 23:59.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_set_recurring_availability(
  p_restaurant_id uuid,
  p_employee_id   uuid,
  p_day_of_week   integer,
  p_is_available  boolean,
  p_start_local   time,
  p_end_local     time,
  p_note          text,
  p_token         text
)
RETURNS employee_availability
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_token text;
  v_row   employee_availability;
BEGIN
  IF NOT public.user_has_capability(p_restaurant_id, 'edit:scheduling') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  PERFORM public.mcp_availability_check_input(
    'recurring', p_day_of_week, NULL, p_is_available, p_start_local, p_end_local, NULL, NULL);

  -- Lock step 1: the rows of the key. A UI UPDATE or DELETE waits.
  PERFORM 1 FROM employee_availability
  WHERE restaurant_id = p_restaurant_id
    AND employee_id = p_employee_id
    AND day_of_week = p_day_of_week
  FOR UPDATE;

  -- Lock step 2: the employee row. A UI INSERT takes FOR KEY SHARE on it
  -- through the foreign key, so no new row of this employee can appear.
  PERFORM 1 FROM employees
  WHERE id = p_employee_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_in_restaurant' USING ERRCODE = '23503';
  END IF;

  -- Step 3: a new statement gets a new snapshot under READ COMMITTED.
  v_token := public.availability_write_token(
    p_restaurant_id, p_employee_id, 'recurring', p_day_of_week, NULL,
    p_is_available, p_start_local, p_end_local, p_note);

  -- Step 4: compare, then delete and insert.
  IF p_token IS DISTINCT FROM v_token THEN
    RAISE EXCEPTION 'STALE_PREVIEW' USING ERRCODE = 'PT409';
  END IF;

  DELETE FROM employee_availability
  WHERE restaurant_id = p_restaurant_id
    AND employee_id = p_employee_id
    AND day_of_week = p_day_of_week;

  INSERT INTO employee_availability
    (restaurant_id, employee_id, day_of_week, is_available,
     start_time_local, end_time_local, notes)
  VALUES (
    p_restaurant_id, p_employee_id, p_day_of_week, p_is_available,
    CASE WHEN p_is_available THEN p_start_local ELSE '00:00'::time END,
    CASE WHEN p_is_available THEN p_end_local ELSE '23:59'::time END,
    NULLIF(btrim(p_note), '')
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mcp_set_recurring_availability(uuid, uuid, integer, boolean, time, time, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_set_recurring_availability(uuid, uuid, integer, boolean, time, time, text, text)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- mcp_set_availability_exception
-- Replaces every exception of (employee_id, date) with one row. It stores the
-- UTC clocks that the edge function computes (design section 5.3). The local
-- values go into the token only. A closed day stores NULL times.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_set_availability_exception(
  p_restaurant_id uuid,
  p_employee_id   uuid,
  p_date          date,
  p_is_available  boolean,
  p_start_local   time,
  p_end_local     time,
  p_start_utc     time,
  p_end_utc       time,
  p_note          text,
  p_token         text
)
RETURNS availability_exceptions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_token text;
  v_row   availability_exceptions;
BEGIN
  IF NOT public.user_has_capability(p_restaurant_id, 'edit:scheduling') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  PERFORM public.mcp_availability_check_input(
    'exception', NULL, p_date, p_is_available, p_start_local, p_end_local, p_start_utc, p_end_utc);

  -- Lock step 1: the rows of the key.
  PERFORM 1 FROM availability_exceptions
  WHERE restaurant_id = p_restaurant_id
    AND employee_id = p_employee_id
    AND date = p_date
  FOR UPDATE;

  -- Lock step 2: the employee row.
  PERFORM 1 FROM employees
  WHERE id = p_employee_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_in_restaurant' USING ERRCODE = '23503';
  END IF;

  -- Step 3: compute the token in a new statement.
  v_token := public.availability_write_token(
    p_restaurant_id, p_employee_id, 'exception', NULL, p_date,
    p_is_available, p_start_local, p_end_local, p_note, p_start_utc, p_end_utc);

  -- Step 4: compare, then delete and insert.
  IF p_token IS DISTINCT FROM v_token THEN
    RAISE EXCEPTION 'STALE_PREVIEW' USING ERRCODE = 'PT409';
  END IF;

  DELETE FROM availability_exceptions
  WHERE restaurant_id = p_restaurant_id
    AND employee_id = p_employee_id
    AND date = p_date;

  INSERT INTO availability_exceptions
    (restaurant_id, employee_id, date, is_available, start_time, end_time, reason)
  VALUES (
    p_restaurant_id, p_employee_id, p_date, p_is_available,
    CASE WHEN p_is_available THEN p_start_utc END,
    CASE WHEN p_is_available THEN p_end_utc END,
    NULLIF(btrim(p_note), '')
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mcp_set_availability_exception(uuid, uuid, date, boolean, time, time, time, time, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_set_availability_exception(uuid, uuid, date, boolean, time, time, time, time, text, text)
  TO authenticated;
