-- First month free: new restaurants get a 30-day Growth trial.
--
-- 1. create_restaurant_with_owner: trial length changes from 14 to 30 days.
-- 2. users_in_trial_email_window: the schedule key changes from days since
--    signup to days left until trial_ends_at (UTC dates).
--
-- This migration uses CREATE OR REPLACE only. A DROP would reset the ACL.
-- Existing restaurants keep their trial_ends_at value.
CREATE OR REPLACE FUNCTION public.create_restaurant_with_owner(
  restaurant_name text,
  restaurant_address text DEFAULT NULL::text,
  restaurant_phone text DEFAULT NULL::text,
  restaurant_cuisine_type text DEFAULT NULL::text,
  restaurant_timezone text DEFAULT 'America/Chicago'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_restaurant_id UUID;
  existing_restaurant_id UUID;
BEGIN
  -- Serialize concurrent creations for the same user + restaurant name
  PERFORM pg_advisory_xact_lock(hashtext(auth.uid()::text || coalesce(restaurant_name, '')));

  -- If an identical restaurant was just created by this user, return it instead
  SELECT r.id INTO existing_restaurant_id
  FROM public.restaurants r
  JOIN public.user_restaurants ur ON ur.restaurant_id = r.id
  WHERE ur.user_id = auth.uid()
    AND lower(r.name) = lower(restaurant_name)
    AND r.created_at > now() - interval '5 seconds'
  ORDER BY r.created_at DESC
  LIMIT 1;

  IF existing_restaurant_id IS NOT NULL THEN
    RETURN existing_restaurant_id;
  END IF;

  INSERT INTO public.restaurants (
    name, address, phone, cuisine_type, timezone,
    subscription_tier, subscription_status, trial_ends_at
  )
  VALUES (
    restaurant_name, restaurant_address, restaurant_phone,
    restaurant_cuisine_type, restaurant_timezone,
    'growth',           -- Trial starts at Growth tier
    'trialing',         -- Status indicates trial period
    NOW() + INTERVAL '30 days'
  )
  RETURNING id INTO new_restaurant_id;

  -- Link restaurant to current user as owner
  INSERT INTO public.user_restaurants (user_id, restaurant_id, role)
  VALUES (auth.uid(), new_restaurant_id, 'owner');

  RETURN new_restaurant_id;
END;
$$;

COMMENT ON FUNCTION public.create_restaurant_with_owner(text, text, text, text, text) IS
'Create a new restaurant and link it to the current user as owner.
New restaurants start with a 30-day Growth tier trial.
Includes deduplication and concurrency protection.';

-- Candidate query for trial-expiry email sends.
--
-- Returns one row per (restaurant_id, owner user_id, email_type) that is due
-- for sending right now. Encapsulates every filter so the edge function loop
-- can stay dumb:
--   * status = 'trialing' (skips paid, canceled, grandfathered)
--   * trial_ends_at IS NOT NULL
--   * days_left in (15, 3, 1, -1) computed from UTC dates
--   * activated = TRUE iff a row exists in any POS connection table for
--     this restaurant (square / toast / clover / shift4)
--   * internal-team email exclusion (@easyshifthq.com, @camiluke.com)
--   * dedupe via NOT EXISTS in trial_emails_sent
--   * unsubscribe via NOT EXISTS in email_unsubscribes (list = trial_lifecycle or all)
--
-- The output column trial_day stays "days since signup" (UTC dates).
-- TZ-safe: cron fires at 09:00 UTC daily; day arithmetic is UTC-anchored
-- end-to-end. (See lessons.md 2026-05-03 for why this matters.)

CREATE OR REPLACE FUNCTION public.users_in_trial_email_window()
RETURNS TABLE (
  restaurant_id UUID,
  user_id UUID,
  email TEXT,
  full_name TEXT,
  trial_day INTEGER,
  activated BOOLEAN,
  email_type TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH day_map(d, t) AS (
    -- The name 'halfway' stays because of the CHECK constraint and old trial_emails_sent rows.
    VALUES
      (15, 'halfway'),
      (3,  '3_days'),
      (1,  'tomorrow'),
      (-1, 'expired')
  ),
  candidates AS (
    SELECT
      r.id AS restaurant_id,
      ur.user_id,
      u.email::TEXT AS email,
      COALESCE(p.full_name, u.raw_user_meta_data->>'full_name', '')::TEXT AS full_name,
      ((NOW() AT TIME ZONE 'UTC')::DATE - (r.created_at AT TIME ZONE 'UTC')::DATE)::INTEGER AS trial_day,
      ((r.trial_ends_at AT TIME ZONE 'UTC')::DATE - (NOW() AT TIME ZONE 'UTC')::DATE)::INTEGER AS days_left,
      (
        EXISTS (SELECT 1 FROM public.square_connections sc WHERE sc.restaurant_id = r.id)
        OR EXISTS (SELECT 1 FROM public.toast_connections tc WHERE tc.restaurant_id = r.id)
        OR EXISTS (SELECT 1 FROM public.clover_connections cc WHERE cc.restaurant_id = r.id)
        OR EXISTS (SELECT 1 FROM public.shift4_connections s4 WHERE s4.restaurant_id = r.id)
      ) AS activated
    FROM public.restaurants r
    JOIN public.user_restaurants ur
      ON ur.restaurant_id = r.id AND ur.role = 'owner'
    JOIN auth.users u
      ON u.id = ur.user_id
    LEFT JOIN public.profiles p
      ON p.user_id = u.id
    WHERE r.subscription_status = 'trialing'
      AND r.trial_ends_at IS NOT NULL
      AND u.email IS NOT NULL
      -- Case-insensitive: users may have signed up with mixed-case domains
      AND u.email NOT ILIKE '%@easyshifthq.com'
      AND u.email NOT ILIKE '%@camiluke.com'
  )
  SELECT
    c.restaurant_id,
    c.user_id,
    c.email,
    c.full_name,
    c.trial_day,
    c.activated,
    dm.t AS email_type
  FROM candidates c
  JOIN day_map dm ON dm.d = c.days_left
  WHERE NOT EXISTS (
    SELECT 1 FROM public.trial_emails_sent tes
    WHERE tes.restaurant_id = c.restaurant_id
      AND tes.user_id = c.user_id
      AND tes.email_type = dm.t
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.email_unsubscribes eu
    WHERE eu.user_id = c.user_id
      AND eu.list IN ('trial_lifecycle', 'all')
  );
END;
$$;

COMMENT ON FUNCTION public.users_in_trial_email_window() IS
  'Returns trial restaurants x owners x email_type ready to send today. Schedule key: days left until trial_ends_at (15, 3, 1, -1). Caller: trial-expiry-emails edge function.';

REVOKE ALL ON FUNCTION public.users_in_trial_email_window() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.users_in_trial_email_window() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.users_in_trial_email_window() TO service_role;
