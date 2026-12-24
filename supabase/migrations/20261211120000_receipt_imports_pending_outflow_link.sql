-- Receipt import to expense link.
-- Design: docs/superpowers/specs/2026-12-11-receipt-to-expense-design.md
--
-- 1. receipt_imports.pending_outflow_id links a receipt to the expense that
--    the user made from it. A delete of the expense clears the link. This
--    copies expense_invoice_uploads.pending_outflow_id
--    (20260115000000_add_expense_invoice_uploads.sql).
-- 2. A trigger rejects a link to an outflow of another restaurant. A second
--    trigger rejects a move of a linked outflow to another restaurant.
-- 3. The RPC create_expense_from_receipt inserts one pending_outflows row and
--    links the receipt in one transaction.
--
-- The partial unique index on pending_outflow_id is in
-- 20261211120100_receipt_imports_pending_outflow_index.sql, because
-- CREATE INDEX CONCURRENTLY cannot run in a transaction.

ALTER TABLE public.receipt_imports
  ADD COLUMN IF NOT EXISTS pending_outflow_id uuid NULL
  REFERENCES public.pending_outflows(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.receipt_imports.pending_outflow_id IS
  'The expense (pending_outflows row) made from this receipt. NULL when there is none. ON DELETE SET NULL.';

-- ----------------------------------------------------------------------------
-- Same-restaurant guard. The FK only checks that the outflow exists. A direct
-- API write with an outflow id of another restaurant passes the FK. The
-- function is SECURITY DEFINER so that RLS on pending_outflows does not hide
-- the outflow from the check. FOR SHARE locks the outflow row until commit.
-- A concurrent move of the outflow to another restaurant then waits, and its
-- trigger below sees the committed link. A move that commits first makes this
-- check read the new restaurant_id and fail.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_receipt_import_pending_outflow_same_restaurant()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.pending_outflow_id IS NOT NULL THEN
    PERFORM 1
      FROM public.pending_outflows
     WHERE id = NEW.pending_outflow_id
       AND restaurant_id = NEW.restaurant_id
       FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION
        'receipt_imports.pending_outflow_id % does not belong to restaurant %',
        NEW.pending_outflow_id, NEW.restaurant_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_receipt_import_pending_outflow_same_restaurant()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS receipt_imports_pending_outflow_same_restaurant ON public.receipt_imports;
CREATE TRIGGER receipt_imports_pending_outflow_same_restaurant
BEFORE INSERT OR UPDATE OF pending_outflow_id, restaurant_id ON public.receipt_imports
FOR EACH ROW
EXECUTE FUNCTION public.assert_receipt_import_pending_outflow_same_restaurant();

COMMENT ON FUNCTION public.assert_receipt_import_pending_outflow_same_restaurant() IS
  'Asserts receipt_imports.pending_outflow_id and restaurant_id refer to the same restaurant. Raises ERRCODE 23503 on mismatch.';

-- The trigger above runs only on receipt_imports. A change of
-- pending_outflows.restaurant_id does not run it, so this trigger rejects a
-- move of an outflow that a receipt of the old restaurant links.
CREATE OR REPLACE FUNCTION public.assert_linked_pending_outflow_keeps_restaurant()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id AND EXISTS (
    SELECT 1
      FROM public.receipt_imports
     WHERE pending_outflow_id = OLD.id
       AND restaurant_id IS DISTINCT FROM NEW.restaurant_id
  ) THEN
    RAISE EXCEPTION
      'pending_outflows % is linked to a receipt import of restaurant %',
      OLD.id, OLD.restaurant_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_linked_pending_outflow_keeps_restaurant()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS pending_outflows_linked_receipt_same_restaurant ON public.pending_outflows;
CREATE TRIGGER pending_outflows_linked_receipt_same_restaurant
BEFORE UPDATE OF restaurant_id ON public.pending_outflows
FOR EACH ROW
EXECUTE FUNCTION public.assert_linked_pending_outflow_keeps_restaurant();

COMMENT ON FUNCTION public.assert_linked_pending_outflow_keeps_restaurant() IS
  'Rejects a change of pending_outflows.restaurant_id when a receipt import of another restaurant links the outflow. Raises ERRCODE 23503.';

-- ----------------------------------------------------------------------------
-- RPC: create one expense from a receipt and link it.
--
-- SECURITY INVOKER: RLS is the permission check.
-- - FOR UPDATE on receipt_imports applies the UPDATE policy. A user without
--   access to the receipt gets P0002 'receipt not found'.
-- - The INSERT on pending_outflows needs edit:pending_outflows (42501 if not).
-- - RETURNING id needs view:pending_outflows.
-- The row lock on the receipt makes a second, parallel call wait. It then
-- sees the link and raises 23505.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_expense_from_receipt(
  p_receipt_id uuid,
  p_vendor_name text,
  p_amount numeric,
  p_issue_date date,
  p_category_id uuid,
  p_payment_method text,
  p_reference_number text
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_restaurant_id uuid;
  v_linked_id uuid;
  v_id uuid;
BEGIN
  IF p_vendor_name IS NULL OR btrim(p_vendor_name) = '' THEN
    RAISE EXCEPTION 'vendor name is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_issue_date IS NULL THEN
    RAISE EXCEPTION 'issue date is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- NaN and Infinity pass a range check and NUMERIC(15,2) stores them. Reject them first.
  IF p_amount IS NULL
     OR p_amount IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
     OR round(p_amount, 2) <= 0 THEN
    RAISE EXCEPTION 'amount must be greater than 0'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT restaurant_id, pending_outflow_id
    INTO v_restaurant_id, v_linked_id
    FROM public.receipt_imports
   WHERE id = p_receipt_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'receipt not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_linked_id IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.pending_outflows
     WHERE id = v_linked_id
       AND status <> 'voided'
  ) THEN
    RAISE EXCEPTION 'receipt already has an expense'
      USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO public.pending_outflows (
    restaurant_id, vendor_name, amount, issue_date,
    category_id, payment_method, reference_number
  )
  VALUES (
    v_restaurant_id,
    btrim(p_vendor_name),
    round(p_amount, 2),
    p_issue_date,
    p_category_id,
    p_payment_method,
    NULLIF(btrim(p_reference_number), '')
  )
  RETURNING id INTO v_id;

  UPDATE public.receipt_imports
     SET pending_outflow_id = v_id
   WHERE id = p_receipt_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_expense_from_receipt(uuid, text, numeric, date, uuid, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_expense_from_receipt(uuid, text, numeric, date, uuid, text, text)
  TO authenticated;

COMMENT ON FUNCTION public.create_expense_from_receipt(uuid, text, numeric, date, uuid, text, text) IS
  'Creates one pending_outflows row from a receipt and links it through receipt_imports.pending_outflow_id. Raises 22023 on bad input, P0002 when the receipt is not found, 23505 when the receipt already has an open expense.';
