-- ============================================================================
-- An archived (payroll-locked) tip split is read-only.
--
-- 20261207000000_labor_tip_fixes.sql added guard_archived_tip_split, but the
-- trigger fired only on UPDATE OF status. A user with edit:tips could still
-- change the amount of an archived split, delete it, or change its items.
-- This migration rejects, for an archived split:
--   * any UPDATE of tip_splits,
--   * a DELETE of tip_splits,
--   * an INSERT, UPDATE or DELETE on tip_split_items of that split.
-- The change from approved to archived stays allowed: OLD.status is
-- 'approved' on that UPDATE.
--
-- Cascades stay allowed. A delete of a restaurant cascades to tip_splits and
-- (through tip_splits and employees) to tip_split_items. A delete of an
-- employee cascades to tip_split_items. Postgres runs a cascade as a
-- referential-action trigger, so the guard trigger then runs at
-- pg_trigger_depth() >= 2. A statement from a client or from an RPC function
-- runs the guard at depth 1. No other trigger in the schema writes to
-- tip_splits or tip_split_items, so depth >= 2 means a cascade.
--
-- No app code or SQL function changes an archived split on purpose: the
-- Tips page and useTipSplits change only draft and approved splits, and
-- reopenSplit filters on status = 'approved'.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. tip_splits: an archived split cannot change and cannot be deleted
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_archived_tip_split()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM 'archived' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- A cascade from a restaurant delete runs at depth >= 2.
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Tip split % is locked for payroll and cannot be deleted', OLD.id
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status IS DISTINCT FROM 'archived' THEN
    RAISE EXCEPTION 'Tip split % is locked for payroll and cannot be reopened', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'Tip split % is locked for payroll and cannot be changed', OLD.id
    USING ERRCODE = 'P0001';
END;
$$;

COMMENT ON FUNCTION public.guard_archived_tip_split() IS
  'Rejects an UPDATE or a direct DELETE of an archived (payroll-locked) tip split. A cascade delete (pg_trigger_depth() > 1) stays allowed.';

DROP TRIGGER IF EXISTS tip_splits_guard_archived ON public.tip_splits;
CREATE TRIGGER tip_splits_guard_archived
  BEFORE UPDATE OR DELETE ON public.tip_splits
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_archived_tip_split();

-- ---------------------------------------------------------------------------
-- 2. tip_split_items: the items of an archived split cannot change
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_archived_tip_split_items()
RETURNS trigger
LANGUAGE plpgsql
-- DEFINER: the status read must not depend on the tip_splits RLS of the
-- caller. The function reads one status and writes nothing.
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- A cascade from a tip_splits, employees or restaurants delete runs at
  -- depth >= 2.
  IF pg_trigger_depth() > 1 THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') AND EXISTS (
    SELECT 1 FROM public.tip_splits ts
    WHERE ts.id = OLD.tip_split_id AND ts.status = 'archived'
  ) THEN
    RAISE EXCEPTION 'Tip split % is locked for payroll: its items cannot change', OLD.tip_split_id
      USING ERRCODE = 'P0001';
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') AND EXISTS (
    SELECT 1 FROM public.tip_splits ts
    WHERE ts.id = NEW.tip_split_id AND ts.status = 'archived'
  ) THEN
    RAISE EXCEPTION 'Tip split % is locked for payroll: its items cannot change', NEW.tip_split_id
      USING ERRCODE = 'P0001';
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

COMMENT ON FUNCTION public.guard_archived_tip_split_items() IS
  'Rejects an INSERT, UPDATE or direct DELETE of tip_split_items for an archived (payroll-locked) tip split. A cascade delete (pg_trigger_depth() > 1) stays allowed.';

DROP TRIGGER IF EXISTS tip_split_items_guard_archived ON public.tip_split_items;
CREATE TRIGGER tip_split_items_guard_archived
  BEFORE INSERT OR UPDATE OR DELETE ON public.tip_split_items
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_archived_tip_split_items();
