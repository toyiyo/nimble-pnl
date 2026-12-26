-- ============================================================================
-- POS item commissions: tables (design D1, D2)
--
-- 1. public.commission_item_key(text): the match key for an item name.
-- 2. commission_rules: one row for each rate version of an item.
-- 3. pos_employee_links: one row for each version of a POS login match.
--
-- Both tables keep their history. RLS has no DELETE policy, and a trigger
-- rejects a change to a key column. A rate change on a new date adds a row.
-- A change on the same date replaces that row with INSERT ... ON CONFLICT.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. commission_item_key
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.commission_item_key(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(p_name)), '\s+', ' ', 'g');
$$;

COMMENT ON FUNCTION public.commission_item_key(text) IS
  'The match key for a POS item name: trim, lower case, and one space for each run of white space. The commission rules and the commission lines use the same key.';

-- ---------------------------------------------------------------------------
-- 2. commission_rules
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.commission_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL CHECK (length(btrim(item_name)) BETWEEN 1 AND 200),
  item_key TEXT GENERATED ALWAYS AS (public.commission_item_key(item_name)) STORED,
  rate_type TEXT NOT NULL,
  rate NUMERIC(10,3) NOT NULL DEFAULT 0,
  effective_from DATE NOT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT commission_rules_rate_check CHECK (
    (rate_type = 'flat' AND rate > 0 AND rate <= 1000)
    OR (rate_type = 'percent' AND rate > 0 AND rate <= 100)
    OR (rate_type = 'off' AND rate = 0)
  ),
  -- Its btree also serves the "latest on or before" lookup.
  CONSTRAINT commission_rules_one_per_date UNIQUE (restaurant_id, item_key, effective_from)
);

COMMENT ON TABLE public.commission_rules IS
  'One row for each rate version of a POS item. The rate for a sale is the row with the latest effective_from on or before the sale business_date. off ends a rule.';

-- ---------------------------------------------------------------------------
-- 3. pos_employee_links
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_employee_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  -- Extend this CHECK for a new POS.
  pos_system TEXT NOT NULL CHECK (pos_system IN ('focus')),
  pos_employee_id TEXT NOT NULL CHECK (length(pos_employee_id) BETWEEN 1 AND 100),
  pos_employee_name TEXT CHECK (length(pos_employee_name) <= 200),
  employee_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  earns_commission BOOLEAN NOT NULL DEFAULT true,
  effective_from DATE NOT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pos_employee_links_one_per_date
    UNIQUE (restaurant_id, pos_system, pos_employee_id, effective_from)
);

COMMENT ON TABLE public.pos_employee_links IS
  'One row for each version of a POS login match. employee_id NULL means no match. The first version has effective_from -infinity, so it covers all past sales.';

-- For the ON DELETE SET NULL from employees.
CREATE INDEX IF NOT EXISTS idx_pos_employee_links_employee
  ON public.pos_employee_links (employee_id);

-- ---------------------------------------------------------------------------
-- 4. Triggers: stamp the author and reject a change to a key column
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.commission_rules_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id
       OR NEW.item_name IS DISTINCT FROM OLD.item_name
       OR NEW.effective_from IS DISTINCT FROM OLD.effective_from THEN
      RAISE EXCEPTION 'commission_rules: restaurant_id, item_name and effective_from cannot change. Add a new version.'
        USING ERRCODE = '22023';
    END IF;
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
  ELSE
    NEW.created_by := auth.uid();
    NEW.created_at := now();
  END IF;
  NEW.updated_by := auth.uid();
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS commission_rules_before_write ON public.commission_rules;
CREATE TRIGGER commission_rules_before_write
  BEFORE INSERT OR UPDATE ON public.commission_rules
  FOR EACH ROW
  EXECUTE FUNCTION public.commission_rules_before_write();

CREATE OR REPLACE FUNCTION public.pos_employee_links_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id
       OR NEW.pos_system IS DISTINCT FROM OLD.pos_system
       OR NEW.pos_employee_id IS DISTINCT FROM OLD.pos_employee_id
       OR NEW.effective_from IS DISTINCT FROM OLD.effective_from THEN
      RAISE EXCEPTION 'pos_employee_links: restaurant_id, pos_system, pos_employee_id and effective_from cannot change. Add a new version.'
        USING ERRCODE = '22023';
    END IF;
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
  ELSE
    NEW.created_by := auth.uid();
    NEW.created_at := now();
  END IF;
  NEW.updated_by := auth.uid();
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS pos_employee_links_before_write ON public.pos_employee_links;
CREATE TRIGGER pos_employee_links_before_write
  BEFORE INSERT OR UPDATE ON public.pos_employee_links
  FOR EACH ROW
  EXECUTE FUNCTION public.pos_employee_links_before_write();

-- ---------------------------------------------------------------------------
-- 5. RLS. No DELETE policy: the history stays.
-- ---------------------------------------------------------------------------
ALTER TABLE public.commission_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Payroll viewers can view commission rules" ON public.commission_rules;
CREATE POLICY "Payroll viewers can view commission rules"
  ON public.commission_rules FOR SELECT
  USING (user_has_capability(restaurant_id, 'view:payroll'));

DROP POLICY IF EXISTS "Payroll editors can insert commission rules" ON public.commission_rules;
CREATE POLICY "Payroll editors can insert commission rules"
  ON public.commission_rules FOR INSERT
  WITH CHECK (user_has_capability(restaurant_id, 'edit:payroll'));

DROP POLICY IF EXISTS "Payroll editors can update commission rules" ON public.commission_rules;
CREATE POLICY "Payroll editors can update commission rules"
  ON public.commission_rules FOR UPDATE
  USING (user_has_capability(restaurant_id, 'edit:payroll'))
  WITH CHECK (user_has_capability(restaurant_id, 'edit:payroll'));

ALTER TABLE public.pos_employee_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Payroll viewers can view POS employee links" ON public.pos_employee_links;
CREATE POLICY "Payroll viewers can view POS employee links"
  ON public.pos_employee_links FOR SELECT
  USING (user_has_capability(restaurant_id, 'view:payroll'));

DROP POLICY IF EXISTS "Payroll editors can insert POS employee links" ON public.pos_employee_links;
CREATE POLICY "Payroll editors can insert POS employee links"
  ON public.pos_employee_links FOR INSERT
  WITH CHECK (
    user_has_capability(restaurant_id, 'edit:payroll')
    -- No match, or the employee is in this restaurant.
    AND (
      employee_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.employees e
        WHERE e.id = pos_employee_links.employee_id
          AND e.restaurant_id = pos_employee_links.restaurant_id
      )
    )
  );

DROP POLICY IF EXISTS "Payroll editors can update POS employee links" ON public.pos_employee_links;
CREATE POLICY "Payroll editors can update POS employee links"
  ON public.pos_employee_links FOR UPDATE
  USING (user_has_capability(restaurant_id, 'edit:payroll'))
  WITH CHECK (
    user_has_capability(restaurant_id, 'edit:payroll')
    AND (
      employee_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.employees e
        WHERE e.id = pos_employee_links.employee_id
          AND e.restaurant_id = pos_employee_links.restaurant_id
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.commission_rules FROM anon, PUBLIC;
REVOKE ALL ON public.pos_employee_links FROM anon, PUBLIC;
REVOKE ALL ON public.commission_rules FROM authenticated;
REVOKE ALL ON public.pos_employee_links FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON public.commission_rules TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.pos_employee_links TO authenticated;
