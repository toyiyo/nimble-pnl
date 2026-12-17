-- ============================================================================
-- restaurant_hour_exceptions: one-day changes to the opening hours.
--
-- Design: docs/superpowers/specs/2026-11-28-restaurant-hour-exceptions-design.md
--
-- One row per restaurant per date. Kinds:
--   closed       the restaurant is closed all day (no times)
--   early_close  the restaurant closes at close_time
--   late_open    the restaurant opens at open_time
--
-- Read access is view:scheduling. Write access is edit:scheduling.
-- A client cannot change restaurant_id, created_by, id, or the timestamps.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.restaurant_hour_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  exception_date date NOT NULL,
  kind text NOT NULL
    CONSTRAINT restaurant_hour_exceptions_kind_check
    CHECK (kind IN ('closed', 'early_close', 'late_open')),
  open_time time NULL
    CONSTRAINT restaurant_hour_exceptions_open_time_check
    CHECK (open_time IS NULL OR open_time < '24:00'::time),
  close_time time NULL
    CONSTRAINT restaurant_hour_exceptions_close_time_check
    CHECK (close_time IS NULL OR close_time < '24:00'::time),
  label text NULL
    CONSTRAINT restaurant_hour_exceptions_label_check
    CHECK (label IS NULL OR (btrim(label) <> '' AND char_length(label) <= 80)),
  created_by uuid NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT restaurant_hour_exceptions_shape_check CHECK (
    (kind = 'closed' AND open_time IS NULL AND close_time IS NULL)
    OR (kind = 'early_close' AND open_time IS NULL AND close_time IS NOT NULL)
    OR (kind = 'late_open' AND open_time IS NOT NULL AND close_time IS NULL)
  ),
  -- This unique index also serves the date range query and the FK cascade.
  CONSTRAINT restaurant_hour_exceptions_restaurant_date_key
    UNIQUE (restaurant_id, exception_date)
);

COMMENT ON TABLE public.restaurant_hour_exceptions IS
  'One-day changes to the restaurant opening hours (closed, early_close, late_open). One row per restaurant per date. Read: view:scheduling. Write: edit:scheduling.';
COMMENT ON COLUMN public.restaurant_hour_exceptions.exception_date IS
  'Restaurant-local calendar day. Read it in restaurants.timezone.';
COMMENT ON COLUMN public.restaurant_hour_exceptions.kind IS
  'closed: no times. early_close: close_time only. late_open: open_time only.';
COMMENT ON COLUMN public.restaurant_hour_exceptions.open_time IS
  'Restaurant-local wall clock time on exception_date. Set only for late_open.';
COMMENT ON COLUMN public.restaurant_hour_exceptions.close_time IS
  'Restaurant-local wall clock time on exception_date. Set only for early_close.';
COMMENT ON COLUMN public.restaurant_hour_exceptions.label IS
  'Optional short reason, 1 to 80 characters, not blank.';
COMMENT ON COLUMN public.restaurant_hour_exceptions.created_by IS
  'The user who made the row. The INSERT policy requires auth.uid(). A client cannot change it.';

DROP TRIGGER IF EXISTS update_restaurant_hour_exceptions_updated_at
  ON public.restaurant_hour_exceptions;
CREATE TRIGGER update_restaurant_hour_exceptions_updated_at
  BEFORE UPDATE ON public.restaurant_hour_exceptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ----------------------------------------------------------------------------
-- Grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON public.restaurant_hour_exceptions FROM PUBLIC, anon;
-- Supabase default privileges grant ALL to authenticated. Revoke them so the
-- column grant below is the only UPDATE right.
REVOKE ALL ON public.restaurant_hour_exceptions FROM authenticated;
GRANT SELECT, INSERT, DELETE ON public.restaurant_hour_exceptions TO authenticated;
GRANT UPDATE (exception_date, kind, open_time, close_time, label)
  ON public.restaurant_hour_exceptions TO authenticated;

