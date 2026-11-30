-- Change-log columns for the notification ledger.
--
-- Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
--
-- * shift_date_before / shift_date_after: the restaurant-local date of
--   before_data.start_time and after_data.start_time. A BEFORE INSERT trigger
--   fills them, so every writer gets them: log_shift_change, unpublish_schedule
--   (20260802120000_schedule_retractions.sql:201-211), the template cascade
--   (20260805160000_template_cascade_undo_restores_template.sql:260-267), and
--   the cascade undo (20260804130000_template_hours_cascade.sql:442-444).
--   Time zone rule: the publish_schedule rule, UTC when the zone is null,
--   empty, or invalid (20260729120000_publish_schedule_tz_bucketing.sql:76-91).
-- * tracked: only tracked rows can be pending. Every row that exists before
--   this migration reads false, so the first publish after deploy does not
--   email employees about old changes. The column is added with DEFAULT
--   false (a catalog change, no table rewrite), then the default becomes
--   true for new rows.
-- * Only rows changed in the last 90 days get dates (for the change log).
--   Older rows keep null dates, so the backfill stays small.
-- * changed_by becomes nullable. Null means a service-role write (for
--   example the Sling sync, sling-bulk-sync/index.ts:214), where auth.uid()
--   is null. Before this change such a write failed NOT NULL.

-- Fail fast instead of waiting behind a long query on this table. A deploy
-- that fails on the timeout runs again; the statements are idempotent.
SET lock_timeout = '5s';

ALTER TABLE public.schedule_change_logs
  ADD COLUMN IF NOT EXISTS shift_date_before DATE,
  ADD COLUMN IF NOT EXISTS shift_date_after  DATE,
  ADD COLUMN IF NOT EXISTS tracked BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.schedule_change_logs ALTER COLUMN tracked SET DEFAULT true;

ALTER TABLE public.schedule_change_logs ALTER COLUMN changed_by DROP NOT NULL;

-- Clients only read the change log. Every row comes from log_shift_change or
-- a SECURITY DEFINER RPC. A client INSERT would be a tracked row with a
-- forged before_data, and it would send a notification for a shift that does
-- not exist (hardening review on PR 888).
DROP POLICY IF EXISTS "Managers can create change logs" ON public.schedule_change_logs;

COMMENT ON COLUMN public.schedule_change_logs.changed_by IS
  'The user who made the change. Null for a service-role (system) write.';
COMMENT ON COLUMN public.schedule_change_logs.tracked IS
  'False for rows that existed before the notification ledger. Only tracked rows can be pending.';

-- Resolve a restaurant zone with the publish_schedule fallback rule.
CREATE OR REPLACE FUNCTION public.schedule_restaurant_tz(p_restaurant_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tz TEXT;
BEGIN
  SELECT r.timezone INTO v_tz FROM public.restaurants r WHERE r.id = p_restaurant_id;
  v_tz := COALESCE(NULLIF(v_tz, ''), 'UTC');
  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_tz := 'UTC';
  END;
  RETURN v_tz;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.schedule_restaurant_tz(UUID) FROM PUBLIC, anon, authenticated;

-- A start_time that is not a valid timestamp gives null, not an error. Old
-- rows hold any jsonb (the client INSERT policy accepted it), so one bad value
-- must not stop the backfill or an insert.
CREATE OR REPLACE FUNCTION public.schedule_try_timestamptz(p_value TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN NULLIF(p_value, '')::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.schedule_try_timestamptz(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.schedule_change_log_fill_dates()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tz TEXT;
BEGIN
  -- Always derived from the snapshots. A value that the client sends is
  -- ignored, so a direct INSERT cannot file a change under another week.
  NEW.shift_date_before := NULL;
  NEW.shift_date_after := NULL;
  IF NEW.before_data ? 'start_time' OR NEW.after_data ? 'start_time' THEN
    v_tz := public.schedule_restaurant_tz(NEW.restaurant_id);
    NEW.shift_date_before := (public.schedule_try_timestamptz(NEW.before_data->>'start_time') AT TIME ZONE v_tz)::date;
    NEW.shift_date_after := (public.schedule_try_timestamptz(NEW.after_data->>'start_time') AT TIME ZONE v_tz)::date;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.schedule_change_log_fill_dates() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS schedule_change_log_fill_dates ON public.schedule_change_logs;
CREATE TRIGGER schedule_change_log_fill_dates
  BEFORE INSERT ON public.schedule_change_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.schedule_change_log_fill_dates();

-- The backfill and the indexes are in 20261128120110, so this file holds
-- the ACCESS EXCLUSIVE lock for catalog changes only.
