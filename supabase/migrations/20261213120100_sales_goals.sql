-- ============================================================================
-- Item sales goals: table, guard trigger, RLS.
-- Design: docs/superpowers/specs/2026-12-13-sales-goals-design.md
-- sections 5.1 and 5.2.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales_goals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  -- Exact unified_sales.item_name values. The user picks them from a list.
  item_names    text[] NOT NULL
                CHECK (cardinality(item_names) BETWEEN 1 AND 50
                       AND array_position(item_names, NULL) IS NULL),
  -- NULL means all POS. No CHECK list, so a new POS needs no migration.
  pos_system    text NULL,
  target_type   text NOT NULL CHECK (target_type IN ('units', 'percent')),
  target_value  numeric(12,2) NOT NULL
                CHECK (target_value > 0
                       AND (target_type <> 'percent' OR target_value <= 100)),
  period        text NOT NULL CHECK (period IN ('week', 'month')),
  -- The UI archive sets is_active = false. There is no DELETE.
  is_active     boolean NOT NULL DEFAULT true,
  created_by    uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_goals_restaurant
  ON public.sales_goals (restaurant_id)
  WHERE is_active;

COMMENT ON TABLE public.sales_goals IS
  'Item sales goals per restaurant. An edit must guard on id, is_active, and the loaded updated_at (design section 11).';

-- ----------------------------------------------------------------------------
-- 2. Guard trigger. It replaces the generic update_updated_at_column().
--    INSERT: created_by is the caller.
--    UPDATE: restaurant_id, created_by, created_at do not change, and
--    updated_at moves on every update (an archive too), so the version
--    check in the save WHERE clause works.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sales_goals_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := auth.uid();
  ELSE
    NEW.restaurant_id := OLD.restaurant_id;
    NEW.created_by    := OLD.created_by;
    NEW.created_at    := OLD.created_at;
    NEW.updated_at    := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sales_goals_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_goals_guard ON public.sales_goals;
CREATE TRIGGER sales_goals_guard
  BEFORE INSERT OR UPDATE ON public.sales_goals
  FOR EACH ROW EXECUTE FUNCTION public.sales_goals_guard();

-- ----------------------------------------------------------------------------
-- 3. RLS. No DELETE policy: the UI archives.
-- ----------------------------------------------------------------------------
ALTER TABLE public.sales_goals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sales_goals_select ON public.sales_goals;
CREATE POLICY sales_goals_select ON public.sales_goals
  FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:goals'));

DROP POLICY IF EXISTS sales_goals_insert ON public.sales_goals;
CREATE POLICY sales_goals_insert ON public.sales_goals
  FOR INSERT TO authenticated
  WITH CHECK (public.user_has_capability(restaurant_id, 'manage:goals'));

DROP POLICY IF EXISTS sales_goals_update ON public.sales_goals;
CREATE POLICY sales_goals_update ON public.sales_goals
  FOR UPDATE TO authenticated
  USING (public.user_has_capability(restaurant_id, 'manage:goals'))
  WITH CHECK (public.user_has_capability(restaurant_id, 'manage:goals'));

REVOKE ALL ON public.sales_goals FROM anon;