-- ----------------------------------------------------------------------------
-- RLS
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurant_hour_exceptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Scheduling viewers can read hour exceptions"
  ON public.restaurant_hour_exceptions;
CREATE POLICY "Scheduling viewers can read hour exceptions"
  ON public.restaurant_hour_exceptions FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:scheduling'));

DROP POLICY IF EXISTS "Scheduling editors can add hour exceptions"
  ON public.restaurant_hour_exceptions;
CREATE POLICY "Scheduling editors can add hour exceptions"
  ON public.restaurant_hour_exceptions FOR INSERT TO authenticated
  WITH CHECK (
    public.user_has_capability(restaurant_id, 'edit:scheduling')
    AND created_by IS NOT DISTINCT FROM auth.uid()
  );

DROP POLICY IF EXISTS "Scheduling editors can change hour exceptions"
  ON public.restaurant_hour_exceptions;
CREATE POLICY "Scheduling editors can change hour exceptions"
  ON public.restaurant_hour_exceptions FOR UPDATE TO authenticated
  USING (public.user_has_capability(restaurant_id, 'edit:scheduling'))
  WITH CHECK (public.user_has_capability(restaurant_id, 'edit:scheduling'));

DROP POLICY IF EXISTS "Scheduling editors can delete hour exceptions"
  ON public.restaurant_hour_exceptions;
CREATE POLICY "Scheduling editors can delete hour exceptions"
  ON public.restaurant_hour_exceptions FOR DELETE TO authenticated
  USING (public.user_has_capability(restaurant_id, 'edit:scheduling'));

-- ----------------------------------------------------------------------------
-- Helper: hour_exception_shift_flag
-- Returns 'closed', 'after_early_close', 'before_late_open', or NULL for one
-- shift. The day is the restaurant-local date of p_start, the same rule as
-- the schedule grid (toBusinessDay). The zone falls back to America/Chicago
-- for a NULL, blank, or invalid value, the same as safeTz.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hour_exception_shift_flag(
  p_restaurant_id uuid,
  p_start timestamptz,
  p_end timestamptz
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_tz text;
  v_day date;
  v_kind text;
  v_open time;
  v_close time;
BEGIN
  IF p_restaurant_id IS NULL OR p_start IS NULL OR p_end IS NULL
     OR p_end <= p_start THEN
    RETURN NULL;
  END IF;

  SELECT NULLIF(r.timezone, '') INTO v_tz
  FROM public.restaurants r
  WHERE r.id = p_restaurant_id;
  v_tz := COALESCE(v_tz, 'America/Chicago');

  BEGIN
    v_day := (p_start AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_tz := 'America/Chicago';
    v_day := (p_start AT TIME ZONE v_tz)::date;
  END;

  SELECT e.kind, e.open_time, e.close_time
    INTO v_kind, v_open, v_close
  FROM public.restaurant_hour_exceptions e
  WHERE e.restaurant_id = p_restaurant_id
    AND e.exception_date = v_day;

  IF v_kind IS NULL THEN
    RETURN NULL;
  ELSIF v_kind = 'closed' THEN
    RETURN 'closed';
  ELSIF v_kind = 'early_close'
        AND p_end > ((v_day + v_close) AT TIME ZONE v_tz) THEN
    RETURN 'after_early_close';
  ELSIF v_kind = 'late_open'
        AND p_start < ((v_day + v_open) AT TIME ZONE v_tz) THEN
    RETURN 'before_late_open';
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.hour_exception_shift_flag(uuid, timestamptz, timestamptz) IS
  'Returns closed, after_early_close, before_late_open, or NULL for one shift. '
  'SECURITY INVOKER: RLS on restaurant_hour_exceptions applies, so a caller '
  'without view:scheduling gets NULL. WARNING: a SECURITY DEFINER caller skips '
  'RLS. Such a caller must check user_has_capability(p_restaurant_id, ...) '
  'before it calls this function.';

REVOKE ALL ON FUNCTION public.hour_exception_shift_flag(uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hour_exception_shift_flag(uuid, timestamptz, timestamptz) TO authenticated;
